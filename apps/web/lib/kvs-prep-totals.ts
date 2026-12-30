// KVS cook totals (#467 PR4) — pure and Prisma-free.
//
// A venue models build-your-own / modifier dishes as product option groups
// whose choices target a component (child product, recipe, stock item, or a
// $0 POS PLU / instruction). SwiftPOS rings the $0 components as instruction
// / PLU text; #667 keeps ALL owners per key and resolves the correct parent:
//   - the dockets route adds a `composition` map built from local option groups
//     (normalised inventory code / PLU text -> PARENT | COMPONENT entry, or a
//     list of owners when several choices/products share the key);
//   - SwiftDOSnet #109 line context (`parentDetailId` on kitchen dockets,
//     `parentLineCounter` / `parentInventoryCode` on paid lines) is preferred
//     when present; otherwise an instruction or component line attaches to the
//     nearest preceding dish in the same print group (blank instruction print
//     group follows the dish above, mirroring #464 `docketCourseSections`);
//   - a shared modifier key resolves against the dish's parent product id;
//     with no matching single owner it is listed as an AMBIGUOUS unmatched
//     modifier instead of guessed;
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
  /** Local product id (PARENT only) — resolves a shared modifier key against the preceding dish. */
  itemId?: string
}

/** A key can be owned by several choices/products; a single owner stays a bare entry. */
export type KvsCompositionSlot = KvsCompositionEntry | KvsCompositionEntry[]
export type KvsCompositionMap = Record<string, KvsCompositionSlot>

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
 * product's `swiftPosId`. Every owner is kept for a shared key (a single owner
 * stays a bare entry; several owners become an array). A component entry wins
 * when it shares a key with a parent (the line is still usable as a standalone
 * dish without a preceding dish). Tolerates partial rows — missing
 * `optionGroups` simply skips them.
 */
export function buildKvsCompositionMap(
  rows: readonly KvsCompositionProductRow[],
): KvsCompositionMap {
  const parentEntries = new Map<string, KvsCompositionEntry[]>()
  const componentEntries = new Map<string, KvsCompositionEntry[]>()
  const pushOwner = (
    target: Map<string, KvsCompositionEntry[]>,
    key: string,
    entry: KvsCompositionEntry,
  ) => {
    const list = target.get(key) ?? []
    list.push(entry)
    target.set(key, list)
  }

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
      pushOwner(parentEntries, parentKey, {
        role: 'PARENT',
        productName: parentName,
        choiceName: null,
        parent: null,
        ...(parentId ? { itemId: parentId } : {}),
      })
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
        for (const key of keys) pushOwner(componentEntries, key, entry)
      }
    }
  }

  const out: KvsCompositionMap = {}
  for (const [key, list] of parentEntries) out[key] = list.length === 1 ? list[0] : list
  for (const [key, list] of componentEntries) out[key] = list.length === 1 ? list[0] : list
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
  /** True when the instruction key has several owners with no matching dish parent (#667). */
  ambiguous?: boolean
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
  itemId: string | null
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
  ambiguous: boolean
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

function lookupCompositionEntries(
  composition: KvsCompositionMap | null | undefined,
  line: Pick<DocketLine, 'inventoryCode' | 'pluText' | 'description'>,
  instruction: boolean,
): KvsCompositionEntry[] {
  if (!composition) return []
  const rawKeys = instruction
    ? // Owner answer: the choice's swiftPosCode is rung as a $0 PLU /
    // instruction text — match the line's PLU text, description or code.
      [line.pluText, line.description, line.inventoryCode]
    : [line.inventoryCode, line.pluText, line.description]
  for (const raw of rawKeys) {
    const key = normaliseCompositionKey(raw)
    if (!key) continue
    const slot = composition[key]
    if (!slot) continue
    const entries = Array.isArray(slot) ? slot : [slot]
    if (entries.length > 0) return entries
  }
  return []
}

function entryLabel(
  entry: KvsCompositionEntry | undefined,
  line: Pick<DocketLine, 'description' | 'pluText' | 'inventoryCode'>,
): string {
  if (!entry) return fallbackLabel(line)
  if (entry.role === 'PARENT') return entry.productName || fallbackLabel(line)
  return entry.productName || entry.choiceName || fallbackLabel(line)
}

