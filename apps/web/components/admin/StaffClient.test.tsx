import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StaffClient } from './StaffClient'

function installPointerEvent() {
  // jsdom has no PointerEvent; testing-library falls back to a plain Event and
  // loses pointerId/pointerType/button. A minimal polyfill restores them.
  class FakePointerEvent extends MouseEvent {
    pointerId: number
    pointerType: string
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
      this.pointerType = init.pointerType ?? ''
    }
  }
  vi.stubGlobal('PointerEvent', FakePointerEvent)
}

function rowRect(index: number): DOMRect {
  const top = index * 40
  return {
    left: 0,
    top,
    right: 800,
    bottom: top + 40,
    width: 800,
    height: 40,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

const STAFF = {
  id: 's1',
  firstName: 'JANE',
  lastName: 'SMITH',
  email: 'jane@venue.nz',
  role: 'STAFF',
  venueId: 'v1',
  departmentId: null,
  isActive: true,
  restricted: false,
  profilePhotoUrl: null,
  hourlyRate: null,
  employmentType: null,
  minHoursPerWeek: null,
  wantedHoursPerWeek: null,
  targetHoursPerWeek: null,
  taxCode: null,
  kiwiSaverRate: null,
  studentLoan: false,
  swiftPosId: null,
  myHrId: null,
  loadedReportsId: null,
  venue: { id: 'v1', name: 'MAIN' },
  department: null,
  sections: [],
  positions: [],
  pinSet: true,
}

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, json: async () => body } as Response)
}

