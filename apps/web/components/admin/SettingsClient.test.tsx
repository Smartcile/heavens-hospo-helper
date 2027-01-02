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
    for (const label of ['GENERAL', 'STRUCTURE', 'QR CODES', 'SWIFT POS', 'FILES', 'UPDATES']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    expect(screen.queryByRole('button', { name: 'SYNC' })).toBeNull()
    // Floor plans moved to Events → Rooms & Plans.
    expect(screen.queryByRole('button', { name: 'FLOOR PLANS' })).toBeNull()
    // Units of measure moved to Ops → Inventory & Stocktake → UNITS OF MEASURE.
    expect(screen.queryByRole('button', { name: 'UNITS OF MEASURE' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('no longer exposes a SUPPLIERS tab and falls back to GENERAL', () => {
    mocks.params = new URLSearchParams('tab=suppliers')
    render(<SettingsClient {...props} />)
    expect(screen.queryByRole('button', { name: 'SUPPLIERS' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
  })

  it('no longer exposes a UNITS OF MEASURE tab and falls back to GENERAL', () => {
    mocks.params = new URLSearchParams('tab=uoms')
    render(<SettingsClient {...props} />)
    expect(screen.queryByRole('button', { name: 'UNITS OF MEASURE' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'UNITS OF MEASURE' })).toBeNull()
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

  it('shows FTP to an admin and to an unrestricted manager', () => {
    render(<SettingsClient {...props} />)
    expect(screen.getByRole('button', { name: 'FTP' })).toBeTruthy()

    render(<SettingsClient {...props} role="MANAGER" canManageFtp />)
    expect(screen.getAllByRole('button', { name: 'FTP' }).length).toBeGreaterThan(0)
  })

  it('hides FTP from a restricted manager and falls back to GENERAL', () => {
    mocks.params = new URLSearchParams('tab=ftp')
    render(<SettingsClient {...props} role="MANAGER" canManageFtp={false} />)
    expect(screen.queryByRole('button', { name: 'FTP' })).toBeNull()
    expect(screen.getByText('INTEGRATIONS')).toBeTruthy()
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

  it('saves the quick pick preset sections from the roster availability block', async () => {
    await renderSettings()

    const heading = screen.getByRole('heading', { name: 'ROSTER AVAILABILITY' })
    const section = heading.closest('div') as HTMLElement
    fireEvent.change(within(section).getByLabelText('Section name'), {
      target: { value: 'STANDARD DAY' },
    })
    fireEvent.click(within(section).getByRole('button', { name: 'SAVE' }))

    await waitFor(() =>
      expect(putBodies()).toContainEqual(
        expect.objectContaining({
          availabilityPresets: {
            sections: [
              expect.objectContaining({
                name: 'STANDARD DAY',
                audience: 'BOTH',
                presets: expect.arrayContaining([
                  expect.objectContaining({ key: 'MORNING', label: 'MORNING' }),
                ]),
              }),
            ],
          },
        })
      )
    )
  })
})

describe('SettingsClient — licence notification emails (#417)', () => {
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    loadedRosterUrl: null,
    googleCalendarUrl: null,
    icalFeedUrl: null,
    calendarImportEnabled: true,
    externalRefreshMinutes: 0,
    availabilityLockDays: 0,
    availabilityCutoff: null,
    availabilityPresets: null,
    workerSessionTimeoutMinutes: 15,
    staffCanDeleteAvailabilityComments: false,
    sharingEnabled: false,
    sellsAlcohol: false,
    dlcNotificationEmail: 'dlc@old.org',
    policeNotificationEmail: null,
  }

  function response(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response
  }

  function installFetchMock(
    putResponse: { status: number; body: unknown },
    venueOverrides: Record<string, unknown> = {},
  ) {
    const storedVenue = { ...VENUE, ...venueOverrides }
    return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/admin/venues' && method === 'GET') return response([storedVenue])
      if (url.startsWith('/api/admin/venues/') && method === 'PUT') {
        const body = JSON.parse(String(init?.body))
        if (putResponse.status >= 400) return response(putResponse.body, putResponse.status)
        return response({ ...storedVenue, ...body })
      }
      if (url.startsWith('/api/admin/api-keys')) return response([])
      if (url.startsWith('/api/admin/settings/demo-venue')) return response({ venue: null })
      return response({})
    })
  }

  function section() {
    const heading = screen.getByRole('heading', { name: 'ALCOHOL / LICENSING' })
    return heading.closest('div') as HTMLElement
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads and saves the DLC and police notification emails', async () => {
    const fetchMock = installFetchMock({ status: 200, body: {} })
    render(<SettingsClient {...props} />)
    await screen.findByText('ALCOHOL / LICENSING')

    const dlcInput = within(section()).getByLabelText('DLC notification email') as HTMLInputElement
    const policeInput = within(section()).getByLabelText('Police notification email') as HTMLInputElement
    await waitFor(() => expect(dlcInput.value).toBe('dlc@old.org'))
    expect(policeInput.value).toBe('')

    fireEvent.change(dlcInput, { target: { value: 'dlc@new.org' } })
    fireEvent.change(policeInput, { target: { value: 'police@example.org' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        sellsAlcohol: false,
        dlcNotificationEmail: 'dlc@new.org',
        policeNotificationEmail: 'police@example.org',
        alcoholContactPhone: '',
        alcoholContactFax: '',
        alcoholSignatoryName: '',
        alcoholSignatoryPosition: '',
      })
    })
    expect(await within(section()).findByText('SAVED')).toBeTruthy()
  })

  it('saves the sellsAlcohol toggle together with the emails in one save', async () => {
    const fetchMock = installFetchMock({ status: 200, body: {} })
    render(<SettingsClient {...props} />)
    await screen.findByText('ALCOHOL / LICENSING')

    const toggle = within(section()).getByLabelText('Sells alcohol')
    expect(toggle.textContent).toBe('OFF')
    fireEvent.click(toggle)
    expect(toggle.textContent).toBe('ON')
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        sellsAlcohol: true,
        dlcNotificationEmail: 'dlc@old.org',
        policeNotificationEmail: '',
        alcoholContactPhone: '',
        alcoholContactFax: '',
        alcoholSignatoryName: '',
        alcoholSignatoryPosition: '',
      })
    })
  })

  it('loads and saves the council form contact/signatory fields in the same save', async () => {
    const fetchMock = installFetchMock(
      { status: 200, body: {} },
      {
        alcoholContactPhone: '09 111 2222',
        alcoholContactFax: '09 111 2223',
        alcoholSignatoryName: 'JANE LICENSEE',
        alcoholSignatoryPosition: 'DIRECTOR',
      },
    )
    render(<SettingsClient {...props} />)
    await screen.findByText('ALCOHOL / LICENSING')

    const phone = within(section()).getByLabelText('Alcohol contact phone') as HTMLInputElement
    const fax = within(section()).getByLabelText('Alcohol contact fax') as HTMLInputElement
    const name = within(section()).getByLabelText('Alcohol signatory name') as HTMLInputElement
    const position = within(section()).getByLabelText('Alcohol signatory position') as HTMLInputElement
    await waitFor(() => expect(phone.value).toBe('09 111 2222'))
    expect(fax.value).toBe('09 111 2223')
    expect(name.value).toBe('JANE LICENSEE')
    expect(position.value).toBe('DIRECTOR')

    fireEvent.change(phone, { target: { value: '09 999 0000' } })
    fireEvent.change(fax, { target: { value: '' } })
    fireEvent.change(name, { target: { value: 'NEW SIGNATORY' } })
    fireEvent.change(position, { target: { value: 'PARTNER' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        sellsAlcohol: false,
        dlcNotificationEmail: 'dlc@old.org',
        policeNotificationEmail: '',
        alcoholContactPhone: '09 999 0000',
        alcoholContactFax: '',
        alcoholSignatoryName: 'NEW SIGNATORY',
        alcoholSignatoryPosition: 'PARTNER',
      })
    })
    expect(await within(section()).findByText('SAVED')).toBeTruthy()
  })

  it('shows the server validation error instead of claiming success', async () => {
    installFetchMock({
      status: 422,
      body: { error: 'DLC NOTIFICATION EMAIL IS NOT A VALID EMAIL' },
    })
    render(<SettingsClient {...props} />)
    await screen.findByText('ALCOHOL / LICENSING')
    fireEvent.change(within(section()).getByLabelText('DLC notification email'), {
      target: { value: 'bad-email' },
    })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))
    expect(await within(section()).findByText('DLC NOTIFICATION EMAIL IS NOT A VALID EMAIL')).toBeTruthy()
  })

  it('loads and saves the worker food-safety screen toggle', async () => {
    const fetchMock = installFetchMock({ status: 200, body: {} })
    render(<SettingsClient {...props} />)
    await screen.findByText('WORKER FOOD SAFETY')
    const heading = screen.getByRole('heading', { name: 'WORKER FOOD SAFETY' })
    const box = heading.closest('div') as HTMLElement
    const toggle = within(box).getByLabelText('Worker food safety screen')
    expect(toggle.textContent).toBe('OFF')

    fireEvent.click(toggle)
    expect(toggle.textContent).toBe('ON')
    fireEvent.click(within(box).getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' && (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        workerFoodSafetyEnabled: true,
      })
    })
    expect(await within(box).findByText('SAVED')).toBeTruthy()
  })
})

