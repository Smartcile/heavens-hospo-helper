import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, explodeRecipeForDrawdown, loadChoiceDrawdowns, runSwiftPosSalesReport, computeSwiftPosConsumption } =
  vi.hoisted(() => ({
    prisma: {
      wooOrder: { findMany: vi.fn() },
      inventoryItem: {
        findMany: vi.fn(),
        create: vi.fn(),
        createMany: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      stockBalance: {
        findMany: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        upsert: vi.fn(),
      },
      stockPosting: { create: vi.fn(), upsert: vi.fn(), update: vi.fn() },
      stockMovement: { create: vi.fn(), createMany: vi.fn() },
      stocktakeRecord: { findFirst: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(),
    },
    explodeRecipeForDrawdown: vi.fn(),
    loadChoiceDrawdowns: vi.fn(),
    runSwiftPosSalesReport: vi.fn(),
    computeSwiftPosConsumption: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('./inventory-engine', () => ({ explodeRecipeForDrawdown }))
vi.mock('./order-drawdown.server', () => ({ loadChoiceDrawdowns }))
vi.mock('./swiftpos-sales.server', () => ({ runSwiftPosSalesReport }))
vi.mock('./swiftpos-consumption.server', () => ({ computeSwiftPosConsumption }))

import {
  previewOrderPosting,
  previewStocktakePosting,
  previewSwiftPosSalesPosting,
} from './stock-posting.server'

type ItemRow = {
  id: string
  name: string
  unit: string
  totalQty: number
  densityGramsPerMl: number | null
  weightPerUnitGrams: number | null
  furnitureType: string | null
  deletedAt: Date | null
  countingUnit: { kind: string; conversionRatio: number } | null
}

function itemRow(overrides: Partial<ItemRow> = {}): ItemRow {
  return {
    id: 'i1',
    name: 'FLOUR',
    unit: 'EA',
    totalQty: 0,
    densityGramsPerMl: null,
    weightPerUnitGrams: 50,
    furnitureType: null,
    deletedAt: null,
    countingUnit: { kind: 'COUNT', conversionRatio: 1 },
    ...overrides,
  }
}

function productRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    name: 'PIE',
    venueId: 'v1',
    recipeId: 'r1',
    deletedAt: null,
    serves: [],
    ...overrides,
  }
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    orderNumber: 'M-0001',
    wooOrderId: null,
    items: [{ qty: 2, options: null, menuItem: productRow() }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.wooOrder.findMany.mockResolvedValue([])
  prisma.inventoryItem.findMany.mockResolvedValue([itemRow()])
  prisma.stockBalance.findMany.mockResolvedValue([])
  prisma.stocktakeRecord.findFirst.mockResolvedValue(null)
  explodeRecipeForDrawdown.mockResolvedValue({ quantities: new Map([['i1', 300]]), warnings: [] })
  loadChoiceDrawdowns.mockResolvedValue(new Map())
  runSwiftPosSalesReport.mockResolvedValue({
    ok: true,
    combined: { sales: [], groups: [], partial: false, truncated: false, complete: true },
  })
  computeSwiftPosConsumption.mockResolvedValue({
    matchedQty: 0,
    totalQty: 0,
    unmatched: [],
    drawdown: [],
    errors: [],
  })
})

describe('previewOrderPosting — LIVE recipe explosion', () => {
  it('explodes the recipe live at preview time and deducts against the ledger balance', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    prisma.stockBalance.findMany.mockResolvedValue([{ inventoryItemId: 'i1', qty: 1000, unit: 'G' }])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const { preview } = result
    expect(preview.source).toBe('ORDER')
    expect(preview.postingKey).toBe('stock:v1:ORDER:DAY:2026-12-15')
    expect(preview.readOnly).toBe(true)
    expect(preview.context).toEqual({ date: '2026-12-15', orders: 1, ordersScanned: 1 })
    expect(preview.lines).toHaveLength(1)
    expect(preview.lines[0]).toMatchObject({
      inventoryItemId: 'i1',
      name: 'FLOUR',
      unit: 'G',
      requiredQty: 300,
      movementQty: -300,
      onHandQty: 1000,
      balanceSource: 'LEDGER',
      balanceAfter: 700,
    })
    expect(explodeRecipeForDrawdown).toHaveBeenCalledWith('r1', 2, prisma)
  })

  it('draws a stocked made child as its backing item and surfaces short/unknown warnings', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    prisma.inventoryItem.findMany.mockResolvedValue([itemRow({ id: 'i1', name: 'AIOLI', unit: 'EA', totalQty: 1 })])
    explodeRecipeForDrawdown.mockResolvedValue({
      quantities: new Map([['i1', 2]]),
      warnings: [
        {
          kind: 'STOCKED_RECIPE_SHORT',
          recipeId: 'r-aioli',
          recipeName: 'AIOLI',
          inventoryItemId: 'i1',
          message: 'AIOLI — NEEDS 2 EA OF AIOLI, ONLY 1 ON HAND (MADE STOCK SHORT — NEVER EXPLODED)',
        },
      ],
    })

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines[0]).toMatchObject({ inventoryItemId: 'i1', requiredQty: 2, movementQty: -2 })
    const warning = result.preview.warnings.find((w) => w.message.includes('MADE STOCK SHORT'))
    expect(warning?.kind).toBe('UNRESOLVED_RECIPE')
    expect(warning?.message).toContain('NEVER EXPLODED')
  })

  it('never reads the frozen explodedIngredients blob', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 2,
            options: null,
            explodedIngredients: { ingredients: [{ inventoryItemId: 'stale', requiredBaseQty: 9999 }] },
            menuItem: productRow(),
          },
        ],
      }),
    ])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    const select = prisma.wooOrder.findMany.mock.calls[0][0]
    expect(JSON.stringify(select)).not.toContain('explodedIngredients')
    if (result.ok) {
      expect(result.preview.lines.map((line) => line.inventoryItemId)).toEqual(['i1'])
    }
  })

  it('merges the selected option drawdown (gram-aware) into the explosion', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 2,
            options: [
              { groupId: 'g1', groupName: 'SIDE', choiceId: 'c1', choiceName: 'SALAD', priceDelta: 3 },
            ],
            menuItem: productRow(),
          },
        ],
      }),
    ])
    // 50 mL of a 1.2 g/mL item per sold unit → 50 × 2 × 1.2 = 120 g.
    loadChoiceDrawdowns.mockResolvedValue(
      new Map([
        [
          'c1',
          {
            inventoryItemId: 'i1',
            qty: 50,
            uom: { id: 'u1', name: 'ML', baseUnit: 'ml', conversionRatio: 1, kind: 'VOLUME' },
            item: { densityGramsPerMl: 1.2, weightPerUnitGrams: null },
          },
        ],
      ]),
    )

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.preview.lines[0].requiredQty).toBe(420)
      expect(result.preview.lines[0].movementQty).toBe(-420)
    }
  })

  it('subtracts a REMOVE choice from the parent build (#666 Phase 3)', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 2,
            options: [
              {
                groupId: 'g1',
                groupName: 'FRIES',
                choiceId: 'c-no-fries',
                choiceName: 'NO FRIES',
                priceDelta: -1,
              },
            ],
            menuItem: productRow(),
          },
        ],
      }),
    ])
    // 1 EA of a 50 g item per sold unit → 50 × 2 = 100 g removed from 300 g.
    loadChoiceDrawdowns.mockResolvedValue(
      new Map([
        [
          'c-no-fries',
          {
            inventoryItemId: 'i1',
            qty: 1,
            uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
            item: { densityGramsPerMl: null, weightPerUnitGrams: 50 },
            action: 'REMOVE',
            name: 'NO FRIES',
          },
        ],
      ]),
    )

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines[0]).toMatchObject({ inventoryItemId: 'i1', requiredQty: 200, movementQty: -200 })
    expect(result.preview.warnings.some((w) => w.message.includes('OPTION'))).toBe(false)
  })

  it('warns when a REMOVE choice subtracts a component the parent build does not contain', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 1,
            options: [
              {
                groupId: 'g1',
                groupName: 'FRIES',
                choiceId: 'c-no-onion',
                choiceName: 'NO ONION',
                priceDelta: 0,
              },
            ],
            menuItem: productRow(),
          },
        ],
      }),
    ])
    loadChoiceDrawdowns.mockResolvedValue(
      new Map([
        [
          'c-no-onion',
          {
            inventoryItemId: 'i-onion',
            qty: 1,
            uom: { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
            item: { densityGramsPerMl: null, weightPerUnitGrams: 50 },
            action: 'REMOVE',
            name: 'NO ONION',
          },
        ],
      ]),
    )

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Base i1 is untouched, the missing i-onion is clamped at 0 (no line).
    expect(result.preview.lines.map((l) => l.inventoryItemId)).toEqual(['i1'])
    expect(result.preview.lines[0].requiredQty).toBe(300)
    const warning = result.preview.warnings.find((w) => w.message.includes('OPTION —'))
    expect(warning?.kind).toBe('UNRESOLVED_RECIPE')
    expect(warning?.message).toMatch(/NO ONION — THE PARENT BUILD DOES NOT CONTAIN THIS COMPONENT/)
  })

  it('skips a shared product and warns instead of deducting the owner venue', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({ items: [{ qty: 1, options: null, menuItem: productRow({ venueId: 'v2' }) }] }),
    ])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines).toEqual([])
    expect(explodeRecipeForDrawdown).not.toHaveBeenCalled()
    expect(result.preview.warnings.some((w) => w.kind === 'SHARED_PRODUCT')).toBe(true)
  })

  it('never deducts furniture', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow({ items: [{ qty: 1, options: null, menuItem: productRow() }] })])
    prisma.inventoryItem.findMany.mockResolvedValue([itemRow({ furnitureType: 'TABLE' })])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines).toEqual([])
    expect(result.preview.warnings.some((w) => w.kind === 'FURNITURE')).toBe(true)
  })

  it('reports a product with no recipe and no usable serve (never guesses)', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 1,
            options: null,
            menuItem: productRow({ recipeId: null, serves: [] }),
          },
        ],
      }),
    ])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines).toEqual([])
    expect(explodeRecipeForDrawdown).not.toHaveBeenCalled()
    expect(result.preview.warnings.some((w) => w.kind === 'UNRESOLVED_RECIPE')).toBe(true)
  })

  it('falls back to the single serve of a recipe-less product', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      orderRow({
        items: [
          {
            qty: 2,
            options: null,
            menuItem: productRow({
              recipeId: null,
              serves: [
                {
                  recipeId: null,
                  inventoryItemId: 'i1',
                  qty: 1,
                  uom: { id: 'u1', name: 'CUP', baseUnit: 'ml', conversionRatio: 250, kind: 'VOLUME' },
                  inventoryItem: { densityGramsPerMl: 0.5, weightPerUnitGrams: null },
                },
              ],
            }),
          },
        ],
      }),
    ])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      // 2 sold × 1 cup × 250 mL × 0.5 g/mL = 250 g
      expect(result.preview.lines[0].requiredQty).toBe(250)
    }
  })

  it('falls back to totalQty as the opening balance when there is no ledger row', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    prisma.inventoryItem.findMany.mockResolvedValue([itemRow({ totalQty: 10 })])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 10 EA × 50 g = 500 g opening, minus the 300 g deduction.
    expect(result.preview.lines[0]).toMatchObject({
      onHandQty: 500,
      balanceSource: 'OPENING_TOTAL_QTY',
      balanceAfter: 200,
      unit: 'G',
    })
  })

  it('warns when the balance would go negative and never clamps it', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    prisma.stockBalance.findMany.mockResolvedValue([{ inventoryItemId: 'i1', qty: 100, unit: 'G' }])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines[0].balanceAfter).toBe(-200)
    expect(result.preview.warnings.some((w) => w.kind === 'NEGATIVE_STOCK')).toBe(true)
  })

  it('reports an item that no longer exists', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    prisma.inventoryItem.findMany.mockResolvedValue([])

    const result = await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines).toEqual([])
    expect(result.preview.warnings.some((w) => w.kind === 'MISSING_ITEM')).toBe(true)
  })
})