describe('StaffClient — generated floor PIN', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the generated PIN in plain text so it can be read and written down', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)

    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))

    const input = (await waitFor(() => screen.getByPlaceholderText('••••'))) as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE' }))

    expect(input.value).toMatch(/^\d{4}$/)
    // The input stays masked, so the same value must be visible as text.
    expect(screen.getByText(/GENERATED PIN:/).textContent).toContain(input.value)
  })

  it('shows the ADMIN ACCESS badge, shared venue chips and the profile filter (#421)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) {
        return jsonResponse([
          { ...STAFF, workProfile: 'OPERATIONAL' },
          {
            ...STAFF,
            id: 's2',
            firstName: 'BEA',
            lastName: 'HORAN',
            role: 'MANAGER',
            workProfile: 'ADMIN_ONLY',
            venueId: 'v2',
            venue: { id: 'v2', name: 'HOME VENUE' },
            staffVenues: [{ venueId: 'v1', venue: { id: 'v1', name: 'MAIN' } }],
          },
        ])
      }
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'HOME VENUE' }])
      }
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    // Filter button + the ADMIN_ONLY row badge.
    expect(screen.getAllByText('ADMIN ACCESS').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('+ MAIN')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'ADMIN ACCESS' }))
    expect(screen.queryByText('JANE SMITH')).toBeNull()
    expect(screen.getByText('BEA HORAN')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'OPERATIONAL' }))
    expect(screen.getByText('JANE SMITH')).toBeTruthy()
    expect(screen.queryByText('BEA HORAN')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(screen.getByText('JANE SMITH')).toBeTruthy()
    expect(screen.getByText('BEA HORAN')).toBeTruthy()
  })

  it('hides positions and sections in the NEW STAFF modal when Software Role is ADMIN (#449)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/sections')) {
        return jsonResponse([{ id: 'sec1', name: 'BAR', venueId: 'v1', departmentId: 'd1' }])
      }
      if (url.startsWith('/api/admin/positions')) {
        return jsonResponse([{ id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))

    expect(screen.getByText('Positions (optional)')).toBeTruthy()
    expect(screen.getByText('Sections worked (optional)')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('STAFF'), { target: { value: 'ADMIN' } })
    expect(screen.queryByText('Positions (optional)')).toBeNull()
    expect(screen.queryByText('Sections worked (optional)')).toBeNull()
  })

  it('edits an existing ADMIN with blank positions/sections and stays blank when switched to STAFF (#449)', async () => {
    const adminStaff = {
      ...STAFF,
      id: 's2',
      firstName: 'ADA',
      lastName: 'OPS',
      role: 'ADMIN',
      email: 'ada@venue.nz',
      sections: [{ sectionId: 'sec1' }],
      positions: [
        { positionId: 'p1', hourlyRate: 30, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
      ],
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([adminStaff])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/sections')) {
        return jsonResponse([{ id: 'sec1', name: 'BAR', venueId: 'v1', departmentId: 'd1' }])
      }
      if (url.startsWith('/api/admin/positions')) {
        return jsonResponse([{ id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ADA OPS')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await screen.findByDisplayValue('ADA')

    // ADMIN hides the controls entirely.
    expect(screen.queryByText('Positions (optional)')).toBeNull()
    expect(screen.queryByText('Sections worked (optional)')).toBeNull()

    // Switching ADMIN → STAFF shows blank state (legacy selections were discarded on load).
    fireEvent.change(screen.getByDisplayValue('ADMIN'), { target: { value: 'STAFF' } })
    expect(screen.getByText('Positions (optional)')).toBeTruthy()
    expect(screen.getByText('Sections worked (optional)')).toBeTruthy()
    expect(screen.queryByDisplayValue('30')).toBeNull()
    expect(screen.getByText('BAR').className).not.toContain('bg-white')
  })

  it('hides operational fields in the NEW STAFF modal when ADMIN ACCESS ONLY is selected (#421)', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))

    expect(screen.getByText('ROSTER HOURS PER WEEK')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('OPERATIONAL'), { target: { value: 'ADMIN_ONLY' } })
    expect(screen.queryByText('ROSTER HOURS PER WEEK')).toBeNull()
    expect(screen.queryByText('NZ PAYROLL')).toBeNull()
    expect(screen.queryByText('Department')).toBeNull()
    expect(screen.getByText(/ADMIN PANEL ONLY — NOT ROSTERED/)).toBeTruthy()
    expect(screen.getByText('STAFF SYNC IDS')).toBeTruthy()
  })

  it('shows the ACCESS ROLES entry point to ADMIN only (#451)', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    expect(screen.getByRole('button', { name: 'ACCESS ROLES' })).toBeTruthy()
  })

  it('hides the ACCESS ROLES entry point from a manager (#451)', async () => {
    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    expect(screen.queryByRole('button', { name: 'ACCESS ROLES' })).toBeNull()
  })

  it('labels shared staff with their home venue and keeps them read-only for a receiving manager (#423)', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) {
        return jsonResponse([
          {
            ...STAFF,
            id: 's2',
            firstName: 'BEA',
            lastName: 'HORAN',
            venueId: 'v2',
            venue: { id: 'v2', name: 'HOME VENUE' },
            homeVenueId: 'v2',
            shared: true,
          },
        ])
      }
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      return jsonResponse([])
    })

    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('BEA HORAN')
    expect(screen.getByText('SHARED · HOME VENUE')).toBeTruthy()
    expect(screen.getByText('EDIT AT HOME VENUE')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE' })).toBeNull()
  })
})

