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
          (option) => option.textContent === 'SHARED EVENT PIN',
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

  it('calls the dedicated kiosk PIN route and shows the raw PIN once', async () => {
    render(<FtpFourHourPanel venueId="v1" role="ADMIN" />)

    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))
    fetchMock.mockResolvedValueOnce(jsonResponse({ pin: '778899', hint: '99' }))

    fireEvent.click(screen.getByRole('button', { name: 'ROTATE EVENT PIN' }))

    expect(await screen.findByText('NEW EVENT PIN — SHOWN ONCE')).toBeInTheDocument()
    expect(screen.getByText('778899')).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[1]
    expect(String(url)).toContain('/api/admin/parking/ftp/types/t1/kiosk-pin')
    expect(JSON.parse(String(init.body))).toEqual({ venueId: 'v1' })
  })
})
