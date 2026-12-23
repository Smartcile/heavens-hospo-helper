import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

import { GiftCardsClient } from '@/components/admin/GiftCardsClient'

const card = {
  id: 'gc1',
  number: '20260001',
  amount: 50,
  redeemedAmount: 0 as number | null | undefined,
  customerName: null,
  customerEmail: null,
  message: null,
  status: 'DRAFT',
  isInternal: false,
  wooOrderId: null,
  wooOrderNumber: null,
  issuedAt: null,
  sentAt: null,
  expiresAt: null,
  pdfPath: null,
  notes: null,
  swiftPosReconciledAt: null as string | null,
  swiftPosReconciledSource: null as string | null,
  createdAt: '2026-08-20T00:00:00Z',
}

function makeCard(overrides: Record<string, unknown> = {}) {
  return { ...card, ...overrides }
}

const template = {
  id: 'tpl1',
  name: 'AKARANA CARD',
  filePath: '/uploads/gift-cards/templates/x.pdf',
  fieldMapping: [
    { pdfField: 'Value', dataKey: 'amount', format: '2dp' },
    { pdfField: 'Voucher Number', dataKey: 'number' },
    { pdfField: 'Date of Issue', dataKey: 'issueDate' },
  ],
  isActive: true,
  fields: [
    { name: 'Value', type: 'text' },
    { name: 'Voucher Number', type: 'text' },
    { name: 'Date of Issue', type: 'text' },
  ],
}

const posLinkNotConnected = {
  venueId: 'v1',
  venueName: 'VENUE V1',
  state: 'NOT_CONNECTED',
  error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
  fetchedAt: null,
  cached: false,
  summary: {
    cards: 0,
    matched: 0,
    unmatched: 0,
    notConnected: 0,
    draft: 0,
    voided: 0,
    expired: 0,
    categoryMismatch: 0,
    statusMismatch: 0,
    ambiguous: 0,
    posMembers: 0,
    posMembersMatched: 0,
    posMembersUnmatched: 0,
    posGiftCardMembers: 0,
    posGiftCardMembersMatched: 0,
    posGiftCardMembersNotInHhh: 0,
    otherPosMembers: 0,
    balanceProvided: false,
    pointsProvided: false,
    balanceFieldPresent: false,
    pointsFieldPresent: false,
  },
  cards: [],
  posGiftCardsNotInHhh: [],
}

const guidesPayload = {
  venueId: 'v1',
  canEdit: false,
  guides: [
    {
      linkId: 'link-1',
      guideId: 'g1',
      title: 'SELLING GIFT CARDS',
      status: 'PUBLISHED',
      guideType: 'HOW_TO',
      description: null,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: null,
    },
  ],
  availableGuides: [],
}

const guideDetail = {
  id: 'g1',
  title: 'SELLING GIFT CARDS',
  description: null,
  category: null,
  guideType: 'HOW_TO',
  bodyHtml: '<p>Steps</p>',
  isTracked: false,
  steps: [],
  tableRows: [],
}

const mockResponse = (data: unknown, ok = true) => ({ ok, json: async () => data } as Response)

function mockFetch(handlers: Record<string, unknown>) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    const key = Object.keys(handlers).find((k) => url.includes(k))
    return mockResponse(handlers[key ?? ''] ?? {})
  })
}

function checkboxFor(number: string): HTMLInputElement {
  const row = screen.getByTitle(`OPEN ${number}`)
  return row.querySelector('input[type="checkbox"]') as HTMLInputElement
}

async function flushFakeTimers() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

