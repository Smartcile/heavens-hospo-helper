// Server half of SwiftPOS print groups (#630): HOSPO-local print-group reads,
// the short-cached product catalogue used to resolve manual category moves and
// the tolerant SwiftDOSnet print-group source (contract §5.12 + old-build
// fallback). Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import {
  buildSwiftPosPrintGroupDetailsFromFallback,
  parseLookupPrintGroups,
  type SwiftPosPrintGroupDetails,
} from '@/lib/swiftpos-print-groups'
import {
  SwiftPosHttpError,
  fetchLookups,
  fetchPrintGroupDetails,
  fetchProductFilters,
  fetchProducts,
} from '@/lib/swiftpos.server'
import type { SwiftPosConnection } from '@/lib/swiftpos-connection'
import {
  buildCacheKey,
} from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_PRODUCT_CATALOGUE_CACHE_TTL_MS,
  swiftPosProductCatalogueCache,
} from '@/lib/swiftpos-route-cache.server'
import type {
  DocketPrintGroupCategoryEntry,
  DocketPrintGroupContext,
  DocketPrintGroupOption,
  DocketPrintGroupProduct,
} from '@/lib/docket-print-groups'

export interface VenuePrintGroupCategoryRecord {
  id: string
  categoryKey: string
  label: string | null
  swiftPosCategoryNumber: number | null
}

export interface VenuePrintGroupRecord {
  id: string
  name: string
  swiftPosPrintGroupNumber: number | null
  sortOrder: number
  categories: VenuePrintGroupCategoryRecord[]
  printerIds: string[]
}

/** Live (not soft-deleted) HOSPO print groups for a consumer venue. */
export async function loadVenuePrintGroups(venueId: string): Promise<VenuePrintGroupRecord[]> {
  const rows = await prisma.swiftPosPrintGroup.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      swiftPosPrintGroupNumber: true,
      sortOrder: true,
      categories: {
        select: {
          id: true,
          categoryKey: true,
          label: true,
          swiftPosCategoryNumber: true,
        },
        orderBy: { categoryKey: 'asc' },
      },
      printers: { select: { printerId: true } },
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    swiftPosPrintGroupNumber: row.swiftPosPrintGroupNumber ?? null,
    sortOrder: row.sortOrder ?? 0,
    categories: (row.categories ?? []).map((category) => ({
      id: category.id,
      categoryKey: category.categoryKey,
      label: category.label ?? null,
      swiftPosCategoryNumber: category.swiftPosCategoryNumber ?? null,
    })),
    printerIds: (row.printers ?? [])
      .map((printer) => printer.printerId)
      .filter((id): id is string => typeof id === 'string' && id.trim() !== ''),
  }))
}

export interface DocketPrintGroupResolution {
  printGroups: DocketPrintGroupOption[]
  context: DocketPrintGroupContext
}

const EMPTY_RESOLUTION: DocketPrintGroupResolution = {
  printGroups: [],
  context: { groups: [], categories: [], products: [] },
}

export type DocketProductCategoryRow = DocketPrintGroupProduct

/**
 * Short-cached SwiftPOS product catalogue restricted to the fields needed for
 * print-group category resolution (inventoryCode -> category name/number).
 * A vendor failure is cached briefly as an empty list (fail-soft) so a 5 s
 * docket poll never multiplies vendor product calls.
 */
export async function loadSwiftPosProductCatalogue(input: {
  connection: SwiftPosConnection
  fingerprint: string
  venueId: string
  force?: boolean
}): Promise<DocketProductCategoryRow[]> {
  const key = buildCacheKey({
    scope: 'swiftpos:dockets:products',
    venueId: input.venueId,
    fingerprint: input.fingerprint,
  })
  const loaded = await swiftPosProductCatalogueCache.getOrLoad<{
    rows: DocketProductCategoryRow[]
  }>(
    key,
    SWIFTPOS_PRODUCT_CATALOGUE_CACHE_TTL_MS,
    async () => {
      try {
        const page = await fetchProducts(input.connection)
        return {
          rows: page.rows.map((product) => ({
            inventoryCode: product.inventoryCode,
            category: product.category,
            categoryNumber: product.categoryNumber ?? null,
          })),
        }
      } catch {
        return { rows: [] }
      }
    },
    { force: input.force === true },
  )
  return loaded.value.rows
}

