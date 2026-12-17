// KVS cook totals (#467 PR4) — pure and Prisma-free.
//
// A venue models build-your-own / modifier dishes as product option groups
// whose choices target a component (child product, recipe, stock item, or a
// $0 POS PLU / instruction). SwiftPOS dockets carry no vendor parent-line link
// and ring the $0 components as instruction / PLU text, so attribution here is
// an HHH-local heuristic:
//   - the dockets route adds a `composition` map built from local option groups
//     (normalised inventory code / PLU text -> PARENT | COMPONENT entry);
//   - an instruction or component line attaches to the nearest preceding dish
//     in the same print group (blank instruction print group follows the dish
//     above, mirroring #464 `docketCourseSections`);
//   - a component contributes `parent line qty × componentQty` (the same
//     documented rule as the SwiftPOS composition rollup: PER_COVER = parent
//     sold qty, PER_ITEM = one per set sale);
//   - SERVED lines are excluded; unmatched instruction text is listed
//     separately rather than dropped.
//
// The KVS board computes the totals client-side from the same 5 s poll — no
// printing, no new route, nothing persisted.

import {
  docketLineStation,
  docketStationMatches,
  isDocketDishLine,
  type DocketLine,
  type KitchenDocket,
} from './swiftpos-dockets'

export type KvsCompositionRole = 'PARENT' | 'COMPONENT'
export type KvsComponentBasis = 'PER_ITEM' | 'PER_COVER'

export interface KvsCompositionParent {
  itemId: string
  productName: string
}

export interface KvsCompositionEntry {
  role: KvsCompositionRole
  /** Local product name (parent for PARENT; child product or choice name for COMPONENT). */
  productName: string
  /** Choice name for a COMPONENT; null for a PARENT. */
  choiceName: string | null
  /** Parent product this component belongs to (null for a PARENT). */
  parent: KvsCompositionParent | null
  /** Component multiplier (COMPONENT only; default 1). */
  componentQty?: number
  /** Group quantity basis (COMPONENT only). */
  quantityBasis?: KvsComponentBasis
  /** Choice id (COMPONENT only). */
  choiceId?: string | null
}

export type KvsCompositionMap = Record<string, KvsCompositionEntry>

export interface KvsCompositionChoiceRow {
  id?: string | null
  name?: string | null
  swiftPosCode?: string | null
  componentQty?: number | null
  menuItemId?: string | null
  recipeId?: string | null
  inventoryItemId?: string | null
  deletedAt?: Date | string | null
  menuItem?: {
    id?: string | null
    name?: string | null
    swiftPosId?: string | null
    deletedAt?: Date | string | null
  } | null
}

export interface KvsCompositionGroupRow {
  id?: string | null
  name?: string | null
  quantityBasis?: string | null
  deletedAt?: Date | string | null
  choices?: readonly KvsCompositionChoiceRow[] | null
}

export interface KvsCompositionProductRow {
  id?: string | null
  name?: string | null
  swiftPosId?: string | null
  deletedAt?: Date | string | null
  optionGroups?: readonly KvsCompositionGroupRow[] | null
}

/** Trim, collapse whitespace and uppercase a product name / choice name. */
function normaliseLabel(raw: string | null | undefined): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().toUpperCase() : ''
}

/** Trim, collapse whitespace and uppercase a code / PLU / instruction key. */
export function normaliseCompositionKey(raw: string | null | undefined): string {
  return normaliseLabel(raw)
}

function normaliseBasis(raw: string | null | undefined): KvsComponentBasis {
  return String(raw ?? '').trim().toUpperCase() === 'PER_COVER' ? 'PER_COVER' : 'PER_ITEM'
}

function positiveScale(raw: unknown): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 1
}

