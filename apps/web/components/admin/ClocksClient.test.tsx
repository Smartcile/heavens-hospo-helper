import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

import { ClocksClient } from '@/components/admin/ClocksClient'
import { localDayKey } from '@/lib/date-nav'
import type { SwiftPosTimeClockResponse } from '@/lib/swiftpos-timeclock'

const row = {
  id: 'tc1',
  staffId: 's1',
  clockIn: '2026-08-10T09:00:00Z',
  clockOut: '2026-08-10T17:00:00Z',
  isActive: false,
  geoValid: true,
  note: null,
  breaksMinutes: 30,
  approvalStatus: 'PENDING',
  rejectedReason: null,
  source: 'WORKER',
  staff: {
    firstName: 'LIAM',
    lastName: 'HEAVEN',
    hourlyRate: 25,
    department: { name: 'BAR' },
    positions: [{ position: { id: 'p1', name: 'BARISTA', colour: '#60A5FA' } }],
  },
}

const EMPTY_SWIFTPOS: SwiftPosTimeClockResponse = {
  venueId: 'v1',
  venueName: 'VENUE V1',
  from: '2026-08-10',
  to: '2026-08-10',
  timezone: 'Pacific/Auckland',
  fetchedAt: '2026-08-10T00:00:00.000Z',
  cached: false,
  touch: { state: 'live', note: null },
  live: [],
  liveTruncated: false,
  finished: [],
  finishedTruncated: false,
  finishedSupported: true,
  unmatchedClerks: [],
  import: {
    committed: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    raceSkipped: 0,
    skipped: [],
    pending: [],
    truncated: false,
  },
}

type MockReply = { __reply: true; status: number; body: unknown; rawText?: string }
function reply(status: number, body: unknown): MockReply {
  return { __reply: true, status, body }
}
function rawReply(status: number, rawText: string): MockReply {
  return { __reply: true, status, body: null, rawText }
}
function isReply(value: unknown): value is MockReply {
  return Boolean(value && typeof value === 'object' && (value as MockReply).__reply === true)
}

function mockFetch(routes: Record<string, unknown>) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
    const u = String(url)
    const hit = Object.entries(routes).find(([key]) => u.includes(key))
    const value = hit ? hit[1] : []
    if (isReply(value)) {
      const rawText = value.rawText ?? JSON.stringify(value.body)
      return {
        ok: value.status >= 200 && value.status < 300,
        status: value.status,
        text: async () => rawText,
        json: async () => {
          if (value.rawText !== undefined) throw new Error('NOT JSON')
          return value.body
        },
      } as Response
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(value),
      json: async () => value,
    } as Response
  })
}

const routes = (clocks: unknown, positions: unknown = [], swiftpos: unknown = EMPTY_SWIFTPOS) => ({
  '/api/admin/staff': [],
  '/api/admin/positions': positions,
  '/api/admin/timeclock?': clocks,
  '/api/admin/swiftpos/timeclock': swiftpos,
})

