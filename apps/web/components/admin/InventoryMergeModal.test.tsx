import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import {
  InventoryMergeModal,
  type InventoryMergeCandidate,
} from '@/components/admin/InventoryMergeModal'

const ITEMS: InventoryMergeCandidate[] = [
  { id: 'm1', name: 'MASTER ITEM', venueId: 'v1' },
  { id: 'd1', name: 'DUP ONE', venueId: 'v1' },
]

const PREVIEW = {
  master: { id: 'm1', name: 'MASTER ITEM' },
  duplicates: [{ id: 'd1', name: 'DUP ONE' }],
  fields: [
    {
      key: 'name',
      label: 'NAME',
      kind: 'TEXT',
      nullable: false,
      defaultRule: 'MASTER',
      values: { m1: 'MASTER ITEM', d1: 'DUP ONE' },
      sourceId: 'm1',
      value: 'MASTER ITEM',
      autoFilled: false,
      changed: false,
    },
    {
      key: 'totalQty',
      label: 'TOTAL QTY',
      kind: 'NUMBER',
      nullable: false,
      defaultRule: 'SUM',
      values: { m1: 2, d1: 3 },
      sourceId: '__SUM__',
      value: 5,
      autoFilled: false,
      changed: true,
      sumValue: 5,
    },
    {
      key: 'storageNotes',
      label: 'STORAGE NOTES',
      kind: 'TEXT',
      nullable: true,
      defaultRule: 'MASTER',
      values: { m1: null, d1: 'TOP SHELF' },
      sourceId: 'd1',
      value: 'TOP SHELF',
      autoFilled: true,
      changed: true,
    },
  ],
  referenceCounts: {
    byTable: { recipeLineItem: 2 },
    perDuplicate: { d1: { recipeLineItem: 2 } },
  },
  conflicts: [{ code: 'STOCKTAKE_LINE_SUMMED', message: 'STOCKTAKE LINE QUANTITIES SUMMED' }],
  warnings: [{ code: 'DUPLICATE_SERVES', message: 'A MENU PRODUCT NOW HAS 2 SERVES' }],
  hardBlocks: [] as { code: string; message: string }[],
  fingerprint: 'fp-1',
}

const APPLY_RESULT = {
  ok: true,
  masterId: 'm1',
  duplicateIds: ['d1'],
  moved: { recipeLineItem: 2 },
  conflicts: [{ code: 'STOCKTAKE_LINE_SUMMED', message: 'STOCKTAKE LINE QUANTITIES SUMMED' }],
  eventId: 'evt-1',
}

function jsonResponse(data: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response)
}

