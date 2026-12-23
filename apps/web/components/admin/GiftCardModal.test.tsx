import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { GiftCardModal } from '@/components/admin/GiftCardModal'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

const cardDetail = {
  card: {
    id: 'card-1',
    number: '0005',
    amount: 50,
    customerName: 'Liam Heaven',
    customerEmail: 'buyer@example.com',
    message: 'Enjoy!',
    status: 'ISSUED',
    isInternal: false,
    wooOrderId: 'woo-1',
    issuedAt: '2026-09-08T00:00:00.000Z',
    sentAt: null,
    pdfPath: '/uploads/gift-cards/Gift Card - 0005.pdf',
    notes: null,
    createdAt: '2026-09-08T00:00:00.000Z',
    updatedAt: '2026-09-08T01:00:00.000Z',
    history: [{ at: '2026-09-08T00:00:00.000Z', type: 'ISSUED', note: 'PDF GENERATED' }],
  },
  order: {
    id: 'woo-1',
    wooOrderId: '35',
    orderNumber: '35',
    source: 'WOO',
    status: 'completed',
    opStatus: 'FINALISED',
    paymentStatus: 'PAID',
    paymentMethod: 'cod',
    paidAt: null,
    customerName: 'Liam Heaven',
    customerEmail: 'buyer@example.com',
    customerPhone: null,
    partySize: null,
    serviceDate: null,
    serviceTime: null,
    totalAmount: 50,
    notes: null,
    createdAt: '2026-09-08T00:00:00.000Z',
    syncedAt: null,
    items: [],
  },
  logs: [],
}

const routeMap: Record<string, unknown> = {
  '/api/admin/gift-cards/card-1/detail': cardDetail,
}

// The replace popup overlays the card detail form — its inputs duplicate the
// detail form's placeholders, so scope queries to the popup's field box (the
// one holding the unique REASON input).
function popupFields(): HTMLElement {
  const reason = screen.getByPlaceholderText('WRONG AMOUNT PRINTED / TYPO ON NAME — BE SPECIFIC') as HTMLInputElement
  return reason.closest('div.space-y-2') as HTMLElement
}