/**
 * Post-cache print-group resolution context for the live dockets loader.
 * Best-effort: a local DB error yields empty groups; a product-catalogue error
 * (only fetched when a venue has category mappings) degrades to number/label
 * resolution. The product catalogue is never fetched when no category mapping
 * exists.
 */
export async function loadDocketPrintGroupResolution(input: {
  venueId: string
  connection: SwiftPosConnection
  fingerprint: string
  force?: boolean
}): Promise<DocketPrintGroupResolution> {
  let groups: VenuePrintGroupRecord[]
  try {
    groups = await loadVenuePrintGroups(input.venueId)
  } catch {
    return EMPTY_RESOLUTION
  }

  const printGroups: DocketPrintGroupOption[] = groups.map((group) => ({
    id: group.id,
    name: group.name,
    swiftPosPrintGroupNumber: group.swiftPosPrintGroupNumber,
    sortOrder: group.sortOrder,
  }))
  const categories: DocketPrintGroupCategoryEntry[] = groups.flatMap((group) =>
    group.categories.map((category) => ({
      categoryKey: category.categoryKey,
      printGroupId: group.id,
      swiftPosCategoryNumber: category.swiftPosCategoryNumber,
    })),
  )

  let products: DocketProductCategoryRow[] = []
  if (categories.length > 0) {
    try {
      products = await loadSwiftPosProductCatalogue(input)
    } catch {
      products = []
    }
  }

  return {
    printGroups,
    context: { groups: printGroups, categories, products },
  }
}

export interface SwiftPosPrintGroupSource {
  source: 'print-groups' | 'fallback'
  details: SwiftPosPrintGroupDetails
  truncated: boolean
}

/**
 * Load SwiftDOSnet print-group details. Primary source is
 * `GET /api/print-groups` (§5.12, SwiftDOSnet #103). An older build answers
 * 404: only then fall back to `/api/lookups` printGroups + `/api/product-filters`
 * + `/api/products` (category mapping derived from product rows; the local
 * backup-only SwiftDOSnet can 500 /api/lookups, so each fallback call is
 * tolerated independently as long as one succeeds). Auth failures and store
 * errors surface — never treated as an empty list.
 */
export async function loadSwiftPosPrintGroupSource(
  connection: SwiftPosConnection,
): Promise<SwiftPosPrintGroupSource> {
  try {
    const details = await fetchPrintGroupDetails(connection)
    return { source: 'print-groups', details, truncated: false }
  } catch (error) {
    if (!(error instanceof SwiftPosHttpError) || error.status !== 404) throw error
  }

  const [lookupsResult, filtersResult, productsResult] = await Promise.allSettled([
    fetchLookups(connection),
    fetchProductFilters(connection),
    fetchProducts(connection),
  ])
  if (
    lookupsResult.status === 'rejected' &&
    filtersResult.status === 'rejected' &&
    productsResult.status === 'rejected'
  ) {
    throw lookupsResult.reason
  }

  const lookupGroups =
    lookupsResult.status === 'fulfilled' ? parseLookupPrintGroups(lookupsResult.value) : []
  const filterLists = filtersResult.status === 'fulfilled' ? filtersResult.value : null
  const products = productsResult.status === 'fulfilled' ? productsResult.value : null
  const details = buildSwiftPosPrintGroupDetailsFromFallback({
    lookupGroups,
    filterLists,
    products: products?.rows.map((product) => ({
      category: product.category,
      categoryNumber: product.categoryNumber,
      printGroupNumber: product.printGroupNumber,
      printGroupName: product.printGroupName,
    })),
  })
  return {
    source: 'fallback',
    details,
    truncated: products?.truncated === true,
  }
}