describe('previewOrderPosting — order scope', () => {
  it('scopes the query to the venue, the service date and the stock-bearing states', async () => {
    await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })

    const where = prisma.wooOrder.findMany.mock.calls[0][0].where
    expect(where.venueId).toBe('v1')
    expect(where.deletedAt).toBeNull()
    expect(where.serviceDate).toEqual(new Date('2026-12-15T00:00:00.000Z'))
    // Cancelled on EITHER lifecycle is out: the store status and our op status
    // are independent, so `status: COMPLETED` must not rescue an op-cancelled order.
    expect(where.status).toEqual({ not: 'CANCELLED' })
    expect(where.opStatus).toEqual({ not: 'CANCELLED' })
    expect(where.OR).toEqual([{ opStatus: 'FINALISED' }, { status: 'COMPLETED' }])
  })
})

describe('previewStocktakePosting', () => {
  it('converts the Int count into the canonical unit before the delta', async () => {
    // FLOUR is counted in EA (50 g each) but its balance is GRAMS. 8 EA = 400 g
    // against 500 g on hand is a −100 g movement — never 8 EA against 500 g.
    prisma.stocktakeRecord.findFirst.mockResolvedValue({
      id: 's1',
      date: new Date('2026-12-14T00:00:00.000Z'),
      status: 'COMPLETED',
      lineItems: [{ itemId: 'i1', countedQuantity: 8, item: itemRow() }],
    })
    prisma.stockBalance.findMany.mockResolvedValue([{ inventoryItemId: 'i1', qty: 500, unit: 'G' }])

    const result = await previewStocktakePosting({ venueId: 'v1', recordId: 's1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.source).toBe('STOCKTAKE')
    expect(result.preview.postingKey).toBe('stock:v1:STOCKTAKE:s1')
    expect(result.preview.lines[0]).toMatchObject({
      unit: 'G',
      requiredQty: 100,
      movementQty: -100,
      onHandQty: 500,
      balanceAfter: 400,
    })
  })

  it('uses the converted totalQty opening baseline when there is no ledger row', async () => {
    prisma.stocktakeRecord.findFirst.mockResolvedValue({
      id: 's1',
      date: null,
      status: 'COMPLETED',
      lineItems: [{ itemId: 'i1', countedQuantity: 8, item: itemRow({ totalQty: 10 }) }],
    })

    const result = await previewStocktakePosting({ venueId: 'v1', recordId: 's1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 10 EA × 50 g = 500 g opening; 8 EA counted = 400 g → −100 g.
    expect(result.preview.lines[0]).toMatchObject({
      balanceSource: 'OPENING_TOTAL_QTY',
      movementQty: -100,
      balanceAfter: 400,
    })
  })

  it('skips the delta (no invented movement) when the opening balance is unknown', async () => {
    prisma.stocktakeRecord.findFirst.mockResolvedValue({
      id: 's1',
      date: null,
      status: 'COMPLETED',
      // Density-only with no counting UOM: the count cannot be converted to grams.
      lineItems: [
        {
          itemId: 'i1',
          countedQuantity: 8,
          item: itemRow({
            densityGramsPerMl: 0.5,
            weightPerUnitGrams: null,
            countingUnit: null,
          }),
        },
      ],
    })

    const result = await previewStocktakePosting({ venueId: 'v1', recordId: 's1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.lines).toEqual([])
    expect(result.preview.warnings.some((w) => w.kind === 'MISSING_OPENING_BALANCE')).toBe(true)
  })

  it('refuses a count that is still in progress (409)', async () => {
    prisma.stocktakeRecord.findFirst.mockResolvedValue({
      id: 's1',
      date: null,
      status: 'IN_PROGRESS',
      lineItems: [],
    })
    const result = await previewStocktakePosting({ venueId: 'v1', recordId: 's1' })
    expect(result).toEqual({
      ok: false,
      status: 409,
      body: { error: 'FINISH THE COUNT BEFORE PREVIEWING THE POSTING' },
    })
  })

  it('404s an unknown record', async () => {
    const result = await previewStocktakePosting({ venueId: 'v1', recordId: 'nope' })
    expect(result).toEqual({ ok: false, status: 404, body: { error: 'STOCKTAKE NOT FOUND' } })
  })
})

describe('previewSwiftPosSalesPosting', () => {
  it('builds the posting from the consumption report and reports unmatched codes', async () => {
    computeSwiftPosConsumption.mockResolvedValue({
      matchedQty: 4,
      totalQty: 5,
      unmatched: [{ inventoryCode: 'X9', label: 'MYSTERY', qty: 1, gross: 0, net: 0 }],
      drawdown: [{ inventoryItemId: 'i1', name: 'FLOUR', qty: 600, unit: 'G', currentQty: 0, variance: null }],
      errors: ['PIE — NO SERVES (nothing to consume)'],
    })
    prisma.stockBalance.findMany.mockResolvedValue([{ inventoryItemId: 'i1', qty: 2000, unit: 'G' }])

    const result = await previewSwiftPosSalesPosting({ venueId: 'v1', from: '2026-12-01', to: '2026-12-02' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.source).toBe('SWIFTPOS_SALES')
    expect(result.preview.postingKey).toBe('stock:v1:SWIFTPOS_SALES:2026-12-01..2026-12-02')
    expect(result.preview.lines[0]).toMatchObject({ requiredQty: 600, movementQty: -600, balanceAfter: 1400 })
    expect(result.preview.warnings.filter((w) => w.kind === 'UNRESOLVED_RECIPE')).toHaveLength(2)
  })

  it('warns when the SwiftPOS report is partial or truncated', async () => {
    runSwiftPosSalesReport.mockResolvedValue({
      ok: true,
      combined: {
        sales: [],
        groups: [
          {
            label: 'BAR — 1',
            locationId: 1,
            locationName: 'BAR',
            terminalId: 1,
            terminalName: '1',
            ok: true,
            error: null,
            truncated: false,
            totalQty: 0,
            rowCount: 0,
            sales: [],
          },
          {
            label: 'CAFE — 2',
            locationId: 2,
            locationName: 'CAFE',
            terminalId: 2,
            terminalName: '2',
            ok: false,
            error: 'TIMEOUT',
            truncated: false,
            totalQty: 0,
            rowCount: 0,
            sales: [],
          },
        ],
        partial: true,
        truncated: true,
        complete: false,
      },
    })

    const result = await previewSwiftPosSalesPosting({ venueId: 'v1', from: '2026-12-01', to: '2026-12-02' })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const incomplete = result.preview.warnings.filter((w) => w.kind === 'INCOMPLETE_SALES')
    expect(incomplete).toHaveLength(2)
    expect(incomplete[0].message).toMatch(/PARTIAL/)
    expect(incomplete[0].message).toMatch(/CAFE/)
    expect(incomplete[1].message).toMatch(/ROW CAP/)
  })

  it('passes a SwiftPOS failure through instead of pretending there is nothing to post', async () => {
    runSwiftPosSalesReport.mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
    })
    const result = await previewSwiftPosSalesPosting({ venueId: 'v1', from: '2026-12-01', to: '2026-12-01' })
    expect(result).toEqual({
      ok: false,
      status: 400,
      body: { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
    })
  })
})

describe('read-only contract', () => {
  it('never writes a posting, movement, balance or totalQty', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([orderRow()])
    await previewOrderPosting({ venueId: 'v1', date: '2026-12-15' })

    prisma.stocktakeRecord.findFirst.mockResolvedValue({
      id: 's1',
      date: null,
      status: 'COMPLETED',
      lineItems: [{ itemId: 'i1', countedQuantity: 8, item: itemRow() }],
    })
    await previewStocktakePosting({ venueId: 'v1', recordId: 's1' })
    await previewSwiftPosSalesPosting({ venueId: 'v1', from: '2026-12-01', to: '2026-12-01' })

    expect(prisma.stockPosting.create).not.toHaveBeenCalled()
    expect(prisma.stockPosting.upsert).not.toHaveBeenCalled()
    expect(prisma.stockPosting.update).not.toHaveBeenCalled()
    expect(prisma.stockMovement.create).not.toHaveBeenCalled()
    expect(prisma.stockMovement.createMany).not.toHaveBeenCalled()
    expect(prisma.stockBalance.create).not.toHaveBeenCalled()
    expect(prisma.stockBalance.update).not.toHaveBeenCalled()
    expect(prisma.stockBalance.updateMany).not.toHaveBeenCalled()
    expect(prisma.stockBalance.upsert).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.createMany).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.stocktakeRecord.update).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