describe('GiftCardModal replacement', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
    vi.spyOn(global, 'fetch').mockImplementation(mocks.fetch)
    mocks.fetch.mockClear()
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/replace')) {
        return {
          ok: true,
          json: async () => ({ oldCard: { id: 'card-1', number: '0005' }, newCard: { id: 'card-9', number: '0007', amount: 100, status: 'ISSUED' } }),
        } as Response
      }
      const data = routeMap[url]
      return { ok: true, json: async () => data } as Response
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows REPLACE CARD for an ISSUED card and pre-fills the popup from the card', async () => {
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const btn = await screen.findByRole('button', { name: 'REPLACE CARD' })
    fireEvent.click(btn)

    expect(screen.getByText('REPLACE GIFT CARD — 0005')).toBeTruthy()
    const fields = popupFields()
    const reason = within(fields).getByPlaceholderText('WRONG AMOUNT PRINTED / TYPO ON NAME — BE SPECIFIC') as HTMLInputElement
    expect(reason).toBeTruthy()
    expect((within(fields).getByPlaceholderText('CUSTOMER NAME') as HTMLInputElement).value).toBe('Liam Heaven')
    expect((within(fields).getByPlaceholderText('email@example.com') as HTMLInputElement).value).toBe('buyer@example.com')
    expect((within(fields).getByPlaceholderText('0.00') as HTMLInputElement).value).toBe('50')
  })

  it('POSTs the corrected details + reason to the replace endpoint and reports the new number', async () => {
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const btn = await screen.findByRole('button', { name: 'REPLACE CARD' })
    fireEvent.click(btn)

    const fields = popupFields()
    fireEvent.change(within(fields).getByPlaceholderText('WRONG AMOUNT PRINTED / TYPO ON NAME — BE SPECIFIC'), { target: { value: 'Wrong amount printed' } })
    const amount = within(fields).getByPlaceholderText('0.00') as HTMLInputElement
    fireEvent.change(amount, { target: { value: '100' } })
    fireEvent.change(within(fields).getByPlaceholderText('email@example.com'), { target: { value: 'corrected@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'VOID & ISSUE REPLACEMENT' }))

    await waitFor(() => {
      const call = mocks.fetch.mock.calls.find((c: unknown[]) => String(c[0]).endsWith('/replace'))
      expect(call).toBeTruthy()
      expect(JSON.parse(String((call as unknown[])[1] && ((call as unknown[])[1] as RequestInit).body))).toEqual({
        reason: 'Wrong amount printed',
        customerName: 'Liam Heaven',
        customerEmail: 'corrected@example.com',
        amount: 100,
        message: 'Enjoy!',
      })
    })
    expect(await screen.findByText('REPLACED — NEW CARD #0007')).toBeTruthy()
  })

  it('refuses to replace without a reason', async () => {
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const btn = await screen.findByRole('button', { name: 'REPLACE CARD' })
    fireEvent.click(btn)
    fireEvent.click(screen.getByRole('button', { name: 'VOID & ISSUE REPLACEMENT' }))
    expect(await screen.findByText('A REASON IS REQUIRED')).toBeTruthy()
    expect(mocks.fetch.mock.calls.some((c: unknown[]) => String(c[0]).endsWith('/replace'))).toBe(false)
  })

  it('RESET posts to /reset and reports the new DRAFT state', async () => {
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/reset')) {
        return { ok: true, json: async () => ({ ...cardDetail.card, status: 'DRAFT', amount: 0 }) } as Response
      }
      const data = routeMap[url]
      return { ok: true, json: async () => data } as Response
    })
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const btn = await screen.findByRole('button', { name: 'RESET' })
    fireEvent.click(btn)
    expect(window.confirm).toHaveBeenCalled()
    await waitFor(() => {
      expect(mocks.fetch.mock.calls.some((c: unknown[]) => String(c[0]).endsWith('/reset'))).toBe(true)
    })
    expect(await screen.findByText('RESET TO DRAFT — SAME NUMBER, HISTORY KEPT')).toBeTruthy()
  })

  it('DELETE appears for VOIDED and DRAFT cards, not ISSUED, and confirms the number stays retired', async () => {
    const del = vi.fn()
    const withStatus = (status: string) => ({
      ...cardDetail,
      card: { ...cardDetail.card, status, pdfPath: null },
    })
    const mockDetail = (detail: unknown) => {
      mocks.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (init?.method === 'DELETE') {
          del(init)
          return { ok: true, json: async () => ({ success: true }) } as Response
        }
        if (url.endsWith('/detail')) return { ok: true, json: async () => detail } as Response
        return { ok: true, json: async () => ({}) } as Response
      })
    }

    mockDetail(withStatus('VOIDED'))
    const voidedRender = render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'DELETE' }))
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    const confirmText = (window.confirm as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as string
    expect(confirmText).toContain('NUMBER IS RETIRED')
    expect(confirmText).toContain('NEVER REUSED')
    expect(confirmText).toContain('HISTORY ARE KEPT')
    expect(confirmText).toContain('ONLY DRAFT OR VOIDED CARDS CAN BE DELETED')
    voidedRender.unmount()

    mockDetail(withStatus('DRAFT'))
    const draftRender = render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    expect(await screen.findByRole('button', { name: 'DELETE' })).toBeTruthy()
    draftRender.unmount()

    // An ISSUED card must not offer DELETE (void or reset first).
    mockDetail(withStatus('ISSUED'))
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    await screen.findByRole('button', { name: 'REPLACE CARD' })
    expect(screen.queryByRole('button', { name: 'DELETE' })).toBeNull()
  })

  it('shows the issued card PDF as an inline preview with the history underneath', async () => {
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    const frame = await screen.findByTitle('GIFT CARD PREVIEW')
    expect(frame.getAttribute('data-pdf-src')).toBe(
      '/api/admin/gift-cards/card-1/pdf?inline=1&v=2026-09-08T01%3A00%3A00.000Z',
    )
    expect(screen.getByText('ISSUED PDF')).toBeTruthy()

    // History sits in the right-hand column below the preview.
    const history = screen.getByText(/HISTORY — EVERYTHING/)
    expect(frame.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders ORDER · APP history rows from the order history feed', async () => {    const withOrderHistory = {
      ...cardDetail,
      order: {
        ...cardDetail.order!,
        history: [
          { at: '2026-09-10T00:00:00.000Z', type: 'PAYMENT_CONFIRMED', note: 'PAYMENT CONFIRMED IN THE APP — GIFT CARD #20260004 ISSUED' },
          { at: '2026-09-09T23:00:00.000Z', type: 'CARD_ISSUED', note: 'GIFT CARD #20260004 ISSUED' },
        ],
      },
    }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/detail')) return { ok: true, json: async () => withOrderHistory } as Response
      return { ok: true, json: async () => ({}) } as Response
    })
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const chips = await screen.findAllByText('ORDER · APP')
    expect(chips.length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('PAYMENT CONFIRMED IN THE APP — GIFT CARD #20260004 ISSUED')).toBeTruthy()
    expect(screen.getByText('PAYMENT CONFIRMED')).toBeTruthy()
  })

  it('blocks HHH redeem/replace/reset and status edits on a Woo purchase card but keeps VOID + contact edits', async () => {
    const wooDetail = {
      ...cardDetail,
      card: {
        ...cardDetail.card,
        wooPurchase: {
          id: 'p1',
          wooOrderId: '501',
          orderNumber: '501',
          status: 'ISSUED',
          paid: true,
          paidAt: '2026-12-23T00:00:00.000Z',
          customerName: 'Liam Heaven',
          customerEmail: 'buyer@example.com',
          message: 'Enjoy!',
          amount: 50,
          refundedTotal: 0,
          currency: 'NZD',
          lines: [],
          warning: null,
          giftCardId: 'card-1',
          issuedAt: '2026-12-23T00:00:00.000Z',
          cancelledAt: null,
          voidedAt: null,
          createdAt: '2026-12-23T00:00:00.000Z',
          updatedAt: '2026-12-23T00:00:00.000Z',
        },
        wooCreditState: {
          linked: true,
          purchaseId: 'p1',
          purchaseStatus: 'ISSUED',
          blocked: true,
          creditState: 'AWAITING_SWIFT_POS_CREDIT',
          awaitingSwiftPosCredit: true,
          swiftPosConfirmed: false,
          expectedAmount: 50,
          swiftPosBalance: null,
          drift: false,
          label: 'AWAITING SWIFT POS CREDIT',
          badge: 'AWAITING SWIFT POS CREDIT',
          detail: 'EXPECTED $50.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS',
          orderNumber: '501',
          orderRef: 'ORDER #501',
          warning: null,
        },
      },
    }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/detail')) {
        return { ok: true, json: async () => wooDetail } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })

    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    expect(await screen.findByText('AWAITING SWIFT POS CREDIT')).toBeTruthy()
    expect(
      screen.getAllByText('EXPECTED $50.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS').length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('button', { name: 'REDEEM FULL BALANCE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REPLACE CARD' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'RESET' })).toBeNull()
    expect(screen.queryByText('STATUS — SET DIRECTLY')).toBeNull()
    expect(screen.getByRole('button', { name: 'VOID' })).toBeTruthy()
    expect((screen.getByPlaceholderText('0.00') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByPlaceholderText('CUSTOMER NAME') as HTMLInputElement).disabled).toBe(false)
  })

  it('keeps a VOIDED Woo-linked card locked after refund (no RESET/status, DELETE allowed)', async () => {
    const voidedWooDetail = {
      ...cardDetail,
      card: {
        ...cardDetail.card,
        status: 'VOIDED',
        wooPurchase: null,
        wooCreditState: {
          linked: true,
          purchaseId: 'p1',
          purchaseStatus: 'VOIDED',
          blocked: true,
          creditState: 'VOIDED',
          awaitingSwiftPosCredit: false,
          swiftPosConfirmed: false,
          expectedAmount: 50,
          swiftPosBalance: null,
          drift: false,
          label: 'VOIDED',
          badge: 'VOIDED',
          detail: 'VOIDED — WOO REFUND/CANCEL — ORDER #501 — LOCKED IN HHH',
          orderNumber: '501',
          orderRef: 'ORDER #501',
          warning: null,
        },
      },
    }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/detail')) {
        return { ok: true, json: async () => voidedWooDetail } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })

    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    expect(await screen.findByRole('button', { name: 'DELETE' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'RESET' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REDEEM FULL BALANCE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REPLACE CARD' })).toBeNull()
    expect(screen.queryByText('STATUS — SET DIRECTLY')).toBeNull()
    expect((screen.getByPlaceholderText('0.00') as HTMLInputElement).disabled).toBe(true)
  })
})

