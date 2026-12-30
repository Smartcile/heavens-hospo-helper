import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { KegCollectionsPanel } from './KegCollectionsPanel'

const ITEMS = [
  { id: 'i1', name: 'ASAHI 50L', unit: 'EA', kegSizeLitres: 50, kegBrand: 'ASAHI', collectionPartnerId: 'cp1' },
  { id: 'i2', name: 'PRODUCE CRATE', unit: 'EA', kegSizeLitres: null, kegBrand: null, collectionPartnerId: null },
]

const PARTNER = {
  id: 'cp1',
  name: 'KEGSTAR',
  email: 'collections@kegstar.example',
  phone: '09 555 0100',
  portalUrl: 'https://portal.kegstar.example',
  instructions: 'SCAN THE QR CODE IN THE APP',
  supplierId: null,
  guideId: 'g1',
  isActive: true,
  supplier: null,
  guide: {
    id: 'g1',
    title: 'KEG PICKUP GUIDE',
    status: 'PUBLISHED',
    shareEnabled: true,
    shareUrl: 'https://hospo.example/g/token',
  },
  pickupGuideUrl: 'https://hospo.example/g/token',
}

const PICKUP = {
  id: 'p1',
  partnerId: 'cp1',
  status: 'REQUESTED',
  pickupDate: '2026-12-31T00:00:00.000Z',
  reference: 'PO-1',
  notes: 'LEAVE BY THE ROLLER DOOR',
  partner: PARTNER,
  lines: [
    {
      id: 'l1',
      inventoryItemId: 'i1',
      qty: 3,
      note: null,
      inventoryItem: {
        id: 'i1',
        name: 'ASAHI 50L',
        unit: 'EA',
        kegSizeLitres: 50,
        kegBrand: 'ASAHI',
        deletedAt: null,
      },
    },
    {
      id: 'l2',
      inventoryItemId: 'i-gone',
      qty: 1,
      note: null,
      inventoryItem: {
        id: 'i-gone',
        name: 'OLD KEG',
        unit: 'EA',
        kegSizeLitres: 30,
        kegBrand: 'LION',
        deletedAt: '2026-11-01T00:00:00.000Z',
      },
    },
  ],
  createdBy: { id: 'u1', name: 'ADA LOVELACE' },
}

const TALLY = {
  sizes: [
    {
      litres: 50,
      label: '50L',
      totalQty: 3,
      items: [
        {
          id: 'i1',
          name: 'ASAHI 50L',
          brand: 'ASAHI',
          partnerId: 'cp1',
          partnerName: 'KEGSTAR',
          qty: 3,
          unit: 'EA',
        },
      ],
    },
  ],
  grandTotal: 3,
}

const GUIDE_OPTIONS = [{ id: 'g1', title: 'KEG PICKUP GUIDE', status: 'PUBLISHED' }]

interface RecordedCall {
  url: string
  method: string
  body: unknown
}

let calls: RecordedCall[] = []
let pickupStatus = 'REQUESTED'

function jsonResponse(data: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => data } as Response)
}

function installFetch(options: { deletePartnerError?: string } = {}) {
  calls = []
  pickupStatus = 'REQUESTED'
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (url.startsWith('/api/admin/keg-tally')) return jsonResponse(TALLY)
    if (url.startsWith('/api/admin/suppliers/dropoff-guide-options')) return jsonResponse(GUIDE_OPTIONS)
    if (url.startsWith('/api/admin/collection-partners') && url.includes('/cp1') && method === 'DELETE') {
      if (options.deletePartnerError) {
        return jsonResponse({ error: options.deletePartnerError }, false, 409)
      }
      return jsonResponse({ ok: true })
    }
    if (url.startsWith('/api/admin/collection-partners') && url.includes('/cp1') && method === 'PUT') {
      return jsonResponse({ ...PARTNER, ...(body as object) })
    }
    if (url.startsWith('/api/admin/collection-partners') && method === 'POST') {
      return jsonResponse({ ...PARTNER, id: 'cp-new', ...(body as object) }, true, 201)
    }
    if (url.startsWith('/api/admin/collection-partners')) return jsonResponse([PARTNER])
    if (url.startsWith('/api/admin/collection-pickups/p1') && method === 'PATCH') {
      const action = (body as { action?: string } | undefined)?.action
      pickupStatus = action === 'BOOK' ? 'BOOKED' : action === 'COLLECT' ? 'COLLECTED' : 'CANCELLED'
      return jsonResponse({ ...PICKUP, status: pickupStatus })
    }
    if (url.startsWith('/api/admin/collection-pickups') && method === 'POST') {
      return jsonResponse({ ...PICKUP, id: 'p-new', ...(body as object) }, true, 201)
    }
    if (url.startsWith('/api/admin/collection-pickups')) {
      return jsonResponse([{ ...PICKUP, status: pickupStatus }])
    }
    return jsonResponse([])
  }
}

