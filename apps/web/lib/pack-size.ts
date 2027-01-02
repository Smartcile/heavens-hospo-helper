// Supplier pack-size detection and receiving conversion — pure, Prisma-free,
// client-safe.
//
// Supplier invoice descriptions carry pack sizes like `24X330ML`, `6X1L`,
// `500G` or `1KG`. This module parses those tokens, classifies the delivered
// container (`CTN` = multi-pack vs `BOT` = single unit) and converts the
// received quantity to the inventory item's unit via lib/unit-convert.ts.

import {
  convertQty,
  massDisplayUnit,
  toGrams,
  toMillilitres,
  uomKind,
  volumeDisplayUnit,
  type ItemLike,
  type UomLike,
} from './unit-convert'

export type PackDimension = 'VOLUME' | 'MASS'
export type PackContainerKind = 'MULTI' | 'SINGLE'

export type ParsedPackSize = {
  raw: string
  packCount: number
  /** Size of one item in `unitLabel` units (e.g. 330 ML, 1 L, 500 G). */
  unitSize: number
  unitLabel: string
  dimension: PackDimension
  /** Total base amount in one pack (mL for VOLUME, g for MASS). */
  basePerPack: number
  baseUnit: 'mL' | 'g'
}

export type ContainerClassification = {
  kind: PackContainerKind
  assumed: boolean
}

export type PackItemInput = {
  unit?: string | null
  densityGramsPerMl?: number | null
  weightPerUnitGrams?: number | null
  countingUnit?: UomLike | null
  orderingUnit?: UomLike | null
}

export type PackConversionInput = {
  qty: number
  description: string
  unit?: string | null
  item?: PackItemInput | null
  uoms?: UomLike[] | null
  /** Explicit local UoM target; when set it overrides the item's unit. */
  targetUom?: UomLike | null
}

export type PackItemQty = {
  qty: number
  unit: string
}

export type PackConversion = {
  pack: ParsedPackSize
  container: PackContainerKind
  assumed: boolean
  units: number
  volumeMl: number | null
  massG: number | null
  itemQty: PackItemQty | null
  label: string
}

const MULTIPACK_RE = /(?<![A-Z0-9])(\d{1,3})\s*[X×]\s*(\d+(?:\.\d+)?)\s*(ML|CL|L|KG|G|GR|GMS)\b/i
const SINGLE_SIZE_RE = /(?<![\d.A-Z])(\d+(?:\.\d+)?)\s*(ML|CL|L|KG|G|GR|GMS)\b/i

const MULTI_UNITS = new Set([
  'CTN',
  'CARTON',
  'CASE',
  'CS',
  'BOX',
  'BX',
  'TRAY',
  'PACK',
  'PK',
  'DOZ',
  'DOZEN',
])

const SINGLE_UNITS = new Set([
  'BOT',
  'BOTTLE',
  'CAN',
  'EA',
  'EACH',
  'UNIT',
  'TIN',
  'JAR',
  'BAG',
  'PKT',
  'PACKET',
])

const CONTAINER_ALIASES: Record<string, string> = {
  BOTTLES: 'BOTTLE',
  CANS: 'CAN',
  CARTONS: 'CARTON',
  BOXES: 'BOX',
  CASES: 'CASE',
  TRAYS: 'TRAY',
  PACKS: 'PACK',
  PACKETS: 'PACKET',
  PKTS: 'PKT',
  DOZENS: 'DOZEN',
  TINS: 'TIN',
  JARS: 'JAR',
  BAGS: 'BAG',
  UNITS: 'UNIT',
}