describe('GiftCardModal UPDATE PDF', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
    vi.spyOn(global, 'fetch').mockImplementation(mocks.fetch)
    mocks.fetch.mockClear()
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const data = routeMap[String(input)]
      return { ok: true, json: async () => data } as Response
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses the updatedAt returned by the reprint to reload the viewer', async () => {
    const updatedCard = { ...cardDetail.card, updatedAt: '2026-09-08T02:00:00.000Z' }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url === '/api/admin/gift-cards/card-1/pdf') {
        return { ok: true, json: async () => updatedCard } as Response
      }
      const data = routeMap[url]
      return { ok: true, json: async () => data } as Response
    })
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    const btn = await screen.findByRole('button', { name: 'UPDATE PDF' })
    const frame = await screen.findByTitle('GIFT CARD PREVIEW')
    expect(frame.getAttribute('data-pdf-src')).toBe(
      '/api/admin/gift-cards/card-1/pdf?inline=1&v=2026-09-08T01%3A00%3A00.000Z',
    )

    fireEvent.click(btn)

    await waitFor(() => {
      const call = mocks.fetch.mock.calls.find(
        (c: unknown[]) => String(c[0]) === '/api/admin/gift-cards/card-1/pdf',
      )
      expect(call).toBeTruthy()
      expect(((call as unknown[])[1] as RequestInit).method).toBe('POST')
    })
    expect(await screen.findByText('PDF UPDATED — SHOWS THE CURRENT AMOUNT')).toBeTruthy()
    await waitFor(() => {
      expect(frame.getAttribute('data-pdf-src')).toBe(
        '/api/admin/gift-cards/card-1/pdf?inline=1&v=2026-09-08T02%3A00%3A00.000Z',
      )
    })
  })

  it('disables UPDATE PDF until the typed amount is saved', async () => {
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    const btn = await screen.findByRole('button', { name: 'UPDATE PDF' })
    expect(btn).not.toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '90' } })
    expect(btn).toBeDisabled()
    expect(await screen.findByText('AMOUNT CHANGED — SAVE DETAILS BEFORE UPDATE PDF')).toBeTruthy()

    fireEvent.click(btn)
    expect(
      mocks.fetch.mock.calls.some((c: unknown[]) => String(c[0]) === '/api/admin/gift-cards/card-1/pdf'),
    ).toBe(false)
  })

  it('hides UPDATE PDF for a DRAFT card and a redeemed card', async () => {
    const draft = { ...cardDetail, card: { ...cardDetail.card, status: 'DRAFT', pdfPath: null } }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/detail')) return { ok: true, json: async () => draft } as Response
      return { ok: true, json: async () => ({}) } as Response
    })
    const { unmount } = render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    await screen.findByRole('button', { name: 'SAVE DETAILS' })
    expect(screen.queryByRole('button', { name: 'UPDATE PDF' })).toBeNull()
    unmount()

    const redeemed = { ...cardDetail, card: { ...cardDetail.card, status: 'REDEEMED' } }
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/detail')) return { ok: true, json: async () => redeemed } as Response
      return { ok: true, json: async () => ({}) } as Response
    })
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    await screen.findByRole('button', { name: 'SAVE DETAILS' })
    expect(screen.queryByRole('button', { name: 'UPDATE PDF' })).toBeNull()
  })
})

