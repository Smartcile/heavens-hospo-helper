import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  canvasCalls: [] as Record<string, unknown>[],
  docCalls: [] as Record<string, unknown>[],
}))

vi.mock('@/components/ui/PdfCanvasViewer', () => ({
  PdfCanvasViewer: (props: Record<string, unknown>) => {
    mocks.canvasCalls.push(props)
    return null
  },
}))

vi.mock('@/components/ui/PdfDocumentView', () => ({
  PdfDocumentView: (props: Record<string, unknown>) => {
    mocks.docCalls.push(props)
    return null
  },
}))

import { CelebrationCardModal, type CelebrationCardSubject } from '@/components/admin/CelebrationCardModal'

const CUSTOMER: CelebrationCardSubject = {
  type: 'CUSTOMER',
  id: 'c1',
  venueId: 'v1',
  name: 'Sue Lane',
  email: 'sue@example.com',
}

const PROFILES = [
  {
    id: 'p1',
    name: 'A5 VOUCHER',
    paper: 'A5',
    orientation: 'LANDSCAPE',
    marginMm: 8,
    stubRatio: 0.3,
    stubSide: 'LEFT',
    remainderKind: 'ADVERT',
    blocks: [],
    isDefault: true,
  },
]

const CARDS = [
  { id: 'g1', number: '20260009', amount: 50, customerName: 'Voucher Buyer', status: 'ISSUED' },
  { id: 'g2', number: '20260008', amount: 100, customerName: 'SENT BUYER', status: 'SENT' },
  { id: 'g3', number: '20260007', amount: 25, customerName: null, status: 'DRAFT' },
  { id: 'g4', number: '20260006', amount: 25, customerName: null, status: 'VOIDED' },
]

const previewBodies: Record<string, unknown>[] = []
const issueBodies: Record<string, unknown>[] = []
const issueUrls: string[] = []
let failPreview: string | null = null
let failIssue: string | null = null
const originalUrlCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalUrlRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

const jsonResponse = (data: unknown, ok = true, status = ok ? 200 : 400) =>
  ({ ok, status, json: async () => data } as Response)

const pdfResponse = () =>
  ({ ok: true, status: 200, blob: async () => new Blob(['pdf'], { type: 'application/pdf' }) } as Response)

beforeEach(() => {
  mocks.canvasCalls.length = 0
  mocks.docCalls.length = 0
  previewBodies.length = 0
  issueBodies.length = 0
  issueUrls.length = 0
  failPreview = null
  failIssue = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:celebration-preview'),
    configurable: true,
    writable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    configurable: true,
    writable: true,
  })
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/print-profiles?') && method === 'GET') {
      return jsonResponse(PROFILES)
    }
    if (url.startsWith('/api/admin/gift-cards?') && method === 'GET') {
      return jsonResponse(CARDS)
    }
    if (url.startsWith('/api/admin/celebrations/card-pdf') && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      previewBodies.push(body)
      if (failPreview) return jsonResponse({ error: failPreview }, false, 422)
      return pdfResponse()
    }
    if (url.startsWith('/api/admin/gift-cards/issue-next') && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      issueUrls.push(url)
      issueBodies.push(body)
      if (failIssue) return jsonResponse({ error: failIssue }, false, 400)
      return jsonResponse(
        {
          id: 'g-new',
          number: '20260010',
          amount: Number(body.amount ?? 0),
          customerName: body.customerName ?? null,
          status: 'ISSUED',
        },
        true,
        201,
      )
    }
    return jsonResponse({})
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  if (originalUrlCreate) Object.defineProperty(URL, 'createObjectURL', originalUrlCreate)
  else Reflect.deleteProperty(URL, 'createObjectURL')
  if (originalUrlRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalUrlRevoke)
  else Reflect.deleteProperty(URL, 'revokeObjectURL')
})