describe('SettingsClient — backup download & restore', () => {
  function response(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers[name] ?? null },
      json: async () => body,
      blob: async () => new Blob(['{}']),
    } as unknown as Response
  }

  beforeEach(() => {
    mocks.push.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:backup'), configurable: true, writable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true, writable: true })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('warns when some tables failed to export', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/backup')) {
        return response({}, 200, {
          'Content-Disposition': 'attachment; filename="hospo-ops-backup-2026-12-09.json"',
          'X-Backup-Failed-Tables': '3',
        })
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    render(<SettingsClient {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'DOWNLOAD BACKUP' }))

    const warning = await screen.findByText('DOWNLOADED — WARNING: 3 TABLES FAILED')
    expect(warning.className).toContain('text-warning')
    expect(warning.className).not.toContain('text-success')
  })

  it('reports the tables and uploads a restore could not write', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/backup/restore') {
        return response({
          success: true,
          models: 1,
          restored: ['Venue'],
          failed: [{ model: 'Task', error: 'x' }],
          uploads: { written: 1, skipped: [], failed: ['blocked'] },
        })
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    const { container } = render(<SettingsClient {...props} />)
    const input = container.querySelector('input[type="file"][accept=".json"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{}'], 'backup.json')] } })
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM RESTORE — REPLACE ALL DATA' }))
    fireEvent.click(screen.getByRole('button', { name: 'RESTORE DATABASE' }))

    await waitFor(() =>
      expect(screen.getByText('RESTORED 1 TABLES · FAILED: Task · 1 UPLOADS FAILED')).toBeTruthy()
    )
    expect(screen.getByText('Task: x')).toBeTruthy()
  })

  it('defaults to replace, renders the destructive warning and sends mode=replace', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/backup/restore') {
        return response(
          {
            error: 'RESTORE FAILED — NO TABLES RESTORED',
            failed: [
              { model: 'Task', error: 'null value in column "updatedAt"' },
              { model: 'Staff', error: 'duplicate key value violates unique constraint' },
            ],
          },
          500,
        )
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    const { container } = render(<SettingsClient {...props} />)
    const input = container.querySelector('input[type="file"][accept=".json"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{}'], 'backup.json')] } })
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM RESTORE — REPLACE ALL DATA' }))

    expect(
      screen.getByText(/THIS ERASES ALL EXISTING DATA FIRST/),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'RESTORE DATABASE' }))

    expect(await screen.findByText('RESTORE FAILED — NO TABLES RESTORED')).toBeTruthy()
    expect(await screen.findByText('Task: null value in column "updatedAt"')).toBeTruthy()
    expect(screen.getByText('Staff: duplicate key value violates unique constraint')).toBeTruthy()
    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByRole('button', { name: 'RESTORE DATABASE' })).toBeTruthy()

    const restoreCall = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/admin/backup/restore')
    const body = (restoreCall?.[1] as RequestInit).body as FormData
    expect(body.get('mode')).toBe('replace')
    expect(body.get('file')).toBeTruthy()
  })

  it('clears the loading state on a non-JSON error body', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/backup/restore') {
        return {
          ok: false,
          status: 500,
          json: async () => {
            throw new Error('Unexpected token < in JSON')
          },
        } as unknown as Response
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    const { container } = render(<SettingsClient {...props} />)
    const input = container.querySelector('input[type="file"][accept=".json"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{}'], 'backup.json')] } })
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM RESTORE — REPLACE ALL DATA' }))
    fireEvent.click(screen.getByRole('button', { name: 'RESTORE DATABASE' }))

    expect(await screen.findByText('RESTORE FAILED (HTTP 500)')).toBeTruthy()
    expect(screen.queryByText('LOADING')).toBeNull()
    expect(screen.getByRole('button', { name: 'RESTORE DATABASE' })).toBeTruthy()
  })

  it('sends mode=merge and reports skipped rows when MERGE is selected', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/backup/restore') {
        return response({
          success: true,
          mode: 'merge',
          models: 2,
          restored: ['Venue', 'Task'],
          failed: [],
          skipped: [{ model: 'Staff', skipped: 2 }],
          warnings: ['FK METADATA UNAVAILABLE — RESTORED IN BACKUP ORDER'],
        })
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    const { container } = render(<SettingsClient {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'MERGE' }))
    const input = container.querySelector('input[type="file"][accept=".json"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{}'], 'backup.json')] } })
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM RESTORE — ADDS MISSING ROWS' }))

    expect(screen.getByText(/THIS ADDS MISSING ROWS BY ID/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'RESTORE DATABASE' }))

    expect(await screen.findByText('Staff: SKIPPED 2 ROWS')).toBeTruthy()
    expect(screen.getByText('FK METADATA UNAVAILABLE — RESTORED IN BACKUP ORDER')).toBeTruthy()
    const restoreCall = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/admin/backup/restore')
    const body = (restoreCall?.[1] as RequestInit).body as FormData
    expect(body.get('mode')).toBe('merge')
  })

  it('reports a successful replace result without the re-seeding recommendation', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/admin/backup/restore') {
        return response({
          success: true,
          mode: 'replace',
          models: 2,
          restored: ['Venue', 'Task'],
          failed: [],
          skipped: [],
          rowsRestored: 7,
          warnings: ['FK CYCLE — APPENDED IN BACKUP ORDER: A'],
        })
      }
      if (url.includes('/api/admin/venues')) return response([{ id: 'v1', name: 'TEST VENUE' }])
      return response([])
    })

    const { container } = render(<SettingsClient {...props} />)
    const input = container.querySelector('input[type="file"][accept=".json"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{}'], 'backup.json')] } })
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM RESTORE — REPLACE ALL DATA' }))
    fireEvent.click(screen.getByRole('button', { name: 'RESTORE DATABASE' }))

    expect(await screen.findByText('RESTORED 2 TABLES')).toBeTruthy()
    expect(screen.queryByText(/RE-SEEDING RECOMMENDED/)).toBeNull()
    expect(screen.getByText('FK CYCLE — APPENDED IN BACKUP ORDER: A')).toBeTruthy()
  })
})

