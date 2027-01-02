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

  it('shows positions and sections for an ADMIN account in the NEW STAFF modal (#449 removed)', async () => {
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
    expect(screen.queryByText('Software Role')).toBeNull()
  })

  it('edits an existing ADMIN with positions and sections selected (#449 removed)', async () => {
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

    expect(screen.getByText('Positions (optional)')).toBeTruthy()
    expect(screen.getByText('Sections worked (optional)')).toBeTruthy()
    expect(screen.getByDisplayValue('30')).toBeTruthy()
    expect(screen.getByText('BAR').className).toContain('bg-white')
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

    fireEvent.change(screen.getByPlaceholderText('JANE'), { target: { value: 'NEW' } })
    fireEvent.change(screen.getByPlaceholderText('SMITH'), { target: { value: 'HIRE' } })
    fireEvent.change(screen.getByPlaceholderText('name@venue.com'), {
      target: { value: 'taken@example.com' },
    })
    const passwordInputs = document.querySelectorAll('input[type="password"]')
    fireEvent.change(passwordInputs[0], { target: { value: 'supersecret' } })
    fireEvent.change(passwordInputs[1], { target: { value: '1234' } })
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

describe('StaffClient — grouped by position (#632)', () => {
  const DUTY = {
    id: 'p-duty',
    name: 'DUTY MANAGER',
    venueId: 'v1',
    departmentId: null,
    departmentIds: [],
    hourlyRate: 30,
    colour: '#f59e0b',
    sortOrder: 0,
  }
  const BAR = {
    id: 'p-bar',
    name: 'BARISTA',
    venueId: 'v1',
    departmentId: null,
    departmentIds: [],
    hourlyRate: 25,
    colour: '#22c55e',
    sortOrder: 1,
  }

  function positionRef(id: string, name: string) {
    return { positionId: id, hourlyRate: null, position: { id, name, hourlyRate: 25 } }
  }

  const ANN = {
    ...STAFF,
    id: 's-ann',
    firstName: 'ANN',
    lastName: 'ADAMS',
    workProfile: 'OPERATIONAL',
    positions: [positionRef('p-bar', 'BARISTA')],
  }
  const BEN = {
    ...STAFF,
    id: 's-ben',
    firstName: 'BEN',
    lastName: 'BROWN',
    workProfile: 'OPERATIONAL',
    positions: [positionRef('p-bar', 'BARISTA'), positionRef('p-duty', 'DUTY MANAGER')],
  }
  const CAL = {
    ...STAFF,
    id: 's-cal',
    firstName: 'CAL',
    lastName: 'CLARK',
    workProfile: 'OPERATIONAL',
    positions: [positionRef('p-bar', 'BARISTA')],
  }
  const ADA = {
    ...STAFF,
    id: 's-ada',
    firstName: 'ADA',
    lastName: 'ADMIN',
    role: 'ADMIN',
    workProfile: 'OPERATIONAL',
    positions: [positionRef('p-duty', 'DUTY MANAGER')],
  }
  const NIA = {
    ...STAFF,
    id: 's-nia',
    firstName: 'NIA',
    lastName: 'NIGHT',
    role: 'MANAGER',
    workProfile: 'ADMIN_ONLY',
    positions: [positionRef('p-bar', 'BARISTA')],
  }
  const UMA = {
    ...STAFF,
    id: 's-un',
    firstName: 'UMA',
    lastName: 'UNASSIGNED',
    workProfile: 'OPERATIONAL',
    positions: [],
  }

  const ALL_STAFF = [ANN, BEN, CAL, ADA, NIA, UMA]
  const NAME_RE = /^(ANN ADAMS|BEN BROWN|CAL CLARK|ADA ADMIN|NIA NIGHT|UMA UNASSIGNED)$/

  function renderedNames(): (string | null)[] {
    return screen.getAllByText(NAME_RE).map((el) => el.textContent)
  }

  function mockRowRects(names: string[]) {
    names.forEach((name, i) => {
      const row = screen.getByLabelText(`DRAG TO REORDER ${name}`).closest('tr')
      expect(row).toBeTruthy()
      row!.getBoundingClientRect = () => rowRect(i)
    })
  }

  function mockGroupRects(labels: string[]) {
    labels.forEach((label, i) => {
      const row = screen.getByLabelText(`DRAG TO REORDER GROUP ${label}`).closest('tr')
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

  function dragGroup(label: string, fromY: number, toY: number) {
    const handle = screen.getByLabelText(`DRAG TO REORDER GROUP ${label}`)
    fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: fromY })
    fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: toY })
    fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: toY })
  }

  function installFetchMock(options?: {
    positionsReorder?: () => Promise<Response>
    staffReorder?: () => Promise<Response>
  }) {
    const calls: {
      url: string
      method: string
      body: Record<string, unknown> | null
    }[] = []
    const spy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
      calls.push({ url, method: init?.method ?? 'GET', body })
      if (url === '/api/admin/positions/reorder') {
        return options?.positionsReorder ? options.positionsReorder() : jsonResponse({ success: true })
      }
      if (url === '/api/admin/staff/reorder') {
        return options?.staffReorder ? options.staffReorder() : jsonResponse({ success: true })
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse(ALL_STAFF)
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'OTHER' }])
      }
      if (url.startsWith('/api/admin/positions')) return jsonResponse([DUTY, BAR])
      return jsonResponse([])
    })
    return { spy, calls }
  }

  beforeEach(() => {
    installPointerEvent()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens grouped by position with colour, count, one row per person, and admin positions respected with ADMIN_ONLY/unassigned in NO POSITION', async () => {
    installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])
    expect(screen.getAllByText('BEN BROWN')).toHaveLength(1)

    const dutyHeader = screen.getByLabelText('DRAG TO REORDER GROUP DUTY MANAGER')
    expect(dutyHeader.textContent).toMatch(/DUTY MANAGER2$/)
    expect((dutyHeader.querySelector('span[style]') as HTMLElement | null)?.style.backgroundColor).toBeTruthy()

    const barHeader = screen.getByLabelText('DRAG TO REORDER GROUP BARISTA')
    expect(barHeader.textContent).toMatch(/BARISTA2$/)
    expect((barHeader.querySelector('span[style]') as HTMLElement | null)?.style.backgroundColor).toBeTruthy()

    const noPosition = screen.getByText('NO POSITION').parentElement!
    expect(noPosition.textContent).toMatch(/NO POSITION2$/)
    expect(noPosition.getAttribute('aria-label')).toBeNull()
    expect(noPosition.textContent).not.toContain('⠿')
  })

  it('toggles GROUP BY POSITION to the flat table and back', async () => {
    installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    const toggle = screen.getByRole('button', { name: 'GROUP BY POSITION' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText('NO POSITION')).toBeNull()
    expect(screen.queryByLabelText(/^DRAG TO REORDER GROUP/)).toBeNull()
    expect(renderedNames()).toEqual([
      'ANN ADAMS',
      'BEN BROWN',
      'CAL CLARK',
      'ADA ADMIN',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('NO POSITION')).toBeTruthy()
    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])
  })

  it('applies the profile filter to groups, removing empty ones and keeping ADMIN_ONLY in NO POSITION', async () => {
    installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    fireEvent.click(screen.getByRole('button', { name: 'ADMIN ACCESS' }))
    expect(renderedNames()).toEqual(['NIA NIGHT'])
    expect(screen.queryByLabelText('DRAG TO REORDER GROUP DUTY MANAGER')).toBeNull()
    expect(screen.queryByLabelText('DRAG TO REORDER GROUP BARISTA')).toBeNull()
    expect(screen.getByText('NO POSITION').parentElement!.textContent).toMatch(/NO POSITION1$/)

    fireEvent.click(screen.getByRole('button', { name: 'OPERATIONAL' }))
    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'UMA UNASSIGNED',
    ])
    expect(screen.getByLabelText('DRAG TO REORDER GROUP DUTY MANAGER')).toBeTruthy()
    expect(screen.getByLabelText('DRAG TO REORDER GROUP BARISTA')).toBeTruthy()
    expect(screen.getByText('NO POSITION').parentElement!.textContent).toMatch(/NO POSITION1$/)

    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(screen.getByText('NO POSITION').parentElement!.textContent).toMatch(/NO POSITION2$/)
  })

  it('drags a position header to persist the full position order', async () => {
    const { calls } = installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    mockGroupRects(['DUTY MANAGER', 'BARISTA'])
    dragGroup('BARISTA', 60, 20)

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/admin/positions/reorder')
      expect(call).toBeTruthy()
      expect(call!.method).toBe('POST')
      expect(call!.body).toEqual({ venueId: 'v1', order: ['p-bar', 'p-duty'] })
    })
    await waitFor(() => {
      // BEN holds both roles, so he moves into BARISTA now it ranks higher.
      expect(renderedNames()).toEqual([
        'ANN ADAMS',
        'BEN BROWN',
        'CAL CLARK',
        'ADA ADMIN',
        'NIA NIGHT',
        'UMA UNASSIGNED',
      ])
    })
  })

  it('reverts the group order and shows the error when positions/reorder fails', async () => {
    installFetchMock({
      positionsReorder: () => Promise.resolve({ ok: false, json: async () => ({ error: 'NOPE' }) } as Response),
    })
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    mockGroupRects(['DUTY MANAGER', 'BARISTA'])
    dragGroup('BARISTA', 60, 20)

    await waitFor(() => expect(screen.getByText('NOPE')).toBeTruthy())
    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])
  })

  it('row drag in grouped mode reorders within the same group only and persists Staff.sortOrder', async () => {
    const { calls } = installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    mockRowRects(['BEN BROWN', 'ADA ADMIN', 'ANN ADAMS', 'CAL CLARK', 'NIA NIGHT', 'UMA UNASSIGNED'])
    dragRow('CAL CLARK', 140, 100)

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/admin/staff/reorder')
      expect(call).toBeTruthy()
      expect(call!.method).toBe('POST')
      expect(call!.body).toEqual({
        venueId: 'v1',
        order: ['s-cal', 's-ben', 's-ann', 's-ada', 's-nia', 's-un'],
      })
    })
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'BEN BROWN',
        'ADA ADMIN',
        'CAL CLARK',
        'ANN ADAMS',
        'NIA NIGHT',
        'UMA UNASSIGNED',
      ])
    })
  })

  it('row drag crossing position groups is a no-op', async () => {
    const { calls } = installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('BEN BROWN')

    mockRowRects(['BEN BROWN', 'ADA ADMIN', 'ANN ADAMS', 'CAL CLARK', 'NIA NIGHT', 'UMA UNASSIGNED'])
    dragRow('CAL CLARK', 140, 20)

    expect(calls.some((c) => c.url === '/api/admin/staff/reorder')).toBe(false)
    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])
  })

  it('disables group dragging under ALL VENUES', async () => {
    installFetchMock()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await screen.findByText('BEN BROWN')

    expect(screen.queryByLabelText(/^DRAG TO REORDER GROUP/)).toBeNull()
    expect(screen.getByText('NO POSITION')).toBeTruthy()
    expect(renderedNames()).toEqual([
      'BEN BROWN',
      'ADA ADMIN',
      'ANN ADAMS',
      'CAL CLARK',
      'NIA NIGHT',
      'UMA UNASSIGNED',
    ])
  })
})