describe('StaffClient — custom staff order (#452)', () => {
  const ALICE = { ...STAFF, id: 's1', firstName: 'ALICE', lastName: 'ADAMS', workProfile: 'OPERATIONAL', sortOrder: 0 }
  const BOB = { ...STAFF, id: 's2', firstName: 'BOB', lastName: 'BROWN', workProfile: 'OPERATIONAL', sortOrder: 1 }
  const CARA = { ...STAFF, id: 's3', firstName: 'CARA', lastName: 'CLARK', workProfile: 'OPERATIONAL', sortOrder: 2 }

  function renderedNames(): (string | null)[] {
    return screen.getAllByText(/^(ALICE ADAMS|BOB BROWN|CARA CLARK)$/).map((el) => el.textContent)
  }

  function mockRowRects(names: string[]) {
    names.forEach((name, i) => {
      const row = screen.getByLabelText(`DRAG TO REORDER ${name}`).closest('tr')
      expect(row).toBeTruthy()
      row!.getBoundingClientRect = () => rowRect(i)
    })
  }

  function dragRow(fromName: string, fromY: number, toY: number) {
    const handle = screen.getByLabelText(`DRAG TO REORDER ${fromName}`)
    fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: fromY })
    fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: toY })
    fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: toY })
  }

  beforeEach(() => {
    installPointerEvent()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('renders FIRST LAST and drags a row to persist the full order', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/staff/reorder') return jsonResponse({ success: true })
      if (url.startsWith('/api/admin/staff')) return jsonResponse([ALICE, BOB, CARA])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')
    expect(screen.queryByText('ADAMS, ALICE')).toBeNull()
    expect(renderedNames()).toEqual(['ALICE ADAMS', 'BOB BROWN', 'CARA CLARK'])

    mockRowRects(['ALICE ADAMS', 'BOB BROWN', 'CARA CLARK'])
    dragRow('ALICE ADAMS', 20, 100)

    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/admin/staff/reorder')
      expect(call).toBeTruthy()
      const init = call![1] as RequestInit
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toEqual({ venueId: 'v1', order: ['s2', 's3', 's1'] })
    })
    await waitFor(() => {
      expect(renderedNames()).toEqual(['BOB BROWN', 'CARA CLARK', 'ALICE ADAMS'])
    })
  })

  it('keeps rows hidden by the profile filter in their slots', async () => {
    const hiddenBob = { ...BOB, workProfile: 'ADMIN_ONLY', role: 'MANAGER' }
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/staff/reorder') return jsonResponse({ success: true })
      if (url.startsWith('/api/admin/staff')) return jsonResponse([ALICE, hiddenBob, CARA])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')
    fireEvent.click(screen.getByRole('button', { name: 'OPERATIONAL' }))
    expect(renderedNames()).toEqual(['ALICE ADAMS', 'CARA CLARK'])

    mockRowRects(['ALICE ADAMS', 'CARA CLARK'])
    dragRow('ALICE ADAMS', 20, 60)

    await waitFor(() => {
      const call = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/admin/staff/reorder')
      expect(call).toBeTruthy()
      const init = call![1] as RequestInit
      expect(JSON.parse(String(init.body))).toEqual({ venueId: 'v1', order: ['s3', 's2', 's1'] })
    })
    await waitFor(() => {
      expect(renderedNames()).toEqual(['CARA CLARK', 'ALICE ADAMS'])
    })
  })

  it('reverts the order and shows the error when the reorder request fails', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/staff/reorder') {
        return Promise.resolve({ ok: false, json: async () => ({ error: 'NOPE' }) } as Response)
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse([ALICE, BOB])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')
    mockRowRects(['ALICE ADAMS', 'BOB BROWN'])
    dragRow('ALICE ADAMS', 20, 60)

    await waitFor(() => {
      expect(screen.getByText('NOPE')).toBeTruthy()
    })
    expect(renderedNames()).toEqual(['ALICE ADAMS', 'BOB BROWN'])
  })
})

