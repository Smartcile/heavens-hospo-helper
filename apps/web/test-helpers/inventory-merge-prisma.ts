// Shared mocked-Prisma helper for the #705 inventory merge server/route tests.
import { vi } from 'vitest'

export const REFERENCE_TABLES = [
  'inventoryItemBarcode',
  'itemStorageLocation',
  'menuItemInventoryItem',
  'assetServiceSupplier',
  'elementInventoryItem',
  'tableProfileItem',
  'stocktakeLineItem',
  'supplierItemCode',
  'menuItemServe',
  'menuItemOptionChoice',
  'menuMenuItem',
  'recipeLineItem',
  'purchaseOrderLine',
  'supplierInvoiceLine',
  'deliveryItem',
  'supplierItemAlias',
  'supplierPriceMovement',
  'collectionPickupLine',
  'maintenanceLog',
  'task',
  'foodSafetyRecord',
  'stepInventoryItem',
  'recipe',
  'stockMovement',
  'stockBalance',
  'furnitureBomItem',
  'setupItem',
  'guideStepLink',
] as const

export interface InventoryMergeMockOptions {
  items: Record<string, unknown>[]
  references?: Record<string, Record<string, unknown>[]>
  eventId?: string
}

export function inventoryMergeItem(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    venueId: 'v1',
    name: id.toUpperCase(),
    categoryId: 'c1',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 0,
    updatedAt: new Date('2027-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...over,
  }
}

export function createInventoryMergeMockPrisma(options: InventoryMergeMockOptions) {
  const delegates: Record<string, Record<string, ReturnType<typeof vi.fn>>> = {}
  for (const table of REFERENCE_TABLES) {
    const rows = options.references?.[table] ?? []
    delegates[table] = {
      findMany: vi.fn(async () => rows),
      updateMany: vi.fn(async (args: { where?: { id?: { in?: unknown[] } } }) => ({
        count: args?.where?.id?.in?.length ?? 1,
      })),
      deleteMany: vi.fn(async (args: { where?: { id?: { in?: unknown[] } } }) => ({
        count: args?.where?.id?.in?.length ?? 1,
      })),
      update: vi.fn(async (args: { where?: { id?: string } }) => ({ id: args?.where?.id ?? 'row' })),
    }
  }

  const inventoryItem = {
    findMany: vi.fn(async (args?: { where?: Record<string, unknown> }) => {
      if (args?.where && 'chairItemId' in args.where) {
        return options.references?.inventoryItem ?? []
      }
      return options.items
    }),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async (args: { where?: { id?: { in?: unknown[] } } }) => ({
      count: args?.where?.id?.in?.length ?? 1,
    })),
    delete: vi.fn(async () => ({})),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  }

  const recordMergeEvent = {
    create: vi.fn(async (_args?: { data: Record<string, unknown>; select?: Record<string, boolean> }) => ({
      id: options.eventId ?? 'evt-1',
    })),
    findFirst: vi.fn(async (_args?: unknown) => null),
  }

  const prismaMock: Record<string, unknown> = {
    ...delegates,
    inventoryItem,
    recordMergeEvent,
  }
  prismaMock.$transaction = vi.fn(
    async (callback: (tx: Record<string, unknown>) => unknown, _options?: unknown) => callback(prismaMock),
  )

  return { prisma: prismaMock, delegates, inventoryItem, recordMergeEvent }
}
