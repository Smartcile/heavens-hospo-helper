import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosStaffSync } from '@/components/admin/SwiftPosStaffSync'
import { pushToast } from '@/components/ui/Toast'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const RUN = {
  id: 'r1',
  source: 'MANUAL',
  status: 'OK',
  actorId: 'u1',
  clerkCount: 3,
  newCount: 1,
  renamedCount: 0,
  missingCount: 1,
  error: null,
  changes: {
    added: [{ clerkId: '3', name: 'ALICE BROWN' }],
    renamed: [],
    missing: [{ clerkId: '9', name: 'GONE PERSON' }],
  },
  startedAt: '2026-12-15T18:00:00.000Z',
  finishedAt: '2026-12-15T18:00:01.000Z',
}

const PAYLOAD = {
  venueName: 'DEMO',
  baseUrl: 'http://swift:5080',
  rows: [
    {
      clerkId: '1',
      name: 'Jane Doe',
      status: 'LINKED',
      staffId: 's1',
      staffName: 'JANE DOE',
      suggestedStaffId: null,
      suggestedStaffName: null,
      suggestConfidence: null,
      suggestReason: null,
      suggestNote: null,
    },
    {
      clerkId: '2',
      name: 'John Smith',
      status: 'SUGGESTED',
      staffId: null,
      staffName: null,
      suggestedStaffId: 's2',
      suggestedStaffName: 'JOHN SMITH',
      suggestConfidence: 'HIGH',
      suggestReason: 'EMAIL MATCH',
      suggestNote: null,
    },
    {
      clerkId: '3',
      name: 'Alice Brown',
      status: 'NEW',
      staffId: null,
      staffName: null,
      suggestedStaffId: null,
      suggestedStaffName: null,
      suggestConfidence: null,
      suggestReason: null,
      suggestNote: null,
    },
  ],
  staff: [
    { id: 's1', firstName: 'JANE', lastName: 'DOE', swiftPosId: '1', isActive: true, hasPin: true },
    { id: 's2', firstName: 'JOHN', lastName: 'SMITH', swiftPosId: null, isActive: true, hasPin: false },
    { id: 's3', firstName: 'ALICE', lastName: 'BROWN', swiftPosId: null, isActive: true, hasPin: true },
  ],
  lastRun: RUN,
  runs: [RUN],
  recentEvents: [
    {
      id: 'e1',
      action: 'LINK',
      staffId: 's1',
      staffName: 'BEA HORAN',
      clerkId: '15',
      clerkName: 'BEA HORAN',
      actorId: 'u1',
      actorName: 'ADMIN ONE',
      pinSet: true,
      note: null,
      createdAt: '2026-12-15T18:05:00.000Z',
    },
  ],
}

let posts: Record<string, unknown>[] = []

function mockFetch(overrides: { payload?: unknown; postResponse?: unknown } = {}) {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    const json = (d: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(d) })
    if (u.startsWith('/api/admin/swiftpos/staff') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      posts.push(body)
      if (body.action === 'REFRESH') return json({ ok: true, run: RUN })
      if (body.action === 'BULK_LINK') {
        return json(
          overrides.postResponse ?? {
            ok: true,
            linked: 1,
            skipped: 1,
            results: [
              { clerkId: '2', status: 'LINKED', pinSet: true },
              { clerkId: '3', status: 'SKIPPED', reason: 'NO SUGGESTION' },
            ],
          },
        )
      }
      return json({ ok: true, staff: PAYLOAD.staff[0], pinSet: true }, 201)
    }
    if (u.startsWith('/api/admin/swiftpos/staff')) return json(overrides.payload ?? PAYLOAD)
    return json(null)
  }) as unknown as typeof fetch
}