function renderModal(subject: CelebrationCardSubject | null = CUSTOMER, onClose = () => {}) {
  return render(<CelebrationCardModal isOpen onClose={onClose} subject={subject} />)
}

async function waitForPreviewCount(count: number) {
  await waitFor(() => expect(previewBodies.length).toBeGreaterThanOrEqual(count), { timeout: 2500 })
}

describe('CelebrationCardModal', () => {
  it('prefills from the subject, loads profiles and debounces a live preview POST', async () => {
    renderModal()
    expect((screen.getByLabelText('Recipient name') as HTMLInputElement).value).toBe('Sue Lane')
    expect((screen.getByLabelText('Occasion') as HTMLSelectElement).value).toBe('BIRTHDAY')
    expect((screen.getByLabelText('Celebration date') as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((screen.getByLabelText('Celebration message') as HTMLTextAreaElement).value).toContain(
      'Happy birthday, Sue Lane!',
    )

    await waitFor(() => expect((screen.getByLabelText('Print profile') as HTMLSelectElement).value).toBe('p1'))
    await waitForPreviewCount(1)

    const last = previewBodies.at(-1)!
    expect(last).toMatchObject({
      subjectType: 'CUSTOMER',
      subjectId: 'c1',
      occasion: 'BIRTHDAY',
      customOccasion: '',
      recipientName: 'Sue Lane',
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      profileId: 'p1',
      voucherId: '',
    })
    expect(String(last.message)).toContain('Happy birthday, Sue Lane!')
    expect(mocks.canvasCalls.at(-1)).toMatchObject({
      url: 'blob:celebration-preview',
      title: 'CELEBRATION CARD PREVIEW',
    })
    // Never issues a voucher just by opening/previewing.
    expect(issueBodies).toHaveLength(0)
  })

  it('lists only ISSUED/SENT vouchers and re-previews with the picked voucher', async () => {
    renderModal()
    await waitForPreviewCount(1)

    fireEvent.change(screen.getByLabelText('Voucher option'), { target: { value: 'EXISTING' } })
    const select = screen.getByLabelText('Voucher') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'g1', 'g2'])
    expect(select.value).toBe('g1')

    await waitFor(() => expect(previewBodies.at(-1)?.voucherId).toBe('g1'), { timeout: 2500 })

    fireEvent.change(select, { target: { value: 'g2' } })
    await waitFor(() => expect(previewBodies.at(-1)?.voucherId).toBe('g2'), { timeout: 2500 })
    expect(issueBodies).toHaveLength(0)
  })

  it('ISSUE NEW + ATTACH only issues on explicit click via the existing issue-next endpoint', async () => {
    renderModal()
    await waitForPreviewCount(1)

    fireEvent.change(screen.getByLabelText('Voucher option'), { target: { value: 'ISSUE_NEW' } })
    expect(issueBodies).toHaveLength(0)

    // Missing amount is refused without calling the issue endpoint.
    fireEvent.click(screen.getByRole('button', { name: 'ISSUE NEW + ATTACH' }))
    expect(await screen.findByText('AMOUNT IS REQUIRED')).toBeTruthy()
    expect(issueBodies).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('New voucher amount'), { target: { value: '100' } })
    expect((screen.getByLabelText('New voucher customer name') as HTMLInputElement).value).toBe('Sue Lane')
    expect((screen.getByLabelText('New voucher customer email') as HTMLInputElement).value).toBe('sue@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'ISSUE NEW + ATTACH' }))

    await waitFor(() => expect(issueBodies).toHaveLength(1))
    expect(issueUrls).toEqual(['/api/admin/gift-cards/issue-next?venueId=v1'])
    expect(issueBodies[0]).toEqual({
      amount: 100,
      customerName: 'Sue Lane',
      customerEmail: 'sue@example.com',
      message: null,
      isInternal: false,
    })

    const select = (await screen.findByLabelText('Voucher')) as HTMLSelectElement
    expect(select.value).toBe('g-new')
    await waitFor(() => expect(previewBodies.at(-1)?.voucherId).toBe('g-new'), { timeout: 2500 })
  })

  it('selecting BUILT-IN A5 DEFAULT sends the builtin sentinel, not the saved default id', async () => {
    renderModal()
    await waitForPreviewCount(1)

    const select = screen.getByLabelText('Print profile') as HTMLSelectElement
    expect(select.value).toBe('p1') // saved venue default initially selected
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['builtin', 'p1'])
    expect(Array.from(select.options)[0].textContent).toBe('BUILT-IN A5 DEFAULT')

    fireEvent.change(select, { target: { value: 'builtin' } })
    await waitFor(() => expect(previewBodies.at(-1)?.profileId).toBe('builtin'), { timeout: 2500 })
  })

  it('releases the preview blob URL on unmount', async () => {
    const view = renderModal()
    await waitFor(() => expect(mocks.canvasCalls.length).toBeGreaterThanOrEqual(1), { timeout: 2500 })
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:celebration-preview')
  })

  it('issues a new voucher into the subject venue even when it differs from the active cookie', async () => {
    renderModal({ ...CUSTOMER, venueId: 'v2' })
    await waitForPreviewCount(1)
    fireEvent.change(screen.getByLabelText('Voucher option'), { target: { value: 'ISSUE_NEW' } })
    fireEvent.change(screen.getByLabelText('New voucher amount'), { target: { value: '25' } })
    fireEvent.click(screen.getByRole('button', { name: 'ISSUE NEW + ATTACH' }))
    await waitFor(() => expect(issueUrls).toEqual(['/api/admin/gift-cards/issue-next?venueId=v2']))
  })

  it('opens the in-app PdfDocumentView for print/share/download and returns on back', async () => {
    renderModal()
    await waitForPreviewCount(1)

    fireEvent.click(screen.getByRole('button', { name: 'OPEN / PRINT PDF' }))
    expect(mocks.docCalls).toHaveLength(1)
    const view = mocks.docCalls[0]
    expect(view).toMatchObject({
      url: 'blob:celebration-preview',
      downloadUrl: 'blob:celebration-preview',
      filename: 'Celebration Card - Sue Lane - BIRTHDAY.pdf',
      title: 'CELEBRATION CARD',
    })
    ;(view.onBack as () => void)()
    expect(mocks.docCalls).toHaveLength(1)
  })

  it('shows a route validation error in the preview panel', async () => {
    failPreview = 'MESSAGE MUST BE 800 CHARACTERS OR FEWER'
    renderModal()
    await waitFor(
      () => expect(screen.getByText('MESSAGE MUST BE 800 CHARACTERS OR FEWER')).toBeTruthy(),
      { timeout: 2500 },
    )
  })

  it('maps an event subject (wedding) to occasion, recipient and event date defaults', async () => {
    renderModal({
      type: 'EVENT',
      id: 'e1',
      venueId: 'v1',
      name: 'Smith Wedding',
      contactName: 'Sue Lane',
      email: 'sue@example.com',
      eventDate: '2026-11-14T00:00:00.000Z',
      eventType: 'WEDDING',
    })
    expect((screen.getByLabelText('Occasion') as HTMLSelectElement).value).toBe('WEDDING')
    expect((screen.getByLabelText('Recipient name') as HTMLInputElement).value).toBe('Sue Lane')
    expect((screen.getByLabelText('Celebration date') as HTMLInputElement).value).toBe('2026-11-14')
    expect((screen.getByLabelText('Celebration message') as HTMLTextAreaElement).value).toContain(
      'Congratulations, Sue Lane!',
    )
    await waitForPreviewCount(1)
    expect(previewBodies.at(-1)).toMatchObject({
      subjectType: 'EVENT',
      subjectId: 'e1',
      occasion: 'WEDDING',
    })
  })
})
