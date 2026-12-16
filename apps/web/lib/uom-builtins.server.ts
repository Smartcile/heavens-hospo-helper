// Built-in units of measure — shared by the UOM GET (lazy seed) and the
// SwiftPOS product import transaction (new Recipe rows use the built-in EACH
// yield unit). See MENUS.md §8.

import { prisma, type Prisma, type UomKind } from '@hospo-ops/db'

export interface BuiltInUom {
  name: string
  baseUnit: string
  conversionRatio: number
  kind: UomKind
}

export const BUILT_IN_UOMS: BuiltInUom[] = [
  { name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
  { name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME' },
  { name: '750ML BOTTLE', baseUnit: 'mL', conversionRatio: 750, kind: 'VOLUME' },
  { name: '6 PACK 1L', baseUnit: 'mL', conversionRatio: 6000, kind: 'VOLUME' },
  { name: 'KILOGRAM', baseUnit: 'g', conversionRatio: 1000, kind: 'MASS' },
  { name: 'GRAM', baseUnit: 'g', conversionRatio: 1, kind: 'MASS' },
  { name: 'ML', baseUnit: 'mL', conversionRatio: 1, kind: 'VOLUME' },
  { name: 'BUNCH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
  { name: 'CASE 12', baseUnit: 'ea', conversionRatio: 12, kind: 'COUNT' },
  { name: 'CASE 24', baseUnit: 'ea', conversionRatio: 24, kind: 'COUNT' },
  { name: 'SLEEVE', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
  // Metric-volume + imperial-mass presets (1 CUP = 250 mL, 1 OUNCE = 28.35 g)
  { name: 'CUP', baseUnit: 'mL', conversionRatio: 250, kind: 'VOLUME' },
  { name: 'TABLESPOON', baseUnit: 'mL', conversionRatio: 20, kind: 'VOLUME' },
  { name: 'TEASPOON', baseUnit: 'mL', conversionRatio: 5, kind: 'VOLUME' },
  { name: 'PINT', baseUnit: 'mL', conversionRatio: 570, kind: 'VOLUME' },
  { name: 'OUNCE', baseUnit: 'g', conversionRatio: 28.35, kind: 'MASS' },
  { name: 'POUND', baseUnit: 'g', conversionRatio: 453.6, kind: 'MASS' },
]

export const BUILT_IN_UOM_NAMES = BUILT_IN_UOMS.map((u) => u.name)

type UomClient = Pick<Prisma.TransactionClient, 'unitOfMeasure'>

/** Create any missing global built-in UOMs (idempotent). */
export async function ensureBuiltInUoms(client: UomClient = prisma): Promise<void> {
  const current = await client.unitOfMeasure.findMany({
    where: { name: { in: BUILT_IN_UOM_NAMES }, deletedAt: null, venueId: null },
  })
  const currentNames = new Set(current.map((c) => c.name))
  for (const bi of BUILT_IN_UOMS) {
    if (currentNames.has(bi.name)) continue
    await client.unitOfMeasure.create({
      data: {
        name: bi.name,
        baseUnit: bi.baseUnit,
        conversionRatio: bi.conversionRatio,
        kind: bi.kind,
        isBuiltIn: true,
        venueId: null,
      },
    })
  }
}

/**
 * Resolve the yield unit for an imported recipe: prefer a venue-scoped EACH,
 * else the global built-in; seed the built-in EACH (all built-ins) if missing.
 */
export async function resolveYieldUnit(
  client: UomClient,
  venueId: string,
): Promise<{ id: string }> {
  const venueUnit = await client.unitOfMeasure.findFirst({
    where: { venueId, name: 'EACH', deletedAt: null },
    select: { id: true },
  })
  if (venueUnit) return venueUnit

  const globalUnit = await client.unitOfMeasure.findFirst({
    where: { venueId: null, name: 'EACH', deletedAt: null },
    select: { id: true },
  })
  if (globalUnit) return globalUnit

  await ensureBuiltInUoms(client)
  const ensured = await client.unitOfMeasure.findFirst({
    where: { venueId: null, name: 'EACH', deletedAt: null },
    select: { id: true },
  })
  if (!ensured) throw new Error('EACH YIELD UNIT COULD NOT BE CREATED')
  return ensured
}