describe('StaffClient - staff directory contacts (#665)', () => {
  const CONTACT_STAFF = {
    ...STAFF,
    phone: '021 555 0100',
    contactEmail: 'staff@example.com',
    address: '12 TEST ST',
    emergencyContactName: 'SAM PLACEHOLDER',
    emergencyContactPhone: '021 555 0101',
    emergencyContactRelationship: 'PARTNER',
  }
  const ADMIN_ONLY_STAFF = {
    ...STAFF,
    id: 's2',
    firstName: 'BEA',
    lastName: 'ADMIN',
    workProfile: 'ADMIN_ONLY',
    email: 'bea@venue.nz',
    phone: '021 555 0200',
    contactEmail: 'bea@example.com',
    emergencyContactName: 'LEE PLACEHOLDER',
    emergencyContactPhone: '021 555 0201',
  }
  const CAT_STAFF = {
    ...STAFF,
    id: 's3',
    firstName: 'CAT',
    lastName: 'CLARK',
    email: 'cat@venue.nz',
  }

  function ok(body: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response
  }

  function mockStaffFetch(
    rows: unknown[] = [CONTACT_STAFF, ADMIN_ONLY_STAFF, CAT_STAFF],
    onSave?: (body: Record<string, unknown>, method: string) => void,
  ) {
    return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff') && (init?.method === 'POST' || init?.method === 'PUT')) {
        onSave?.(JSON.parse(String(init.body)), init.method)
        return ok({ id: 's1' }, init.method === 'POST' ? 201 : 200)
      }
      if (url.startsWith('/api/admin/staff')) return ok(rows)
      if (url.startsWith('/api/admin/venues')) return ok([{ id: 'v1', name: 'MAIN' }])
      return ok([])
    })
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows contact lines for permitted viewers and searches by directory contact fields', async () => {
    mockStaffFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" canViewContacts canEditContacts />)
    await screen.findByText('JANE SMITH')
    expect(screen.getByText('021 555 0100')).toBeTruthy()
    expect(screen.getByText('staff@example.com')).toBeTruthy()
    expect(screen.getByText('12 TEST ST')).toBeTruthy()
    expect(screen.getByText('EMERGENCY: SAM PLACEHOLDER · 021 555 0101')).toBeTruthy()
    // ADMIN_ONLY staff are included in the list and searchable.
    expect(screen.getByText('BEA ADMIN')).toBeTruthy()

    const search = screen.getByLabelText('SEARCH STAFF')
    fireEvent.change(search, { target: { value: '021 555 0200' } })
    expect(screen.queryByText('JANE SMITH')).toBeNull()
    expect(screen.getByText('BEA ADMIN')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'staff@example.com' } })
    expect(screen.getByText('JANE SMITH')).toBeTruthy()
    expect(screen.queryByText('BEA ADMIN')).toBeNull()

    fireEvent.change(search, { target: { value: 'bea@venue.nz' } })
    expect(screen.getByText('BEA ADMIN')).toBeTruthy()

    fireEvent.change(search, { target: { value: '021 555 0101' } })
    expect(screen.getByText('JANE SMITH')).toBeTruthy()
    expect(screen.queryByText('BEA ADMIN')).toBeNull()

    fireEvent.change(search, { target: { value: 'SAM PLACEHOLDER' } })
    expect(screen.getByText('JANE SMITH')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'cat' } })
    expect(screen.getByText('CAT CLARK')).toBeTruthy()
    expect(screen.queryByText('JANE SMITH')).toBeNull()
  })

  it('hides contact lines without team.staff.contacts', async () => {
    mockStaffFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    expect(screen.queryByText('021 555 0100')).toBeNull()
    expect(screen.queryByText('staff@example.com')).toBeNull()
  })

  it('shows contact fields in the NEW STAFF modal when editable and posts them', async () => {
    let saved: Record<string, unknown> | null = null
    mockStaffFetch([CONTACT_STAFF], (body, method) => {
      if (method === 'POST') saved = body
    })
    render(<StaffClient role="ADMIN" sessionVenueId="v1" canViewContacts canEditContacts />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW STAFF' }))
    expect(screen.getByText('CONTACT DETAILS')).toBeTruthy()
    expect(screen.getByText('EMERGENCY CONTACT')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('JANE'), { target: { value: 'NEW' } })
    fireEvent.change(screen.getByPlaceholderText('SMITH'), { target: { value: 'HIRE' } })
    fireEvent.change(screen.getByPlaceholderText('021 555 0100'), { target: { value: '021 555 0100' } })
    fireEvent.change(screen.getByPlaceholderText('name@example.com'), { target: { value: 'new@example.com' } })
    fireEvent.change(screen.getByPlaceholderText('STREET, CITY'), { target: { value: '12 TEST ST' } })
    fireEvent.change(screen.getByPlaceholderText('CONTACT NAME'), { target: { value: 'SAM PLACEHOLDER' } })
    fireEvent.change(screen.getByPlaceholderText('021 555 0101'), { target: { value: '021 555 0101' } })
    fireEvent.change(screen.getByPlaceholderText('PARTNER'), { target: { value: 'FRIEND' } })
    const passwords = document.querySelectorAll('input[type="password"]')
    fireEvent.change(passwords[passwords.length - 1], { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved).toMatchObject({
      phone: '021 555 0100',
      contactEmail: 'new@example.com',
      address: '12 TEST ST',
      emergencyContactName: 'SAM PLACEHOLDER',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'FRIEND',
    })
  })

  it('shows read-only contact fields with contacts only and omits them on save', async () => {
    let saved: Record<string, unknown> | null = null
    mockStaffFetch([CONTACT_STAFF], (body, method) => {
      if (method === 'PUT') saved = body
    })
    render(<StaffClient role="ADMIN" sessionVenueId="v1" canViewContacts />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.getByText('CONTACT DETAILS')).toBeTruthy())
    expect(screen.getAllByText('021 555 0100').length).toBeGreaterThan(0)
    expect(screen.getAllByText('staff@example.com').length).toBeGreaterThan(0)
    expect(screen.queryByDisplayValue('021 555 0100')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved!.phone).toBeUndefined()
    expect(saved!.contactEmail).toBeUndefined()
    expect(saved!.emergencyContactName).toBeUndefined()
  })

  it('hides the contact blocks in the modal without team.staff.contacts', async () => {
    let saved: Record<string, unknown> | null = null
    mockStaffFetch([CONTACT_STAFF], (body, method) => {
      if (method === 'PUT') saved = body
    })
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('JANE SMITH')
    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.getByDisplayValue('JANE')).toBeTruthy())
    expect(screen.queryByText('CONTACT DETAILS')).toBeNull()
    expect(screen.queryByText('EMERGENCY CONTACT')).toBeNull()
    expect(screen.queryByPlaceholderText('021 555 0100')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved!.phone).toBeUndefined()
  })
})