describe('SwiftPosStaffSync', () => {
  beforeEach(() => {
    posts = []
    vi.clearAllMocks()
    globalThis.fetch = mockFetch()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows clerks, links a suggested staff member and creates a new profile', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)

    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())
    expect(screen.getAllByText('LINKED').length).toBeGreaterThan(0)
    expect(screen.getByText('SUGGESTED')).toBeTruthy()
    expect(screen.getByText('NEW')).toBeTruthy()
    expect(screen.getAllByText('JANE DOE').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByLabelText('LINK CLERK 2'))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ action: 'LINK', clerkId: '2', staffId: 's2', pin: '2', venueId: 'v1' })

    await waitFor(() => expect(screen.getByLabelText('CREATE STAFF FOR CLERK 3')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('CREATE STAFF FOR CLERK 3'))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toMatchObject({ action: 'CREATE', clerkId: '3', pin: '3', venueId: 'v1' })

    fireEvent.click(screen.getByLabelText('UNLINK CLERK 1'))
    await waitFor(() => expect(posts).toHaveLength(3))
    expect(posts[2]).toMatchObject({ action: 'UNLINK', clerkId: '1', staffId: 's1', venueId: 'v1' })
  })

  it('shows the last sync counts, expands the change lists and shows the suggestion chip', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)

    await waitFor(() =>
      expect(screen.getByText('NEW 1 · RENAMED 0 · NO LONGER LISTED 1')).toBeTruthy(),
    )
    expect(screen.getByText('HIGH · EMAIL MATCH')).toBeTruthy()

    fireEvent.click(screen.getByText('SHOW DETAILS'))
    expect(screen.getByText('3 · ALICE BROWN')).toBeTruthy()
    expect(screen.getByText('9 · GONE PERSON')).toBeTruthy()
  })

  it('shows a failed run error while keeping the staff list visible', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        lastRun: { ...RUN, status: 'FAILED', error: 'COULD NOT REACH SWIFTDOSNET', changes: null },
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)

    await waitFor(() => expect(screen.getByText('COULD NOT REACH SWIFTDOSNET')).toBeTruthy())
    expect(screen.getByText('SUGGESTED')).toBeTruthy()
  })

  it('shows BASELINE SAVED for the first successful run', async () => {
    globalThis.fetch = mockFetch({
      payload: { ...PAYLOAD, lastRun: { ...RUN, newCount: 0, missingCount: 0, changes: null } },
    })
    render(<SwiftPosStaffSync venueId="v1" />)

    await waitFor(() => expect(screen.getByText(/BASELINE SAVED/)).toBeTruthy())
  })

  it('refreshes clerks through a persisted REFRESH action', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /REFRESH NOW/ }))
    await waitFor(() => expect(posts.some((p) => p.action === 'REFRESH')).toBe(true))
    expect(posts.find((p) => p.action === 'REFRESH')).toMatchObject({ venueId: 'v1' })
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('CLERKS REFRESHED', 'success'))
  })

  it('confirms bulk suggested links with a PIN forecast and reports per-row skips', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'LINK ALL SUGGESTED (1)' }))
    expect(screen.getByText('LINK SUGGESTED PAIRS')).toBeTruthy()
    expect(screen.getAllByText('HIGH · EMAIL MATCH').length).toBeGreaterThan(0)
    expect(screen.getByText('PIN SET FROM CLERK ID')).toBeTruthy()
    expect(screen.getByText('CLERK 2 · John Smith')).toBeTruthy()

    fireEvent.click(screen.getByText('APPLY'))
    await waitFor(() => expect(posts.some((p) => p.action === 'BULK_LINK')).toBe(true))
    expect(posts.find((p) => p.action === 'BULK_LINK')).toMatchObject({
      venueId: 'v1',
      clerkIds: ['2'],
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('CLERK 3 SKIPPED — NO SUGGESTION', 'info'),
    )
  })

  it('shows an explicit unknown PIN forecast when the staff row is missing', async () => {
    globalThis.fetch = mockFetch({
      payload: { ...PAYLOAD, staff: PAYLOAD.staff.filter((staff) => staff.id !== 's2') },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'LINK ALL SUGGESTED (1)' }))
    expect(screen.getByText('PIN OUTCOME UNKNOWN — STAFF MISSING')).toBeTruthy()
  })

  it('lists recent link changes with the actor', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)

    await waitFor(() => expect(screen.getByText('RECENT CHANGES')).toBeTruthy())
    expect(screen.getByText('BEA HORAN')).toBeTruthy()
    expect(screen.getByText(/ADMIN ONE/)).toBeTruthy()
  })

  it('shows the server error when SwiftDOSnet is not configured', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: () =>
          Promise.resolve({ error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
      }),
    ) as unknown as typeof fetch

    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/SWIFTPOS NOT CONNECTED/)).toBeTruthy())
  })

  it('shows clerk security groups and filters the table by group (#444)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        rows: [
          { ...PAYLOAD.rows[0], groupId: '1', groupName: 'EATERY' },
          { ...PAYLOAD.rows[1], groupId: '2', groupName: 'EVENTS' },
          { ...PAYLOAD.rows[2], groupId: null, groupName: null },
        ],
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    expect(screen.getByText('EATERY')).toBeTruthy()
    expect(screen.getByText('UNGROUPED')).toBeTruthy()
    expect(screen.getByText(/UNLINKED BY GROUP: EVENTS 1 · UNGROUPED 1/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('CLERK GROUP FILTER'), { target: { value: '2' } })
    expect(screen.queryByText('Jane Doe')).toBeNull()
    expect(screen.getByText('John Smith')).toBeTruthy()
  })

  it('hides an ignored clerk from the main table and lists it in the IGNORED section (#444)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        ignored: [
          {
            id: 'ig1',
            clerkId: '3',
            clerkName: 'Alice Brown',
            reason: 'POS VENDOR LOGIN',
            createdById: 'u1',
            createdByName: 'ADMIN ONE',
            createdAt: '2026-12-15T18:10:00.000Z',
          },
        ],
        rows: PAYLOAD.rows.map((row) =>
          row.clerkId === '3' ? { ...row, status: 'IGNORED' } : row,
        ),
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    // The ignored clerk is out of the main table but listed in the IGNORED section.
    expect(screen.getByText('IGNORED (1)')).toBeTruthy()
    expect(screen.getByText(/Alice Brown · CLERK 3 · POS VENDOR LOGIN/)).toBeTruthy()
    expect(screen.queryByLabelText('LINK CLERK 3')).toBeNull()
  })

  it('opens the IGNORE confirm with a reason and posts IGNORE_CLERK (#444)', async () => {
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS STAFF')).toBeTruthy())

    fireEvent.click(screen.getByLabelText('IGNORE CLERK 3'))
    expect(screen.getByText('IGNORE CLERK 3')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('IGNORE REASON'), {
      target: { value: 'POS VENDOR LOGIN' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'IGNORE' }))

    await waitFor(() => expect(posts.some((p) => p.action === 'IGNORE_CLERK')).toBe(true))
    expect(posts.find((p) => p.action === 'IGNORE_CLERK')).toMatchObject({
      venueId: 'v1',
      action: 'IGNORE_CLERK',
      clerkId: '3',
      clerkName: 'Alice Brown',
      reason: 'POS VENDOR LOGIN',
    })
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('CLERK IGNORED', 'success'))
  })

  it('renders the IGNORED section and unignores a clerk (#444)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        ignored: [
          {
            id: 'ig1',
            clerkId: '9',
            clerkName: 'API LOGIN',
            reason: 'Vendor login',
            createdById: 'u1',
            createdByName: 'ADMIN ONE',
            createdAt: '2026-12-15T18:10:00.000Z',
          },
        ],
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('IGNORED (1)')).toBeTruthy())

    fireEvent.click(screen.getByLabelText('UNIGNORE CLERK 9'))
    await waitFor(() => expect(posts.some((p) => p.action === 'UNIGNORE_CLERK')).toBe(true))
    expect(posts.find((p) => p.action === 'UNIGNORE_CLERK')).toMatchObject({
      venueId: 'v1',
      action: 'UNIGNORE_CLERK',
      clerkId: '9',
    })
  })

  it('suggests and saves the location to clerk group mapping (#444)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        rows: [
          { ...PAYLOAD.rows[0], groupId: '1', groupName: 'EATERY' },
          { ...PAYLOAD.rows[1], groupId: '2', groupName: 'EVENTS' },
          { ...PAYLOAD.rows[2], groupId: '1', groupName: 'EATERY' },
        ],
        locations: [
          { id: '10', name: 'Akarana Eatery' },
          { id: '11', name: 'Events Hall' },
        ],
        clerkGroupMap: {},
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText('LOCATION ↔ CLERK GROUP MAPPING')).toBeTruthy(),
    )

    expect(screen.getByText(/SUGGESTED: EATERY/)).toBeTruthy()
    expect(screen.getByText(/SUGGESTED: EVENTS/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'USE SUGGESTED (2)' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE MAPPING' }))

    await waitFor(() => expect(posts.some((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toBe(true))
    expect(posts.find((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toMatchObject({
      venueId: 'v1',
      action: 'SAVE_CLERK_GROUP_MAP',
      clerkGroupMap: { '10': ['1'], '11': ['2'] },
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('CLERK GROUP MAPPING SAVED', 'success'),
    )
  })

  it('toggles multiple groups per location and saves the map as arrays (#484)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        rows: [
          { ...PAYLOAD.rows[0], groupId: '1', groupName: 'EATERY' },
          { ...PAYLOAD.rows[1], groupId: '2', groupName: 'EVENTS' },
          { ...PAYLOAD.rows[2], groupId: '3', groupName: 'BAR' },
        ],
        locations: [{ id: '10', name: 'Akarana Eatery' }],
        clerkGroupMap: {},
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('LOCATION ↔ CLERK GROUP MAPPING')).toBeTruthy())

    const eatery = screen.getByLabelText('GROUP EATERY FOR LOCATION 10')
    const events = screen.getByLabelText('GROUP EVENTS FOR LOCATION 10')
    expect(eatery.getAttribute('aria-pressed')).toBe('false')
    expect(events.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(eatery)
    fireEvent.click(events)
    expect(eatery.getAttribute('aria-pressed')).toBe('true')
    expect(events.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/MAPPED: EATERY \+ EVENTS/)).toBeTruthy()

    // Deselect then reselect so the saved array carries both groups.
    fireEvent.click(eatery)
    expect(eatery.getAttribute('aria-pressed')).toBe('false')
    expect(events.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(eatery)

    fireEvent.click(screen.getByRole('button', { name: 'SAVE MAPPING' }))
    await waitFor(() => expect(posts.some((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toBe(true))
    expect(posts.find((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toMatchObject({
      venueId: 'v1',
      clerkGroupMap: { '10': ['1', '2'] },
    })
  })

  it('renders a legacy single-string map as one selected chip and resets a location to unmapped (#484)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        rows: [
          { ...PAYLOAD.rows[0], groupId: '1', groupName: 'EATERY' },
          { ...PAYLOAD.rows[1], groupId: '2', groupName: 'EVENTS' },
          PAYLOAD.rows[2],
        ],
        locations: [{ id: '10', name: 'Akarana Eatery' }],
        clerkGroupMap: { '10': '1' },
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('LOCATION ↔ CLERK GROUP MAPPING')).toBeTruthy())

    const eatery = screen.getByLabelText('GROUP EATERY FOR LOCATION 10')
    const events = screen.getByLabelText('GROUP EVENTS FOR LOCATION 10')
    expect(eatery.getAttribute('aria-pressed')).toBe('true')
    expect(events.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/LOCATION 10 · MAPPED: EATERY/)).toBeTruthy()

    fireEvent.click(events)
    expect(events.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByLabelText('UNMAPPED — SHOW ALL GROUPS FOR LOCATION 10'))
    expect(eatery.getAttribute('aria-pressed')).toBe('false')
    expect(events.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/LOCATION 10 · UNMAPPED/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE MAPPING' }))
    await waitFor(() => expect(posts.some((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toBe(true))
    expect(posts.find((p) => p.action === 'SAVE_CLERK_GROUP_MAP')).toMatchObject({
      clerkGroupMap: {},
    })
  })

  it('shows the missing-clerk-group notice and disables the mapping controls when the vendor build has no groups (#484)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        rows: PAYLOAD.rows.map((row) => ({ ...row, groupId: null, groupName: null })),
        locations: [{ id: '10', name: 'Akarana Eatery' }],
        clerkGroupMap: {},
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('LOCATION ↔ CLERK GROUP MAPPING')).toBeTruthy())

    expect(
      screen.getByText(/NO SWIFT POS CLERK GROUPS RETURNED BY THIS SWIFTDOSNET BUILD/),
    ).toBeTruthy()
    expect(screen.getByText(/Smartcile\/SwiftDOSnet#80/)).toBeTruthy()
    expect(screen.getByText(/LOCATION 10 · UNMAPPED/)).toBeTruthy()
    const reset = screen.getByLabelText(
      'UNMAPPED — SHOW ALL GROUPS FOR LOCATION 10',
    ) as HTMLButtonElement
    expect(reset.disabled).toBe(true)
    expect(screen.queryByLabelText(/^GROUP .* FOR LOCATION 10$/)).toBeNull()
  })

  it('does not show the no-group notice when the vendor lookup failed (#484)', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 502,
        json: () =>
          Promise.resolve({
            error: 'COULD NOT REACH SWIFTDOSNET',
            staff: [],
            ignored: [],
            clerkGroupMap: {},
            lastRun: null,
            runs: [],
            recentEvents: [],
          }),
      }),
    ) as unknown as typeof fetch

    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/COULD NOT REACH SWIFTDOSNET/)).toBeTruthy())
    expect(screen.queryByText(/NO SWIFT POS CLERK GROUPS RETURNED/)).toBeNull()
  })

  it('derives mapping options from all rows so an ignored-only group stays selectable (#484)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        ignored: [
          {
            id: 'ig1',
            clerkId: '7',
            clerkName: 'Event Clerk',
            reason: null,
            createdById: null,
            createdByName: null,
            createdAt: '2026-12-15T18:10:00.000Z',
          },
        ],
        rows: [
          { ...PAYLOAD.rows[0], groupId: '1', groupName: 'EATERY' },
          {
            ...PAYLOAD.rows[2],
            clerkId: '7',
            name: 'Event Clerk',
            status: 'IGNORED',
            groupId: '2',
            groupName: 'EVENTS',
          },
        ],
        locations: [{ id: '10', name: 'Akarana Eatery' }],
        clerkGroupMap: {},
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('LOCATION ↔ CLERK GROUP MAPPING')).toBeTruthy())
    expect(screen.getByLabelText('GROUP EATERY FOR LOCATION 10')).toBeTruthy()
    expect(screen.getByLabelText('GROUP EVENTS FOR LOCATION 10')).toBeTruthy()
  })

  it('renders IGNORE_CLERK / UNIGNORE_CLERK audit events with the clerk name (#444)', async () => {
    globalThis.fetch = mockFetch({
      payload: {
        ...PAYLOAD,
        recentEvents: [
          {
            id: 'e2',
            action: 'IGNORE_CLERK',
            staffId: null,
            staffName: null,
            clerkId: '9',
            clerkName: 'API LOGIN',
            actorId: 'u1',
            actorName: 'ADMIN ONE',
            pinSet: false,
            note: 'Vendor login',
            createdAt: '2026-12-15T18:15:00.000Z',
          },
          {
            id: 'e3',
            action: 'UNIGNORE_CLERK',
            staffId: null,
            staffName: null,
            clerkId: '9',
            clerkName: 'API LOGIN',
            actorId: 'u1',
            actorName: 'ADMIN ONE',
            pinSet: false,
            note: null,
            createdAt: '2026-12-15T18:20:00.000Z',
          },
        ],
      },
    })
    render(<SwiftPosStaffSync venueId="v1" />)
    await waitFor(() => expect(screen.getByText('RECENT CHANGES')).toBeTruthy())

    expect(screen.getByText('IGNORE_CLERK')).toBeTruthy()
    expect(screen.getByText('UNIGNORE_CLERK')).toBeTruthy()
    expect(screen.getAllByText('API LOGIN').length).toBeGreaterThan(0)
    expect(screen.getByText(/Vendor login/)).toBeTruthy()
  })
})
