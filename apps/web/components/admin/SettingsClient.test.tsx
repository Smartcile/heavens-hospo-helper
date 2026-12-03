import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  params: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => mocks.params,
}))

import { SettingsClient } from '@/components/admin/SettingsClient'

const props = { staffId: 's1', role: 'ADMIN', sessionVenueId: 'v1', defaultVenueId: 'v1', venueIsDemo: false }

describe('SettingsClient tabs', () => {
  beforeEach(() => {
    mocks.push.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url.includes('/api/admin/venues')) return res([{ id: 'v1', name: 'TEST VENUE' }])
      return res([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the settings tab labels with GENERAL active by default', () => {
    render(<SettingsClient {...props} />)
    for (const label of ['GENERAL', 'STRUCTURE', 'UNITS OF MEASURE', 'SUPPLIERS', 'QR CODES', 'SWIFT POS', 'FILES', 'UPDATES']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    expect(screen.queryByRole('button', { name: 'SYNC' })).toBeNull()
    // Floor plans moved to Events → Rooms & Plans.
    expect(screen.queryByRole('button', { name: 'FLOOR PLANS' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('hides the admin-only FILES tab from managers', () => {
    mocks.params = new URLSearchParams('tab=files')
    render(<SettingsClient {...props} role="MANAGER" />)
    expect(screen.queryByRole('button', { name: 'FILES' })).toBeNull()
    // A manager landing on ?tab=files falls back to the GENERAL tab.
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('hides the admin-only UPDATES tab from managers', () => {
    mocks.params = new URLSearchParams('tab=updates')
    render(<SettingsClient {...props} role="MANAGER" />)
    expect(screen.queryByRole('button', { name: 'UPDATES' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('no longer exposes a FLOOR PLANS tab', () => {
    mocks.params = new URLSearchParams('tab=floorplans')
    render(<SettingsClient {...props} role="MANAGER" grantedAreas={['compliance']} />)
    expect(screen.queryByRole('button', { name: 'FLOOR PLANS' })).toBeNull()
    // Landing on ?tab=floorplans falls back to GENERAL.
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('lets a floorplans-granted manager still open settings (fallback to GENERAL)', () => {
    mocks.params = new URLSearchParams('tab=floorplans')
    render(<SettingsClient {...props} role="MANAGER" grantedAreas={['floorplans']} />)
    expect(screen.queryByRole('button', { name: 'FLOOR PLANS' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('generates a readable floor PIN in both fields', () => {
    render(<SettingsClient {...props} />)
    const inputs = screen.getAllByPlaceholderText('••••') as HTMLInputElement[]
    expect(inputs).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'GENERATE' }))

    expect(inputs[0].value).toMatch(/^\d{4}$/)
    expect(inputs[1].value).toBe(inputs[0].value)
    // The field is masked, so the generated value must also be shown in plain text.
    const visible = screen.getByText(/GENERATED PIN:/)
    expect(visible.textContent).toContain(inputs[0].value)
  })

  it('switching a tab pushes the settings URL', () => {
    render(<SettingsClient {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'SWIFT POS' }))
    expect(mocks.push).toHaveBeenCalledWith('/admin/settings?tab=swiftpos', { scroll: false })
  })

  it('mounts the UOMS tab from the URL', async () => {
    mocks.params = new URLSearchParams('tab=uoms')
    render(<SettingsClient {...props} />)
    expect((await screen.findAllByText('UNITS OF MEASURE')).length).toBeGreaterThan(0)
  })

  it('shows the ROOMS tab and mounts it from the URL', async () => {
    mocks.params = new URLSearchParams('tab=rooms')
    render(<SettingsClient {...props} />)
    expect(screen.getByRole('button', { name: 'ROOMS' })).toBeTruthy()
    expect(await screen.findByText(/A ROOM IS A PHYSICAL EVENT SPACE/)).toBeTruthy()
  })

  it('hides ROOMS from a manager without the team grant', () => {
    mocks.params = new URLSearchParams('tab=rooms')
    render(<SettingsClient {...props} role="MANAGER" grantedAreas={['compliance']} />)
    expect(screen.queryByRole('button', { name: 'ROOMS' })).toBeNull()
    // Landing on the hidden tab falls back to GENERAL.
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('hides ROOMS from a floorplans-only manager (the area APIs need team.roster)', () => {
    mocks.params = new URLSearchParams('tab=rooms')
    render(<SettingsClient {...props} role="MANAGER" grantedAreas={['floorplans']} />)
    expect(screen.queryByRole('button', { name: 'ROOMS' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('shows ROOMS to a manager with the team grant', () => {
    render(<SettingsClient {...props} role="MANAGER" grantedAreas={['team']} />)
    expect(screen.getByRole('button', { name: 'ROOMS' })).toBeTruthy()
  })

})

describe('SettingsClient — worker session timeout', () => {
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    loadedRosterUrl: null,
    googleCalendarUrl: null,
    icalFeedUrl: null,
    externalRefreshMinutes: 0,
    availabilityLockDays: 0,
    availabilityCutoff: null,
    availabilityPresets: null,
    workerSessionTimeoutMinutes: 15,
    sharingEnabled: false,
  }

  let fetchMock: ReturnType<typeof installFetchMock>

  function response(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response
  }

  function installFetchMock() {
    return vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'

        if (url === '/api/admin/venues' && method === 'GET') return response([VENUE])
        if (url.startsWith('/api/admin/venues/') && method === 'PUT') {
          const body = JSON.parse(String(init?.body))
          return response({ ...VENUE, ...body })
        }
        if (url.startsWith('/api/admin/calendar-feeds')) {
          return response({ feeds: [], areas: [], floorPlans: [] })
        }
        if (url.startsWith('/api/admin/api-keys')) return response([])
        if (url.startsWith('/api/admin/settings/demo-venue')) return response({ venue: null })
        return response({})
      })
  }

  function workerSessionSection() {
    const heading = screen.getByRole('heading', { name: 'WORKER SESSION' })
    return heading.closest('div') as HTMLElement
  }

  function timeoutInput() {
    return within(workerSessionSection()).getByRole('spinbutton') as HTMLInputElement
  }

  function saveButton() {
    return within(workerSessionSection()).getByRole('button', { name: 'SAVE' })
  }

  function putBodies() {
    return fetchMock.mock.calls
      .filter(
        ([url, init]) =>
          String(url).startsWith('/api/admin/venues/') &&
          (init as RequestInit | undefined)?.method === 'PUT'
      )
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)))
  }

  async function renderSettings() {
    render(<SettingsClient {...props} />)
    await waitFor(() => expect(screen.getByText('WORKER SESSION')).toBeTruthy())
  }

  beforeEach(() => {
    mocks.push.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock = installFetchMock()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects a value outside 5–480 without saving', async () => {
    await renderSettings()

    fireEvent.change(timeoutInput(), { target: { value: '4' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(screen.getByText(/ENTER 5.480 MINUTES/)).toBeTruthy())

    fireEvent.change(timeoutInput(), { target: { value: '481' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(screen.getByText(/ENTER 5.480 MINUTES/)).toBeTruthy())

    expect(putBodies()).toHaveLength(0)
  })

  it('maps a blank or 0 value to null and a valid value to its number', async () => {
    await renderSettings()

    fireEvent.change(timeoutInput(), { target: { value: '120' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(putBodies()).toContainEqual({ workerSessionTimeoutMinutes: 120 })
    )

    fireEvent.change(timeoutInput(), { target: { value: '0' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(putBodies()).toContainEqual({ workerSessionTimeoutMinutes: null })
    )

    fireEvent.change(timeoutInput(), { target: { value: '' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(putBodies()).toContainEqual({ workerSessionTimeoutMinutes: null })
    )
  })

  it('saves the staff comment-delete toggle from the roster availability block', async () => {
    await renderSettings()

    const toggle = screen.getByLabelText('Staff may delete their own availability comments')
    expect(toggle.textContent).toBe('OFF')
    fireEvent.click(toggle)
    expect(toggle.textContent).toBe('ON')

    const heading = screen.getByRole('heading', { name: 'ROSTER AVAILABILITY' })
    const section = heading.closest('div') as HTMLElement
    fireEvent.click(within(section).getByRole('button', { name: 'SAVE' }))

    await waitFor(() =>
      expect(putBodies()).toContainEqual(
        expect.objectContaining({ staffCanDeleteAvailabilityComments: true })
      )
    )
  })
})

describe('SettingsClient — calendar import', () => {
  const LINK = 'https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com'
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    loadedRosterUrl: 'https://loadedhub.com/App/PublicRoster#/roster/main',
    googleCalendarUrl: LINK,
    icalFeedUrl: null,
    calendarImportEnabled: true,
    externalRefreshMinutes: 15,
    availabilityLockDays: 0,
    availabilityCutoff: null,
    availabilityPresets: null,
    workerSessionTimeoutMinutes: 15,
    staffCanDeleteAvailabilityComments: false,
    sharingEnabled: false,
  }

  let fetchMock: ReturnType<typeof installFetchMock>

  function response(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response
  }

  function installFetchMock(venueOverride: Partial<typeof VENUE> = {}) {
    const venue = { ...VENUE, ...venueOverride }
    return vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'

        if (url === '/api/admin/venues' && method === 'GET') return response([venue])
        if (url.startsWith('/api/admin/venues/') && method === 'PUT') {
          const body = JSON.parse(String(init?.body))
          return response({ ...venue, ...body })
        }
        if (url.startsWith('/api/admin/api-keys')) return response([])
        if (url.startsWith('/api/admin/settings/demo-venue')) return response({ venue: null })
        return response({})
      })
  }

  function putBodies() {
    return fetchMock.mock.calls
      .filter(
        ([url, init]) =>
          String(url).startsWith('/api/admin/venues/') &&
          (init as RequestInit | undefined)?.method === 'PUT'
      )
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)))
  }

  beforeEach(() => {
    mocks.push.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock = installFetchMock()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the saved link and the import switch after load', async () => {
    fetchMock.mockRestore()
    fetchMock = installFetchMock({ calendarImportEnabled: false })

    render(<SettingsClient {...props} />)

    expect(await screen.findByDisplayValue(LINK)).toBeTruthy()
    expect(screen.getByLabelText('Calendar import').textContent).toBe('OFF')
  })

  it('saves the toggle and the link together', async () => {
    render(<SettingsClient {...props} />)

    const toggle = await screen.findByLabelText('Calendar import')
    expect(toggle.textContent).toBe('ON')
    fireEvent.click(toggle)
    expect(toggle.textContent).toBe('OFF')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE INTEGRATIONS' }))

    await waitFor(() =>
      expect(putBodies()).toContainEqual({
        loadedRosterUrl: VENUE.loadedRosterUrl,
        googleCalendarUrl: LINK,
        calendarImportEnabled: false,
        externalRefreshMinutes: 15,
      })
    )
  })

  it('confirms, clears the link and keeps the import flag in the remove payload', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SettingsClient {...props} />)

    await screen.findByDisplayValue(LINK)
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE GOOGLE CALENDAR LINK' }))

    await waitFor(() =>
      expect(putBodies()).toContainEqual({
        loadedRosterUrl: VENUE.loadedRosterUrl,
        googleCalendarUrl: '',
        calendarImportEnabled: true,
        externalRefreshMinutes: 15,
      })
    )
    expect(confirmSpy).toHaveBeenCalled()
    expect(screen.queryByDisplayValue(LINK)).toBeNull()
    expect(screen.getByText('LINK REMOVED')).toBeTruthy()
  })

  it('keeps the link when the remove confirm is cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<SettingsClient {...props} />)

    await screen.findByDisplayValue(LINK)
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE GOOGLE CALENDAR LINK' }))

    expect(putBodies()).toHaveLength(0)
    expect(screen.getByDisplayValue(LINK)).toBeTruthy()
  })
})