describe('StaffClient — duplicate staff email on create (#454)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the 409 inline and opens the existing staff member from OPEN EXISTING STAFF', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/admin/staff' && init?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          json: async () => ({
            error: 'That email belongs to an existing staff member — add the other venue under SHARED VENUES instead of creating a second account',
            code: 'EMAIL_TAKEN',
            existingStaff: { id: 's9', name: 'OTHER PERSON', venueId: 'v2', venueName: 'TWO' },
          }),
        } as Response)
      }
      if (url === '/api/admin/staff/s9') {
        return jsonResponse({
          id: 's9',
          firstName: 'OTHER',
          lastName: 'PERSON',
          email: 'taken@example.com',
          role: 'MANAGER',
          workProfile: 'OPERATIONAL',
          venueId: 'v2',
          departmentId: null,
          isActive: true,
          hourlyRate: null,
          payHidden: false,
          canViewHiddenPay: true,
          employmentType: null,
          outcomeReasonPolicy: 'INHERIT',
          minHoursPerWeek: null,
          wantedHoursPerWeek: null,
          targetHoursPerWeek: null,
          taxCode: null,
          kiwiSaverRate: null,
          studentLoan: false,
          swiftPosId: null,
          employeeNumber: null,
          myHrId: null,
          loadedReportsId: null,
          sections: [],
          sectionWorkReviews: [],
          positions: [],
          staffVenues: [],
          pinSet: false,
        })
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'TWO' }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))

    fireEvent.change(screen.getByDisplayValue('STAFF'), { target: { value: 'MANAGER' } })
    fireEvent.change(screen.getByPlaceholderText('JANE'), { target: { value: 'NEW' } })
    fireEvent.change(screen.getByPlaceholderText('SMITH'), { target: { value: 'HIRE' } })
    fireEvent.change(screen.getByPlaceholderText('name@venue.com'), {
      target: { value: 'taken@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'supersecret' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    expect(await screen.findByText(/belongs to an existing staff member/)).toBeTruthy()
    expect(screen.getByText('EXISTING STAFF: OTHER PERSON · TWO')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'OPEN EXISTING STAFF' }))
    await screen.findByDisplayValue('OTHER')
    expect(screen.getByText('EDIT STAFF')).toBeTruthy()
    expect(screen.queryByText('NEW STAFF')).toBeNull()
    // The admin lands on the existing record where SHARED VENUES adds the new venue.
    expect(screen.getByText('SHARED VENUES (OPTIONAL)')).toBeTruthy()
  })
})

describe('StaffClient — hidden pay (#453)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows PAY HIDDEN and omits pay fields from the save for a manager without the key', async () => {
    const hidden = {
      ...STAFF,
      hourlyRate: null,
      payHidden: true,
      canViewHiddenPay: false,
      positions: [
        { positionId: 'p1', hourlyRate: null, position: { id: 'p1', name: 'BARISTA', hourlyRate: 25 } },
      ],
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff/s1') && init?.method === 'PUT') return jsonResponse({ id: 's1' })
      if (url.startsWith('/api/admin/staff')) return jsonResponse([hidden])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) {
        return jsonResponse([{ id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 }])
      }
      return jsonResponse([])
    })

    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))

    expect((await screen.findAllByText('PAY HIDDEN')).length).toBeGreaterThan(0)
    expect(screen.getByText('PAY HIDDEN — POSITION RATES KEPT AS STORED')).toBeTruthy()
    expect(screen.queryByPlaceholderText('23.50')).toBeNull()
    expect(screen.queryByText('HIDE PAY')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.hourlyRate).toBeUndefined()
      expect(body.positions).toBeUndefined()
      expect(body.positionIds).toEqual(['p1'])
      expect(body.payHidden).toBeUndefined()
    })
  })

  it('offers the HIDE PAY toggle to an ADMIN and sends payHidden', async () => {
    const visible = {
      ...STAFF,
      hourlyRate: 25,
      payHidden: false,
      canViewHiddenPay: true,
    }
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff/s1') && init?.method === 'PUT') return jsonResponse({ id: 's1' })
      if (url.startsWith('/api/admin/staff')) return jsonResponse([visible])
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      return jsonResponse([])
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    const toggle = (await screen.findByText('HIDE PAY')).closest('label')!.querySelector('input')!
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.payHidden).toBe(true)
      expect(body.hourlyRate).toBe(25)
    })
  })
})