describe('GiftCardModal print layout selector', () => {
  const profiles = [
    { id: 'p1', name: 'A5 VOUCHER', isDefault: true },
    { id: 'p2', name: 'MESSAGE SHEET', isDefault: false },
  ]

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('previews and opens a saved A5 profile without POSTing /pdf', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/print-profiles') return res(profiles)
      if (url.endsWith('/detail')) return res(cardDetail)
      if (url === '/api/admin/gift-card-templates') return res([])
      return res({})
    })

    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    const select = (await screen.findByLabelText('Print layout')) as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'STORED PDF',
      'A5 VOUCHER — DEFAULT',
      'MESSAGE SHEET',
    ])
    const frame = await screen.findByTitle('GIFT CARD PREVIEW')
    expect(frame.getAttribute('data-pdf-src')).toBe(
      '/api/admin/gift-cards/card-1/pdf?inline=1&v=2026-09-08T01%3A00%3A00.000Z',
    )

    fireEvent.change(select, { target: { value: 'p1' } })

    await waitFor(() => {
      expect(frame.getAttribute('data-pdf-src')).toBe(
        '/api/admin/gift-cards/card-1/print-pdf?profileId=p1&v=2026-09-08T01%3A00%3A00.000Z&inline=1',
      )
    })
    expect(screen.getByText('PRINT PROFILE — A5 VOUCHER')).toBeTruthy()

    // Opening the viewer uses the profile URL (inline) and its attachment sibling.
    fireEvent.click(screen.getByRole('button', { name: 'VIEW / PRINT PDF' }))
    const viewerFrame = await screen.findByTitle('GIFT CARD 0005')
    expect(viewerFrame.getAttribute('data-pdf-src')).toBe(
      '/api/admin/gift-cards/card-1/print-pdf?profileId=p1&v=2026-09-08T01%3A00%3A00.000Z&inline=1',
    )
    expect(screen.getByTestId('pdf-action-bar')).toBeTruthy()

    // Previewing/printing a profile must never rewrite the stored snapshot.
    const pdfPosts = fetchSpy.mock.calls.filter(
      ([url, init]) =>
        String(url) === '/api/admin/gift-cards/card-1/pdf' &&
        (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(pdfPosts).toHaveLength(0)
  })

  it('can switch back to the stored issued PDF snapshot', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url === '/api/admin/print-profiles') return res(profiles)
      if (url.endsWith('/detail')) return res(cardDetail)
      if (url === '/api/admin/gift-card-templates') return res([])
      return res({})
    })
    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)
    const select = (await screen.findByLabelText('Print layout')) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'p2' } })
    await waitFor(() => {
      expect(screen.getByTitle('GIFT CARD PREVIEW').getAttribute('data-pdf-src')).toContain('profileId=p2')
    })
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() => {
      expect(screen.getByTitle('GIFT CARD PREVIEW').getAttribute('data-pdf-src')).toBe(
        '/api/admin/gift-cards/card-1/pdf?inline=1&v=2026-09-08T01%3A00%3A00.000Z',
      )
    })
  })
})