describe('InventoryMergeModal', () => {
  let previewBody: Record<string, unknown> | null
  let applyBody: Record<string, unknown> | null
  let previewResponse: unknown
  let previewStatus: number
  let applyResponse: unknown
  let applyStatus: number

  beforeEach(() => {
    previewBody = null
    applyBody = null
    previewResponse = PREVIEW
    previewStatus = 200
    applyResponse = APPLY_RESULT
    applyStatus = 200
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/api/admin/inventory/merge/preview') && method === 'POST') {
        previewBody = JSON.parse(String(init?.body))
        return jsonResponse(previewResponse, previewStatus)
      }
      if (url.endsWith('/api/admin/inventory/merge/apply') && method === 'POST') {
        applyBody = JSON.parse(String(init?.body))
        return jsonResponse(applyResponse, applyStatus)
      }
      return jsonResponse({}, 404)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function goToFields() {
    fireEvent.click(screen.getByRole('button', { name: 'NEXT: FIELDS' }))
    await screen.findByText('STEP 2 — FIELDS')
  }

  it('walks MASTER → FIELDS with auto-fill/SUM tags → CONFIRM with conflicts → APPLY payload → DONE', async () => {
    const onMerged = vi.fn()
    const onClose = vi.fn()
    render(
      <InventoryMergeModal
        isOpen
        onClose={onClose}
        items={ITEMS}
        initialMasterId="m1"
        venueId="v1"
        onMerged={onMerged}
      />,
    )

    expect(screen.getByText('STEP 1 — MASTER')).toBeTruthy()
    expect(screen.getByText('MASTER ITEM')).toBeTruthy()
    expect(screen.getByText('DUP ONE')).toBeTruthy()

    await goToFields()
    expect(previewBody).toEqual({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' })
    expect(screen.getByText('FILLED FROM DUP ONE')).toBeTruthy()
    expect(screen.getAllByText('SUM (5)').length).toBeGreaterThan(0)
    expect(screen.getByText(/Used in 2 recipe lines/)).toBeTruthy()

    const nameSelect = screen.getByLabelText('KEEP FOR NAME') as HTMLSelectElement
    expect(nameSelect.value).toBe('m1')
    fireEvent.change(nameSelect, { target: { value: 'd1' } })
    const qtySelect = screen.getByLabelText('KEEP FOR TOTAL QTY') as HTMLSelectElement
    expect(qtySelect.value).toBe('__SUM__')
    fireEvent.change(qtySelect, { target: { value: 'd1' } })

    fireEvent.click(screen.getByRole('button', { name: 'NEXT: CONFIRM' }))
    expect(screen.getByText('STEP 3 — CONFIRM')).toBeTruthy()
    expect(screen.getByText('STOCKTAKE LINE QUANTITIES SUMMED')).toBeTruthy()
    expect(screen.getByText('A MENU PRODUCT NOW HAS 2 SERVES')).toBeTruthy()

    const applyButton = screen.getByRole('button', { name: 'MERGE 2 ITEMS INTO MASTER ITEM' })
    expect((applyButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(applyButton)

    await screen.findByText('STEP 4 — DONE')
    expect(applyBody).toMatchObject({
      masterId: 'm1',
      duplicateIds: ['d1'],
      fingerprint: 'fp-1',
      venueId: 'v1',
    })
    expect((applyBody?.choices as Record<string, { sourceId: string }>).name).toEqual({ sourceId: 'd1' })
    expect((applyBody?.choices as Record<string, { sourceId: string }>).totalQty).toEqual({
      sourceId: 'd1',
    })
    expect((applyBody?.choices as Record<string, { sourceId: string }>).storageNotes).toEqual({
      sourceId: 'd1',
    })
    expect(onMerged).toHaveBeenCalledWith({ masterId: 'm1', eventId: 'evt-1' })
    expect(screen.getByText('2 recipe lines')).toBeTruthy()
    expect(screen.getByText('AUDIT ID: evt-1')).toBeTruthy()
    expect(screen.getByText('CONFLICTS RESOLVED: 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'DONE' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('disables APPLY while a hard block exists', async () => {
    previewResponse = {
      ...PREVIEW,
      hardBlocks: [{ code: 'STOCK_LEDGER', message: 'STOCK LEDGER ROWS EXIST FOR THESE ITEMS' }],
    }
    render(<InventoryMergeModal isOpen onClose={() => {}} items={ITEMS} venueId="v1" />)
    await goToFields()
    fireEvent.click(screen.getByRole('button', { name: 'NEXT: CONFIRM' }))
    expect(screen.getByText('BLOCKED')).toBeTruthy()
    expect(screen.getByText('STOCK LEDGER ROWS EXIST FOR THESE ITEMS')).toBeTruthy()
    const applyButton = screen.getByRole('button', { name: 'MERGE 2 ITEMS INTO MASTER ITEM' })
    expect((applyButton as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows server errors from preview and apply', async () => {
    previewStatus = 403
    previewResponse = { error: 'ITEMS ARE AT DIFFERENT VENUES' }
    const { unmount } = render(
      <InventoryMergeModal isOpen onClose={() => {}} items={ITEMS} venueId="v1" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'NEXT: FIELDS' }))
    expect(await screen.findByText('ITEMS ARE AT DIFFERENT VENUES')).toBeTruthy()
    expect(screen.getByText('STEP 1 — MASTER')).toBeTruthy()
    unmount()

    vi.mocked(global.fetch).mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/merge/preview')) return jsonResponse(PREVIEW, 200)
      if (url.endsWith('/merge/apply')) {
        applyBody = JSON.parse(String(init?.body))
        return jsonResponse(
          { error: 'THE ITEMS CHANGED SINCE THE PREVIEW — RELOAD AND TRY AGAIN', code: 'STALE_PREVIEW' },
          409,
        )
      }
      return jsonResponse({}, 404)
    })
    render(<InventoryMergeModal isOpen onClose={() => {}} items={ITEMS} venueId="v1" />)
    await goToFields()
    fireEvent.click(screen.getByRole('button', { name: 'NEXT: CONFIRM' }))
    fireEvent.click(screen.getByRole('button', { name: 'MERGE 2 ITEMS INTO MASTER ITEM' }))
    expect(
      await screen.findByText('THE ITEMS CHANGED SINCE THE PREVIEW — RELOAD AND TRY AGAIN'),
    ).toBeTruthy()
    expect(applyBody).toBeTruthy()
    expect(screen.getByText('STEP 3 — CONFIRM')).toBeTruthy()
  })

  it('supports the edit-form launch: master preselected and duplicates added from a same-venue picker', async () => {
    const items: InventoryMergeCandidate[] = [{ id: 'm1', name: 'MASTER ITEM', venueId: 'v1' }]
    const available: InventoryMergeCandidate[] = [
      ...items,
      { id: 'd1', name: 'DUP ONE', venueId: 'v1' },
      { id: 'd2', name: 'DUP TWO', venueId: 'v1' },
    ]
    render(
      <InventoryMergeModal
        isOpen
        onClose={() => {}}
        items={items}
        initialMasterId="m1"
        availableItems={available}
        venueId="v1"
      />,
    )

    expect(screen.getByText('STEP 1 — MASTER')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'NEXT: FIELDS' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('CHOOSE MASTER MASTER ITEM') as HTMLInputElement).checked).toBe(true)

    const picker = screen.getByLabelText('ADD DUPLICATE') as HTMLSelectElement
    fireEvent.change(picker, { target: { value: 'd1' } })
    expect(screen.getByText('DUP ONE')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'NEXT: FIELDS' }) as HTMLButtonElement).disabled).toBe(false)

    await goToFields()
    expect(previewBody).toEqual({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' })
  })

  it('supports 3+ duplicates and removing a duplicate in step 1', async () => {
    const three: InventoryMergeCandidate[] = [
      ...ITEMS,
      { id: 'd2', name: 'DUP TWO', venueId: 'v1' },
    ]
    previewResponse = {
      ...PREVIEW,
      duplicates: [
        { id: 'd1', name: 'DUP ONE' },
        { id: 'd2', name: 'DUP TWO' },
      ],
      referenceCounts: { byTable: {}, perDuplicate: { d1: {}, d2: {} } },
    }
    applyResponse = { ...APPLY_RESULT, duplicateIds: ['d1', 'd2'], moved: {} }
    render(<InventoryMergeModal isOpen onClose={() => {}} items={three} venueId="v1" />)

    fireEvent.click(screen.getByRole('button', { name: 'REMOVE DUP TWO' }))
    expect(screen.queryByText('DUP TWO')).toBeNull()
    await goToFields()
    expect(previewBody).toEqual({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' })
    fireEvent.click(screen.getByRole('button', { name: 'NEXT: CONFIRM' }))
    expect(screen.getByText('STEP 3 — CONFIRM')).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('button', { name: 'MERGE 2 ITEMS INTO MASTER ITEM' })).toBeTruthy())
  })
})