describe('GiftCardsClient', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('renders the cards list and issue box', async () => {
    mockFetch({ '/api/admin/gift-cards?': [card], '/api/admin/gift-card-templates': [] })

    render(<GiftCardsClient venueId="v1" />)

    expect(await screen.findByText('GIFT CARDS')).toBeDefined()
    await waitFor(() => expect(screen.getAllByText(/20260001/).length).toBeGreaterThan(0))
    expect(screen.getAllByText('ISSUE GIFT CARD').length).toBeGreaterThan(0)
  })

  it('shows the active template badge on the issue box', async () => {
    mockFetch({ '/api/admin/gift-cards?': [card], '/api/admin/gift-card-templates': [template] })

    render(<GiftCardsClient venueId="v1" />)

    await waitFor(() => {
      expect(screen.getByText(/TEMPLATE: AKARANA CARD/)).toBeDefined()
    })
  })

  it('uploads a template PDF and opens the mapping modal', async () => {
    const post = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-card-templates') && (init?.method ?? 'GET') === 'POST') {
        post(init)
        return mockResponse(template, true)
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)
    await screen.findByText('GIFT CARDS')

    const file = new File(['%PDF-1.4 test'], 'card.pdf', { type: 'application/pdf' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.click(screen.getByText('UPLOAD TEMPLATE'))

    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(1)
      expect(post.mock.calls[0][0].method).toBe('POST')
      const body = post.mock.calls[0][0].body as FormData
      expect(body.get('file')).toBe(file)
      expect(body.get('name')).toBe('')
    })
    expect(await screen.findByText('FIELD MAPPING')).toBeDefined()
  })

  it('saves the mapping via PUT', async () => {
    const put = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-card-templates') && (init?.method ?? 'GET') === 'PUT') {
        put(init)
        return mockResponse(template, true)
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([template])
    })

    render(<GiftCardsClient venueId="v1" />)
    await screen.findByText('GIFT CARDS')

    fireEvent.click(screen.getByText('MAPPING'))
    await screen.findByText('FIELD MAPPING')
    expect(screen.getByText('LIVE PREVIEW')).toBeTruthy() // right-hand preview panel
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByText('SAVE MAPPING'))

    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1)
      const body = JSON.parse((put.mock.calls[0][0].body as string) ?? '{}')
      expect(body.fieldMapping).toEqual(template.fieldMapping)
    })
  })

  it('replaces the PDF file on a template via PUT and reopens the mapping editor', async () => {
    const put = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/file') && (init?.method ?? 'GET') === 'PUT') {
        put(init)
        return mockResponse(template, true)
      }
      if (url.includes('/api/admin/gift-card-templates') && (init?.method ?? 'GET') === 'GET') {
        return mockResponse([template])
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)
    await screen.findByText('GIFT CARDS')

    const label = screen.getByText('REPLACE FILE') as HTMLLabelElement
    const fileInput = label.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['%PDF-1.4 replacement'], 'card-v2.pdf', { type: 'application/pdf' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1)
      expect(put.mock.calls[0][0].method).toBe('PUT')
      const body = put.mock.calls[0][0].body as FormData
      expect(body.get('file')).toBe(file)
    })
    // The mapping editor opens automatically so the new file's fields can be checked.
    expect(await screen.findByText('FIELD MAPPING')).toBeDefined()
  })

  it('removes the PDF file from a template via DELETE', async () => {
    const del = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/file') && (init?.method ?? 'GET') === 'DELETE') {
        del(init)
        return mockResponse({ ...template, filePath: null }, true)
      }
      if (url.includes('/api/admin/gift-card-templates') && (init?.method ?? 'GET') === 'GET') {
        return mockResponse([template])
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)
    await screen.findByText('GIFT CARDS')

    fireEvent.click(screen.getByText('REMOVE FILE'))

    await waitFor(() => {
      expect(del).toHaveBeenCalledTimes(1)
      expect(del.mock.calls[0][0].method).toBe('DELETE')
    })
    // The row now shows the NO FILE badge and MAPPING/PREVIEW become unavailable.
    expect(await screen.findByText('NO FILE')).toBeTruthy()
  })

  it('opens the card popup with order + history and saves edited details', async () => {
    const put = vi.fn()
    const detail = {
      card: {
        id: 'gc1', number: '20260001', amount: 50, customerName: null, customerEmail: null,
        message: null, status: 'ISSUED', isInternal: false, wooOrderId: 'woo-9', issuedAt: '2026-09-01T00:00:00Z',
        sentAt: null, pdfPath: '/app/uploads/gift-cards/Gift Card - 20260001.pdf', notes: null,
        createdAt: '2026-08-20T00:00:00Z',
        history: [{ at: '2026-08-20T00:00:00Z', type: 'CREATED', note: 'AUTO-CREATED FROM WOOCOMMERCE ORDER #987' }],
      },
      order: {
        id: 'woo-9', wooOrderId: '987', orderNumber: '1234', source: 'WOOCOMMERCE', status: 'completed',
        opStatus: 'FINALISED', paymentStatus: 'PAID', paymentMethod: 'card', paidAt: '2026-08-20T01:00:00Z',
        customerName: 'SUE LANE', customerEmail: 'sue@example.com', customerPhone: null, partySize: 2,
        serviceDate: '2026-08-21', serviceTime: '18:00', totalAmount: 150, notes: null,
        createdAt: '2026-08-20T00:00:00Z', syncedAt: '2026-08-20T00:00:01Z',
        items: [
          { id: 'li1', productName: 'GIFT CARD', qty: 2, unitPrice: 50, notes: null, customerNote: null, allergenNote: null },
          { id: 'li2', productName: 'GIFT CARD', qty: 1, unitPrice: 50, notes: null, customerNote: null, allergenNote: null },
        ],
      },
      logs: [
        { id: 'log1', direction: 'WEBHOOK', status: 'SUCCESS', message: 'ORDER 987 UPSERTED FROM WEBHOOK', createdAt: '2026-08-20T00:00:01Z' },
      ],
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/detail')) return mockResponse(detail)
      if (url.includes('/api/admin/gift-cards/') && (init?.method ?? 'GET') === 'PUT') {
        put(init)
        return mockResponse({ ...detail.card, customerName: 'SUE LANE', amount: 250 })
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)

    // Click the card row once the list has loaded (the ISSUE box shows the
    // same number — pick the element whose ancestor is the row button).
    const numbers = await screen.findAllByText(/20260001/)
    const row = numbers.map((el) => el.closest('button')).find(Boolean) as HTMLElement
    fireEvent.click(row)

    expect(await screen.findByText('WOO ORDER #1234')).toBeTruthy()
    expect(screen.getByText(/HISTORY — EVERYTHING/)).toBeTruthy()
    expect(screen.getByText('AUTO-CREATED FROM WOOCOMMERCE ORDER #987')).toBeTruthy()
    expect(screen.getByText('ORDER 987 UPSERTED FROM WEBHOOK')).toBeTruthy()
    expect(screen.getAllByText(/PAID/).length).toBeGreaterThan(0) // order payment status

    // Edit amount + save details.
    const spinbuttons = screen.getAllByRole('spinbutton')
    const amountInput = spinbuttons[spinbuttons.length - 1] as HTMLInputElement
    fireEvent.change(amountInput, { target: { value: '250' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE DETAILS' }))

    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1)
      const body = JSON.parse((put.mock.calls[0][0].body as string) ?? '{}')
      expect(body.amount).toBe(250)
    })
  })

  it('shows the WOO order number badge on synced cards', async () => {
    mockFetch({
      '/api/admin/gift-cards?': [{ ...card, wooOrderId: '987', wooOrderNumber: '1234' }],
      '/api/admin/gift-card-templates': [],
    })

    render(<GiftCardsClient venueId="v1" />)

    expect(await screen.findByText('WOO #1234')).toBeDefined()
  })

  it('bulk prints the selected cards into one PDF', async () => {
    const post = vi.fn()
    const createObjectURL = vi.fn(() => 'blob:fake')
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() })
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/bulk-pdf')) {
        post(init)
        return { ok: true, blob: async () => new Blob(['pdf']) } as Response
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByText('GIFT CARDS')

    const checkbox = checkboxFor('20260001')
    fireEvent.click(checkbox)

    fireEvent.click(screen.getByText('BULK PRINT (1)'))

    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(1)
      const body = JSON.parse((post.mock.calls[0][0].body as string) ?? '{}')
      expect(body.cardIds).toEqual(['gc1'])
    })
  })

  it('CREATE GIFT CARDS: main button opens single create with YEAR, ▾ opens SINGLE/BULK, both POST the chosen year', async () => {
    const post = vi.fn()
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards') && (init?.method ?? 'GET') === 'POST' && !url.includes('/products')) {
        post(init, url)
        return mockResponse({ id: 'gc-new' })
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByText('GIFT CARDS')

    // Year filter offers current-1 and current..current+3 from defaultYear.
    const yearFilterSelect = screen.getByTitle('SHOWING CARDS NUMBERED 2026####') as HTMLSelectElement
    expect(Array.from(yearFilterSelect.options).map((o) => o.value)).toEqual([
      '',
      '2025',
      '2026',
      '2027',
      '2028',
      '2029',
    ])

    // Main button opens the single create modal (defaults to current year).
    fireEvent.click(screen.getByRole('button', { name: 'CREATE GIFT CARDS' }))
    expect(await screen.findByText('CREATE GIFT CARD')).toBeTruthy()
    const singleYear = screen.getByLabelText('YEAR') as HTMLSelectElement
    expect(singleYear.value).toBe('2026')
    expect(Array.from(singleYear.options).map((o) => o.value)).toEqual(['2026', '2027', '2028', '2029'])
    fireEvent.change(singleYear, { target: { value: '2027' } })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0].method).toBe('POST')
    expect(post.mock.calls[0][1]).toBe('/api/admin/gift-cards')
    expect(JSON.parse(post.mock.calls[0][0].body as string)).toEqual({ year: 2027 })

    // After create the year filter switches to the created year so the new cards show.
    await waitFor(() => {
      expect(
        fetchSpy.mock.calls.some(
          ([url]) => String(url).includes('/api/admin/gift-cards?') && String(url).includes('year=2027'),
        ),
      ).toBe(true)
    })
    expect((screen.getByTitle('SHOWING CARDS NUMBERED 2027####') as HTMLSelectElement).value).toBe('2027')

    // ▾ opens SINGLE and BULK; BULK opens the bulk modal with YEAR + COUNT.
    fireEvent.click(screen.getByTitle('CREATE SINGLE OR BULK'))
    expect(screen.getByRole('button', { name: '+ SINGLE' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'BULK' }))
    expect(await screen.findByText('BULK CREATE')).toBeTruthy()
    const bulkYear = screen.getByLabelText('YEAR') as HTMLSelectElement
    fireEvent.change(bulkYear, { target: { value: '2028' } })
    fireEvent.change(screen.getByLabelText('COUNT'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1][1]).toBe('/api/admin/gift-cards/bulk')
    expect(JSON.parse(post.mock.calls[1][0].body as string)).toEqual({ count: 5, year: 2028 })
  })

  it('ISSUE GIFT CARD opens the issue popup and issues via POST', async () => {
    const issue = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/gc1/issue') && (init?.method ?? 'GET') === 'POST') {
        issue(init)
        return mockResponse({ ...card, status: 'ISSUED' })
      }
      if (url.includes('/api/admin/gift-cards/next-number')) {
        return mockResponse({ draft: { id: 'gc1', number: '20260001' } })
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)
    const issueButtons = await screen.findAllByRole('button', { name: 'ISSUE GIFT CARD' })
    fireEvent.click(issueButtons[0])

    expect(await screen.findByText('NUMBER 20260001')).toBeTruthy()
    expect(screen.getByText(/SAMPLE — WHAT THE CARD LOOKS LIKE/)).toBeTruthy()

    const amount = screen.getAllByRole('spinbutton')[0] as HTMLInputElement
    fireEvent.change(amount, { target: { value: '75' } })
    const confirm = screen.getAllByRole('button', { name: 'ISSUE GIFT CARD' })
    fireEvent.click(confirm[confirm.length - 1])

    await waitFor(() => {
      expect(issue).toHaveBeenCalledTimes(1)
      const body = JSON.parse((issue.mock.calls[0][0].body as string) ?? '{}')
      expect(body.amount).toBe(75)
      expect(body.isInternal).toBe(false)
    })
  })

  it('lazy-mounts the read-only Swift POS link panel in a popup for the active venue', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/customer-memberships/gift-cards/pos-link')) {
        return mockResponse(posLinkNotConnected)
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        return mockResponse([card])
      }
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" />)

    const openButton = await screen.findByRole('button', { name: 'SWIFT POS LINK' })
    // The panel is not mounted and does not fetch until the popup is opened.
    expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull()
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        String(input).includes('/api/admin/customer-memberships/gift-cards/pos-link'),
      ),
    ).toBe(false)

    fireEvent.click(openButton)

    expect(await screen.findByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeTruthy()
    const call = fetchSpy.mock.calls.find(([input]) =>
      String(input).includes('/api/admin/customer-memberships/gift-cards/pos-link'),
    )
    expect(call).toBeTruthy()
    expect(String(call?.[0])).toContain('venueId=v1')
    expect(String((call?.[1] as RequestInit | undefined)?.method ?? 'GET').toUpperCase()).toBe('GET')

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull())
    expect(screen.queryByText('SWIFT POS: NOT CONNECTED')).toBeNull()
  })

  it('lets the issue popup choose which template the card prints on', async () => {
    const issue = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/gc1/issue') && (init?.method ?? 'GET') === 'POST') {
        issue(init)
        return mockResponse({ ...card, status: 'ISSUED' })
      }
      if (url.includes('/api/admin/gift-cards/next-number')) {
        return mockResponse({ draft: { id: 'gc1', number: '20260001' } })
      }
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([template])
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" />)
    const issueButtons = await screen.findAllByRole('button', { name: 'ISSUE GIFT CARD' })
    fireEvent.click(issueButtons[0])

    // The active template is preselected; BUILT-IN DESIGN is one switch away.
    const select = await screen.findByLabelText('CARD TEMPLATE') as HTMLSelectElement
    expect(select.value).toBe('tpl1')
    expect(screen.getByRole('option', { name: /BUILT-IN DESIGN/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /AKARANA CARD/ })).toBeTruthy()
    fireEvent.change(select, { target: { value: '' } })

    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '75' } })
    const confirm = screen.getAllByRole('button', { name: 'ISSUE GIFT CARD' })
    fireEvent.click(confirm[confirm.length - 1])

    await waitFor(() => {
      expect(issue).toHaveBeenCalledTimes(1)
      const body = JSON.parse((issue.mock.calls[0][0].body as string) ?? '{}')
      expect(body.templateId).toBeNull()
    })
  })

  it('debounces search by 250 ms, fires one cards request and does not refetch templates/next-number', async () => {
    vi.useFakeTimers()
    const cardsCalls: string[] = []
    let templatesCalls = 0
    let nextCalls = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-card-templates')) {
        templatesCalls += 1
        return mockResponse([])
      }
      if (url.includes('/api/admin/gift-cards/next-number')) {
        nextCalls += 1
        return mockResponse({ draft: null })
      }
      if (url.includes('/api/admin/gift-cards?')) {
        cardsCalls.push(url)
        return mockResponse([card])
      }
      return mockResponse([])
    })

    await act(async () => {
      render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    })
    await flushFakeTimers()
    expect(cardsCalls).toHaveLength(1)
    expect(templatesCalls).toBe(1)
    expect(nextCalls).toBe(1)

    const input = screen.getByPlaceholderText('SEARCH...')
    fireEvent.change(input, { target: { value: 'a' } })
    fireEvent.change(input, { target: { value: 'al' } })
    fireEvent.change(input, { target: { value: 'ali' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249)
    })
    expect(cardsCalls).toHaveLength(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(cardsCalls).toHaveLength(2)
    expect(cardsCalls[1]).toContain('search=ali')
    expect(templatesCalls).toBe(1)
    expect(nextCalls).toBe(1)
  })

  it('ignores a stale cards response that resolves after a newer request', async () => {
    vi.useFakeTimers()
    const resolvers: Array<(value: Response) => void> = []
    let cardsRequests = 0
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        cardsRequests += 1
        if (cardsRequests === 1) {
          return Promise.resolve(mockResponse([makeCard({ id: 'initial', number: '20260001' })]))
        }
        return new Promise<Response>((resolve) => {
          resolvers.push(resolve)
        })
      }
      if (url.includes('/api/admin/gift-card-templates')) return Promise.resolve(mockResponse([]))
      return Promise.resolve(mockResponse({ draft: null }))
    })

    await act(async () => {
      render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    })
    await flushFakeTimers()
    expect(screen.getAllByText(/20260001/).length).toBeGreaterThan(0)

    const input = screen.getByPlaceholderText('SEARCH...')
    fireEvent.change(input, { target: { value: 'old' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(resolvers).toHaveLength(1)

    fireEvent.change(input, { target: { value: 'new' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(resolvers).toHaveLength(2)

    // Newer request resolves first.
    await act(async () => {
      resolvers[1](mockResponse([makeCard({ id: 'new', number: '20269999' })]))
      await Promise.resolve()
    })
    await flushFakeTimers()
    expect(screen.getAllByText(/20269999/).length).toBeGreaterThan(0)

    // Stale older response arrives last and must be ignored.
    await act(async () => {
      resolvers[0](mockResponse([makeCard({ id: 'old', number: '20268888' })]))
      await Promise.resolve()
    })
    await flushFakeTimers()
    expect(screen.queryByText('20268888')).toBeNull()
    expect(screen.getAllByText(/20269999/).length).toBeGreaterThan(0)
  })

  it('keeps the search input mounted and shows a small list loading state during filter refreshes', async () => {
    let cardsRequests = 0
    let resolveSecond: ((value: Response) => void) | undefined
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        cardsRequests += 1
        if (cardsRequests === 1) return Promise.resolve(mockResponse([card]))
        return new Promise<Response>((resolve) => {
          resolveSecond = resolve
        })
      }
      if (url.includes('/api/admin/gift-card-templates')) return Promise.resolve(mockResponse([]))
      return Promise.resolve(mockResponse({ draft: null }))
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => {
      expect(screen.getAllByText(/20260001/).length).toBeGreaterThan(0)
    })
    const input = screen.getByPlaceholderText('SEARCH...')

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'DRAFT' } })
    await waitFor(() => expect(cardsRequests).toBe(2))
    // The page and search input stay mounted; only the card list shows LOADING.
    expect(screen.getByPlaceholderText('SEARCH...')).toBe(input)
    expect(screen.getByText('LOADING')).toBeTruthy()

    await act(async () => {
      resolveSecond?.(mockResponse([]))
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.queryByText('LOADING')).toBeNull())
    expect(screen.getByPlaceholderText('SEARCH...')).toBe(input)
  })

  it('supports shift-click range selection and resets the anchor on filter changes', async () => {
    const cards = [
      makeCard({ id: 'c1', number: '20260001', status: 'DRAFT' }),
      makeCard({ id: 'c2', number: '20260002', status: 'DRAFT' }),
      makeCard({ id: 'c3', number: '20260003', status: 'ISSUED' }),
      makeCard({ id: 'c4', number: '20260004', status: 'VOIDED' }),
    ]
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        return mockResponse(cards)
      }
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({ draft: null })
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260004')).toBeTruthy())

    // Plain click selects one card and sets the anchor.
    fireEvent.click(checkboxFor('20260002'))
    expect(screen.getByText('BULK PRINT (1)')).toBeTruthy()
    expect(checkboxFor('20260002').checked).toBe(true)

    // Shift+click selects the inclusive range between anchor and clicked card.
    fireEvent.click(checkboxFor('20260004'), { shiftKey: true })
    expect(screen.getByText('BULK PRINT (3)')).toBeTruthy()
    expect(screen.getByText('BULK DELETE (3)')).toBeTruthy()
    expect(checkboxFor('20260002').checked).toBe(true)
    expect(checkboxFor('20260003').checked).toBe(true)
    expect(checkboxFor('20260004').checked).toBe(true)
    expect(checkboxFor('20260001').checked).toBe(false)

    // Changing a filter clears the selection.
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'DRAFT' } })
    await waitFor(() => expect(screen.getByText('BULK PRINT (0)')).toBeTruthy())
    expect(screen.getByText('BULK DELETE (0)')).toBeTruthy()
    expect(screen.getByText('BULK DELETE (0)').closest('button')).toBeDisabled()
    await waitFor(() => expect(screen.getByTitle('OPEN 20260004')).toBeTruthy())

    // Anchor is reset after the list changed: shift-click falls back to a single toggle.
    fireEvent.click(checkboxFor('20260004'), { shiftKey: true })
    expect(screen.getByText('BULK PRINT (1)')).toBeTruthy()
    expect(checkboxFor('20260004').checked).toBe(true)
    expect(checkboxFor('20260001').checked).toBe(false)

    // A plain click on the anchor to deselect it makes the next shift-click fall back too.
    fireEvent.click(checkboxFor('20260004'))
    expect(screen.getByText('BULK PRINT (0)')).toBeTruthy()
    fireEvent.click(checkboxFor('20260001'), { shiftKey: true })
    expect(screen.getByText('BULK PRINT (1)')).toBeTruthy()
    expect(checkboxFor('20260001').checked).toBe(true)
    expect(checkboxFor('20260004').checked).toBe(false)
  })

  it('clears selection when the search changes', async () => {
    mockFetch({ '/api/admin/gift-cards?': [card], '/api/admin/gift-card-templates': [] })
    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260001')).toBeTruthy())
    fireEvent.click(checkboxFor('20260001'))
    expect(screen.getByText('BULK PRINT (1)')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('SEARCH...'), { target: { value: '2026' } })
    expect(screen.getByText('BULK PRINT (0)')).toBeTruthy()
  })

  it('BULK DELETE confirms counts, posts the selected ids, shows skipped feedback and clears selection', async () => {
    const many = [
      makeCard({ id: 'c1', number: '20260001', status: 'DRAFT' }),
      makeCard({ id: 'c2', number: '20260002', status: 'VOIDED' }),
      makeCard({ id: 'c3', number: '20260003', status: 'ISSUED' }),
      makeCard({ id: 'c4', number: '20260004', status: 'DRAFT' }),
    ]
    const bulkDelete = vi.fn()
    let cardsRequests = 0
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/bulk-delete') && init?.method === 'POST') {
        bulkDelete(init)
        return mockResponse({
          deleted: 2,
          skipped: [{ id: 'c3', number: '20260003', status: 'ISSUED' }],
        })
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        cardsRequests += 1
        return mockResponse(cardsRequests === 1 ? many : [many[2]])
      }
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({ draft: null })
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260004')).toBeTruthy())

    fireEvent.click(checkboxFor('20260001'))
    fireEvent.click(checkboxFor('20260002'))
    fireEvent.click(checkboxFor('20260003'))
    fireEvent.click(screen.getByText('BULK DELETE (3)'))

    await waitFor(() => expect(bulkDelete).toHaveBeenCalledTimes(1))
    const body = JSON.parse((bulkDelete.mock.calls[0][0].body as string) ?? '{}')
    expect(body.cardIds).toEqual(['c1', 'c2', 'c3'])

    const confirmText = confirmSpy.mock.calls[0][0] as string
    expect(confirmText).toContain('DELETE 3 SELECTED CARDS?')
    expect(confirmText).toContain('DELETABLE (DRAFT / VOIDED): 2')
    expect(confirmText).toContain('SKIPPED (ISSUED / SENT / REDEEMED / EXPIRED): 1')
    expect(confirmText).toContain('NUMBERS ARE NOT REUSED')

    expect(
      await screen.findByText('DELETED 2 CARDS — SKIPPED 1: #20260003 (ISSUED)'),
    ).toBeTruthy()
    expect(screen.getByText('BULK DELETE (0)')).toBeTruthy()
    expect(screen.getByText('BULK PRINT (0)')).toBeTruthy()
    await waitFor(() => expect(cardsRequests).toBeGreaterThanOrEqual(2))
  })

  it('does not delete when the confirm dialog is cancelled', async () => {
    const bulkDelete = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/bulk-delete')) {
        bulkDelete(init)
        return mockResponse({ deleted: 0, skipped: [] })
      }
      if (url.includes('/api/admin/gift-cards?')) return mockResponse([card])
      return mockResponse([])
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260001')).toBeTruthy())
    fireEvent.click(checkboxFor('20260001'))
    fireEvent.click(screen.getByText('BULK DELETE (1)'))
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1))
    expect(bulkDelete).not.toHaveBeenCalled()
    expect(screen.getByText('BULK DELETE (1)')).toBeTruthy()
  })

  it('SELECT ALL DRAFT selects only the loaded DRAFT cards', async () => {
    const many = [
      makeCard({ id: 'c1', number: '20260001', status: 'DRAFT' }),
      makeCard({ id: 'c2', number: '20260002', status: 'ISSUED' }),
      makeCard({ id: 'c3', number: '20260003', status: 'DRAFT' }),
    ]
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse(many)
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({ draft: null })
    })
    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260003')).toBeTruthy())
    fireEvent.click(screen.getByText('SELECT ALL DRAFT'))
    expect(screen.getByText('BULK PRINT (2)')).toBeTruthy()
    expect(checkboxFor('20260001').checked).toBe(true)
    expect(checkboxFor('20260002').checked).toBe(false)
    expect(checkboxFor('20260003').checked).toBe(true)
  })

  it('SWIFT POS CSV link exports the current filters when no cards are selected', async () => {
    const many = [
      makeCard({ id: 'c1', number: '20260001', status: 'DRAFT' }),
      makeCard({ id: 'c2', number: '20260002', status: 'ISSUED' }),
    ]
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse(many)
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({ draft: null })
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260002')).toBeTruthy())

    const link = screen.getByRole('link', { name: 'SWIFT POS CSV' }) as HTMLAnchorElement
    const initial = new URL(link.getAttribute('href') ?? '', 'http://localhost')
    expect(initial.pathname).toBe('/api/admin/gift-cards/export')
    expect(initial.searchParams.get('venueId')).toBe('v1')
    expect(initial.searchParams.get('year')).toBe('2026')
    expect(initial.searchParams.get('ids')).toBeNull()
    expect(initial.searchParams.get('status')).toBeNull()

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'DRAFT' } })
    await waitFor(() => {
      const current = screen.getByRole('link', { name: 'SWIFT POS CSV' }) as HTMLAnchorElement
      const filtered = new URL(current.getAttribute('href') ?? '', 'http://localhost')
      expect(filtered.searchParams.get('ids')).toBeNull()
      expect(filtered.searchParams.get('status')).toBe('DRAFT')
      expect(filtered.searchParams.get('venueId')).toBe('v1')
    })
  })

  it('SWIFT POS CSV posts selected card ids as a CSV blob download (safe for large selections)', async () => {
    const many = [
      makeCard({ id: 'c1', number: '20260001', status: 'DRAFT' }),
      makeCard({ id: 'c2', number: '20260002', status: 'ISSUED' }),
    ]
    const exportPost = vi.fn()
    const createObjectURL = vi.fn(() => 'blob:csv')
    const revokeObjectURL = vi.fn()
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/export') && init?.method === 'POST') {
        exportPost(init, url)
        return {
          ok: true,
          blob: async () => new Blob(['csv']),
          headers: {
            get: () => 'attachment; filename="gift-cards-swiftpos-2026-12-21.csv"',
          },
        } as unknown as Response
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse(many)
      if (url.includes('/api/admin/gift-card-templates')) return mockResponse([])
      return mockResponse({ draft: null })
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260002')).toBeTruthy())
    expect(screen.getByRole('link', { name: 'SWIFT POS CSV' })).toBeTruthy()

    // Selecting any card switches the header link to the POST/blob download path.
    fireEvent.click(checkboxFor('20260001'))
    fireEvent.click(checkboxFor('20260002'))
    expect(screen.queryByRole('link', { name: 'SWIFT POS CSV' })).toBeNull()
    const exportButton = screen.getByRole('button', { name: 'SWIFT POS CSV' })

    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    fireEvent.click(exportButton)

    await waitFor(() => expect(exportPost).toHaveBeenCalledTimes(1))
    expect(exportPost.mock.calls[0][1]).toBe('/api/admin/gift-cards/export?venueId=v1')
    expect(exportPost.mock.calls[0][0].method).toBe('POST')
    expect(JSON.parse(exportPost.mock.calls[0][0].body as string)).toEqual({ cardIds: ['c1', 'c2'] })
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled())
    expect(revokeObjectURL).toHaveBeenCalled()
    expect(anchorClick).toHaveBeenCalled()

    // Unselecting returns to the filtered GET link.
    fireEvent.click(checkboxFor('20260001'))
    fireEvent.click(checkboxFor('20260002'))
    expect(await screen.findByRole('link', { name: 'SWIFT POS CSV' })).toBeTruthy()
  })

  it('renders the A5 print profiles panel below the cards list', async () => {
    mockFetch({
      '/api/admin/gift-cards?': [],
      '/api/admin/gift-card-templates': [],
      '/api/admin/print-profiles': [],
    })
    render(<GiftCardsClient venueId="v1" />)
    expect(await screen.findByText('A5 PRINT PROFILES')).toBeTruthy()
    expect(await screen.findByText(/NO PRINT PROFILES YET/)).toBeTruthy()
  })

  it('shows the USED IN SWIFT POS badge on reconciled cards', async () => {
    mockFetch({
      '/api/admin/gift-cards?': [
        makeCard({
          id: 'gc-reconciled',
          number: '20260001',
          status: 'ISSUED',
          amount: 50,
          swiftPosReconciledAt: '2026-12-22T00:00:00.000Z',
          swiftPosReconciledSource: 'POS_BALANCE',
        }),
      ],
      '/api/admin/gift-card-templates': [],
      '/api/admin/print-profiles': [],
    })

    render(<GiftCardsClient venueId="v1" />)

    expect(await screen.findByText('USED IN SWIFT POS')).toBeTruthy()
  })

  it('previews the premade current-year next number when no draft remains', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url.includes('/api/admin/gift-cards/next-number')) {
        return res({ draft: null, nextNumber: '20260201' })
      }
      if (url.includes('/api/admin/gift-cards?')) return res([])
      if (url.includes('/api/admin/gift-card-templates')) return res([])
      if (url.includes('/api/admin/print-profiles')) return res([])
      return res({ rows: [], summary: {}, state: 'NOT_CONNECTED' })
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)

    expect(await screen.findByText('NEXT CARD: 20260201')).toBeTruthy()
    expect(screen.getByText(/20260201 WILL BE PREMADE AUTOMATICALLY WHEN YOU ISSUE/)).toBeTruthy()
  })

  it('mounts the SwiftPOS reconcile panel and refreshes cards + next number after apply', async () => {
    const previewBody = {
      venueId: 'v1',
      venueName: 'VENUE V1',
      state: 'OK',
      error: null,
      fetchedAt: '2026-12-22T00:00:00.000Z',
      cached: false,
      currentYear: 2026,
      year: 2026,
      allYears: false,
      cardsTruncated: false,
      summary: {
        drafts: 1,
        posBalance: 1,
        ambiguousZero: 0,
        unknown: 0,
        notInPos: 0,
        ambiguous: 0,
        notConnected: 0,
      },
      rows: [
        {
          cardId: 'c1',
          number: '20260108',
          status: 'DRAFT',
          signal: 'POS_BALANCE',
          pointsBalance: 50,
          preselected: true,
          amount: 50,
          memberNumber: 20260108,
          swiftPosMemberNumber: null,
          linkedManually: false,
        },
      ],
    }
    let nextNumberCalls = 0
    let cardsCalls = 0
    let reconcilePosts = 0
    let reconcilePreviews = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      const res = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response
      if (url.includes('/reconcile-pos') && method === 'POST') {
        reconcilePosts += 1
        return res({ success: true, reconciled: 1, reconciledIds: ['c1'], skipped: [] })
      }
      if (url.includes('/reconcile-pos')) {
        reconcilePreviews += 1
        return res(previewBody)
      }
      if (url.includes('/next-number')) {
        nextNumberCalls += 1
        return res({ draft: { id: 'd1', number: '20260001' }, nextNumber: '20260001' })
      }
      if (url.includes('/api/admin/gift-cards?')) {
        cardsCalls += 1
        return res([makeCard()])
      }
      if (url.includes('/gift-card-templates')) return res([])
      if (url.includes('/print-profiles')) return res([])
      if (url.includes('/pos-link')) {
        return res({
          venueId: 'v1',
          venueName: 'VENUE V1',
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED',
          fetchedAt: null,
          cached: false,
          summary: {
            cards: 0, matched: 0, unmatched: 0, notConnected: 0, draft: 0, voided: 0, expired: 0,
            categoryMismatch: 0, statusMismatch: 0, ambiguous: 0, posMembers: 0, posMembersMatched: 0,
            posMembersUnmatched: 0, posGiftCardMembers: 0, posGiftCardMembersMatched: 0,
            posGiftCardMembersNotInHhh: 0, otherPosMembers: 0, balanceProvided: false,
            pointsProvided: false, balanceFieldPresent: false, pointsFieldPresent: false,
          },
          cards: [],
          posGiftCardsNotInHhh: [],
        })
      }
      return res({})
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    expect(await screen.findByRole('heading', { name: 'GIFT CARDS' })).toBeTruthy()
    await waitFor(() => expect(cardsCalls).toBe(1))
    // The reconcile panel is not mounted until the top popup button is clicked.
    expect(screen.queryByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeNull()
    expect(screen.queryByText('20260108')).toBeNull()
    expect(reconcilePreviews).toBe(0)
    expect(nextNumberCalls).toBe(1)
    expect(cardsCalls).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'SWIFT POS RECONCILE' }))
    expect(await screen.findByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeTruthy()
    expect(await screen.findByText('20260108')).toBeTruthy()
    expect(reconcilePreviews).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (1)' }))

    await waitFor(() => expect(reconcilePosts).toBe(1))
    await waitFor(() => expect(nextNumberCalls).toBe(2))
    await waitFor(() => expect(cardsCalls).toBe(2))
    expect(await screen.findByText('RECONCILED 1 CARD — MARKED USED IN SWIFT POS')).toBeTruthy()
  })

  it('links GIFT CARD SETTINGS to the SwiftPOS settings tab', async () => {
    mockFetch({
      '/api/admin/gift-cards?': [card],
      '/api/admin/gift-card-templates': [],
      '/api/admin/print-profiles': [],
    })

    render(<GiftCardsClient venueId="v1" />)

    const link = await screen.findByRole('link', { name: 'GIFT CARD SETTINGS' })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
  })

  it('opens one gift-card popup at a time and lazy-loads each panel only when opened', async () => {
    const calls = { guides: 0, posLink: 0, reconcile: 0 }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/guides')) {
        calls.guides += 1
        return mockResponse(guidesPayload)
      }
      if (url.includes('/customer-memberships/gift-cards/pos-link')) {
        calls.posLink += 1
        return mockResponse(posLinkNotConnected)
      }
      if (url.includes('/api/admin/gift-cards/reconcile-pos')) {
        calls.reconcile += 1
        return mockResponse({
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED',
          rows: [],
          summary: {
            drafts: 0,
            posBalance: 0,
            ambiguousZero: 0,
            unknown: 0,
            notInPos: 0,
            ambiguous: 0,
            notConnected: 0,
          },
          fetchedAt: null,
          cached: false,
          currentYear: 2026,
          year: 2026,
          allYears: false,
          cardsTruncated: false,
        })
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse([card])
      if (url.includes('/next-number')) return mockResponse({ draft: null })
      if (url.includes('/gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByRole('heading', { name: 'GIFT CARDS' })
    await waitFor(() => expect(screen.getByTitle('OPEN 20260001')).toBeTruthy())

    // No panel is mounted and none of the popup endpoints are fetched on load.
    expect(calls).toEqual({ guides: 0, posLink: 0, reconcile: 0 })
    expect(screen.queryByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'GIFT CARD GUIDES' }))
    expect(await screen.findByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeTruthy()
    expect(await screen.findByText('SELLING GIFT CARDS')).toBeTruthy()
    expect(calls.guides).toBe(1)
    expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'SWIFT POS LINK' }))
    expect(await screen.findByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeNull()
    expect(calls.guides).toBe(1)
    expect(calls.posLink).toBe(1)
    expect(calls.reconcile).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'SWIFT POS RECONCILE' }))
    expect(await screen.findByRole('heading', { name: 'SWIFT POS RECONCILE' })).toBeTruthy()
    await waitFor(() => expect(calls.reconcile).toBe(1))
    expect(screen.queryByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull()
    expect(calls.guides).toBe(1)
    expect(calls.posLink).toBe(1)
  })

  it('lazy-mounts the WooCommerce category link popup and saves via PUT', async () => {
    let wooGets = 0
    let wooPuts = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/woo-settings')) {
        if (init?.method === 'PUT') {
          wooPuts += 1
          const body = JSON.parse(String(init.body))
          return mockResponse({
            venueId: 'v1',
            giftCardCategoryId: body.giftCardCategoryId,
            giftCardCategoryName: body.giftCardCategoryName,
            canEdit: true,
          })
        }
        wooGets += 1
        return mockResponse({
          venueId: 'v1',
          giftCardCategoryId: '42',
          giftCardCategoryName: 'GIFT CARDS',
          canEdit: true,
        })
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) {
        return mockResponse([card])
      }
      if (url.includes('next-number')) return mockResponse({ draft: null })
      if (url.includes('gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByRole('heading', { name: 'GIFT CARDS' })
    await waitFor(() => expect(screen.getByTitle('OPEN 20260001')).toBeTruthy())

    expect(screen.queryByRole('heading', { name: 'WOOCOMMERCE' })).toBeNull()
    expect(wooGets).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'WOOCOMMERCE' }))
    expect(await screen.findByRole('heading', { name: 'WOOCOMMERCE' })).toBeTruthy()
    expect(await screen.findByText('LINKED: GIFT CARDS')).toBeTruthy()
    expect(wooGets).toBe(1)

    fireEvent.change(screen.getByLabelText('CATEGORY NAME'), {
      target: { value: 'GIFT VOUCHERS' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LINK' }))

    await waitFor(() => expect(wooPuts).toBe(1))
    expect(await screen.findByText('LINKED: GIFT VOUCHERS')).toBeTruthy()
  })

  it('closes the popup on CLOSE, overlay click and Escape, and ignores clicks on panel controls', async () => {
    let posLinkCalls = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/customer-memberships/gift-cards/pos-link')) {
        posLinkCalls += 1
        return mockResponse(posLinkNotConnected)
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse([card])
      if (url.includes('/gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByRole('heading', { name: 'GIFT CARDS' })
    const open = screen.getByRole('button', { name: 'SWIFT POS LINK' })
    const overlay = () => document.querySelector('.bg-scrim') as HTMLElement

    // CLOSE button.
    fireEvent.click(open)
    expect(await screen.findByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'CLOSE' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull())
    expect(overlay()).toBeNull()

    // Overlay click.
    fireEvent.click(open)
    expect(await screen.findByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    fireEvent.click(overlay())
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull())
    expect(overlay()).toBeNull()

    // Clicking an interactive control inside the panel must not close the popup.
    fireEvent.click(open)
    expect(await screen.findByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeTruthy()
    const refresh = within(overlay()).getByRole('button', { name: /REFRESH/ })
    const beforeRefresh = posLinkCalls
    fireEvent.click(refresh)
    await waitFor(() => expect(posLinkCalls).toBe(beforeRefresh + 1))
    expect(screen.getByRole('heading', { name: 'SWIFT POS LINK' })).toBeTruthy()
    expect(document.querySelector('.bg-scrim')).toBeTruthy()

    // Escape.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'SWIFT POS LINK' })).toBeNull())
    expect(overlay()).toBeNull()
  })

  it('closes a nested guide popup on Escape before the outer gift-card popup', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/guides')) return mockResponse(guidesPayload)
      if (url.includes('/api/admin/guides/g1')) return mockResponse(guideDetail)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse([card])
      if (url.includes('/gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByRole('heading', { name: 'GIFT CARDS' })

    fireEvent.click(screen.getByRole('button', { name: 'GIFT CARD GUIDES' }))
    expect(await screen.findByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeTruthy()
    const outerOverlay = document.querySelector('.bg-scrim') as HTMLElement
    fireEvent.click(await within(outerOverlay).findByRole('button', { name: 'OPEN' }))

    expect(await screen.findByText('Steps')).toBeTruthy()
    expect(document.querySelectorAll('.bg-scrim')).toHaveLength(2)

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Steps')).toBeNull())
    expect(screen.getByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeTruthy()
    expect(document.querySelectorAll('.bg-scrim')).toHaveLength(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'GIFT CARD GUIDES' })).toBeNull())
    expect(document.querySelectorAll('.bg-scrim')).toHaveLength(0)
  })

  it('shows the remaining balance on each card row (partial, unredeemed, full, over-redeemed and null)', async () => {
    const cards = [
      makeCard({ id: 'c1', number: '20260001', amount: 101, redeemedAmount: 50, status: 'ISSUED' }),
      makeCard({ id: 'c2', number: '20260002', amount: 50, redeemedAmount: 0, status: 'ISSUED' }),
      makeCard({ id: 'c3', number: '20260003', amount: 100, redeemedAmount: 100, status: 'REDEEMED' }),
      makeCard({ id: 'c4', number: '20260004', amount: 50, redeemedAmount: 80, status: 'REDEEMED' }),
      makeCard({ id: 'c5', number: '20260005', amount: 25, redeemedAmount: null, status: 'DRAFT' }),
    ]
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse(cards)
      if (url.includes('/gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260005')).toBeTruthy())

    // Partially redeemed: remaining balance + face value.
    expect(screen.getByText('$51.00 LEFT')).toBeTruthy()
    expect(screen.getByText('OF $101.00')).toBeTruthy()
    // Unredeemed: remaining balance only.
    expect(screen.getByText('$50.00 LEFT')).toBeTruthy()
    // Fully redeemed (including over-redeemed) clamps to $0.00 with warning tone.
    const zero = screen.getAllByText('$0.00 LEFT')
    expect(zero).toHaveLength(2)
    for (const badge of zero) expect(badge.className).toContain('border-warning')
    expect(screen.getAllByText('OF $50.00')).toHaveLength(1)
    // Missing/null redeemedAmount is treated as zero.
    expect(screen.getByText('$25.00 LEFT')).toBeTruthy()
    expect(screen.queryByText('OF $25.00')).toBeNull()
  })

  it('shows the derived Woo/SwiftPOS credit state instead of $x LEFT on Woo-linked cards', async () => {
    const awaiting = makeCard({
      id: 'w1',
      number: '20260010',
      amount: 100,
      status: 'ISSUED',
      wooOrderNumber: '501',
      wooCreditState: {
        linked: true,
        purchaseId: 'p1',
        purchaseStatus: 'ISSUED',
        blocked: true,
        creditState: 'AWAITING_SWIFT_POS_CREDIT',
        awaitingSwiftPosCredit: true,
        swiftPosConfirmed: false,
        expectedAmount: 100,
        swiftPosBalance: null,
        drift: false,
        label: 'AWAITING SWIFT POS CREDIT',
        badge: 'AWAITING SWIFT POS CREDIT',
        detail: 'EXPECTED $100.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS',
        orderNumber: '501',
        orderRef: 'ORDER #501',
        warning: null,
      },
    })
    const confirmed = makeCard({
      id: 'w2',
      number: '20260011',
      amount: 100,
      status: 'SENT',
      wooOrderNumber: '502',
      wooCreditState: {
        linked: true,
        purchaseId: 'p2',
        purchaseStatus: 'ISSUED',
        blocked: true,
        creditState: 'SWIFT_POS_CONFIRMED',
        awaitingSwiftPosCredit: false,
        swiftPosConfirmed: true,
        expectedAmount: 100,
        swiftPosBalance: 120,
        drift: true,
        label: 'SWIFT POS $120.00 (RECONCILED)',
        badge: 'SWIFT POS CONFIRMED',
        detail: 'EXPECTED $100.00 → SWIFT POS $120.00 (RECONCILED)',
        orderNumber: '502',
        orderRef: 'ORDER #502',
        warning: null,
      },
    })
    mockFetch({ '/api/admin/gift-cards?': [awaiting, confirmed], '/api/admin/gift-card-templates': [] })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await waitFor(() => expect(screen.getByTitle('OPEN 20260010')).toBeTruthy())
    expect(
      screen.getByText('EXPECTED $100.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS'),
    ).toBeTruthy()
    expect(screen.queryByText('$100.00 LEFT')).toBeNull()
    expect(
      screen.getByText('EXPECTED $100.00 → SWIFT POS $120.00 (RECONCILED)'),
    ).toBeTruthy()
    expect(screen.getByText('WOO #501')).toBeTruthy()
  })

  it('lazy-mounts the WOO PURCHASES popup and fetches purchases only when opened', async () => {
    let purchaseGets = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/admin/gift-cards/purchases?')) {
        purchaseGets += 1
        return mockResponse({
          venueId: 'v1',
          canIssue: true,
          canVoid: true,
          purchases: [
            {
              id: 'p1',
              wooOrderId: '501',
              orderNumber: '501',
              status: 'PENDING',
              paid: true,
              paidAt: '2026-12-23T00:00:00.000Z',
              customerName: 'LIAM HEAVEN',
              customerEmail: 'liam@example.com',
              message: null,
              amount: 100,
              refundedTotal: 0,
              currency: 'NZD',
              warning: null,
              giftCardId: null,
              issuedAt: null,
              cancelledAt: null,
              voidedAt: null,
              createdAt: '2026-12-23T00:00:00.000Z',
              updatedAt: '2026-12-23T00:00:00.000Z',
              card: null,
              wooCreditState: null,
            },
          ],
        })
      }
      if (url.includes('/api/admin/gift-cards?') && !url.includes('next-number')) return mockResponse([card])
      if (url.includes('next-number')) return mockResponse({ draft: null })
      if (url.includes('gift-card-templates')) return mockResponse([])
      return mockResponse({})
    })

    render(<GiftCardsClient venueId="v1" defaultYear="2026" />)
    await screen.findByRole('heading', { name: 'GIFT CARDS' })
    expect(purchaseGets).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'WOO PURCHASES' }))
    expect(await screen.findByRole('heading', { name: 'WOO PURCHASES' })).toBeTruthy()
    expect(await screen.findByText(/WOO ORDER #501/)).toBeTruthy()
    expect(purchaseGets).toBe(1)
  })
})
