import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FtpFourHourPanel } from './FtpFourHourPanel'

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: () => null,
}))

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

/** The venue-local today, matching the admin panel's OPEN TODAY helper. */
function todayKey(timezone = 'Pacific/Auckland'): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

const TODAY = todayKey()

const TYPE = {
  id: 't1',
  name: 'EVENT DAY',
  windowLabel: '6 HOURS',
  durationMinutes: 360,
  claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
  claimCode: '12345',
  contactName: null,
  contactEmail: null,
  contactPhone: null,
  useContactEmail: true,
  useContactPhone: true,
  logPlates: true,
  plateRemovalRequiresPin: false,
  showOnKiosk: true,
  adminPinEnabled: false,
  adminPinSet: false,
  adminPinHint: null,
  credentialMode: 'PIN',
  kioskPinSet: true,
  kioskPinHint: '56',
  availableFrom: TODAY,
  availableUntil: TODAY,
  slotLimit: 5,
  slotUsed: 3,
  slotRemaining: 2,
  slotFull: false,
  slotNextFreeAt: null,
  guestEntryEnabled: false,
  guestEntryLabel: null,
  guestEntryPinSet: false,
  guestEntryPinHint: null,
  guestPlateLimitEnabled: false,
  guestPlateLimit: null,
  guestLimit: null,
  guestUsed: 3,
  guestRemaining: null,
  guestFull: false,
  guestNextFreeAt: null,
  guestEntryUrl: '',
  healthCheckMode: 'BROWSER',
  healthPlate: 'STELLA',
  lastCheckAt: null,
  lastCheckOk: null,
  lastCheckMessage: null,
  pipelineCheckAt: null,
  pipelineCheckOk: null,
  pipelineCheckMessage: null,
  sortOrder: 0,
  isActive: true,
  notes: null,
  memberCount: 0,
  claimCount: 4,
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValue(
    jsonResponse({ types: [TYPE], timezone: 'Pacific/Auckland' }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('FtpFourHourPanel', () => {
  it('badges a PIN type, its open window and its shared-slot usage', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    expect(await screen.findByText('EVENT DAY · 6 HOURS')).toBeInTheDocument()
    expect(screen.getByText('PIN ENTRY')).toBeInTheDocument()
    expect(screen.getByText('OPEN TODAY')).toBeInTheDocument()
    expect(screen.getByText(/3\/5 USED · 2 LEFT/)).toBeInTheDocument()
    expect(screen.getByText(/EVENT PIN ••••56/)).toBeInTheDocument()
  })

  it('saves the entry mode, window and slot limit from the editor', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))

    const entryMode = screen
      .getAllByRole('combobox')
      .find((element) =>
        Array.from((element as HTMLSelectElement).options).some(
          (option) => option.textContent === 'KIOSK EVENT PIN',
        ),
      )
    expect(entryMode).toBeTruthy()
    fireEvent.change(entryMode as HTMLSelectElement, { target: { value: 'MEMBER' } })

    const slots = screen.getByDisplayValue('5')
    fireEvent.change(slots, { target: { value: '50' } })

    fireEvent.click(screen.getByRole('button', { name: 'SAVE TYPE' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    const [url, init] = fetchMock.mock.calls[1]
    expect(String(url)).toContain('/api/admin/parking/ftp/types/t1')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({
      venueId: 'v1',
      credentialMode: 'MEMBER',
      availableFrom: TODAY,
      availableUntil: TODAY,
      slotLimit: 50,
    })
  })

  it('saves a manually typed event PIN and shows the raw PIN once', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))
    fireEvent.change(screen.getByPlaceholderText('EVENT PIN'), {
      target: { value: '778899' },
    })
    fetchMock.mockResolvedValueOnce(jsonResponse({ pin: '778899', hint: '99' }))

    fireEvent.click(screen.getByRole('button', { name: 'SAVE EVENT PIN' }))

    expect(
      await screen.findByText('NEW KIOSK EVENT PIN — AN ADMIN CAN REVEAL IT LATER'),
    ).toBeInTheDocument()
    expect(screen.getByText('778899')).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[1]
    expect(String(url)).toContain('/api/admin/parking/ftp/types/t1/kiosk-pin')
    expect(JSON.parse(String(init.body))).toEqual({ venueId: 'v1', pin: '778899' })
  })

  it('clears a previous guest-link PIN banner when the editor is reopened', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))
    fireEvent.change(screen.getByPlaceholderText('CUSTOMER PIN'), {
      target: { value: '556677' },
    })
    fetchMock.mockResolvedValueOnce(jsonResponse({ pin: '556677', hint: '77' }))

    fireEvent.click(screen.getByRole('button', { name: 'SAVE PIN' }))

    expect(
      await screen.findByText('NEW GUEST LINK PIN — AN ADMIN CAN REVEAL IT LATER'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    await waitFor(() => expect(screen.queryByText(/NEW GUEST LINK PIN/)).toBeNull())
  })

  it('GENERATE fills the event PIN without saving', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))
    fireEvent.click(screen.getByRole('button', { name: 'GENERATE EVENT PIN' }))

    const input = screen.getByPlaceholderText('EVENT PIN') as HTMLInputElement
    expect(input.value).toMatch(/^\d{6}$/)
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/kiosk-pin')),
    ).toBe(false)
  })

  it('REVEAL PINS shows the current values and a legacy reset prompt', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)
    expect(await screen.findByText('EVENT DAY · 6 HOURS')).toBeInTheDocument()

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ adminPin: '123456', kioskPin: null, guestEntryPin: null }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'REVEAL PINS' }))

    expect(await screen.findByText('123456')).toBeInTheDocument()
    // The event PIN has a hash but no encrypted copy, so it must tell the admin
    // to set a new one; the customer PIN has never been set.
    expect(screen.getAllByText(/SET A NEW PIN TO REVEAL/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/NOT SET/).length).toBeGreaterThan(0)
    const [url] = fetchMock.mock.calls[1]
    expect(String(url)).toContain('/api/admin/parking/ftp/types/t1/pins?venueId=v1')
  })

  it('offers SOFT LIMIT in the plate log filter and renders it warning-toned', async () => {
    const claim = {
      id: 'claim-1',
      typeId: 't1',
      typeName: 'EVENT DAY',
      memberId: null,
      membershipNumber: null,
      credentialKind: 'EVENT_PIN',
      licensePlate: null,
      contactName: null,
      contactEmail: null,
      contactPhone: null,
      claimCode: '12345',
      status: 'SLOT_LIMIT',
      message: 'THIS PARKING TYPE IS FULL',
      httpStatus: null,
      validFrom: null,
      validUntil: null,
      locations: [],
      evidencePdfPath: null,
      evidenceImagePath: null,
      evidenceHtmlPath: null,
      durationMs: null,
      note: null,
      createdAt: new Date().toISOString(),
    }
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      String(input).includes('/ftp/claims?')
        ? jsonResponse({ claims: [claim], total: 1, timezone: 'Pacific/Auckland' })
        : jsonResponse({ types: [TYPE], timezone: 'Pacific/Auckland' }),
    )

    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)
    fireEvent.click(await screen.findByRole('button', { name: /PLATE LOG/ }))

    const statusFilter = (await screen.findByDisplayValue(
      'ALL STATUSES',
    )) as HTMLSelectElement
    expect(
      Array.from(statusFilter.options).some(
        (option) => option.value === 'SLOT_LIMIT' && option.textContent === 'SOFT LIMIT',
      ),
    ).toBe(true)

    const labels = await screen.findAllByText('SOFT LIMIT')
    const badge = labels.find((element) => element.tagName !== 'OPTION')
    expect(badge?.className).toContain('text-warning')
  })

  it('turns the HEALTH badge red when only the claim pipeline failed', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        types: [
          {
            ...TYPE,
            lastCheckAt: new Date().toISOString(),
            lastCheckOk: true,
            pipelineCheckAt: new Date().toISOString(),
            pipelineCheckOk: false,
            pipelineCheckMessage: 'CLAIM PIPELINE FAILED: database down',
          },
        ],
        timezone: 'Pacific/Auckland',
      }),
    )

    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    const badge = await screen.findByText('HEALTH FAILED')
    expect(badge.className).toContain('text-danger')
  })

  it('has no members editor or health tab — members live in Customers and health is its own section', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)
    expect(await screen.findByText('EVENT DAY · 6 HOURS')).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'HEALTH' })).toBeNull()
    expect(screen.queryByRole('button', { name: '+ ADD MEMBER' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'CHECK NOW' })).toBeNull()
  })

  it('shows the shared-from banner and disables type actions for a shared receiver (#424)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        types: [TYPE],
        timezone: 'Pacific/Auckland',
        shared: true,
        canEdit: false,
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      }),
    )
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    expect(
      await screen.findByText('SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ ADD PARKING TYPE' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'EDIT' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'REVEAL PINS' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'DELETE' })).toBeDisabled()
  })

  it('shows the effective guest limit instead of a missing sub-limit denominator', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        types: [
          {
            ...TYPE,
            guestEntryEnabled: true,
            guestEntryPinSet: true,
            guestPlateLimitEnabled: false,
            guestPlateLimit: null,
            guestLimit: 5,
            guestUsed: 7,
            guestRemaining: 0,
            guestFull: true,
            guestNextFreeAt: null,
          },
        ],
        timezone: 'Pacific/Auckland',
      }),
    )

    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)
    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))

    expect(screen.getByText(/FULL · 7\/5/)).toBeInTheDocument()
    expect(screen.queryByText(/FULL · 7\/—/)).toBeNull()
  })
})