const BUILTIN_UOMS: UomLike[] = [
  { id: 'builtin-litre', name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME' },
  { id: 'builtin-ml', name: 'ML', baseUnit: 'mL', conversionRatio: 1, kind: 'VOLUME' },
  { id: 'builtin-kg', name: 'KILOGRAM', baseUnit: 'g', conversionRatio: 1000, kind: 'MASS' },
  { id: 'builtin-g', name: 'GRAM', baseUnit: 'g', conversionRatio: 1, kind: 'MASS' },
  { id: 'builtin-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
]

const UNIT_ALIASES: Record<string, string> = {
  L: 'LITRE',
  LITRE: 'LITRE',
  LITRES: 'LITRE',
  LITER: 'LITRE',
  LITERS: 'LITRE',
  ML: 'ML',
  MILLILITRE: 'ML',
  MILLILITRES: 'ML',
  MILLILITER: 'ML',
  MILLILITERS: 'ML',
  KG: 'KILOGRAM',
  KILOGRAM: 'KILOGRAM',
  KILOGRAMS: 'KILOGRAM',
  G: 'GRAM',
  GRAM: 'GRAM',
  GRAMS: 'GRAM',
  EA: 'EACH',
  EACH: 'EACH',
  UNIT: 'EACH',
  UNITS: 'EACH',
  PC: 'EACH',
  PCS: 'EACH',
}

const ML_UOM: UomLike = { id: 'pack-base-ml', name: 'ML', baseUnit: 'mL', conversionRatio: 1, kind: 'VOLUME' }
const GRAM_UOM: UomLike = { id: 'pack-base-g', name: 'GRAM', baseUnit: 'g', conversionRatio: 1, kind: 'MASS' }

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function formatQty(value: number): string {
  return String(Number(round2(value)))
}

function normaliseUnitToken(unit: string | null | undefined): string {
  return String(unit ?? '')
    .trim()
    .toUpperCase()
    .replace(/[.]+$/, '')
}

function normaliseSizeUnit(unit: string, unitSize: number) {
  switch (unit.toUpperCase()) {
    case 'ML':
      return { label: 'ML', dimension: 'VOLUME' as const, unitSize, baseMultiplier: 1 }
    case 'CL':
      return { label: 'ML', dimension: 'VOLUME' as const, unitSize: unitSize * 10, baseMultiplier: 1 }
    case 'L':
      return { label: 'L', dimension: 'VOLUME' as const, unitSize, baseMultiplier: 1000 }
    case 'KG':
      return { label: 'KG', dimension: 'MASS' as const, unitSize, baseMultiplier: 1000 }
    case 'G':
    case 'GR':
    case 'GMS':
      return { label: 'G', dimension: 'MASS' as const, unitSize, baseMultiplier: 1 }
    default:
      return null
  }
}

export function parsePackSize(text: string | null | undefined): ParsedPackSize | null {
  const source = String(text ?? '')
  if (!source.trim()) return null

  const multi = MULTIPACK_RE.exec(source)
  if (multi) {
    const packCount = Number.parseInt(multi[1], 10)
    const unitSizeRaw = Number.parseFloat(multi[2])
    const norm = normaliseSizeUnit(multi[3], unitSizeRaw)
    if (!Number.isFinite(packCount) || packCount <= 0) return null
    if (!Number.isFinite(unitSizeRaw) || unitSizeRaw <= 0 || !norm) return null
    return {
      raw: multi[0].trim(),
      packCount,
      unitSize: norm.unitSize,
      unitLabel: norm.label,
      dimension: norm.dimension,
      basePerPack: packCount * norm.unitSize * norm.baseMultiplier,
      baseUnit: norm.dimension === 'VOLUME' ? 'mL' : 'g',
    }
  }

  const single = SINGLE_SIZE_RE.exec(source)
  if (!single) return null
  const unitSizeRaw = Number.parseFloat(single[1])
  const norm = normaliseSizeUnit(single[2], unitSizeRaw)
  if (!Number.isFinite(unitSizeRaw) || unitSizeRaw <= 0 || !norm) return null
  return {
    raw: single[0].trim(),
    packCount: 1,
    unitSize: norm.unitSize,
    unitLabel: norm.label,
    dimension: norm.dimension,
    basePerPack: norm.unitSize * norm.baseMultiplier,
    baseUnit: norm.dimension === 'VOLUME' ? 'mL' : 'g',
  }
}

function normaliseContainerToken(unit: string | null | undefined): string {
  const token = normaliseUnitToken(unit).replace(/\s+/g, ' ')
  if (!token) return ''
  if (/^CASES?\s*\d+$/.test(token)) return 'CASE'
  return CONTAINER_ALIASES[token] ?? token
}

export function classifyContainer(unit: string | null | undefined): ContainerClassification {
  const token = normaliseContainerToken(unit)
  if (!token) return { kind: 'MULTI', assumed: true }
  if (SINGLE_UNITS.has(token)) return { kind: 'SINGLE', assumed: false }
  if (MULTI_UNITS.has(token)) return { kind: 'MULTI', assumed: false }
  return { kind: 'MULTI', assumed: true }
}

function resolveItemUom(item: PackItemInput, uoms?: UomLike[] | null): UomLike | null {
  const label = String(item.unit ?? '').trim().toUpperCase()
  if (!label) return null
  const alias = UNIT_ALIASES[label] ?? label
  const candidates = [item.countingUnit, item.orderingUnit, ...(uoms ?? [])].filter(
    (uom): uom is UomLike => !!uom,
  )
  const byName = candidates.find(
    (uom) => uom.name.toUpperCase() === label || uom.name.toUpperCase() === alias,
  )
  if (byName) return byName
  const byBase = candidates.find((uom) => {
    const base = (uom.baseUnit ?? '').toUpperCase()
    return base === label || base === alias
  })
  if (byBase) return byBase
  return BUILTIN_UOMS.find((uom) => uom.name === alias) ?? null
}

function convertToItemUnit(
  pack: ParsedPackSize,
  totalBase: number,
  units: number,
  target: UomLike,
  item: PackItemInput,
): number | null {
  const ratio = target.conversionRatio || 1
  const itemLike: ItemLike = {
    densityGramsPerMl: item.densityGramsPerMl ?? null,
    weightPerUnitGrams: item.weightPerUnitGrams ?? null,
  }
  const kind = uomKind(target)

  if (kind === 'VOLUME') {
    if (pack.dimension === 'VOLUME') return totalBase / ratio
    const ml = toMillilitres(totalBase, GRAM_UOM, itemLike)
    return ml === null ? null : ml / ratio
  }

  if (kind === 'MASS') {
    if (pack.dimension === 'MASS') return totalBase / ratio
    const grams = toGrams(totalBase, ML_UOM, itemLike)
    return grams === null ? null : grams / ratio
  }

  // COUNT: prefer a weight bridge when the item carries one (e.g. 500 G at
  // 50 g each = 10 EACH); otherwise count the individual selling units.
  const sourceUom = pack.dimension === 'VOLUME' ? ML_UOM : GRAM_UOM
  const byWeight = convertQty(totalBase, sourceUom, target, itemLike)
  return byWeight !== null ? byWeight : units / ratio
}

export function computePackConversion(input: PackConversionInput): PackConversion | null {
  const pack = parsePackSize(input.description)
  if (!pack) return null
  const qty = Number(input.qty)
  if (!Number.isFinite(qty) || qty <= 0) return null

  const unitToken = normaliseContainerToken(input.unit)
  const classification = classifyContainer(unitToken)
  const container = classification.kind
  const assumed = classification.assumed

  const singleBase = pack.basePerPack / pack.packCount
  const totalBase = container === 'MULTI' ? qty * pack.basePerPack : qty * singleBase
  const units = round2(container === 'MULTI' ? qty * pack.packCount : qty)
  const volumeMl = pack.dimension === 'VOLUME' ? round2(totalBase) : null
  const massG = pack.dimension === 'MASS' ? round2(totalBase) : null

  let itemQty: PackItemQty | null = null
  if (input.targetUom) {
    const target = input.targetUom
    const converted = convertToItemUnit(pack, totalBase, units, target, input.item ?? {})
    if (converted !== null && Number.isFinite(converted)) {
      itemQty = {
        qty: round2(converted),
        unit: String(target.name).trim(),
      }
    }
  } else if (input.item && String(input.item.unit ?? '').trim()) {
    const target = resolveItemUom(input.item, input.uoms)
    if (target) {
      const converted = convertToItemUnit(pack, totalBase, units, target, input.item)
      if (converted !== null && Number.isFinite(converted)) {
        itemQty = {
          qty: round2(converted),
          unit: String(input.item.unit).trim(),
        }
      }
    }
  }

  const display =
    pack.dimension === 'VOLUME'
      ? volumeDisplayUnit(volumeMl ?? 0)
      : massDisplayUnit(massG ?? 0)
  const amountLabel = `${formatQty(display.qty)} ${display.label}`
  const knownToken =
    unitToken && (MULTI_UNITS.has(unitToken) || SINGLE_UNITS.has(unitToken)) ? unitToken : ''
  const tokenPart = knownToken ? ` ${knownToken}` : ''
  const pieceLabel =
    container === 'SINGLE'
      ? knownToken && SINGLE_UNITS.has(knownToken)
        ? knownToken
        : 'EA'
      : pack.dimension === 'VOLUME'
        ? 'BOT'
        : 'EA'
  const suffix = assumed ? ' (ASSUMED)' : ''
  const label =
    container === 'MULTI'
      ? `${formatQty(qty)}${tokenPart} × ${pack.raw} = ${formatQty(units)} ${pieceLabel} · ${amountLabel}${suffix}`
      : `${formatQty(qty)}${tokenPart} × ${pack.raw} = ${amountLabel}${suffix}`

  return {
    pack,
    container,
    assumed,
    units,
    volumeMl,
    massG,
    itemQty,
    label,
  }
}