describe('ClocksClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the STAFF CLOCKS table with row data', async () => {
    mockFetch(routes([row]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('STAFF CLOCKS')).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
      // The group header and the row's ROLE cell both print the position.
      expect(screen.getAllByText(/BARISTA/).length).toBeGreaterThan(0)
      expect(screen.getAllByText(/30M/).length).toBeGreaterThan(0) // breaks + worked
      expect(screen.getByText(/\$25\.00/)).toBeDefined() // rate
      expect(screen.getByText(/PENDING/)).toBeDefined()
    })
  })

  it('shows APPROVED badge and hides approve/reject for approved rows', async () => {
    mockFetch(routes([{ ...row, approvalStatus: 'APPROVED' }]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      expect(screen.getByText(/APPROVED/)).toBeDefined()
      expect(screen.queryByText('APPROVE')).toBeNull()
    })
  })

  it('has ADD CLOCK, VIEW EDITS, SHOW DELETED and GROUP controls', async () => {
    mockFetch(routes([]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('+ ADD CLOCK')).toBeDefined()
    expect(screen.getByText('VIEW EDITS')).toBeDefined()
    expect(screen.getByText('SHOW DELETED CLOCKS')).toBeDefined()
    expect(screen.getByText('GROUP')).toBeDefined()
    // Venue switching lives in the sidebar switcher — no in-page venue select.
    expect(screen.queryByText('Venue')).toBeNull()
  })

  it('renders TOTAL ROWS footer', async () => {
    mockFetch(routes([row, { ...row, id: 'tc2' }]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      expect(screen.getByText(/TOTAL ROWS: 2/)).toBeDefined()
    })
  })

  it('counts a rest break as paid time (10m break on an 8h shift)', async () => {
    mockFetch(routes([{ ...row, breaksMinutes: 10, approvalStatus: 'APPROVED' }]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      // TIME WORKED cell shows the full 8h span — the 10m rest break is paid.
      expect(screen.getByText('8H 0M')).toBeDefined()
    })
  })

  it('groups clock sessions under position headers and toggles the grouped view', async () => {
    mockFetch(routes([row, { ...row, id: 'tc2' }], [{ id: 'p1', name: 'BARISTA', colour: '#60A5FA' }]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findAllByText(/LIAM HEAVEN/)
    // Group header + two ROLE cells.
    expect(screen.getAllByText('BARISTA').length).toBe(3)

    fireEvent.click(screen.getByText('GROUP'))
    await waitFor(() => expect(screen.getAllByText('BARISTA').length).toBe(2))
  })

  it('shows the SwiftPOS live ON SHIFT NOW strip with elapsed, break state and source marker', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      live: [
        {
          id: '12',
          clockingGuid: 'guid-live',
          source: 'live',
          clerk: '17',
          clerkName: 'JANE DOE',
          staffId: 's9',
          staffName: 'JANE DOE',
          clockOn: '2026-08-09T20:00:00.000Z',
          clockOnLocal: '08:00',
          elapsedMinutes: 125,
          breakState: 'ON_BREAK',
          breakSinceLocal: '10:00',
          breaksMinutes: 0,
          payRate: null,
          location: '1',
          locationName: 'MAIN BAR',
          role: 'BARISTA',
          roleId: '2',
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/ON SHIFT NOW \(SWIFTPOS\) — 1/)).toBeDefined()
    expect(screen.getByText('JANE DOE')).toBeDefined()
    expect(screen.getByText(/CLOCK ON 08:00/)).toBeDefined()
    expect(screen.getByText(/ELAPSED 2H 5M/)).toBeDefined()
    expect(screen.getByText(/MAIN BAR · BARISTA/)).toBeDefined()
    expect(screen.getByText(/ON BREAK SINCE 10:00/)).toBeDefined()
    expect(screen.getByText('LIVE')).toBeDefined()
  })

  it('flags a snapshot fallback and never presents it as live', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      touch: { state: 'snapshot', note: 'live touch unavailable' },
      live: [
        {
          id: '13',
          clockingGuid: null,
          source: 'snapshot',
          clerk: '17',
          clerkName: 'JANE DOE',
          staffId: 's9',
          staffName: 'JANE DOE',
          clockOn: '2026-08-09T20:00:00.000Z',
          clockOnLocal: '08:00',
          elapsedMinutes: 60,
          breakState: 'WORKING',
          breakSinceLocal: null,
          breaksMinutes: 0,
          payRate: null,
          location: null,
          locationName: null,
          role: null,
          roleId: null,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('SNAPSHOT — NOT LIVE')).toBeDefined()
    expect(screen.getByText(/SOURCE SNAPSHOT/)).toBeDefined()
    expect(screen.getByText('SNAPSHOT')).toBeDefined()
    expect(screen.queryByText('LIVE')).toBeNull()
  })

  it('shows the empty-committed notice when SwiftPOS has no live or committed clocks', async () => {
    mockFetch(routes([]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText('NO LIVE CLOCKS — COMMIT IN TOUCH (POS KEY #145)'),
    ).toBeDefined()
  })

  it('shows a SWIFTPOS source badge on imported rows and filters local clocks by source', async () => {
    const swiftRow = {
      ...row,
      id: 'tc2',
      source: 'SWIFTPOS',
      staff: {
        ...row.staff,
        firstName: 'SWIFT',
        lastName: 'CLOCK',
      },
    }
    mockFetch(routes([row, swiftRow]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText('SWIFT CLOCK')
    const swiftTr = screen.getByText('SWIFT CLOCK').closest('tr') as HTMLElement
    const liamTr = screen.getByText('LIAM HEAVEN').closest('tr') as HTMLElement
    expect(within(swiftTr).getByText('SWIFTPOS')).toBeDefined()
    expect(within(liamTr).queryByText('SWIFTPOS')).toBeNull()

    fireEvent.click(screen.getByText('HOSPO'))
    await waitFor(() => {
      expect(screen.queryByText('SWIFT CLOCK')).toBeNull()
      expect(screen.getByText('LIAM HEAVEN')).toBeDefined()
      expect(screen.getByText(/TOTAL ROWS: 1/)).toBeDefined()
    })

    fireEvent.click(screen.getByText('SWIFTPOS'))
    await waitFor(() => {
      expect(screen.getByText('SWIFT CLOCK')).toBeDefined()
      expect(screen.queryByText('LIAM HEAVEN')).toBeNull()
    })
  })

  it('lists unmatched clerks with the Staff Sync shortcut', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      unmatchedClerks: [
        {
          clerk: '55',
          clerkName: 'NEW PERSON',
          sources: ['live', 'committed'],
          reason: 'UNMATCHED',
          candidateCount: 0,
        },
        {
          clerk: '99',
          clerkName: 'DUP PERSON',
          sources: ['live'],
          reason: 'AMBIGUOUS',
          candidateCount: 2,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('UNMATCHED CLERKS — 2')).toBeDefined()
    expect(screen.getByText(/CLERK #55 — NEW PERSON/)).toBeDefined()
    expect(screen.getByText(/LIVE \+ COMMITTED/)).toBeDefined()
    expect(screen.getByText(/AMBIGUOUS — 2 STAFF MATCH/)).toBeDefined()
    const link = screen.getByText('SETTINGS → SWIFT POS → STAFF SYNC')
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
  })

  it('keeps local clocks working and shows NOT CONNECTED when SwiftPOS is unconfigured', async () => {
    mockFetch(
      routes(
        [row],
        [],
        reply(400, { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('NOT CONNECTED')).toBeDefined()
    expect(screen.getByText(/LOCAL HOSPO CLOCKS ARE UNAFFECTED/)).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    })
  })

  it('shows AUTH FAILED and UNAVAILABLE notices on SwiftPOS errors', async () => {
    mockFetch(
      routes(
        [],
        [],
        reply(502, { error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN', authFailed: true }),
      ),
    )
    const first = render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    expect(await screen.findByText('AUTH FAILED')).toBeDefined()
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeDefined()
    first.unmount()
    vi.restoreAllMocks()

    mockFetch(routes([], [], reply(502, { error: 'COULD NOT REACH SWIFTDOSNET: refused' })))
    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    expect(await screen.findByText('UNAVAILABLE')).toBeDefined()
    expect(screen.getByText(/COULD NOT REACH SWIFTDOSNET/)).toBeDefined()
  })

  it('shows the import summary + collapsed skipped rows and refreshes local clocks after a new import', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      import: {
        committed: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        raceSkipped: 0,
        skipped: [
          {
            swiftPosClockId: 'guid-app',
            clerk: '18',
            clerkName: 'JOHN SMITH',
            staffName: 'JOHN SMITH',
            reason: 'APPROVED',
          },
        ],
        pending: [],
        truncated: false,
      },
    }
    const fetchSpy = mockFetch(routes([row], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText(/IMPORT — 1 NEW · 0 UPDATED · 0 UNCHANGED · 1 SKIPPED \(1 APPROVED\)/),
    ).toBeDefined()
    // Skipped-row detail is collapsed behind a toggle by default.
    expect(screen.queryByText(/SKIPPED APPROVED — JOHN SMITH/)).toBeNull()
    fireEvent.click(screen.getByText('SHOW SKIPPED (1)'))
    expect(screen.getByText(/SKIPPED APPROVED — JOHN SMITH/)).toBeDefined()
    expect(screen.getByText('HIDE SKIPPED')).toBeDefined()
    fireEvent.click(screen.getByText('HIDE SKIPPED'))
    expect(screen.queryByText(/SKIPPED APPROVED — JOHN SMITH/)).toBeNull()
    expect(screen.getByText('SHOW SKIPPED (1)')).toBeDefined()

    await waitFor(() => {
      const localCalls = fetchSpy.mock.calls.filter(([url]) =>
        String(url).includes('/api/admin/timeclock?'),
      )
      expect(localCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('reloads local clocks when a raced create is skipped (raceSkipped) with no created/updated rows', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      import: {
        ...EMPTY_SWIFTPOS.import,
        committed: 1,
        created: 0,
        updated: 0,
        unchanged: 0,
        raceSkipped: 1,
      },
    }
    const fetchSpy = mockFetch(routes([row], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText(/IMPORT — 0 NEW · 0 UPDATED · 0 UNCHANGED/),
    ).toBeDefined()
    await waitFor(() => {
      const localCalls = fetchSpy.mock.calls.filter(([url]) =>
        String(url).includes('/api/admin/timeclock?'),
      )
      expect(localCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('does not reload local clocks when a resync is entirely unchanged', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      import: {
        ...EMPTY_SWIFTPOS.import,
        committed: 1,
        created: 0,
        updated: 0,
        unchanged: 1,
        raceSkipped: 0,
      },
    }
    const fetchSpy = mockFetch(routes([row], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText(/IMPORT — 0 NEW · 0 UPDATED · 1 UNCHANGED/),
    ).toBeDefined()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const localCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes('/api/admin/timeclock?'),
    )
    expect(localCalls.length).toBe(1)
  })

  it('labels a non-connect 400 (invalid range) as REQUEST REJECTED, not NOT CONNECTED', async () => {
    mockFetch(
      routes(
        [row],
        [],
        reply(400, { error: 'DATE RANGE TOO WIDE — MAX 366 DAYS', code: 'INVALID_RANGE' }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('REQUEST REJECTED')).toBeDefined()
    expect(screen.getByText('DATE RANGE TOO WIDE — MAX 366 DAYS')).toBeDefined()
    expect(screen.queryByText('NOT CONNECTED')).toBeNull()
    expect(screen.getByText(/LOCAL HOSPO CLOCKS ARE UNAFFECTED/)).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    })
  })

  it('opens on the local calendar day, not the UTC day', async () => {
    const fetchSpy = mockFetch(routes([]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await waitFor(() => {
      const call = fetchSpy.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.includes('/api/admin/timeclock?'))
      expect(call).toBeDefined()
      const parsed = new URL(`http://localhost${call}`)
      expect(parsed.searchParams.get('from')).toBe(localDayKey())
      expect(parsed.searchParams.get('to')).toBe(localDayKey())
    })
  })

  it('shows a note when the live clock list is truncated', async () => {
    mockFetch(routes([], [], { ...EMPTY_SWIFTPOS, liveTruncated: true }))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/LIVE CLOCK LIST TRUNCATED/)).toBeDefined()
  })

  it('shows the committed truncation warning even when no committed rows were imported', async () => {
    mockFetch(
      routes([], [], {
        ...EMPTY_SWIFTPOS,
        import: { ...EMPTY_SWIFTPOS.import, committed: 0, created: 0, truncated: true },
      }),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText(
        'COMMITTED CLOCK LIST TRUNCATED — NARROW THE DATE RANGE TO FETCH THE REST.',
      ),
    ).toBeDefined()
    // The warning sits outside the import-summary line (which is hidden here).
    expect(screen.queryByText(/IMPORT —/)).toBeNull()
  })

  it('renders the Touch unavailable partial notice while still importing committed clocks', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      touch: {
        state: 'unavailable',
        note: 'Live Table Tracking is not configured — showing the last mirrored snapshot.',
      },
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('TOUCH UNAVAILABLE')).toBeDefined()
    expect(
      screen.getByText(/LIVE TOUCH UNAVAILABLE — LIVE TABLE TRACKING IS NOT CONFIGURED/),
    ).toBeDefined()
    expect(screen.getByText(/COMMITTED CLOCKS STILL IMPORT/)).toBeDefined()
  })

  it('shows UNAVAILABLE for a committed ProblemDetails 500 envelope and keeps local clocks', async () => {
    mockFetch(
      routes(
        [row],
        [],
        reply(200, {
          state: 'UNAVAILABLE',
          error:
            'COULD NOT REACH SWIFTDOSNET: SwiftDOSnet returned 500 Internal Server Error — Time clock is unavailable: SALES DB OFFLINE',
        }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('UNAVAILABLE')).toBeDefined()
    expect(screen.getByText(/SALES DB OFFLINE/)).toBeDefined()
    expect(screen.getByText(/LOCAL HOSPO CLOCKS ARE UNAFFECTED/)).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    })
  })

  it('reports committed rows still awaiting ClockOff as pending', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      import: {
        committed: 0,
        created: 0,
        updated: 0,
        unchanged: 0,
        raceSkipped: 0,
        skipped: [],
        pending: [
          {
            swiftPosClockId: 'guid-p',
            clerk: '18',
            clerkName: 'JOHN SMITH',
            staffName: 'JOHN SMITH',
            clockIn: '2026-12-15T20:00:00.000Z',
            staffId: 's2',
            role: null,
            locationName: null,
            clockOnLocal: '09:00',
            breaksMinutes: 0,
            breakState: 'WORKING',
            breakSinceLocal: null,
            payRate: null,
          },
        ],
        truncated: false,
      },
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/1 AWAITING CLOCK-OFF/)).toBeDefined()
    expect(screen.getByText(/AWAITING CLOCK-OFF — JOHN SMITH/)).toBeDefined()
    // Pending rows are not the empty-committed state.
    expect(screen.queryByText('NO LIVE CLOCKS — COMMIT IN TOUCH (POS KEY #145)')).toBeNull()
  })

  it('shows ALL VENUES hints and makes no clocks vendor fetch when no venue is selected (#419)', async () => {
    const fetchSpy = mockFetch(routes([]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)

    expect(
      await screen.findByText('SELECT A VENUE IN THE LEFT PANEL TO VIEW CLOCKS.'),
    ).toBeDefined()
    expect(screen.getByText('SWIFTPOS CLOCKS')).toBeDefined()
    expect(
      screen.getByText('SELECT A VENUE IN THE LEFT PANEL TO VIEW SWIFTPOS CLOCKS'),
    ).toBeDefined()
    const urls = fetchSpy.mock.calls.map(([url]) => String(url))
    expect(urls.some((url) => url.includes('/api/admin/swiftpos/timeclock'))).toBe(false)
    expect(urls.some((url) => url.includes('/api/admin/timeclock?'))).toBe(false)
  })

  it('uses the venue-local today prop for the initial from/to date (#419)', async () => {
    const fetchSpy = mockFetch(routes([]))

    render(
      <ClocksClient
        role="ADMIN"
        sessionVenueId="v1"
        defaultVenueId="v1"
        venueToday="2026-12-16"
      />,
    )

    await waitFor(() => {
      const call = fetchSpy.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.includes('/api/admin/timeclock?'))
      expect(call).toBeDefined()
      const parsed = new URL(`http://localhost${call}`)
      expect(parsed.searchParams.get('from')).toBe('2026-12-16')
      expect(parsed.searchParams.get('to')).toBe('2026-12-16')
    })
    const swiftPosCall = fetchSpy.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes('/api/admin/swiftpos/timeclock'))
    expect(swiftPosCall).toBeDefined()
    const parsedSwift = new URL(`http://localhost${swiftPosCall}`)
    expect(parsedSwift.searchParams.get('from')).toBe('2026-12-16')
    expect(parsedSwift.searchParams.get('to')).toBe('2026-12-16')
  })

  it('silently refreshes SwiftPOS clocks every 30 s (no LOADING flash) and reloads local clocks when an import lands', async () => {
    const originalVisibility = document.visibilityState
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    vi.useFakeTimers()
    try {
      let swiftPosCalls = 0
      let localCalls = 0
      let releaseSecond: (() => void) | null = null
      vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
        const u = String(url)
        if (u.includes('/api/admin/swiftpos/timeclock')) {
          swiftPosCalls += 1
          if (swiftPosCalls === 2) {
            await new Promise<void>((resolve) => {
              releaseSecond = resolve
            })
            const body = {
              ...EMPTY_SWIFTPOS,
              import: { ...EMPTY_SWIFTPOS.import, committed: 1, created: 1 },
            }
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify(body),
              json: async () => body,
            } as Response
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(EMPTY_SWIFTPOS),
            json: async () => EMPTY_SWIFTPOS,
          } as Response
        }
        if (u.includes('/api/admin/timeclock?')) localCalls += 1
        return { ok: true, status: 200, text: async () => '[]', json: async () => [] } as Response
      })

      render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(swiftPosCalls).toBe(1)
      expect(localCalls).toBe(1)
      expect(screen.queryByText('LOADING')).toBeNull()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(swiftPosCalls).toBe(2)
      // Silent poll: no LOADING flash while the request is in flight.
      expect(screen.queryByText('LOADING')).toBeNull()

      await act(async () => {
        releaseSecond?.()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(localCalls).toBe(2)
      expect(screen.getByText(/IMPORT — 1 NEW/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: originalVisibility,
      })
    }
  })

  it('refreshes SwiftPOS clocks on window focus while visible (#419)', async () => {
    const originalVisibility = document.visibilityState
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    vi.useFakeTimers()
    try {
      let swiftPosCalls = 0
      vi.spyOn(global, 'fetch').mockImplementation(async (url: unknown) => {
        const u = String(url)
        if (u.includes('/api/admin/swiftpos/timeclock')) {
          swiftPosCalls += 1
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(EMPTY_SWIFTPOS),
            json: async () => EMPTY_SWIFTPOS,
          } as Response
        }
        return { ok: true, status: 200, text: async () => '[]', json: async () => [] } as Response
      })

      render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(swiftPosCalls).toBe(1)

      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(swiftPosCalls).toBe(2)
    } finally {
      vi.useRealTimers()
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: originalVisibility,
      })
    }
  })

  it('shows a live row with no clerk number as a missing-clerk entry', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      unmatchedClerks: [
        {
          clerk: '',
          clerkName: 'MYSTERY PERSON',
          sources: ['live'],
          reason: 'MISSING_CLERK',
          candidateCount: 0,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/UNMATCHED CLERKS — 1/)).toBeDefined()
    expect(screen.getByText(/MISSING CLERK NUMBER — MYSTERY PERSON/)).toBeDefined()
  })

  it('shows the vendor scope message from a 200 failure envelope and keeps local clocks (#427)', async () => {
    mockFetch(
      routes(
        [row],
        [],
        reply(200, {
          state: 'AUTH_FAILED',
          error: 'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)',
          authFailed: true,
          vendorCode: 'SCOPE_DENIED',
        }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('AUTH FAILED')).toBeDefined()
    expect(
      screen.getByText('TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)'),
    ).toBeDefined()
    expect(screen.getByText(/LOCAL HOSPO CLOCKS ARE UNAFFECTED/)).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    })
  })

  it('renders the server build-aware timeclock message instead of replacing it with the base scope copy (#435)', async () => {
    mockFetch(
      routes(
        [row],
        [],
        reply(200, {
          state: 'AUTH_FAILED',
          error:
            'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
          authFailed: true,
          vendorCode: 'SCOPE_DENIED',
        }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('AUTH FAILED')).toBeDefined()
    expect(
      screen.getByText(
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
      ),
    ).toBeDefined()
  })

  it('prefers the vendor code copy on a legacy 502 JSON auth failure (#427)', async () => {
    mockFetch(
      routes(
        [],
        [],
        reply(502, {
          error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
          authFailed: true,
          vendorCode: 'AUTH_INVALID',
        }),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('AUTH FAILED')).toBeDefined()
    expect(
      screen.getByText('TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)'),
    ).toBeDefined()
  })

  it('renders finished Touch clocks awaiting commit read-only with times, worked duration and source badges (#445)', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      finished: [
        {
          id: '51',
          clockingGuid: 'guid-fin',
          source: 'snapshot',
          clerk: '17',
          clerkName: 'JANE DOE',
          staffId: 's9',
          staffName: 'JANE DOE',
          clockOn: '2026-12-15T09:00:00.000Z',
          clockOff: '2026-12-15T17:30:00.000Z',
          clockOnLocal: '22:00',
          clockOffLocal: '06:30',
          breaksMinutes: 30,
          workedMinutes: 480,
          location: '1',
          locationName: 'MAIN BAR',
          role: 'BARISTA',
          roleId: '2',
          noGuid: false,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('FINISHED — AWAITING COMMIT — 1')).toBeDefined()
    expect(screen.getByText('JANE DOE')).toBeDefined()
    expect(screen.getByText(/CLOCK ON 22:00 · CLOCK OFF 06:30 · WORKED 8H 0M/)).toBeDefined()
    expect(screen.getByText(/MAIN BAR · BARISTA/)).toBeDefined()
    expect(screen.getByText('SNAPSHOT')).toBeDefined()
    expect(screen.getByText('AWAITING COMMIT')).toBeDefined()
    expect(screen.queryByText('NO GUID — MAY DUPLICATE')).toBeNull()
    // Read-only: the finished list carries no action buttons.
    const section = screen.getByText('FINISHED — AWAITING COMMIT — 1').closest('div') as HTMLElement
    expect(within(section).queryAllByRole('button')).toHaveLength(0)
  })

  it('flags a finished row without a ClockingGUID as NO GUID — MAY DUPLICATE (#445)', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      finished: [
        {
          id: '52',
          clockingGuid: null,
          source: 'live',
          clerk: '18',
          clerkName: null,
          staffId: 's2',
          staffName: 'JOHN SMITH',
          clockOn: '2026-12-15T20:00:00.000Z',
          clockOff: '2026-12-16T00:00:00.000Z',
          clockOnLocal: '09:00',
          clockOffLocal: '13:00',
          breaksMinutes: 0,
          workedMinutes: 240,
          location: null,
          locationName: null,
          role: null,
          roleId: null,
          noGuid: true,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('NO GUID — MAY DUPLICATE')).toBeDefined()
    expect(screen.getByText('LIVE')).toBeDefined()
    expect(screen.getByText('AWAITING COMMIT')).toBeDefined()
  })

  it('shows the unsupported-build notice when finishedSupported is false and no finished rows (#445)', async () => {
    mockFetch(routes([], [], { ...EMPTY_SWIFTPOS, finishedSupported: false }))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText('CLOCKED-OUT TOUCH SHIFTS NOT REPORTED BY THIS SWIFTDOSNET BUILD'),
    ).toBeDefined()
    expect(screen.queryByText(/FINISHED — AWAITING COMMIT/)).toBeNull()
  })

  it('shows a truncation warning for the finished list (#445)', async () => {
    mockFetch(routes([], [], { ...EMPTY_SWIFTPOS, finishedTruncated: true }))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/FINISHED CLOCK LIST TRUNCATED/)).toBeDefined()
  })

  it('tolerates a legacy payload missing finished fields (#445)', async () => {
    const legacy: Record<string, unknown> = { ...EMPTY_SWIFTPOS }
    delete legacy.finished
    delete legacy.finishedTruncated
    delete legacy.finishedSupported
    mockFetch(routes([], [], legacy))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/ON SHIFT NOW \(SWIFTPOS\) — 0/)).toBeDefined()
    expect(
      screen.getByText('CLOCKED-OUT TOUCH SHIFTS NOT REPORTED BY THIS SWIFTDOSNET BUILD'),
    ).toBeDefined()
  })

  it('renders the FINISHED source label for an unmatched clerk (#445)', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      unmatchedClerks: [
        {
          clerk: '55',
          clerkName: 'NEW PERSON',
          sources: ['live', 'finished'],
          reason: 'UNMATCHED',
          candidateCount: 0,
        },
      ],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText(/UNMATCHED CLERKS — 1/)).toBeDefined()
    expect(screen.getByText(/LIVE \+ FINISHED/)).toBeDefined()
  })

  it('shows a proxy-rejected message for a non-JSON 502 HTML page and never renders raw HTML (#427)', async () => {
    mockFetch(
      routes(
        [row],
        [],
        rawReply(502, '<html><body><h1>Bad gateway</h1><p>cloudflare</p></body></html>'),
      ),
    )

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('UNAVAILABLE')).toBeDefined()
    expect(
      screen.getByText(
        'SWIFTDOSNET REJECTED THE REQUEST (502 — PROXY ERROR PAGE) — CHECK THE TOKEN AND ITS SCOPE',
      ),
    ).toBeDefined()
    expect(screen.queryByText(/Bad gateway/)).toBeNull()
    expect(screen.queryByText(/cloudflare/i)).toBeNull()
    await waitFor(() => {
      expect(screen.getByText(/LIAM HEAVEN/)).toBeDefined()
    })
  })

  it('shows shared-family location skips separately from unmatched clerks with no actions (#483)', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      locationScope: {
        mode: 'SHARED',
        configured: ['1'],
        ownLocations: [{ id: '1', name: 'MAIN BAR' }],
        conflicts: [],
        warnings: [],
      },
      outOfLocation: {
        count: 2,
        groups: [
          {
            location: '2',
            locationName: 'UPSTAIRS',
            verdict: 'OTHER',
            venueId: 'venue-b',
            venueName: 'EVENTS UPSTAIRS',
            venueNames: [],
            count: 2,
            samples: [
              { clerk: '17', clerkName: 'JANE DOE', clockOn: '08:00', source: 'live' },
              { clerk: null, clerkName: null, clockOn: '08:30', source: 'committed' },
            ],
          },
        ],
      },
      unmappedLocation: {
        count: 1,
        groups: [
          {
            location: '9',
            locationName: null,
            verdict: 'UNMAPPED',
            venueId: null,
            venueName: null,
            venueNames: [],
            count: 1,
            samples: [{ clerk: '55', clerkName: null, clockOn: '09:00', source: 'live' }],
          },
        ],
      },
      unmatchedClerks: [],
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('SKIPPED — OTHER LOCATIONS (2)')).toBeDefined()
    expect(screen.getByText(/UPSTAIRS \(2\) — EVENTS UPSTAIRS/)).toBeDefined()
    expect(screen.getByText(/2 CLOCKS SKIPPED/)).toBeDefined()
    expect(screen.getByText(/JANE DOE @ 08:00/)).toBeDefined()
    expect(screen.getByText('UNMAPPED LOCATION (1)')).toBeDefined()
    expect(screen.getByText(/LOCATION 9 — 1 CLOCK SKIPPED/)).toBeDefined()
    // Never inside UNMATCHED CLERKS (which is absent here).
    expect(screen.queryByText(/UNMATCHED CLERKS/)).toBeNull()
  })

  it('shows shared-family config warnings with a settings link and the conflict location (#483)', async () => {
    const swiftpos: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      locationScope: {
        mode: 'SHARED',
        configured: [],
        ownLocations: [],
        conflicts: [
          {
            locationKey: '1',
            venueIds: ['v1', 'v2'],
            venueNames: ['VENUE V1', 'VENUE V2'],
          },
        ],
        warnings: [
          'NO SWIFT POS LOCATIONS CONFIGURED FOR THIS VENUE — SET IN SETTINGS → SWIFT POS → SALES',
          'LOCATION 1 CLAIMED BY VENUE V1 AND VENUE V2 — CLOCKS NOT IMPORTED',
        ],
      },
    }
    mockFetch(routes([], [], swiftpos))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(
      await screen.findByText(
        'NO SWIFT POS LOCATIONS CONFIGURED FOR THIS VENUE — SET IN SETTINGS → SWIFT POS → SALES',
      ),
    ).toBeDefined()
    expect(
      screen.getByText('LOCATION 1 CLAIMED BY VENUE V1 AND VENUE V2 — CLOCKS NOT IMPORTED'),
    ).toBeDefined()
    const link = screen.getByRole('link', { name: 'SETTINGS → SWIFT POS → SALES' })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
  })

  it('renders old payloads without location fields, shows importedElsewhere and the stamped clock location (#483)', async () => {
    const legacy: Record<string, unknown> = { ...EMPTY_SWIFTPOS }
    delete legacy.locationScope
    delete legacy.outOfLocation
    delete legacy.unmappedLocation
    mockFetch(routes([], [], legacy))

    const first = render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    expect(await screen.findByText(/ON SHIFT NOW \(SWIFTPOS\) — 0/)).toBeDefined()
    expect(screen.queryByText(/SKIPPED — OTHER LOCATIONS/)).toBeNull()
    expect(screen.queryByText(/UNMAPPED LOCATION/)).toBeNull()
    first.unmount()

    const withElsewhere: SwiftPosTimeClockResponse = {
      ...EMPTY_SWIFTPOS,
      import: {
        committed: 1,
        created: 0,
        updated: 0,
        unchanged: 0,
        raceSkipped: 0,
        skipped: [],
        pending: [],
        truncated: false,
        importedElsewhere: {
          count: 1,
          rows: [
            {
              swiftPosClockId: 'guid-else',
              venueId: 'venue-b',
              venueName: 'EVENTS UPSTAIRS',
              clerk: '18',
              clerkName: 'JOHN SMITH',
              staffName: 'JOHN SMITH',
            },
          ],
        },
      },
    }
    mockFetch(routes([], [], withElsewhere))
    const second = render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    expect(await screen.findByText(/1 ALREADY IMPORTED AT ANOTHER VENUE/)).toBeDefined()
    expect(screen.getByText(/ALREADY IMPORTED ELSEWHERE — JOHN SMITH → EVENTS UPSTAIRS/)).toBeDefined()
    second.unmount()

    mockFetch(
      routes(
        [
          {
            ...row,
            source: 'SWIFTPOS',
            swiftPosLocationId: '1',
            swiftPosLocationName: 'MAIN BAR',
          },
        ],
        [],
        EMPTY_SWIFTPOS,
      ),
    )
    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    expect(await screen.findByText('MAIN BAR')).toBeDefined()
  })

  it('shows roster warning badges, roster detail lines and filters exceptions (#542)', async () => {
    const person = (firstName: string) => ({
      ...row,
      id: `tc-${firstName}`,
      staff: { ...row.staff, firstName, lastName: 'PERSON' },
    })
    const notRostered = {
      ...person('NOTROSTER'),
      rosterWarning: { status: 'NOT_ROSTERED', scheduled: [] },
    }
    const otherVenue = {
      ...person('OTHERVENUE'),
      rosterWarning: {
        status: 'SCHEDULED_AT_OTHER_VENUE',
        scheduled: [
          {
            venueId: 'v2',
            venueName: 'Events',
            date: '2026-08-10',
            startTime: '09:00',
            endTime: '17:00',
            positionName: 'BARISTA',
          },
        ],
      },
    }
    const outsideHours = {
      ...person('OUTSIDE'),
      rosterWarning: {
        status: 'OUTSIDE_ROSTERED_HOURS',
        scheduled: [
          {
            venueId: 'v1',
            venueName: 'Eatery',
            date: '2026-08-10',
            startTime: '09:00',
            endTime: '17:00',
            positionName: null,
          },
        ],
      },
    }
    const rostered = {
      ...person('ROSTERED'),
      rosterWarning: {
        status: 'OK',
        scheduled: [
          {
            venueId: 'v1',
            venueName: 'Eatery',
            date: '2026-08-10',
            startTime: '09:00',
            endTime: '17:00',
            positionName: 'BARISTA',
          },
        ],
      },
    }
    const legacy = person('LEGACY')
    mockFetch(routes([notRostered, otherVenue, outsideHours, rostered, legacy]))

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    await screen.findByText('NOTROSTER PERSON')
    expect(screen.getByText('NOT ROSTERED')).toBeDefined()
    expect(screen.getByText('ROSTERED: NONE')).toBeDefined()
    expect(screen.getByText('SCHEDULED AT EVENTS')).toBeDefined()
    expect(screen.getByText('ROSTERED: EVENTS 09:00–17:00 BARISTA')).toBeDefined()
    expect(screen.getByText('OUTSIDE ROSTERED HOURS')).toBeDefined()
    expect(screen.getByText('ROSTERED: EATERY 09:00–17:00')).toBeDefined()
    expect(screen.getByText('ROSTERED: EATERY 09:00–17:00 BARISTA')).toBeDefined()
    // A legacy row without a rosterWarning renders with no warning line.
    expect(screen.getByText(/TOTAL ROWS: 5/)).toBeDefined()

    fireEvent.click(screen.getByText('EXCEPTIONS'))
    await waitFor(() => {
      expect(screen.getByText(/TOTAL ROWS: 3/)).toBeDefined()
      expect(screen.queryByText('ROSTERED PERSON')).toBeNull()
      expect(screen.queryByText('LEGACY PERSON')).toBeNull()
      expect(screen.getByText('NOTROSTER PERSON')).toBeDefined()
    })
    fireEvent.click(screen.getByText('EXCEPTIONS'))
    await waitFor(() => {
      expect(screen.getByText(/TOTAL ROWS: 5/)).toBeDefined()
      expect(screen.getByText('ROSTERED PERSON')).toBeDefined()
    })
  })

  it('hides the transfer action without canTransfer and on active clocks (#542)', async () => {
    mockFetch(routes([row]))
    const first = render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('LIAM HEAVEN')
    expect(screen.queryByText('TRANSFER')).toBeNull()
    first.unmount()
    vi.restoreAllMocks()

    mockFetch(routes([{ ...row, isActive: true, clockOut: null }]))
    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    expect(screen.queryByText('TRANSFER')).toBeNull()
  })

  it('hides the transfer action on the deleted view (#564)', async () => {
    const fetchSpy = mockFetch(routes([row]))
    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    expect(screen.getByText('TRANSFER')).toBeDefined()

    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => {
      expect(
        fetchSpy.mock.calls.some(([url]) => String(url).includes('deleted=1')),
      ).toBe(true)
    })
    await screen.findByText('LIAM HEAVEN')
    expect(screen.queryByText('TRANSFER')).toBeNull()
  })

  it('role column shows the clock\'s own role and falls back to the staff role (#580)', async () => {
    mockFetch(
      routes([
        {
          ...row,
          positionId: 'p9',
          position: { id: 'p9', name: 'BARTENDER' },
        },
      ]),
    )
    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('GROUP'))
    await waitFor(() => {
      expect(screen.getByText('BARTENDER')).toBeDefined()
      expect(screen.queryByText('BARISTA')).toBeNull()
    })
  })

  it('opens the edit modal with role + SwiftPOS location pickers and sends changed values (#580)', async () => {
    const swiftRow = {
      ...row,
      venueId: 'v1',
      positionId: 'p1',
      position: { id: 'p1', name: 'BARISTA' },
      source: 'SWIFTPOS',
      swiftPosClockId: 'guid-1',
      swiftPosLocationId: '1',
      swiftPosLocationName: 'MAIN BAR',
    }
    const fetchSpy = mockFetch({
      ...routes([swiftRow]),
      '/api/admin/timeclock/options': {
        positions: [
          { id: 'p1', name: 'BARISTA', rate: 26, held: true },
          { id: 'p2', name: 'BARTENDER', rate: 25, held: false },
        ],
        baseRate: 25,
        current: { positionId: 'p1', positionName: 'BARISTA', rate: 26, held: true },
        swiftPosLocations: [
          { id: '1', name: 'MAIN BAR' },
          { id: '2', name: 'UPSTAIRS' },
        ],
      },
      '/api/admin/timeclock/tc1': swiftRow,
    })

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('EDIT'))

    expect(await screen.findByText('EDIT CLOCK')).toBeDefined()
    await waitFor(() => {
      const optionCall = fetchSpy.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.includes('/api/admin/timeclock/options?'))
      expect(optionCall).toBeDefined()
      const parsed = new URL(`http://localhost${optionCall}`)
      expect(parsed.searchParams.get('venueId')).toBe('v1')
      expect(parsed.searchParams.get('staffId')).toBe('s1')
      expect(parsed.searchParams.get('positionId')).toBe('p1')
    })

    const roleSelect = await screen.findByRole('combobox', { name: 'Role' })
    expect((roleSelect as HTMLSelectElement).value).toBe('p1')
    const locationSelect = screen.getByRole('combobox', { name: 'SwiftPOS Location' })
    expect((locationSelect as HTMLSelectElement).value).toBe('1')
    expect(screen.getByText(/SWIFT POS LOCATION SNAPSHOT — NOT WRITTEN TO SWIFT POS/)).toBeDefined()

    fireEvent.change(roleSelect, { target: { value: 'p2' } })
    expect(
      await screen.findByText(/PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD BARTENDER/),
    ).toBeDefined()
    fireEvent.change(locationSelect, { target: { value: '2' } })
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      expect(screen.queryByText('EDIT CLOCK')).toBeNull()
      const putCall = fetchSpy.mock.calls.find(([url, init]) => {
        const u = String(url)
        return u.includes('/api/admin/timeclock/tc1') && (init as RequestInit)?.method === 'PUT'
      })
      expect(putCall).toBeDefined()
      expect(JSON.parse(String((putCall?.[1] as RequestInit).body))).toMatchObject({
        positionId: 'p2',
        swiftPosLocationId: '2',
      })
    })
  })

  it('edit modal submits no role/location when unchanged and hides location on non-SwiftPOS clocks (#580)', async () => {
    const fetchSpy = mockFetch({
      ...routes([row]),
      '/api/admin/timeclock/options': {
        positions: [{ id: 'p1', name: 'BARISTA', rate: 26, held: true }],
        baseRate: 25,
        current: { positionId: 'p1', positionName: 'BARISTA', rate: 26, held: true },
        swiftPosLocations: [{ id: '1', name: 'MAIN BAR' }],
      },
      '/api/admin/timeclock/tc1': row,
    })

    render(<ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('EDIT'))
    await screen.findByText('EDIT CLOCK')
    await screen.findByRole('combobox', { name: 'Role' })
    expect(screen.queryByRole('combobox', { name: 'SwiftPOS Location' })).toBeNull()
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const putCall = fetchSpy.mock.calls.find(([url, init]) => {
        const u = String(url)
        return u.includes('/api/admin/timeclock/tc1') && (init as RequestInit)?.method === 'PUT'
      })
      expect(putCall).toBeDefined()
      const body = JSON.parse(String((putCall?.[1] as RequestInit).body))
      expect(body).not.toHaveProperty('positionId')
      expect(body).not.toHaveProperty('swiftPosLocationId')
    })
  })

  it('opens the transfer modal with linked destinations, role/rate preview, approval-reset warning and submits (#542)', async () => {
    const approved = { ...row, approvalStatus: 'APPROVED' as const }
    const fetchSpy = mockFetch({
      ...routes([approved]),
      '/api/admin/timeclock/transfer-targets': {
        current: { positionId: 'p1', positionName: 'BARISTA', rate: 26, held: true },
        targets: [
          {
            id: 'v2',
            name: 'EVENTS',
            positionId: 'p2',
            positionName: 'BARTENDER',
            rate: 30,
            held: false,
            positions: [
              { id: 'p2', name: 'BARTENDER', rate: 30, held: false },
              { id: 'p3', name: 'BARISTA', rate: 26, held: true },
            ],
            baseRate: 25,
          },
        ],
      },
      '/api/admin/timeclock/tc1/transfer': { ...approved, venueId: 'v2' },
    })

    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('TRANSFER'))

    expect(await screen.findByText('TRANSFER CLOCK')).toBeDefined()
    expect(
      screen.getByText(/TRANSFERRING RESETS IT TO PENDING FOR THE DESTINATION MANAGER TO RE-APPROVE/),
    ).toBeDefined()
    const targetCall = fetchSpy.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes('/api/admin/timeclock/transfer-targets?'))
    expect(targetCall).toBeDefined()
    const parsedTarget = new URL(`http://localhost${targetCall}`)
    expect(parsedTarget.searchParams.get('venueId')).toBe('v1')
    expect(parsedTarget.searchParams.get('clockId')).toBe('tc1')

    const venueSelect = await screen.findByRole('combobox', { name: 'Destination Venue' })
    fireEvent.change(venueSelect, { target: { value: 'v2' } })
    const roleSelect = await screen.findByRole('combobox', { name: 'Role' })
    expect((roleSelect as HTMLSelectElement).value).toBe('p2')
    expect(await screen.findAllByText('BARTENDER')).not.toHaveLength(0)
    expect(screen.getByText('$30.00')).toBeDefined()
    expect(screen.getByText('$26.00')).toBeDefined()
    expect(screen.getByText(/DEFAULTS TO THE DESTINATION ROSTER ROLE/)).toBeDefined()
    expect(
      screen.getByText(/PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD BARTENDER/),
    ).toBeDefined()

    fireEvent.change(screen.getByPlaceholderText('e.g. CLOCKED AT WRONG VENUE'), {
      target: { value: 'WRONG VENUE' },
    })
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))

    await waitFor(() => {
      expect(screen.queryByText('TRANSFER CLOCK')).toBeNull()
      const postCall = fetchSpy.mock.calls.find(([url, init]) => {
        const u = String(url)
        return u.includes('/api/admin/timeclock/tc1/transfer') && (init as RequestInit)?.method === 'POST'
      })
      expect(postCall).toBeDefined()
      // The default roster role was untouched → omit positionId (server resolves it).
      expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({
        toVenueId: 'v2',
        reason: 'WRONG VENUE',
      })
      const localCalls = fetchSpy.mock.calls.filter(([url]) =>
        String(url).includes('/api/admin/timeclock?'),
      )
      expect(localCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('transfer role select resets on venue change and sends the chosen role or no role (#580)', async () => {
    const targets = {
      current: { positionId: 'p1', positionName: 'BARISTA', rate: 26, held: true },
      targets: [
        {
          id: 'v2',
          name: 'EVENTS',
          positionId: 'p2',
          positionName: 'BARTENDER',
          rate: 25,
          held: false,
          positions: [
            { id: 'p2', name: 'BARTENDER', rate: 25, held: false },
            { id: 'p3', name: 'HOST', rate: 26, held: true },
          ],
          baseRate: 25,
        },
        {
          id: 'v3',
          name: 'KITCHEN',
          positionId: 'p3',
          positionName: 'HOST',
          rate: 26,
          held: true,
          positions: [{ id: 'p3', name: 'HOST', rate: 26, held: true }],
          baseRate: 25,
        },
      ],
    }
    const fetchSpy = mockFetch({
      ...routes([row]),
      '/api/admin/timeclock/transfer-targets': targets,
      '/api/admin/timeclock/tc1/transfer': { ...row, venueId: 'v2' },
    })

    const first = render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('TRANSFER'))
    await screen.findByText('TRANSFER CLOCK')
    const venueSelect = await screen.findByRole('combobox', { name: 'Destination Venue' })
    fireEvent.change(venueSelect, { target: { value: 'v2' } })
    const roleSelect = await screen.findByRole('combobox', { name: 'Role' })
    expect((roleSelect as HTMLSelectElement).value).toBe('p2')
    fireEvent.change(venueSelect, { target: { value: 'v3' } })
    expect((roleSelect as HTMLSelectElement).value).toBe('p3')
    fireEvent.change(venueSelect, { target: { value: 'v2' } })
    expect((roleSelect as HTMLSelectElement).value).toBe('p2')

    fireEvent.change(roleSelect, { target: { value: 'p3' } })
    await waitFor(() => {
      expect(
        screen.queryByText(/PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD/),
      ).toBeNull()
    })
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))
    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(([url, init]) => {
        const u = String(url)
        return u.includes('/api/admin/timeclock/tc1/transfer') && (init as RequestInit)?.method === 'POST'
      })
      expect(postCall).toBeDefined()
      expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({
        toVenueId: 'v2',
        positionId: 'p3',
        reason: null,
      })
    })
    first.unmount()

    // Choosing NO ROLE posts an explicit null.
    vi.restoreAllMocks()
    const secondSpy = mockFetch({
      ...routes([row]),
      '/api/admin/timeclock/transfer-targets': targets,
      '/api/admin/timeclock/tc1/transfer': { ...row, venueId: 'v2' },
    })
    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('TRANSFER'))
    await screen.findByText('TRANSFER CLOCK')
    fireEvent.change(await screen.findByRole('combobox', { name: 'Destination Venue' }), {
      target: { value: 'v2' },
    })
    const roleSelect2 = await screen.findByRole('combobox', { name: 'Role' })
    fireEvent.change(roleSelect2, { target: { value: '' } })
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))
    await waitFor(() => {
      const postCall = secondSpy.mock.calls.find(([url, init]) => {
        const u = String(url)
        return u.includes('/api/admin/timeclock/tc1/transfer') && (init as RequestInit)?.method === 'POST'
      })
      expect(postCall).toBeDefined()
      expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toEqual({
        toVenueId: 'v2',
        positionId: null,
        reason: null,
      })
    })
  })

  it('transfer modal shows hidden rates as — and still warns about the base rate (#580)', async () => {
    mockFetch({
      ...routes([row]),
      '/api/admin/timeclock/transfer-targets': {
        current: { positionId: 'p1', positionName: 'BARISTA', rate: 26, held: true },
        targets: [
          {
            id: 'v2',
            name: 'EVENTS',
            positionId: 'p2',
            positionName: 'BARTENDER',
            rate: null,
            held: false,
            positions: [{ id: 'p2', name: 'BARTENDER', rate: null, held: false }],
            baseRate: null,
          },
        ],
      },
      '/api/admin/timeclock/tc1/transfer': { ...row, venueId: 'v2' },
    })
    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('TRANSFER'))
    await screen.findByText('TRANSFER CLOCK')
    fireEvent.change(await screen.findByRole('combobox', { name: 'Destination Venue' }), {
      target: { value: 'v2' },
    })
    await screen.findByRole('combobox', { name: 'Role' })
    expect(document.body.textContent).toMatch(/RATE:\s*\$26\.00\s*→\s*—/)
    expect(
      screen.getByText(/PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD BARTENDER/),
    ).toBeDefined()
  })

  it('shows the server transfer error and keeps the modal open (#542)', async () => {
    mockFetch({
      ...routes([row]),
      '/api/admin/timeclock/transfer-targets': {
        current: { positionId: 'p1', positionName: 'BARISTA', rate: 25 },
        targets: [{ id: 'v2', name: 'EVENTS', positionId: null, positionName: null, rate: 25 }],
      },
      '/api/admin/timeclock/tc1/transfer': reply(409, {
        error: 'CLOCK ALREADY EXISTS AT EVENTS',
        code: 'DUPLICATE_CLOCK',
      }),
    })

    render(
      <ClocksClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" canTransfer />,
    )
    await screen.findByText('LIAM HEAVEN')
    fireEvent.click(screen.getByText('TRANSFER'))
    await screen.findByText('TRANSFER CLOCK')
    const select = await screen.findByRole('combobox', { name: 'Destination Venue' })
    fireEvent.change(select, { target: { value: 'v2' } })
    fireEvent.click(screen.getByText('CONFIRM TRANSFER'))

    expect(await screen.findByText('CLOCK ALREADY EXISTS AT EVENTS')).toBeDefined()
    expect(screen.getByText('TRANSFER CLOCK')).toBeDefined()
  })
})
