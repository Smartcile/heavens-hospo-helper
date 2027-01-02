import { beforeEach, describe, expect, it, vi } from 'vitest'

interface BarcodeRow {
  id: string
  venueId: string
  inventoryItemId: string
  code: string
  label: string | null
  createdAt: Date
  deletedAt: Date | null
}

interface ItemRow {
  deletedAt: Date | null
}

const { state, prisma } = vi.hoisted(() => {
  const state = {
    rows: [] as BarcodeRow[],
    items: {} as Record<string, ItemRow>,
    seq: 0,
  }

  function view(row: BarcodeRow) {
    return { ...row, inventoryItem: state.items[row.inventoryItemId] ?? null }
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

  function pick(row: BarcodeRow, select?: Record<string, unknown>) {
    if (!select) return { ...row }
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(select)) {
      if (!value) continue
      if (
        key === 'inventoryItem' &&
        typeof value === 'object' &&
        value !== null &&
        'select' in value
      ) {
        const nestedSelect = (value as { select?: Record<string, unknown> }).select
        const item = state.items[row.inventoryItemId] ?? null
        if (item && nestedSelect) {
          const nested: Record<string, unknown> = {}
          for (const [nestedKey, nestedFlag] of Object.entries(nestedSelect)) {
            if (nestedFlag) {
              nested[nestedKey] = (item as unknown as Record<string, unknown>)[nestedKey]
            }
          }
          out[key] = nested
        } else {
          out[key] = null
        }
        continue
      }
      out[key] = (row as unknown as Record<string, unknown>)[key]
    }
    return out
  }

  return {
    state,
    prisma: {
      inventoryItemBarcode: {
        findFirst: vi.fn(
          async ({
            where,
            select,
          }: {
            where?: Record<string, unknown>
            select?: Record<string, unknown>
          }) => {
            const row = state.rows.find((candidate) => matches(view(candidate), where))
            return row ? pick(row, select) : null
          },
        ),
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
            const list = state.rows.filter((row) => matches(view(row), where))
            if (orderBy?.createdAt === 'asc') {
              list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            }
            return list.map((row) => pick(row, select))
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
              id: `b${++state.seq}`,
              venueId: data.venueId,
              inventoryItemId: data.inventoryItemId,
              code: data.code,
              label: data.label ?? null,
              createdAt: new Date(1000 + state.seq),
              deletedAt: null,
            }
            state.rows.push(row)
            return pick(row, select)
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
            const row = state.rows.find((candidate) => candidate.id === where.id)
            if (!row) throw new Error('NOT FOUND')
            Object.assign(row, data)
            return pick(row, select)
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where?: Record<string, unknown>
            data: Partial<BarcodeRow>
          }) => {
            let count = 0
            for (const row of state.rows) {
              if (matches(view(row), where)) {
                Object.assign(row, data)
                count++
              }
            }
            return { count }
          },
        ),
      },
    },
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  BarcodeConflictError,
  addBarcodeToItem,
  findBarcodeConflicts,
  removeItemBarcode,
  syncItemBarcodes,
} from './inventory-barcodes.server'

function seedItem(id: string, deletedAt: Date | null = null) {
  state.items[id] = { deletedAt }
  return state.items[id]
}

function seed(partial: Partial<BarcodeRow> & { code: string; inventoryItemId: string; venueId?: string }) {
  if (!(partial.inventoryItemId in state.items)) seedItem(partial.inventoryItemId)
  const row: BarcodeRow = {
    id: `b${++state.seq}`,
    venueId: partial.venueId ?? 'v1',
    inventoryItemId: partial.inventoryItemId,
    code: partial.code,
    label: partial.label ?? null,
    createdAt: partial.createdAt ?? new Date(1000 + state.seq),
    deletedAt: partial.deletedAt ?? null,
  }
  state.rows.push(row)
  return row
}