describe('SettingsClient — calendar import', () => {
  const LINK = 'https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com'
  const ICAL = 'https://example.com/legacy.ics'
  interface TestVenue {
    id: string
    name: string
    loadedRosterUrl: string | null
    googleCalendarUrl: string | null
    icalFeedUrl: string | null
    calendarImportEnabled: boolean
    externalRefreshMinutes: number
    availabilityLockDays: number
    availabilityCutoff: unknown
    availabilityPresets: unknown
    workerSessionTimeoutMinutes: number | null
    staffCanDeleteAvailabilityComments: boolean
    sharingEnabled: boolean
  }
  const VENUE: TestVenue = {
    id: 'v1',
    name: 'TEST VENUE',
    loadedRosterUrl: 'https://loadedhub.com/App/PublicRoster#/roster/main',
    googleCalendarUrl: LINK,
    icalFeedUrl: ICAL,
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

  function installFetchMock(
    venueOverride: Partial<TestVenue> = {},
    extraVenue?: Partial<TestVenue>
  ) {
    const venue = { ...VENUE, ...venueOverride }
    const venues = extraVenue ? [venue, { ...VENUE, ...extraVenue }] : [venue]
    return vi
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'

        if (url === '/api/admin/venues' && method === 'GET') return response(venues)
        if (url.startsWith('/api/admin/venues/') && method === 'PUT') {
          const id = url.split('/').pop()
          const target = venues.find((v) => v.id === id) ?? venue
          const body = JSON.parse(String(init?.body))
          return response({ ...target, ...body })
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

  it('renders the saved links and the import switch after load', async () => {
    fetchMock.mockRestore()
    fetchMock = installFetchMock({ calendarImportEnabled: false })

    render(<SettingsClient {...props} />)

    expect(await screen.findByDisplayValue(LINK)).toBeTruthy()
    expect(screen.getByText(ICAL)).toBeTruthy()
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

  it('confirms, clears both links and keeps the import flag in the remove payload', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SettingsClient {...props} />)

    await screen.findByDisplayValue(LINK)
    expect(screen.getByText(ICAL)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE GOOGLE CALENDAR LINK' }))

    await waitFor(() =>
      expect(putBodies()).toContainEqual({
        loadedRosterUrl: VENUE.loadedRosterUrl,
        googleCalendarUrl: '',
        icalFeedUrl: '',
        calendarImportEnabled: true,
        externalRefreshMinutes: 15,
      })
    )
    expect(confirmSpy).toHaveBeenCalled()
    expect(screen.queryByDisplayValue(LINK)).toBeNull()
    expect(screen.queryByText(ICAL)).toBeNull()
    expect(screen.getByText('LINK REMOVED')).toBeTruthy()
  })

  it('does not resurrect removed links when switching venue away and back', async () => {
    fetchMock.mockRestore()
    fetchMock = installFetchMock({}, { id: 'v2', name: 'OTHER VENUE', googleCalendarUrl: null, icalFeedUrl: null })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SettingsClient {...props} />)

    await screen.findByDisplayValue(LINK)
    fireEvent.click(screen.getByRole('button', { name: 'REMOVE GOOGLE CALENDAR LINK' }))
    await waitFor(() => expect(screen.getByText('LINK REMOVED')).toBeTruthy())

    const section = screen.getByText('INTEGRATIONS').closest('div') as HTMLElement
    const venueSelect = within(section).getAllByRole('combobox')[0] as HTMLSelectElement

    fireEvent.change(venueSelect, { target: { value: 'v2' } })
    await waitFor(() => expect(screen.queryByDisplayValue(LINK)).toBeNull())
    fireEvent.change(venueSelect, { target: { value: 'v1' } })

    await waitFor(() => expect(screen.queryByDisplayValue(LINK)).toBeNull())
    expect(screen.queryByText(ICAL)).toBeNull()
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

describe('SettingsClient — food safety temperature picker (#498)', () => {
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    loadedRosterUrl: null,
    googleCalendarUrl: null,
    icalFeedUrl: null,
    calendarImportEnabled: true,
    externalRefreshMinutes: 0,
    availabilityLockDays: 0,
    availabilityCutoff: null,
    availabilityPresets: null,
    workerSessionTimeoutMinutes: 15,
    staffCanDeleteAvailabilityComments: false,
    sharingEnabled: false,
    foodSafetyTemperaturePicker: null as unknown,
  }

  function response(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response
  }

  function installFetchMock(
    venueOverrides: Record<string, unknown> = {},
    putStatus = 200,
    putError?: string,
  ) {
    const storedVenue = { ...VENUE, ...venueOverrides }
    return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/admin/venues' && method === 'GET') return response([storedVenue])
      if (url.startsWith('/api/admin/venues/') && method === 'PUT') {
        const body = JSON.parse(String(init?.body))
        if (putStatus >= 400) return response({ error: putError ?? 'SAVE FAILED' }, putStatus)
        return response({ ...storedVenue, ...body })
      }
      if (url.startsWith('/api/admin/api-keys')) return response([])
      if (url.startsWith('/api/admin/settings/demo-venue')) return response({ venue: null })
      return response({})
    })
  }

  function section() {
    const heading = screen.getByRole('heading', { name: 'FOOD SAFETY TEMPERATURE' })
    return heading.closest('div') as HTMLElement
  }

  beforeEach(() => {
    mocks.push.mockClear()
    mocks.params = new URLSearchParams()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the defaults and saves the four GENERAL fields', async () => {
    const fetchMock = installFetchMock()
    render(<SettingsClient {...props} />)
    await screen.findByText('FOOD SAFETY TEMPERATURE')

    const def = within(section()).getByLabelText('Default temperature') as HTMLInputElement
    const min = within(section()).getByLabelText('Minimum temperature') as HTMLInputElement
    const max = within(section()).getByLabelText('Maximum temperature') as HTMLInputElement
    const step = within(section()).getByLabelText('Temperature step') as HTMLInputElement
    expect(def.value).toBe('4.5')
    expect(min.value).toBe('0')
    expect(max.value).toBe('10')
    expect(step.value).toBe('0.5')

    fireEvent.change(def, { target: { value: '2.5' } })
    fireEvent.change(min, { target: { value: '1' } })
    fireEvent.change(max, { target: { value: '6' } })
    fireEvent.change(step, { target: { value: '0.25' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venues/v1' &&
          (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        foodSafetyTemperaturePicker: { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 },
      })
    })
    expect(await within(section()).findByText('SAVED')).toBeTruthy()
  })

  it('shows the saved venue values on load', async () => {
    installFetchMock({
      foodSafetyTemperaturePicker: { defaultC: 3, minC: 1, maxC: 5, stepC: 0.5 },
    })
    render(<SettingsClient {...props} />)
    await screen.findByText('FOOD SAFETY TEMPERATURE')
    await waitFor(() =>
      expect((within(section()).getByLabelText('Default temperature') as HTMLInputElement).value).toBe('3'),
    )
    expect((within(section()).getByLabelText('Minimum temperature') as HTMLInputElement).value).toBe('1')
    expect((within(section()).getByLabelText('Maximum temperature') as HTMLInputElement).value).toBe('5')
    expect((within(section()).getByLabelText('Temperature step') as HTMLInputElement).value).toBe('0.5')
  })

  it('blocks invalid values client-side and surfaces a server error', async () => {
    const fetchMock = installFetchMock({}, 422, 'TEMPERATURE PICKER DEFAULT MUST BE WITHIN MIN AND MAX')
    render(<SettingsClient {...props} />)
    await screen.findByText('FOOD SAFETY TEMPERATURE')

    const def = within(section()).getByLabelText('Default temperature') as HTMLInputElement
    const min = within(section()).getByLabelText('Minimum temperature') as HTMLInputElement

    fireEvent.change(def, { target: { value: '' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))
    expect(await within(section()).findByText('ENTER NUMBERS FOR DEFAULT, MIN, MAX AND STEP')).toBeTruthy()

    fireEvent.change(def, { target: { value: '4.5' } })
    fireEvent.change(min, { target: { value: '20' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))
    expect(await within(section()).findByText('MIN MUST BE BELOW MAX')).toBeTruthy()

    fireEvent.change(min, { target: { value: '0' } })
    fireEvent.click(within(section()).getByRole('button', { name: 'SAVE' }))
    expect(
      await within(section()).findByText('TEMPERATURE PICKER DEFAULT MUST BE WITHIN MIN AND MAX'),
    ).toBeTruthy()
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).startsWith('/api/admin/venues/') &&
          (init as RequestInit | undefined)?.method === 'PUT',
      ),
    ).toHaveLength(1)
  })
})

describe('SettingsClient — print branding (#538)', () => {
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    brandName: 'Harbour Bar',
    brandPhone: '09 555 0000',
    brandEmail: 'hello@harbour.nz',
    brandWebsite: 'harbour.nz',
    brandLogoFile: 'print-logo.png',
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

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads and saves brand fields and logo via PUT /api/admin/venues/[id]', async () => {
    const puts: Record<string, unknown>[] = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues' && (init?.method ?? 'GET') === 'GET') return res([VENUE])
      if (url === '/api/admin/venues/v1' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        puts.push(body)
        return res({ ...VENUE, ...body })
      }
      return res([])
    })

    render(<SettingsClient {...props} />)
    expect(screen.getByText('PRINT BRANDING')).toBeTruthy()
    await waitFor(() => {
      expect((screen.getByLabelText('Brand name') as HTMLInputElement).value).toBe('Harbour Bar')
    })
    expect((screen.getByLabelText('Brand phone') as HTMLInputElement).value).toBe('09 555 0000')
    expect((screen.getByLabelText('Brand email') as HTMLInputElement).value).toBe('hello@harbour.nz')
    expect((screen.getByLabelText('Brand website') as HTMLInputElement).value).toBe('harbour.nz')
    expect((screen.getByAltText('Print brand logo') as HTMLImageElement).getAttribute('src')).toBe(
      '/api/upload/print-logo.png',
    )

    fireEvent.change(screen.getByLabelText('Brand name'), { target: { value: 'Harbour' } })
    fireEvent.change(screen.getByLabelText('Brand phone'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PRINT BRANDING' }))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({
      brandName: 'Harbour',
      brandPhone: '',
      brandEmail: 'hello@harbour.nz',
      brandWebsite: 'harbour.nz',
      brandLogoFile: 'print-logo.png',
    })
    expect(await screen.findByText('SAVED')).toBeTruthy()
  })

  it('uploads a logo through /api/admin/print-media and clears it before saving', async () => {
    const puts: Record<string, unknown>[] = []
    const uploads: FormData[] = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues') return res([VENUE])
      if (url.startsWith('/api/admin/print-media') && init?.method === 'POST') {
        uploads.push(init.body as FormData)
        return res({ file: 'print-new-logo.png', url: '/api/upload/print-new-logo.png' })
      }
      if (url === '/api/admin/venues/v1' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        puts.push(body)
        return res({ ...VENUE, ...body })
      }
      return res([])
    })

    render(<SettingsClient {...props} />)
    await waitFor(() => {
      expect((screen.getByLabelText('Brand name') as HTMLInputElement).value).toBe('Harbour Bar')
    })

    const label = screen.getByText('REPLACE LOGO').closest('label') as HTMLLabelElement
    const input = label.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'new-logo.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(uploads).toHaveLength(1))
    expect(uploads[0].get('file')).toBe(file)
    await waitFor(() => {
      expect((screen.getByAltText('Print brand logo') as HTMLImageElement).getAttribute('src')).toBe(
        '/api/upload/print-new-logo.png',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: 'REMOVE LOGO' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PRINT BRANDING' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].brandLogoFile).toBeNull()
  })
})