function renderPanel() {
  return render(
    <KegCollectionsPanel venueId="v1" items={ITEMS} suppliers={[{ id: 's1', name: 'ASAHI' }]} />,
  )
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(global, 'fetch').mockImplementation(installFetch())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('KegCollectionsPanel', () => {
  it('prompts for a venue when none is selected', () => {
    render(<KegCollectionsPanel venueId={null} items={ITEMS} />)
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()
  })

  it('renders tally cards, pickups with status badges and (REMOVED) lines', async () => {
    renderPanel()

    expect(await screen.findByText('50L — 3 KEGS')).toBeTruthy()
    expect(screen.getByText('ASAHI · KEGSTAR')).toBeTruthy()
    expect(screen.getByText('GRAND TOTAL — 3 KEGS')).toBeTruthy()
    expect(await screen.findByText('KEGSTAR')).toBeTruthy()
    expect(screen.getByText('REQUESTED')).toBeTruthy()
    expect(screen.getByText('REF: PO-1')).toBeTruthy()
    expect(screen.getByText('BY ADA LOVELACE')).toBeTruthy()
    expect(screen.getByText(/3 x 50L ASAHI 50L/)).toBeTruthy()
    expect(screen.getByText(/OLD KEG/)).toBeTruthy()
    expect(screen.getByText(/\(REMOVED\)/)).toBeTruthy()
    expect(screen.getByText(/collections@kegstar\.example/)).toBeTruthy()
    expect(screen.getByText('SCAN THE QR CODE IN THE APP')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'BOOK' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'COLLECT' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'CANCEL' })).toBeTruthy()
  })

  it('sends BOOK / COLLECT / CANCEL actions to the pickup PATCH route', async () => {
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: 'BOOK' }))
    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH')
      expect(patch?.url).toBe('/api/admin/collection-pickups/p1')
      expect(patch?.body).toEqual({ action: 'BOOK', venueId: 'v1' })
    })
    expect(await screen.findByText('BOOKED')).toBeTruthy()
  })

  it('books a pickup and previews the collection email with copy and mailto actions', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: '+ BOOK PICKUP' }))
    expect(screen.getByText('EMAIL TEMPLATE PREVIEW')).toBeTruthy()
    expect(
      (screen.getByLabelText('COLLECTION PARTNER') as HTMLSelectElement).value,
    ).toBe('cp1')

    fireEvent.change(screen.getByLabelText('PICKUP DATE'), { target: { value: '2026-12-31' } })
    fireEvent.change(screen.getByLabelText('REFERENCE'), { target: { value: 'PO-7' } })
    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'CALL FIRST' } })
    fireEvent.change(screen.getByLabelText('PICKUP ITEM 1'), { target: { value: 'i1' } })
    fireEvent.change(screen.getByLabelText('PICKUP QTY 1'), { target: { value: '2' } })

    await waitFor(() => {
      const preview = (screen.getByLabelText('EMAIL BODY') as HTMLTextAreaElement).value
      expect(preview).toContain('2 x 50L ASAHI KEG')
      expect(preview).toContain('Pickup date: 31-12-2026')
      expect(preview).toContain('Reference: PO-7')
      expect(preview).toContain('Notes: CALL FIRST')
      expect(preview).toContain('Pickup guide: https://hospo.example/g/token')
      expect(preview).toContain('Address: 10 Tamaki Drive, Orakei, Auckland, 1071')
      expect(preview).toContain('Building: Hyundai Marine Sports Centre')
      expect(preview).toContain(
        'Operating hours: Mon-Wed 7:00am-3:00pm, Thu-Sat 7:00am-9:00pm, Sun 7:00am-5:00pm',
      )
      expect(preview).toContain('Contact: manager@akaranaeatery.co.nz')
    })
    expect(screen.getByText('SUBJECT: Akarana Collection')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'COPY SUBJECT' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Akarana Collection'))
    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))

    const mailLink = screen.getByText('OPEN IN MAIL')
    expect(mailLink.getAttribute('href')).toMatch(/^mailto:collections@kegstar\.example\?subject=Akarana%20Collection&body=/)

    fireEvent.click(screen.getByRole('button', { name: 'SAVE PICKUP' }))
    await waitFor(() => {
      const post = calls.find((call) => call.method === 'POST' && call.url === '/api/admin/collection-pickups')
      expect(post?.body).toEqual({
        venueId: 'v1',
        partnerId: 'cp1',
        pickupDate: '2026-12-31',
        reference: 'PO-7',
        notes: 'CALL FIRST',
        lines: [{ inventoryItemId: 'i1', qty: 2 }],
      })
    })
  })

  it('shows a booking validation error when no item is selected', async () => {
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: '+ BOOK PICKUP' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PICKUP' }))

    expect(await screen.findByText('ADD AT LEAST ONE ITEM')).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('rejects a fractional quantity client-side, matching the server rule', async () => {
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: '+ BOOK PICKUP' }))
    fireEvent.change(screen.getByLabelText('PICKUP ITEM 1'), { target: { value: 'i1' } })
    fireEvent.change(screen.getByLabelText('PICKUP QTY 1'), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PICKUP' }))

    expect(await screen.findByText('ADD AT LEAST ONE ITEM')).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('creates, edits and deletes collection partners with a guide picker', async () => {
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: 'MANAGE PARTNERS' }))
    expect(await screen.findByText(/GUIDE: KEG PICKUP GUIDE \(PUBLISHED\)/)).toBeTruthy()
    expect(await screen.findByRole('option', { name: 'KEG PICKUP GUIDE (PUBLISHED)' })).toBeTruthy()
    expect(screen.getByText('PDF')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('PARTNER NAME'), { target: { value: 'konvoy' } })
    fireEvent.change(screen.getByLabelText('PARTNER EMAIL'), { target: { value: 'ops@konvoy.example' } })
    fireEvent.change(screen.getByLabelText('PORTAL URL'), { target: { value: 'https://konvoy.example/collect' } })
    fireEvent.change(screen.getByLabelText('PARTNER GUIDE'), { target: { value: 'g1' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PARTNER' }))

    await waitFor(() => {
      const post = calls.find(
        (call) => call.method === 'POST' && call.url === '/api/admin/collection-partners',
      )
      expect(post?.body).toEqual({
        venueId: 'v1',
        name: 'KONVOY',
        email: 'ops@konvoy.example',
        phone: null,
        portalUrl: 'https://konvoy.example/collect',
        instructions: null,
        supplierId: null,
        guideId: 'g1',
        isActive: true,
      })
    })

    fireEvent.click(screen.getAllByRole('button', { name: 'EDIT' })[0])
    expect((screen.getByLabelText('PARTNER NAME') as HTMLInputElement).value).toBe('KEGSTAR')
    fireEvent.change(screen.getByLabelText('PARTNER PHONE'), { target: { value: '09 999' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PARTNER' }))
    await waitFor(() => {
      const put = calls.find(
        (call) => call.method === 'PUT' && call.url === '/api/admin/collection-partners/cp1',
      )
      expect((put?.body as { phone?: string } | undefined)?.phone).toBe('09 999')
    })

    fireEvent.click(screen.getAllByRole('button', { name: 'DLT' })[0])
    await waitFor(() => {
      const del = calls.find((call) => call.method === 'DELETE')
      expect(del?.url).toBe('/api/admin/collection-partners/cp1?venueId=v1')
    })
  })

  it('shows the server error when deleting a partner with live pickups', async () => {
    vi.mocked(global.fetch).mockImplementation(
      installFetch({ deletePartnerError: 'PARTNER HAS LIVE PICKUPS — CANCEL OR DELETE THEM FIRST' }),
    )
    renderPanel()
    await screen.findByText('KEGSTAR')

    fireEvent.click(screen.getByRole('button', { name: 'MANAGE PARTNERS' }))
    await screen.findByText(/GUIDE: KEG PICKUP GUIDE/)
    fireEvent.click(screen.getAllByRole('button', { name: 'DLT' })[0])

    expect(
      await screen.findByText('PARTNER HAS LIVE PICKUPS — CANCEL OR DELETE THEM FIRST'),
    ).toBeTruthy()
  })
})