describe('StaffClient — staff table readability (#708)', () => {
  const BAR_POSITION = {
    id: 'p-bar',
    name: 'BARISTA',
    venueId: 'v1',
    departmentId: null,
    departmentIds: [],
    hourlyRate: 25,
    colour: '#22c55e',
    sortOrder: 0,
  }
  const DUTY_POSITION = {
    id: 'p-duty',
    name: 'DUTY MANAGER',
    venueId: 'v1',
    departmentId: null,
    departmentIds: [],
    hourlyRate: 30,
    colour: '#f59e0b',
    sortOrder: 1,
  }
  const READ_STAFF = [
    {
      ...STAFF,
      id: 's1',
      firstName: 'ANN',
      lastName: 'ADAMS',
      workProfile: 'OPERATIONAL',
      positions: [
        {
          positionId: 'p-bar',
          hourlyRate: null,
          position: { id: 'p-bar', name: 'BARISTA', hourlyRate: 25, colour: '#22c55e' },
        },
      ],
    },
    {
      ...STAFF,
      id: 's2',
      firstName: 'BEN',
      lastName: 'BROWN',
      workProfile: 'OPERATIONAL',
      positions: [],
    },
  ]

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse(READ_STAFF)
      if (url.startsWith('/api/admin/venues')) return jsonResponse([{ id: 'v1', name: 'MAIN' }])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([BAR_POSITION, DUTY_POSITION])
      return jsonResponse([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('highlights the POSITIONS chips with larger text, theme-token surface and the position colour', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ANN ADAMS')
    fireEvent.click(screen.getByRole('button', { name: 'GROUP BY POSITION' }))

    const chip = screen.getByText('BARISTA')
    expect(chip.className).toContain('text-sm')
    expect(chip.className).toContain('font-semibold')
    expect(chip.className).toContain('text-white')
    expect(chip.className).toContain('bg-grey-dark')
    expect(chip.className).toContain('border')
    expect(chip.className).toContain('border-grey-mid')
    expect(chip.className).toContain('border-l-2')
    expect(chip.style.borderLeftColor).toBeTruthy()
  })

  it('separates rows with theme tokens (hover, striping, stronger dividers) and no inverted overlays', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ANN ADAMS')

    const row = screen.getByText('ANN ADAMS').closest('tr')!
    expect(row.className).toContain('hover:bg-grey-dark')
    expect(row.className).toContain('odd:bg-grey-dark/40')
    expect(row.className).not.toContain('bg-black/')
    expect(row.className).not.toContain('bg-white/')

    expect(document.querySelector('tbody')!.className).toContain('divide-y-2')
    const headRow = document.querySelector('thead tr')!
    expect(headRow.className).toContain('bg-grey-dark')
    expect(headRow.className).toContain('border-b-2')
    expect(document.querySelectorAll('thead th')).toHaveLength(9)
  })

  it('renders stronger group headers with an accent bar, label and count chip', async () => {
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ANN ADAMS')

    const barHeader = screen.getByLabelText('DRAG TO REORDER GROUP BARISTA')
    const headerRow = barHeader.closest('tr')!
    expect(headerRow.className).toContain('bg-grey-dark')
    expect(headerRow.className).toContain('border-y-2')
    expect(headerRow.className).toContain('border-grey-mid')
    expect(headerRow.className).not.toContain('bg-grey-dark/60')
    expect(headerRow.querySelector('td')!.getAttribute('colspan')).toBe('9')

    const accent = barHeader.querySelector('span[style]') as HTMLElement
    expect(accent.style.backgroundColor).toBeTruthy()

    const label = screen.getByText('BARISTA', { selector: 'span.font-bold' })
    expect(label.className).toContain('text-sm')
    expect(label.className).toContain('font-bold')
    expect(label.className).toContain('text-white')

    expect(barHeader.textContent).toMatch(/BARISTA1$/)
  })

  it('uses a 9-column empty row', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/staff')) return jsonResponse([])
      if (url.startsWith('/api/admin/positions')) return jsonResponse([BAR_POSITION])
      return jsonResponse([])
    })
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    const empty = await screen.findByText('NO STAFF FOUND.')
    expect(empty.getAttribute('colspan')).toBe('9')
  })
})