describe('SettingsClient - review request settings (#537)', () => {
  const VENUE = {
    id: 'v1',
    name: 'TEST VENUE',
    googleReviewUrl: 'https://g.page/r/old',
    reviewRequestCooldownDays: 30,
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

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads and saves the Google review URL + cooldown via PUT /api/admin/venues/[id]', async () => {
    const puts: Record<string, unknown>[] = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues' && (init?.method ?? 'GET') === 'GET') return res([VENUE])
      if (url === '/api/admin/venues/v1' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        puts.push(body)
        return res({ ...VENUE, ...body })
      }
      return res([])
    })

    render(<SettingsClient {...props} />)
    expect(await screen.findByText('REVIEW REQUESTS')).toBeTruthy()
    await waitFor(() => {
      expect((screen.getByLabelText('Google review URL') as HTMLInputElement).value).toBe(
        'https://g.page/r/old',
      )
    })
    expect((screen.getByLabelText('Review request cooldown (days)') as HTMLInputElement).value).toBe(
      '30',
    )

    fireEvent.change(screen.getByLabelText('Google review URL'), {
      target: { value: 'https://g.page/r/new' },
    })
    fireEvent.change(screen.getByLabelText('Review request cooldown (days)'), {
      target: { value: '45' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE REVIEW REQUEST SETTINGS' }))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({
      googleReviewUrl: 'https://g.page/r/new',
      reviewRequestCooldownDays: 45,
    })
    expect(await screen.findByText('SAVED')).toBeTruthy()
  })

  it('treats a blank cooldown as the 30-day default and reflects the saved value', async () => {
    const puts: Record<string, unknown>[] = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/venues' && (init?.method ?? 'GET') === 'GET') return res([VENUE])
      if (url === '/api/admin/venues/v1' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        puts.push(body)
        return res({
          ...VENUE,
          ...body,
          reviewRequestCooldownDays: body.reviewRequestCooldownDays == null ? 30 : body.reviewRequestCooldownDays,
        })
      }
      return res([])
    })

    render(<SettingsClient {...props} />)
    await waitFor(() => {
      expect((screen.getByLabelText('Review request cooldown (days)') as HTMLInputElement).value).toBe(
        '30',
      )
    })
    fireEvent.change(screen.getByLabelText('Review request cooldown (days)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE REVIEW REQUEST SETTINGS' }))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].reviewRequestCooldownDays).toBeNull()
    await waitFor(() => {
      expect((screen.getByLabelText('Review request cooldown (days)') as HTMLInputElement).value).toBe(
        '30',
      )
    })
  })

  it('shows the server 422 validation error inline', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/admin/venues' && (init?.method ?? 'GET') === 'GET') {
        return { ok: true, json: async () => [VENUE] } as Response
      }
      if (url === '/api/admin/venues/v1' && init?.method === 'PUT') {
        return {
          ok: false,
          status: 422,
          json: async () => ({ error: 'GOOGLE REVIEW URL MUST START WITH HTTP:// OR HTTPS://' }),
        } as Response
      }
      return { ok: true, json: async () => [] } as Response
    })

    render(<SettingsClient {...props} />)
    await waitFor(() => {
      expect((screen.getByLabelText('Google review URL') as HTMLInputElement).value).toBe(
        'https://g.page/r/old',
      )
    })
    fireEvent.change(screen.getByLabelText('Google review URL'), {
      target: { value: 'javascript:alert(1)' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE REVIEW REQUEST SETTINGS' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'GOOGLE REVIEW URL MUST START WITH HTTP:// OR HTTPS://',
    )
  })
})