function round3(n: number): number {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

function nonDeleted<T extends { deletedAt?: Date | string | null }>(rows: readonly T[] | null | undefined): T[] {
  return (rows ?? []).filter((row) => !row.deletedAt)
}

/**
 * Build the `composition` map served alongside the dockets payload from local
 * venue products + option groups. Keys are the normalised parent `swiftPosId`,
 * each choice's `swiftPosCode` ($0 PLU / instruction text) and each child
 * product's `swiftPosId`. A component entry wins when it shares a key with a
 * parent (the line is still usable as a standalone dish without a preceding
 * dish). Tolerates partial rows — missing `optionGroups` simply skips them.
 */
export function buildKvsCompositionMap(
  rows: readonly KvsCompositionProductRow[],
): KvsCompositionMap {
  const parentEntries: KvsCompositionMap = {}
  const componentEntries = new Map<string, KvsCompositionEntry>()

  for (const product of rows) {
    if (product.deletedAt) continue
    const parentName = normaliseLabel(product.name) || normaliseLabel(product.swiftPosId)
    if (!parentName) continue
    const groups = nonDeleted(product.optionGroups)
    const hasLiveChoice = groups.some((group) => nonDeleted(group.choices).length > 0)
    if (!hasLiveChoice) continue

    const parentId = typeof product.id === 'string' ? product.id : ''
    const parentInfo: KvsCompositionParent = { itemId: parentId, productName: parentName }
    const parentKey = normaliseCompositionKey(product.swiftPosId)
    if (parentKey) {
      parentEntries[parentKey] = {
        role: 'PARENT',
        productName: parentName,
        choiceName: null,
        parent: null,
      }
    }

    for (const group of groups) {
      const quantityBasis = normaliseBasis(group.quantityBasis)
      for (const choice of nonDeleted(group.choices)) {
        const choiceName = normaliseLabel(choice.name)
        if (!choiceName) continue
        const child =
          choice.menuItem && !choice.menuItem.deletedAt ? choice.menuItem : null
        const childName = normaliseLabel(child?.name)
        const keys = [
          ...new Set(
            [
              normaliseCompositionKey(choice.swiftPosCode),
              child ? normaliseCompositionKey(child.swiftPosId) : '',
            ].filter(Boolean),
          ),
        ]
        if (keys.length === 0) continue
        const entry: KvsCompositionEntry = {
          role: 'COMPONENT',
          productName: childName || choiceName,
          choiceName,
          parent: parentInfo,
          componentQty: positiveScale(choice.componentQty),
          quantityBasis,
          choiceId: typeof choice.id === 'string' ? choice.id : null,
        }
        for (const key of keys) {
          if (!componentEntries.has(key)) componentEntries.set(key, entry)
        }
      }
    }
  }

  const out: KvsCompositionMap = { ...parentEntries }
  for (const [key, entry] of componentEntries) out[key] = entry
  return out
}

export interface KvsCookRow {
  key: string
  label: string
  quantity: number
  role: KvsCompositionRole
  /** Distinct preceding dish labels for a component row (empty for a parent row). */
  parents: string[]
  /** Number of tickets that contributed to this row. */
  ticketCount: number
}

export interface KvsUnmatchedModifier {
  label: string
  count: number
  ticketCount: number
}

export interface KvsCookTotals {
  /** Parent dish rows first, then component/modifier portion rows (qty desc, label). */
  rows: KvsCookRow[]
  /** Unrecognised instruction text, aggregated separately (count desc, label). */
  unmatched: KvsUnmatchedModifier[]
  /** Tickets that contributed at least one parent or component row. */
  ticketCount: number
}

export interface KvsCookTotalsOptions {
  /** Active STATION / print-group filter; ALL or blank matches every line. */
  station?: string
}

interface ParentDish {
  label: string
  station: string
  quantity: number
  served: boolean
}

interface RowAccumulator {
  label: string
  quantity: number
  role: KvsCompositionRole
  parents: Set<string>
  tickets: Set<number>
}

interface UnmatchedAccumulator {
  label: string
  count: number
  tickets: Set<number>
}

function lineQuantity(line: Pick<DocketLine, 'quantity'>): number {
  const n = Number(line.quantity)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function fallbackLabel(line: Pick<DocketLine, 'description' | 'pluText' | 'inventoryCode'>): string {
  return (
    normaliseLabel(line.description) ||
    normaliseLabel(line.pluText) ||
    normaliseLabel(line.inventoryCode) ||
    'UNKNOWN'
  )
}

function lookupCompositionEntry(
  composition: KvsCompositionMap | null | undefined,
  line: Pick<DocketLine, 'inventoryCode' | 'pluText' | 'description'>,
  instruction: boolean,
): KvsCompositionEntry | null {
  if (!composition) return null
  const rawKeys = instruction
    ? // Owner answer: the choice's swiftPosCode is rung as a $0 PLU /
    // instruction text — match the line's PLU text, description or code.
      [line.pluText, line.description, line.inventoryCode]
    : [line.inventoryCode, line.pluText, line.description]
  for (const raw of rawKeys) {
    const key = normaliseCompositionKey(raw)
    if (key && composition[key]) return composition[key]
  }
  return null
}

/**
 * Aggregate open + in-window straight tickets into cook rows: parent dishes
 * and their attached modifier/component portions, with unmatched instruction
 * text listed separately. Pure — the caller passes tickets that already carry
 * local KVS line states so SERVED lines are excluded.
 */
export function buildKvsCookTotals(
  tickets: readonly Pick<KitchenDocket, 'lines'>[],
  composition: KvsCompositionMap | null | undefined,
  options: KvsCookTotalsOptions = {},
): KvsCookTotals {
  const stationFilter = options.station ?? ''
  const rows = new Map<string, RowAccumulator>()
  const unmatched = new Map<string, UnmatchedAccumulator>()
  const contributingTickets = new Set<number>()

  const addRow = (
    role: KvsCompositionRole,
    label: string,
    quantity: number,
    ticketIndex: number,
    parentLabel: string | null,
  ) => {
    if (!(quantity > 0)) return
    const key = `${role}:${label}`
    const existing = rows.get(key)
    if (existing) {
      existing.quantity = round3(existing.quantity + quantity)
      existing.tickets.add(ticketIndex)
      if (parentLabel) existing.parents.add(parentLabel)
    } else {
      rows.set(key, {
        label,
        quantity: round3(quantity),
        role,
        parents: new Set(parentLabel ? [parentLabel] : []),
        tickets: new Set([ticketIndex]),
      })
    }
    contributingTickets.add(ticketIndex)
  }

  const addUnmatched = (label: string, count: number, ticketIndex: number) => {
    if (!(count > 0)) return
    const existing = unmatched.get(label)
    if (existing) {
      existing.count = round3(existing.count + count)
      existing.tickets.add(ticketIndex)
    } else {
      unmatched.set(label, { label, count: round3(count), tickets: new Set([ticketIndex]) })
    }
  }

  for (let ticketIndex = 0; ticketIndex < tickets.length; ticketIndex += 1) {
    const lines = tickets[ticketIndex].lines ?? []
    let lastParent: ParentDish | null = null

    for (const line of lines) {
      if (line.system) continue
      const station = docketLineStation(line)

      if (isDocketDishLine(line)) {
        const served = line.status === 'SERVED'
        const entry = lookupCompositionEntry(composition, line, false)

        if (entry?.role === 'COMPONENT') {
          // A child-product / $0 component line belongs to the preceding dish
          // in the same print group; otherwise it is a standalone dish (e.g. a
          // component product sold on its own).
          const attaches =
            lastParent !== null && (!station || station === lastParent.station)
          if (attaches && lastParent) {
            if (lastParent.served || served) continue
            if (!docketStationMatches(lastParent.station, stationFilter)) continue
            const multiplier = lastParent.quantity > 0 ? lastParent.quantity : 1
            const componentQty = positiveScale(entry.componentQty)
            addRow(
              'COMPONENT',
              entry.productName || entry.choiceName || fallbackLabel(line),
              multiplier * componentQty,
              ticketIndex,
              lastParent.label,
            )
            continue
          }
          const label = entry.productName || entry.choiceName || fallbackLabel(line)
          const quantity = lineQuantity(line)
          lastParent = { label, station, quantity, served }
          if (served || quantity <= 0 || !docketStationMatches(station, stationFilter)) {
            continue
          }
          addRow('PARENT', label, quantity, ticketIndex, null)
          continue
        }

        const label =
          entry?.role === 'PARENT' && entry.productName
            ? entry.productName
            : fallbackLabel(line)
        const quantity = lineQuantity(line)
        lastParent = { label, station, quantity, served }
        if (served || quantity <= 0 || !docketStationMatches(station, stationFilter)) {
          continue
        }
        addRow('PARENT', label, quantity, ticketIndex, null)
        continue
      }

      if (!line.instruction) continue

      // Instruction / $0 modifier line. Mirrors #464: a blank print group (or
      // one matching the dish above) attaches to the nearest preceding dish;
      // a different print group crosses the station boundary and does not.
      const entry = lookupCompositionEntry(composition, line, true)
      const parent =
        lastParent !== null && (!station || station === lastParent.station)
          ? lastParent
          : null
      if (parent?.served) continue
      if (line.status === 'SERVED') continue
      const effectiveStation = parent ? parent.station : station
      if (!docketStationMatches(effectiveStation, stationFilter)) continue
      const multiplier = parent
        ? parent.quantity > 0
          ? parent.quantity
          : 1
        : lineQuantity(line) > 0
          ? lineQuantity(line)
          : 1

      if (entry?.role === 'COMPONENT') {
        addRow(
          'COMPONENT',
          entry.productName || entry.choiceName || fallbackLabel(line),
          multiplier * positiveScale(entry.componentQty),
          ticketIndex,
          parent?.label ?? null,
        )
        continue
      }

      addUnmatched(fallbackLabel(line), multiplier, ticketIndex)
    }
  }

  const rowList = [...rows.entries()].map(([key, row]) => ({
    key,
    label: row.label,
    quantity: round3(row.quantity),
    role: row.role,
    parents: [...row.parents].sort((a, b) => a.localeCompare(b)),
    ticketCount: row.tickets.size,
  }))
  const parents = rowList
    .filter((row) => row.role === 'PARENT')
    .sort((a, b) => b.quantity - a.quantity || a.label.localeCompare(b.label))
  const components = rowList
    .filter((row) => row.role === 'COMPONENT')
    .sort((a, b) => b.quantity - a.quantity || a.label.localeCompare(b.label))

  const unmatchedList = [...unmatched.values()]
    .map((row) => ({
      label: row.label,
      count: round3(row.count),
      ticketCount: row.tickets.size,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

  return {
    rows: [...parents, ...components],
    unmatched: unmatchedList,
    ticketCount: contributingTickets.size,
  }
}