describe('StaffClient — bulk selection (#708)', () => {
  const ALICE = {
    ...STAFF,
    id: 's1',
    firstName: 'ALICE',
    lastName: 'ADAMS',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    positions: [
      { positionId: 'p-bar', hourlyRate: null, position: { id: 'p-bar', name: 'BARISTA', hourlyRate: 25 } },
    ],
  }
  const BOB = {
    ...STAFF,
    id: 's2',
    firstName: 'BOB',
    lastName: 'BROWN',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    positions: [
      { positionId: 'p-duty', hourlyRate: null, position: { id: 'p-duty', name: 'DUTY MANAGER', hourlyRate: 30 } },
    ],
  }
  const IVY = {
    ...STAFF,
    id: 's3',
    firstName: 'IVY',
    lastName: 'IDLE',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    isActive: false,
    positions: [],
  }
  const NINA = {
    ...STAFF,
    id: 's4',
    firstName: 'NINA',
    lastName: 'NIGHT',
    workProfile: 'ADMIN_ONLY',
    venueId: 'v1',
    positions: [],
  }
  const SAM = {
    ...STAFF,
    id: 's5',
    firstName: 'SAM',
    lastName: 'SHARED',
    workProfile: 'OPERATIONAL',
    venueId: 'v2',
    venue: { id: 'v2', name: 'HOME VENUE' },
    homeVenueId: 'v2',
    shared: true,
    positions: [
      { positionId: 'p-bar', hourlyRate: null, position: { id: 'p-bar', name: 'BARISTA', hourlyRate: 25 } },
    ],
  }
  const POSITIONS = [
    { id: 'p-bar', name: 'BARISTA', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 25 },
    { id: 'p-duty', name: 'DUTY MANAGER', venueId: 'v1', departmentId: null, departmentIds: [], hourlyRate: 30 },
  ]

  function mockFetch(rows: unknown[] = [ALICE, BOB, IVY, NINA, SAM]) {
    const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = []
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      calls.push({ url, method: init?.method ?? 'GET', body })
      if (url === '/api/admin/staff/bulk') {
        return jsonResponse({ ok: true, applied: 1, failed: 0, results: [] })
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse(rows)
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'HOME VENUE' }])
      }
      if (url.startsWith('/api/admin/positions')) return jsonResponse(POSITIONS)
      return jsonResponse([])
    })
    return calls
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders per-row checkboxes, disables shared rows and excludes them from select-all; inactive rows are selectable', async () => {
    mockFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')

    const selectAll = screen.getByLabelText('SELECT ALL STAFF') as HTMLInputElement
    expect(selectAll.disabled).toBe(false)

    const sharedBox = screen.getByLabelText('SELECT SAM SHARED') as HTMLInputElement
    expect(sharedBox.disabled).toBe(true)
    expect(sharedBox.title).toContain('SHARED FROM HOME VENUE')

    const inactiveBox = screen.getByLabelText('SELECT IVY IDLE') as HTMLInputElement
    expect(inactiveBox.disabled).toBe(false)

    fireEvent.click(selectAll)
    expect((screen.getByLabelText('SELECT ALICE ADAMS') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('SELECT BOB BROWN') as HTMLInputElement).checked).toBe(true)
    expect(inactiveBox.checked).toBe(true)
    expect(sharedBox.checked).toBe(false)
    expect(screen.getByText('4 SELECTED')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'BULK EDIT' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'CLEAR SELECTION' }))
    expect(screen.queryByText(/SELECTED$/)).toBeNull()
    expect((screen.getByLabelText('SELECT ALICE ADAMS') as HTMLInputElement).checked).toBe(false)

    fireEvent.click(inactiveBox)
    expect(screen.getByText('1 SELECTED')).toBeTruthy()
  })

  it('respects search and profile filters and prunes hidden selections', async () => {
    mockFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')

    fireEvent.click(screen.getByLabelText('SELECT ALL STAFF'))
    expect(screen.getByText('4 SELECTED')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('SEARCH STAFF'), { target: { value: 'alice' } })
    expect(screen.getByText('ALICE ADAMS')).toBeTruthy()
    expect(screen.queryByText('BOB BROWN')).toBeNull()
    expect(screen.getByText('1 SELECTED')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('SELECT ALL STAFF'))
    expect(screen.queryByText(/SELECTED$/)).toBeNull()
    fireEvent.change(screen.getByLabelText('SEARCH STAFF'), { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'OPERATIONAL' }))
    expect(screen.queryByText('NINA NIGHT')).toBeNull()
    fireEvent.click(screen.getByLabelText('SELECT ALL STAFF'))
    expect(screen.getByText('3 SELECTED')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'ADMIN ACCESS' }))
    expect(screen.getByText('NINA NIGHT')).toBeTruthy()
    expect(screen.queryByText(/SELECTED$/)).toBeNull()
  })

  it('selects each position group independently, excluding shared rows', async () => {
    mockFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')

    const barGroup = screen.getByLabelText('SELECT GROUP BARISTA') as HTMLInputElement
    expect(barGroup.disabled).toBe(false)
    fireEvent.click(barGroup)

    expect((screen.getByLabelText('SELECT ALICE ADAMS') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('SELECT SAM SHARED') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('SELECT BOB BROWN') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('1 SELECTED')).toBeTruthy()

    fireEvent.click(barGroup)
    expect(screen.queryByText(/SELECTED$/)).toBeNull()
  })

  it('allows nothing to be selected under ALL VENUES', async () => {
    mockFetch()
    render(<StaffClient role="ADMIN" sessionVenueId="v1" defaultVenueId="" />)
    await screen.findByText('ALICE ADAMS')

    expect((screen.getByLabelText('SELECT ALICE ADAMS') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('SELECT BOB BROWN') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('SELECT ALL STAFF') as HTMLInputElement).disabled).toBe(true)
    const groupBoxes = screen.getAllByLabelText(/^SELECT GROUP /) as HTMLInputElement[]
    expect(groupBoxes.every((box) => box.disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: 'BULK EDIT' })).toBeNull()
  })
})

