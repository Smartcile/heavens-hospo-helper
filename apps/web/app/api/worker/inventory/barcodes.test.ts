// End-to-end barcode linking coverage for worker product creation (#704).
// Unlike route.test.ts (which mocks the barcode helpers), this exercises the
// REAL `findBarcodeConflicts` / `syncItemBarcodes` against an in-memory Prisma
// double, so the soft-deleted-item reassign rule is verified through the route.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

interface ItemRow {
  id: string
  venueId: string
  name: string
  categoryId: string
  unit: string
  storageType: string
  totalQty: number
  defaultParLevel: number
  allergyInfo: string | null
  imageUrls?: string[] | null
  createdAt: Date
  deletedAt: Date | null
}

interface BarcodeRow {
  id: string
  venueId: string
  inventoryItemId: string
  code: string
  label: string | null
  createdAt: Date
  deletedAt: Date | null
}

const { state, prisma, getWorkerSession } = vi.hoisted(() => {
  const state = {
    items: [] as ItemRow[],
    barcodes: [] as BarcodeRow[],
    seq: 0,
  }

  function itemFor(id: string): ItemRow | null {
    return state.items.find((item) => item.id === id) ?? null
  }

  function barcodeView(row: BarcodeRow): Record<string, unknown> {
    return { ...row, inventoryItem: itemFor(row.inventoryItemId) }
  }

  function matches(record: Record<string, unknown>, where?: Record<string, unknown>): boolean {
    if (!where) return true
    for (const [key, value] of Object.entries(where)) {
      if (key === 'NOT') {
        if (matches(record, value as Record<string, unknown>)) return false
        continue
      }
      if (key === 'OR') {
        const branches = value as Record<string, unknown>[]
        if (!branches.some((branch) => matches(record, branch))) return false
        continue
      }
      const actual = record[key]
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const condition = value as { in?: unknown[] } & Record<string, unknown>
        if (Array.isArray(condition.in)) {
          if (!condition.in.includes(actual)) return false
          continue
        }
        if (actual && typeof actual === 'object' && !Array.isArray(actual)) {
          if (!matches(actual as Record<string, unknown>, condition)) return false
          continue
        }
        return false
      }
      if (actual !== value) return false
    }
    return true
  }

  function pick(row: Record<string, unknown>, select?: Record<string, unknown>) {
    if (!select) return { ...row }
    const out: Record<string, unknown> = {}
    for (const [key, flag] of Object.entries(select)) {
      if (flag) out[key] = row[key]
    }
    return out
  }

  const prisma = {
    inventoryCategory: {
      findFirst: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => ({
        id: typeof where?.id === 'string' ? where.id : 'c1',
      })),
    },
    inventoryItem: {
      findMany: vi.fn(async ({ where, select }: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
        return state.items
          .filter((item) => matches(item as unknown as Record<string, unknown>, where))
          .map((item) => pick(item as unknown as Record<string, unknown>, select))
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row: ItemRow = {
          id: 'i-new',
          venueId: String(data.venueId),
          name: String(data.name),
          categoryId: String(data.categoryId),
          unit: String(data.unit),
          storageType: String(data.storageType),
          totalQty: Number(data.totalQty ?? 0),
          defaultParLevel: Number(data.defaultParLevel ?? 0),
          allergyInfo: typeof data.allergyInfo === 'string' ? data.allergyInfo : null,
          imageUrls: Array.isArray(data.imageUrls) ? (data.imageUrls as string[]) : null,
          createdAt: new Date('2026-07-01'),
          deletedAt: null,
        }
        state.items.push(row)
        return { ...row }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const item = itemFor(where.id)
        if (!item) throw new Error('NOT FOUND')
        Object.assign(item, data)
        return { ...item }
      }),
    },
    inventoryItemBarcode: {
      findMany: vi.fn(
        async ({
          where,
          select,
          orderBy,
        }: {
          where?: Record<string, unknown>
          select?: Record<string, unknown>
          orderBy?: { createdAt?: string }
        }) => {
          const list = state.barcodes.filter((row) => matches(barcodeView(row), where))
          if (orderBy?.createdAt === 'asc') {
            list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          }
          return list.map((row) => pick(barcodeView(row), select))
        },
      ),
      create: vi.fn(
        async ({
          data,
          select,
        }: {
          data: { venueId: string; inventoryItemId: string; code: string; label: string | null }
          select?: Record<string, unknown>
        }) => {
          const row: BarcodeRow = {
            id: `b${++state.seq + 10}`,
            venueId: data.venueId,
            inventoryItemId: data.inventoryItemId,
            code: data.code,
            label: data.label ?? null,
            createdAt: new Date(2000 + state.seq),
            deletedAt: null,
          }
          state.barcodes.push(row)
          return pick(barcodeView(row), select)
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
          select,
        }: {
          where: { id: string }
          data: Partial<BarcodeRow>
          select?: Record<string, unknown>
        }) => {
          const row = state.barcodes.find((candidate) => candidate.id === where.id)
          if (!row) throw new Error('NOT FOUND')
          Object.assign(row, data)
          return pick(barcodeView(row), select)
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where?: Record<string, unknown>; data: Partial<BarcodeRow> }) => {
          let count = 0
          for (const row of state.barcodes) {
            if (matches(barcodeView(row), where)) {
              Object.assign(row, data)
              count++
            }
          }
          return { count }
        },
      ),
    },
  }

  return { state, prisma, getWorkerSession: vi.fn() }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { POST } from './route'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }

function postReq(body: unknown) {
  return new NextRequest('http://localhost/api/worker/inventory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function seedItem(
  partial: Partial<ItemRow> & { id: string; name: string; deletedAt?: Date | null },
): ItemRow {
  const row: ItemRow = {
    venueId: 'v1',
    categoryId: 'c1',
    unit: 'EA',
    storageType: 'AMBIENT',
    totalQty: 0,
    defaultParLevel: 0,
    allergyInfo: null,
    imageUrls: null,
    createdAt: new Date('2025-01-01'),
    deletedAt: null,
    ...partial,
  }
  state.items.push(row)
  return row
}

function seedBarcode(partial: Partial<BarcodeRow> & { id: string; inventoryItemId: string; code: string }): BarcodeRow {
  const row: BarcodeRow = {
    venueId: 'v1',
    label: null,
    createdAt: new Date('2025-01-02'),
    deletedAt: null,
    ...partial,
  }
  state.barcodes.push(row)
  return row
}

beforeEach(() => {
  vi.clearAllMocks()
  state.items = []
  state.barcodes = []
  state.seq = 0
  getWorkerSession.mockResolvedValue(session)
})

describe('POST /api/worker/inventory — barcode linking against soft-deleted items (#704)', () => {
  it('reassigns a live barcode from a soft-deleted item to the new product (no 409)', async () => {
    seedItem({ id: 'i-old', name: 'OLD COLA', deletedAt: new Date('2026-01-01') })
    seedBarcode({
      id: 'b1',
      inventoryItemId: 'i-old',
      code: '0036000291452',
      label: 'EACH',
    })

    const res = await POST(
      postReq({
        name: 'Cola',
        categoryId: 'c1',
        totalQty: 3,
        barcodes: [{ code: '036000291452' }],
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.item).toMatchObject({ id: 'i-new', name: 'COLA', totalQty: 3 })
    expect(body.item.barcodes).toEqual([
      { id: 'b1', code: '0036000291452', label: null },
    ])
    expect(state.barcodes).toHaveLength(1)
    expect(state.barcodes[0]).toMatchObject({
      id: 'b1',
      inventoryItemId: 'i-new',
      deletedAt: null,
    })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('still returns 409 when the barcode is live on another live item', async () => {
    seedItem({ id: 'i-live', name: 'OTHER COLA', deletedAt: null })
    seedBarcode({
      id: 'b2',
      inventoryItemId: 'i-live',
      code: '0036000291452',
    })

    const res = await POST(
      postReq({
        name: 'Cola',
        categoryId: 'c1',
        barcodes: [{ code: '036000291452' }],
      }),
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [
        { code: '0036000291452', itemId: 'i-live', itemName: 'OTHER COLA' },
      ],
    })
    expect(state.items.filter((item) => item.id === 'i-new')).toEqual([])
    expect(state.barcodes[0].inventoryItemId).toBe('i-live')
  })
})