describe('StaffClient — SHOW DELETED restore / permanent delete (#485)', () => {
  const DELETED_OWN = {
    ...STAFF,
    id: 'd1',
    firstName: 'OLD',
    lastName: 'OWNER',
    isActive: false,
    deletedAt: '2026-12-01T00:00:00.000Z',
  }
  const DELETED_SHARED = {
    ...DELETED_OWN,
    id: 'd2',
    firstName: 'SHARED',
    lastName: 'GONE',
    venueId: 'v2',
    venue: { id: 'v2', name: 'HOME VENUE' },
    shared: true,
    homeVenueId: 'v2',
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function venueResponses(url: string) {
    if (url.startsWith('/api/admin/venues')) {
      return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'HOME VENUE' }])
    }
    if (url.startsWith('/api/admin/positions')) return jsonResponse([])
    return jsonResponse([])
  }

  it('SHOW DELETED fetches deleted staff and renders the panel; a manager gets RESTORE only, with shared rows read-only', async () => {
    const urls: string[] = []
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url === '/api/admin/staff?deleted=1') return jsonResponse([DELETED_OWN, DELETED_SHARED])
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))

    expect(await screen.findByText('DELETED STAFF')).toBeTruthy()
    expect(await screen.findByText('OLD OWNER')).toBeTruthy()
    expect(screen.getByText('SHARED GONE')).toBeTruthy()
    expect(urls).toContain('/api/admin/staff?deleted=1')
    expect(screen.getAllByText('DELETED')).toHaveLength(2)
    expect(screen.getAllByText('DELETED 01-12-2026')).toHaveLength(2)
    expect(screen.getByText('SHARED · HOME VENUE')).toBeTruthy()
    // Own deleted row has RESTORE; shared deleted row is read-only.
    expect(screen.getAllByRole('button', { name: 'RESTORE' })).toHaveLength(1)
    expect(screen.getByText('RESTORE AT HOME VENUE')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'PERMANENT DELETE' })).toBeNull()
    expect(screen.getByRole('button', { name: 'HIDE DELETED' })).toBeTruthy()
  })

  it('ADMIN sees RESTORE and PERMANENT DELETE on a deleted row', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/staff?venueId=v1&deleted=1') return jsonResponse([DELETED_OWN])
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))
    await screen.findByText('OLD OWNER')

    expect(screen.getByRole('button', { name: 'RESTORE' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'PERMANENT DELETE' })).toBeTruthy()
  })

  it('RESTORE confirms, POSTs to the restore route and reloads active + deleted lists', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const calls: { url: string; method: string }[] = []
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, method: init?.method ?? 'GET' })
      if (url === '/api/admin/staff?deleted=1') return jsonResponse([DELETED_OWN])
      if (url === '/api/admin/staff/d1/restore' && init?.method === 'POST') return jsonResponse({ ok: true })
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="MANAGER" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))
    await screen.findByText('OLD OWNER')
    fireEvent.click(screen.getByRole('button', { name: 'RESTORE' }))

    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/admin/staff/d1/restore' && c.method === 'POST')).toBe(true)
    })
    expect(confirmSpy).toHaveBeenCalledWith('RESTORE OLD OWNER AS INACTIVE?')
    await waitFor(() => {
      expect(calls.filter((c) => c.url === '/api/admin/staff?deleted=1').length).toBeGreaterThanOrEqual(2)
      expect(calls.filter((c) => c.url === '/api/admin/staff').length).toBeGreaterThanOrEqual(2)
    })
  })

  it('PERMANENT DELETE opens a warning modal naming the person, CANCEL closes without a request, confirm calls DELETE ?permanent=1', async () => {
    const calls: { url: string; method: string }[] = []
    let purged = false
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, method: init?.method ?? 'GET' })
      if (url === '/api/admin/staff?venueId=v1&deleted=1') return jsonResponse(purged ? [] : [DELETED_OWN])
      if (url === '/api/admin/staff/d1?permanent=1' && init?.method === 'DELETE') {
        purged = true
        return jsonResponse({ ok: true })
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))
    await screen.findByText('OLD OWNER')
    fireEvent.click(screen.getByRole('button', { name: 'PERMANENT DELETE' }))

    expect(await screen.findByText('PERMANENTLY DELETE STAFF')).toBeTruthy()
    expect(screen.getByText(/THIS PERMANENTLY DELETES OLD OWNER\. IT CANNOT BE UNDONE\./)).toBeTruthy()
    expect(screen.getByText(/THEIR EMAIL BECOMES AVAILABLE AGAIN/)).toBeTruthy()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))
    expect(screen.queryByText('PERMANENTLY DELETE STAFF')).toBeNull()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'PERMANENT DELETE' }))
    await screen.findByText('PERMANENTLY DELETE STAFF')
    const confirmButtons = screen.getAllByRole('button', { name: 'PERMANENT DELETE' })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])

    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/admin/staff/d1?permanent=1' && c.method === 'DELETE')).toBe(true)
    })
    await waitFor(() => {
      expect(screen.queryByText('PERMANENTLY DELETE STAFF')).toBeNull()
    })
  })

  it('a 409 with blockers opens InUseBlockersModal with the labelled references', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/admin/staff/d1?permanent=1' && init?.method === 'DELETE') {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({
            error: 'IN USE',
            blockers: [
              { kind: 'SHIFTS', count: 2, label: 'Has 2 shift records', href: '/admin/team?tab=roster' },
              { kind: 'CLOCKS', count: 1, label: 'Has 1 clock session', href: '/admin/team?tab=clocks' },
            ],
          }),
        } as Response)
      }
      if (url === '/api/admin/staff?venueId=v1&deleted=1') return jsonResponse([DELETED_OWN])
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SHOW DELETED' }))
    await screen.findByText('OLD OWNER')
    fireEvent.click(screen.getByRole('button', { name: 'PERMANENT DELETE' }))
    await screen.findByText('PERMANENTLY DELETE STAFF')
    const confirmButtons = screen.getAllByRole('button', { name: 'PERMANENT DELETE' })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])

    expect(await screen.findByText('STAFF IS STILL IN USE')).toBeTruthy()
    expect(screen.getByText('Has 2 shift records')).toBeTruthy()
    expect(screen.getByText('Has 1 clock session')).toBeTruthy()
    expect(screen.getByText(/still has history \(3 records\)/)).toBeTruthy()
    expect(screen.queryByText('PERMANENTLY DELETE STAFF')).toBeNull()
    const links = screen.getAllByText('OPEN →')
    expect(links.map((el) => el.closest('a')?.getAttribute('href'))).toEqual([
      '/admin/team?tab=roster',
      '/admin/team?tab=clocks',
    ])
  })

  it('opens the shared staff summary drawer from the SUMMARY action (row + ADMIN)', async () => {
    const summary = {
      venueId: 'v1',
      venueName: 'MAIN',
      today: '2026-12-18',
      generatedAt: '2026-12-18T00:00:00.000Z',
      person: {
        id: 's1',
        firstName: 'JANE',
        lastName: 'SMITH',
        name: 'JANE SMITH',
        role: 'STAFF',
        workProfile: 'OPERATIONAL',
        isActive: true,
        venueId: 'v1',
        venueName: 'MAIN',
        shared: false,
        positions: [],
      },
      boxes: [],
    }
    const summaryCalls: string[] = []
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff/s1/summary')) {
        summaryCalls.push(url)
        return jsonResponse(summary)
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse([STAFF])
      return venueResponses(url)
    })

    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'SUMMARY' }))
    expect(await screen.findByTestId('staff-summary-panel')).toBeTruthy()
    expect(summaryCalls[0]).toBe('/api/admin/staff/s1/summary?venueId=v1')
    fireEvent.click(screen.getByRole('button', { name: '[ESC]' }))
  })
})