describe('GiftCardModal reconciled SwiftPOS card (#581)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows USED IN SWIFT POS read-only state and hides redeem, replace, reset, void and status jump', async () => {
    const reconciled = {
      ...cardDetail,
      card: {
        ...cardDetail.card,
        status: 'ISSUED',
        pdfPath: null,
        swiftPosReconciledAt: '2026-12-22T00:00:00.000Z',
        swiftPosReconciledSource: 'POS_BALANCE',
        history: [
          {
            at: '2026-12-22T00:00:00.000Z',
            type: 'POS_RECONCILED',
            note: 'USED IN SWIFT POS — MARKED ISSUED',
          },
        ],
      },
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const res = (data: unknown) => ({ ok: true, json: async () => data }) as Response
      if (url.endsWith('/detail')) return res(reconciled)
      if (url === '/api/admin/gift-card-templates') return res([])
      if (url === '/api/admin/print-profiles') return res([])
      return res({})
    })

    render(<GiftCardModal cardId="card-1" onClose={() => {}} onChanged={() => {}} />)

    expect(await screen.findByText('USED IN SWIFT POS — READ-ONLY IN HHH')).toBeTruthy()
    expect(screen.getAllByText('USED IN SWIFT POS').length).toBeGreaterThanOrEqual(2) // header badge + history label
    expect(screen.getAllByText(/REDEEM IN SWIFT POS/).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'REDEEM' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REDEEM FULL BALANCE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REPLACE CARD' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'RESET' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'VOID' })).toBeNull()
    expect(screen.queryByText('STATUS — SET DIRECTLY')).toBeNull()
    expect(screen.getByRole('button', { name: 'SAVE DETAILS' })).toBeDisabled()
  })
})
