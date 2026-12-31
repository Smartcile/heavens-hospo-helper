import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SupplierGuideShareClient } from './SupplierGuideShareClient'

const pdfMocks = vi.hoisted(() => ({ PdfViewerModal: vi.fn() }))

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: (props: Record<string, unknown>) => {
    pdfMocks.PdfViewerModal(props)
    return null
  },
}))

const TOKEN = 'a'.repeat(48)

const VIEW = {
  venueName: 'AKARANA WATERFRONT',
  title: 'BOAT SHED DELIVERY',
  description: 'Where to go on arrival.',
  category: 'DELIVERY',
  guideType: 'SUPPLIER_INFO',
  deliveryLocation: 'BOAT SHED',
  bodyHtml: '<p>Report to reception.</p>',
  steps: [
    {
      heading: 'ARRIVAL',
      content: 'Scan the QR code.',
      imageUrls: ['/api/upload/step.png'],
      videoUrl: null,
      imageAnnotations: [],
      // A leaked links field must never render as a step link card.
      links: [{ kind: 'TASK', target: { label: 'CHECK FRIDGE TEMPERATURES' } }],
    },
  ],
}

function mockFetch(response: { ok: boolean; status: number; data: unknown }) {
  return vi.fn(() =>
    Promise.resolve({
      ok: response.ok,
      status: response.status,
      json: () => Promise.resolve(response.data),
    }),
  ) as unknown as typeof fetch
}

describe('SupplierGuideShareClient', () => {
  beforeEach(() => {
    pdfMocks.PdfViewerModal.mockReset()
    globalThis.fetch = mockFetch({ ok: true, status: 200, data: VIEW })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the venue, title, location, steps, photos and supplier PDF button', async () => {
    const { container } = render(<SupplierGuideShareClient token={TOKEN} />)

    expect(await screen.findByText('BOAT SHED DELIVERY')).toBeTruthy()
    expect(screen.getByText('AKARANA WATERFRONT')).toBeTruthy()
    expect(screen.getByText('BOAT SHED')).toBeTruthy()
    expect(screen.getByText('Scan the QR code.')).toBeTruthy()
    expect(screen.getByText('Report to reception.')).toBeTruthy()
    expect(container.querySelector('img')?.getAttribute('src')).toContain('/api/upload/step.png')

    // Internal reader bits and step links are not shown on the supplier page.
    expect(screen.queryByText('REFERENCE — NOT TRACKED')).toBeNull()
    expect(screen.queryByText('CHECK FRIDGE TEMPERATURES')).toBeNull()

    fireEvent.click(screen.getByText('⬇ PDF'))
    const target = (pdfMocks.PdfViewerModal.mock.calls.at(-1)?.[0] as { target?: { url: string; downloadUrl: string; filename: string } }).target
    expect(target).toMatchObject({
      url: `/api/public/guides/${TOKEN}/pdf?inline=1`,
      downloadUrl: `/api/public/guides/${TOKEN}/pdf`,
      filename: 'BOAT SHED DELIVERY.pdf',
    })
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/public/guides/${TOKEN}`)
  })

  it('shows the LINK NOT AVAILABLE state for an invalid or revoked token', async () => {
    globalThis.fetch = mockFetch({ ok: false, status: 404, data: { error: 'Not found' } })

    render(<SupplierGuideShareClient token={TOKEN} />)

    await waitFor(() => expect(screen.getByText('LINK NOT AVAILABLE')).toBeTruthy())
    expect(screen.getByText(/THIS LINK HAS BEEN DISABLED/)).toBeTruthy()
    expect(screen.queryByText('⬇ PDF')).toBeNull()
  })
})