beforeEach(() => {
  vi.clearAllMocks()
  state.rows = []
  state.items = {}
  state.seq = 0
})

describe('inventory barcode server helper (#703)', () => {
  it('creates a new barcode row', async () => {
    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: 'EACH',
    })
    expect(result).toEqual({
      ok: true,
      created: true,
      barcode: expect.objectContaining({ code: '00123', label: 'EACH' }),
    })
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({ venueId: 'v1', inventoryItemId: 'i1', deletedAt: null })
  })

  it('updates the label on the same item without creating a duplicate', async () => {
    seed({ code: '00123', inventoryItemId: 'i1', label: 'EACH' })
    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: 'CASE',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.created).toBe(false)
      expect(result.barcode.label).toBe('CASE')
    }
    expect(state.rows).toHaveLength(1)
  })

  it('refuses a code live on another live item in the same venue', async () => {
    seed({ code: '00123', inventoryItemId: 'i2' })
    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: null,
    })
    expect(result).toEqual({ ok: false, conflict: { code: '00123', itemId: 'i2' } })
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0].inventoryItemId).toBe('i2')
  })

  it('reassigns a live code whose current item is soft-deleted (not a conflict)', async () => {
    seedItem('i2', new Date('2026-01-01'))
    const old = seed({ code: '00123', inventoryItemId: 'i2', label: 'OLD' })
    expect(await findBarcodeConflicts('v1', ['00123'])).toEqual([])

    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: 'EACH',
    })
    expect(result).toEqual({
      ok: true,
      created: true,
      barcode: expect.objectContaining({ id: old.id, code: '00123', label: 'EACH' }),
    })
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      id: old.id,
      inventoryItemId: 'i1',
      deletedAt: null,
      label: 'EACH',
    })
  })

  it('allows the same code in a different venue (unique per venue only)', async () => {
    seed({ code: '00123', inventoryItemId: 'i2', venueId: 'v2' })
    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: null,
    })
    expect(result.ok).toBe(true)
    expect(state.rows).toHaveLength(2)
  })

  it('revives a soft-deleted code and reassigns it to the new item', async () => {
    const old = seed({
      code: '00123',
      inventoryItemId: 'i2',
      label: 'OLD',
      deletedAt: new Date('2026-01-01'),
    })
    const result = await addBarcodeToItem({
      venueId: 'v1',
      itemId: 'i1',
      code: '00123',
      label: 'EACH',
    })
    expect(result).toEqual({
      ok: true,
      created: true,
      barcode: expect.objectContaining({ id: old.id, code: '00123', label: 'EACH' }),
    })
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      id: old.id,
      inventoryItemId: 'i1',
      deletedAt: null,
      label: 'EACH',
    })
  })

  it('syncs a replace-set: adds, updates labels, soft-deletes removed codes', async () => {
    seed({ code: '111', inventoryItemId: 'i1', label: 'EACH' })
    seed({ code: '222', inventoryItemId: 'i1', label: null })
    const saved = await syncItemBarcodes({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [
        { code: '111', label: 'CASE' },
        { code: '333', label: null },
      ],
    })
    expect(saved.map((row) => row.code).sort()).toEqual(['111', '333'])
    const byCode = new Map(state.rows.map((row) => [row.code, row]))
    expect(byCode.get('111')?.label).toBe('CASE')
    expect(byCode.get('111')?.deletedAt).toBeNull()
    expect(byCode.get('222')?.deletedAt).toBeInstanceOf(Date)
    expect(byCode.get('333')).toMatchObject({ inventoryItemId: 'i1', deletedAt: null })
  })

  it('re-adding a removed code revives the same row (no P2002 duplicate)', async () => {
    const first = await syncItemBarcodes({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [{ code: '111', label: 'EACH' }],
    })
    await syncItemBarcodes({ venueId: 'v1', itemId: 'i1', barcodes: [] })
    expect(state.rows[0].deletedAt).toBeInstanceOf(Date)

    const revived = await syncItemBarcodes({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [{ code: '111', label: 'CASE' }],
    })
    expect(revived).toHaveLength(1)
    expect(revived[0].id).toBe(first[0].id)
    expect(revived[0].label).toBe('CASE')
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0].deletedAt).toBeNull()
  })

  it('reassigns a soft-deleted code from another item during sync', async () => {
    const old = seed({
      code: '111',
      inventoryItemId: 'i2',
      deletedAt: new Date('2026-01-01'),
    })
    const saved = await syncItemBarcodes({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [{ code: '111', label: null }],
    })
    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBe(old.id)
    expect(state.rows[0]).toMatchObject({ inventoryItemId: 'i1', deletedAt: null })
  })

  it('throws BarcodeConflictError before writing when a code is live on another item', async () => {
    seed({ code: '111', inventoryItemId: 'i1' })
    seed({ code: '222', inventoryItemId: 'i2' })
    await expect(
      syncItemBarcodes({
        venueId: 'v1',
        itemId: 'i1',
        barcodes: [
          { code: '111', label: 'CASE' },
          { code: '222', label: null },
        ],
      }),
    ).rejects.toBeInstanceOf(BarcodeConflictError)
    // Nothing changed — no label update, no soft delete.
    const byCode = new Map(state.rows.map((row) => [row.code, row]))
    expect(byCode.get('111')?.label).toBeNull()
    expect(byCode.get('111')?.deletedAt).toBeNull()
    expect(byCode.get('222')?.deletedAt).toBeNull()
  })

  it('reports conflicts only for live codes on live items in the venue outside the target item', async () => {
    seed({ code: '111', inventoryItemId: 'i1' })
    seed({ code: '222', inventoryItemId: 'i2' })
    seed({ code: '333', inventoryItemId: 'i2', deletedAt: new Date() })
    seed({ code: '444', inventoryItemId: 'i2', venueId: 'v2' })
    seedItem('i3', new Date('2026-01-01'))
    seed({ code: '555', inventoryItemId: 'i3' })

    expect(
      await findBarcodeConflicts('v1', ['111', '222', '333', '444', '555'], 'i1'),
    ).toEqual([{ code: '222', itemId: 'i2' }])
    expect(await findBarcodeConflicts('v1', [])).toEqual([])

    const lastCall = prisma.inventoryItemBarcode.findMany.mock.calls.at(-1)
    expect(lastCall?.[0]?.where).toEqual(
      expect.objectContaining({
        venueId: 'v1',
        deletedAt: null,
        inventoryItem: { deletedAt: null },
      }),
    )
  })

  it('reassigns a live code from a soft-deleted item during sync', async () => {
    seedItem('i2', new Date('2026-01-01'))
    const old = seed({ code: '111', inventoryItemId: 'i2', label: 'OLD' })
    const saved = await syncItemBarcodes({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [{ code: '111', label: null }],
    })
    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBe(old.id)
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      id: old.id,
      inventoryItemId: 'i1',
      deletedAt: null,
      label: null,
    })
  })

  it('soft-deletes a barcode only when it belongs to the venue and item', async () => {
    const row = seed({ code: '111', inventoryItemId: 'i1' })
    expect(await removeItemBarcode({ venueId: 'v1', itemId: 'i1', barcodeId: row.id })).toBe(true)
    expect(state.rows[0].deletedAt).toBeInstanceOf(Date)

    // Already deleted → not found.
    expect(await removeItemBarcode({ venueId: 'v1', itemId: 'i1', barcodeId: row.id })).toBe(false)

    const other = seed({ code: '222', inventoryItemId: 'i2' })
    expect(
      await removeItemBarcode({ venueId: 'v1', itemId: 'i1', barcodeId: other.id }),
    ).toBe(false)
    expect(
      await removeItemBarcode({ venueId: 'v2', itemId: 'i2', barcodeId: other.id }),
    ).toBe(false)
  })
})