/** Resolve a shared modifier/instruction key against a parent product id; never guess. */
function pickComponentOwner(
  entries: readonly KvsCompositionEntry[],
  parentItemId: string | null,
): KvsCompositionEntry | null {
  if (entries.length === 1) return entries[0]
  if (!parentItemId) return null
  const matches = entries.filter(
    (entry) => entry.role === 'COMPONENT' && entry.parent?.itemId === parentItemId,
  )
  return matches.length === 1 ? matches[0] : null
}

function parentItemIdFromInventoryCode(
  composition: KvsCompositionMap | null | undefined,
  rawCode: string | null | undefined,
): string | null {
  if (!composition) return null
  const key = normaliseCompositionKey(rawCode)
  if (!key) return null
  const slot = composition[key]
  if (!slot) return null
  const entries = Array.isArray(slot) ? slot : [slot]
  if (entries.length !== 1) return null
  const entry = entries[0]
  if (entry.role !== 'PARENT' || typeof entry.itemId !== 'string' || !entry.itemId) return null
  return entry.itemId
}

function dishContextForLine(
  line: DocketLine,
  entries: readonly KvsCompositionEntry[],
): ParentDish {
  const station = docketLineStation(line)
  const quantity = lineQuantity(line)
  const served = line.status === 'SERVED'
  const single = entries.length === 1 ? entries[0] : undefined
  const label = single ? entryLabel(single, line) : fallbackLabel(line)
  const itemId =
    single && single.role === 'PARENT' && typeof single.itemId === 'string' && single.itemId
      ? single.itemId
      : null
  return { label, station, quantity, served, itemId }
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

  const addUnmatched = (
    label: string,
    count: number,
    ticketIndex: number,
    ambiguous = false,
  ) => {
    if (!(count > 0)) return
    const key = `${ambiguous ? 'AMBIGUOUS' : 'UNMATCHED'}:${label}`
    const existing = unmatched.get(key)
    if (existing) {
      existing.count = round3(existing.count + count)
      existing.tickets.add(ticketIndex)
    } else {
      unmatched.set(key, {
        label,
        count: round3(count),
        tickets: new Set([ticketIndex]),
        ambiguous,
      })
    }
  }

  for (let ticketIndex = 0; ticketIndex < tickets.length; ticketIndex += 1) {
    const lines = tickets[ticketIndex].lines ?? []
    let lastParent: ParentDish | null = null
    const seenDishByItemId = new Map<string, ParentDish>()

    // Dish contexts + explicit parent-line lookups (#667): SwiftDOSnet #109
    // carries `parentDetailId` / `parentLineCounter` on modifier/component lines.
    const contexts: (ParentDish | null)[] = lines.map((line) => {
      if (line.system || !isDocketDishLine(line)) return null
      const entries = lookupCompositionEntries(composition, line, false)
      return dishContextForLine(line, entries)
    })
    const byDetailId = new Map<number, ParentDish>()
    const byLineKey = new Map<string, ParentDish>()
    for (let index = 0; index < lines.length; index += 1) {
      const context = contexts[index]
      if (!context) continue
      const line = lines[index]
      if (typeof line.detailId === 'number' && Number.isFinite(line.detailId)) {
        byDetailId.set(line.detailId, context)
      }
      const lineKey = typeof line.lineKey === 'string' ? line.lineKey.trim() : ''
      if (lineKey) byLineKey.set(lineKey, context)
      if (typeof line.detailId === 'number' && Number.isFinite(line.detailId)) {
        const key = String(line.detailId)
        if (!byLineKey.has(key)) byLineKey.set(key, context)
      }
    }
    const linkedParent = (line: DocketLine): ParentDish | null | undefined => {
      const detail = line.parentDetailId
      const counter = line.parentLineCounter
      const hasDetail = typeof detail === 'number' && Number.isFinite(detail) && detail > 0
      const hasCounter = typeof counter === 'number' && Number.isFinite(counter) && counter > 0
      if (!hasDetail && !hasCounter) return undefined
      if (hasDetail) {
        const target = Math.trunc(detail as number)
        const context = byDetailId.get(target) ?? byLineKey.get(String(target))
        if (context) return context
      }
      if (hasCounter) {
        const target = Math.trunc(counter as number)
        const context = byLineKey.get(String(target)) ?? byDetailId.get(target)
        if (context) return context
      }
      return null
    }

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex]
      if (line.system) continue
      const station = docketLineStation(line)

      if (isDocketDishLine(line)) {
        const served = line.status === 'SERVED'
        const entries = lookupCompositionEntries(composition, line, false)

        if (entries.length > 0 && entries[0].role === 'COMPONENT') {
          // A child-product / $0 component line belongs to its explicit parent
          // when linked, else to the preceding dish in the same print group;
          // otherwise it is a standalone dish (e.g. a component product sold on
          // its own). A shared key with no matching parent is not guessed.
          const explicit = linkedParent(line)
          const inventoryParentItemId = parentItemIdFromInventoryCode(
            composition,
            line.parentInventoryCode,
          )
          let parentContext: ParentDish | null = null
          if (explicit !== undefined) {
            parentContext = explicit
          } else if (inventoryParentItemId && seenDishByItemId.has(inventoryParentItemId)) {
            parentContext = seenDishByItemId.get(inventoryParentItemId) ?? null
          } else if (lastParent !== null && (!station || station === lastParent.station)) {
            parentContext = lastParent
          }
          const contextItemId = parentContext?.itemId ?? inventoryParentItemId
          const owner = pickComponentOwner(entries, contextItemId)
          if (owner) {
            if (parentContext) {
              if (parentContext.served || served) continue
              if (!docketStationMatches(parentContext.station, stationFilter)) continue
              const multiplier = parentContext.quantity > 0 ? parentContext.quantity : 1
              const componentQty = positiveScale(owner.componentQty)
              addRow(
                'COMPONENT',
                owner.productName || owner.choiceName || fallbackLabel(line),
                multiplier * componentQty,
                ticketIndex,
                parentContext.label,
              )
              continue
            }
            const label = owner.productName || owner.choiceName || fallbackLabel(line)
            const quantity = lineQuantity(line)
            lastParent = { label, station, quantity, served, itemId: null }
            if (served || quantity <= 0 || !docketStationMatches(station, stationFilter)) {
              continue
            }
            addRow('PARENT', label, quantity, ticketIndex, null)
            continue
          }
          // Several owners, no single matching parent — do not guess a product.
          const label = fallbackLabel(line)
          const quantity = lineQuantity(line)
          lastParent = { label, station, quantity, served, itemId: null }
          if (served || quantity <= 0 || !docketStationMatches(station, stationFilter)) {
            continue
          }
          addRow('PARENT', label, quantity, ticketIndex, null)
          continue
        }

        const context = contexts[lineIndex] ?? dishContextForLine(line, entries)
        lastParent = context
        if (context.itemId) seenDishByItemId.set(context.itemId, context)
        if (
          context.served ||
          context.quantity <= 0 ||
          !docketStationMatches(station, stationFilter)
        ) {
          continue
        }
        addRow('PARENT', context.label, context.quantity, ticketIndex, null)
        continue
      }

      if (!line.instruction) continue

      // Instruction / $0 modifier line. An explicit parent link
      // (`parentDetailId` / `parentLineCounter`) or `parentInventoryCode`
      // prefers the linked dish; otherwise mirrors #464: a blank print group
      // (or one matching the dish above) attaches to the nearest preceding
      // dish; a different print group crosses the station boundary and does not.
      const entries = lookupCompositionEntries(composition, line, true)
      const explicit = linkedParent(line)
      const inventoryParentItemId = parentItemIdFromInventoryCode(
        composition,
        line.parentInventoryCode,
      )
      let parent: ParentDish | null
      if (explicit !== undefined) {
        parent = explicit
      } else if (inventoryParentItemId && seenDishByItemId.has(inventoryParentItemId)) {
        parent = seenDishByItemId.get(inventoryParentItemId) ?? null
      } else {
        parent =
          lastParent !== null && (!station || station === lastParent.station)
            ? lastParent
            : null
      }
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

      if (entries.length > 0) {
        const contextItemId = inventoryParentItemId ?? parent?.itemId ?? null
        const owner = pickComponentOwner(entries, contextItemId)
        if (owner?.role === 'COMPONENT') {
          addRow(
            'COMPONENT',
            owner.productName || owner.choiceName || fallbackLabel(line),
            multiplier * positiveScale(owner.componentQty),
            ticketIndex,
            parent?.label ?? null,
          )
          continue
        }
        if (entries.length > 1) {
          addUnmatched(fallbackLabel(line), multiplier, ticketIndex, true)
          continue
        }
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
      ...(row.ambiguous ? { ambiguous: true } : {}),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

  return {
    rows: [...parents, ...components],
    unmatched: unmatchedList,
    ticketCount: contributingTickets.size,
  }
}