describe('StaffClient — bulk edit flow (#708)', () => {
  const ALICE = {
    ...STAFF,
    id: 's1',
    firstName: 'ALICE',
    lastName: 'ADAMS',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    email: 'alice@example.com',
  }
  const BOB = {
    ...STAFF,
    id: 's2',
    firstName: 'BOB',
    lastName: 'BROWN',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    email: 'bob@example.com',
  }
  const BULK_OPTIONS = [
    { id: 'd1', name: 'BAR', venueId: 'v1' },
    { id: 'd2', name: 'KITCHEN', venueId: 'v1' },
  ]
  const BULK_POSITIONS = [
    { id: 'p1', name: 'BARISTA', venueId: 'v1', departmentId: 'd1', departmentIds: ['d1'], hourlyRate: 25 },
  ]
  const BULK_ROLES = [{ id: 'r1', venueId: 'v1', name: 'MANAGER' }]
  const BULK_PROFILES = [{ id: 'wp1', venueId: 'v1', name: 'KITCHEN' }]

  function mockFetchBulk(bulkResponse: () => { ok: boolean; status?: number; body: unknown }) {
    const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = []
    let staffRows: unknown[] = [ALICE, BOB]
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      calls.push({ url, method: init?.method ?? 'GET', body })
      if (url === '/api/admin/staff/bulk') {
        const { ok, status, body: responseBody } = bulkResponse()
        return { ok, status: status ?? (ok ? 200 : 422), json: async () => responseBody } as Response
      }
      if (url.startsWith('/api/admin/staff')) return jsonResponse(staffRows)
      if (url.startsWith('/api/admin/venues')) {
        return jsonResponse([{ id: 'v1', name: 'MAIN' }, { id: 'v2', name: 'OTHER' }])
      }
      if (url.startsWith('/api/admin/departments')) return jsonResponse(BULK_OPTIONS)
      if (url.startsWith('/api/admin/positions')) return jsonResponse(BULK_POSITIONS)
      if (url.startsWith('/api/admin/access-roles')) return jsonResponse(BULK_ROLES)
      if (url.startsWith('/api/admin/worker-profiles')) return jsonResponse(BULK_PROFILES)
      return jsonResponse([])
    })
    return { calls, setStaffRows: (rows: unknown[]) => { staffRows = rows } }
  }

  function selectByLabel(label: string): HTMLSelectElement {
    const labelEl = screen.getByText(label, { selector: 'label' })
    return labelEl.parentElement!.querySelector('select') as HTMLSelectElement
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens the modal from the bulk bar, posts the change and reloads/clears on full success', async () => {
    const { calls } = mockFetchBulk(() => ({
      ok: true,
      body: {
        ok: true,
        applied: 1,
        failed: 0,
        results: [{ id: 's1', name: 'ALICE ADAMS', ok: true }],
      },
    }))
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')

    fireEvent.click(screen.getByLabelText('SELECT ALICE ADAMS'))
    expect(screen.getByText('1 SELECTED')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'BULK EDIT' }))
    expect(screen.getByText('BULK EDIT STAFF')).toBeTruthy()

    fireEvent.change(selectByLabel('Status'), { target: { value: 'INACTIVE' } })
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => {
      const post = calls.find((call) => call.url === '/api/admin/staff/bulk')
      expect(post).toBeTruthy()
      expect(post!.method).toBe('POST')
      expect(post!.body).toEqual({ venueId: 'v1', staffIds: ['s1'], isActive: false })
    })
    await waitFor(() => {
      expect(screen.queryByText('BULK EDIT STAFF')).toBeNull()
      expect(screen.queryByText(/SELECTED$/)).toBeNull()
    })
    expect(calls.filter((call) => call.url === '/api/admin/staff?venueId=v1').length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the modal open and only the failed people selected on partial failure', async () => {
    const { calls } = mockFetchBulk(() => ({
      ok: true,
      body: {
        ok: false,
        applied: 1,
        failed: 1,
        results: [
          { id: 's1', name: 'ALICE ADAMS', ok: true },
          { id: 's2', name: 'BOB BROWN', ok: false, error: 'CANNOT GRANT PERMISSIONS YOU DO NOT HOLD' },
        ],
      },
    }))
    render(<StaffClient role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('ALICE ADAMS')

    fireEvent.click(screen.getByLabelText('SELECT ALL STAFF'))
    expect(screen.getByText('2 SELECTED')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'BULK EDIT' }))
    fireEvent.change(selectByLabel('Status'), { target: { value: 'INACTIVE' } })
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await screen.findByText('1 UPDATED · 1 FAILED')
    expect(screen.getByText('CANNOT GRANT PERMISSIONS YOU DO NOT HOLD')).toBeTruthy()
    expect(screen.getByText('BULK EDIT STAFF')).toBeTruthy()
    expect((screen.getByLabelText('SELECT ALICE ADAMS') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('SELECT BOB BROWN') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('1 SELECTED')).toBeTruthy()
    expect(calls.filter((call) => call.url === '/api/admin/staff/bulk')).toHaveLength(1)
  })
})
