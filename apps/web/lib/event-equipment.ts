// Pure equipment / consumables derivation for a BEO event.
//
// A product carries equipment links (`MenuItemInventoryItem`) — "served on one
// board, one napkin per guest". When a BEO orders that product (a MENU_SELECTION
// / DRINKS_SELECTION line, or a dish chosen from the bound PER_PERSON menu's
// set-menu picks), this derives the aggregated packing list from the SAME
// effective quantities the pricing uses (`lib/event-pricing.ts`):
//   EACH        — line qty
//   PER_PLATTER — platter (line) qty
//   PER_PERSON  — guest count (falls back to the authored qty when no guest
//                 count is supplied, matching `effectiveQty`)
//
// Each equipment link's `qtyBasis` decides whether its qty multiplies by the
// dish's effective count (PER_UNIT, the default) or stays a fixed per-event
// count (FIXED — e.g. one serving board for 100 guests).
//
// Prisma-free and client-safe: the builder computes live from its draft and the
// server half loads the links in one batched query (`event-equipment.server.ts`).
// Quantities are advisory packing counts — NEVER stock movements or deductions.

import {
  collectPackageChoices,
  collectPriceableLines,
  mergeChoices,
  type EventBlockLike,
  type LineChoice,
  type MenuPrice,
  type PackagePrice,
  type PriceableLine,
} from '@/lib/event-pricing'

export type EquipmentQtyBasis = 'PER_UNIT' | 'FIXED'

export const EQUIPMENT_QTY_BASES: readonly EquipmentQtyBasis[] = ['PER_UNIT', 'FIXED']

/** Accept only the known basis values; anything else (incl. null) is PER_UNIT. */
export function normaliseEquipmentQtyBasis(raw: unknown): EquipmentQtyBasis {
  return String(raw ?? '').trim().toUpperCase() === 'FIXED' ? 'FIXED' : 'PER_UNIT'
}

/** One product equipment link as the derivation needs it. */
export interface EquipmentLink {
  inventoryItemId: string
  name: string
  unit?: string | null
  qty?: number | null
  note?: string | null
  qtyBasis?: EquipmentQtyBasis | string | null
}

export type EquipmentByMenuItem =
  | Record<string, EquipmentLink[] | undefined>
  | Map<string, EquipmentLink[]>

/** One dish's contribution to an aggregated equipment row. */
export interface EventEquipmentSource {
  menuItemId: string
  menuItemName: string
  /** Units this dish contributes to the row's `totalQty`. */
  qty: number
  note: string | null
}

/** One aggregated equipment / consumable row on the packing list. */
export interface EventEquipmentRow {
  inventoryItemId: string
  name: string
  unit: string | null
  totalQty: number
  sources: EventEquipmentSource[]
}

export interface DeriveEventEquipmentInput {
  blocks: EventBlockLike[] | null | undefined
  menuItems: MenuPrice[]
  equipmentByMenuItem: EquipmentByMenuItem | null | undefined
  guestCount?: number | null
  package?: PackagePrice | null
  packageChoices?: LineChoice[] | null
}

/** A menu item shape with optional equipment links (builder refs / feeds). */
export interface EquipmentMenuItemLike {
  id: string
  equipment?: EquipmentLink[] | null
}

/** Group a product feed's `equipment` arrays into the map the derivation takes. */
export function equipmentMapFromMenuItems(
  menuItems: EquipmentMenuItemLike[] | null | undefined,
): Record<string, EquipmentLink[]> {
  const map: Record<string, EquipmentLink[]> = {}
  for (const item of menuItems ?? []) {
    if (!item || typeof item.id !== 'string' || !item.id) continue
    if (Array.isArray(item.equipment) && item.equipment.length > 0) map[item.id] = item.equipment
  }
  return map
}

/** Plain number without float noise — 100, 2.5, 0.25. */
export function formatEquipmentQty(qty: number): string {
  const n = Number(qty)
  if (!Number.isFinite(n)) return '0'
  return String(Math.round(n * 1000) / 1000)
}

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000
}

function linkQtyOf(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 1
  return Math.max(1, Math.round(n))
}

function linksFor(map: EquipmentByMenuItem | null | undefined, menuItemId: string): EquipmentLink[] {
  if (!map) return []
  if (map instanceof Map) return map.get(menuItemId) ?? []
  const links = map[menuItemId]
  return Array.isArray(links) ? links : []
}

function lineEffectiveQty(
  line: PriceableLine,
  guestCount: number | null,
  hasGuestCount: boolean,
): number {
  // Mirrors event-pricing's `effectiveQty`: a supplied guest count (including 0)
  // is authoritative for a PER_PERSON line; without one fall back to the
  // authored count.
  if (line.unit === 'PER_PERSON' && hasGuestCount) {
    return Math.max(0, Math.round(guestCount as number))
  }
  const qty = Number(line.qty)
  return Number.isFinite(qty) && qty > 0 ? qty : 0
}

/**
 * Derive the aggregated packing list for an event from its blocks and the
 * ordered dishes' equipment links. Only dishes that are actually ordered/priced
 * count; purged products and links to purged inventory items are skipped.
 */
export function deriveEventEquipment(input: DeriveEventEquipmentInput): EventEquipmentRow[] {
  const blocks = Array.isArray(input.blocks) ? input.blocks : []
  const menuItems = Array.isArray(input.menuItems) ? input.menuItems : []
  const byId = new Map(menuItems.map((m) => [m.id, m]))
  const boundPackage = input.package ?? null

  const hasGuestCount =
    input.guestCount != null && Number.isFinite(Number(input.guestCount))
  const guestCount = hasGuestCount ? Number(input.guestCount) : null
  const packageQty =
    boundPackage && hasGuestCount ? Math.max(0, Math.round(guestCount as number)) : 0

  const collected = collectPriceableLines(blocks, menuItems)

  // Mirror computeEventTotals: block-level picks + any explicit `packageChoices`
  // option, plus legacy per-line set-menu picks folded onto the bound package.
  let packageChoices = mergeChoices(input.packageChoices, collectPackageChoices(blocks))
  const legacySetMenuLines = new Set<PriceableLine>()
  if (boundPackage) {
    for (const line of collected) {
      if (line.menuItemId && line.unit === 'PER_PERSON' && line.choices && line.choices.length > 0) {
        legacySetMenuLines.add(line)
        packageChoices = mergeChoices(packageChoices, line.choices)
      }
    }
  }

  // Effective ordered dish quantity by menu item id (same dish across blocks,
  // units or a package pick aggregates into one dish count).
  const dishQty = new Map<string, { name: string; qty: number }>()
  const addDish = (menuItemId: string, qty: number) => {
    if (!menuItemId || !Number.isFinite(qty) || qty <= 0) return
    const product = byId.get(menuItemId)
    if (!product) return // purged product — not priced, so nothing to pack
    const previous = dishQty.get(menuItemId)
    dishQty.set(menuItemId, {
      name: product.name,
      qty: roundQty((previous?.qty ?? 0) + qty),
    })
  }

  // A grouping package that has been purged is not priced — skip its lines.
  const packageIds = boundPackage ? new Set([boundPackage.id]) : null

  for (const line of collected) {
    if (legacySetMenuLines.has(line)) continue
    if (!line.menuItemId) continue // menu package line — menu-level equipment is out of scope
    if (line.packageId && packageIds && !packageIds.has(line.packageId)) continue
    const qty = lineEffectiveQty(line, guestCount, hasGuestCount)
    if (qty <= 0) continue
    addDish(line.menuItemId, qty)
  }

  // Chosen package dishes are ordered once per guest (the set menu's picks).
  if (boundPackage && packageQty > 0 && packageChoices.length > 0) {
    for (const choice of packageChoices) {
      addDish(choice.choiceId, packageQty)
    }
  }

  const rows = new Map<string, EventEquipmentRow>()
  for (const [menuItemId, dish] of dishQty) {
    const links = linksFor(input.equipmentByMenuItem, menuItemId)
    for (const link of links) {
      if (!link || typeof link !== 'object') continue
      const inventoryItemId =
        typeof link.inventoryItemId === 'string' ? link.inventoryItemId.trim() : ''
      const name = typeof link.name === 'string' ? link.name.trim() : ''
      if (!inventoryItemId || !name) continue // purged inventory item / malformed row
      const linkQty = linkQtyOf(link.qty)
      const basis = normaliseEquipmentQtyBasis(link.qtyBasis)
      const contribution = basis === 'FIXED' ? linkQty : roundQty(linkQty * dish.qty)
      if (contribution <= 0) continue
      const note = typeof link.note === 'string' && link.note.trim() ? link.note.trim() : null

      let row = rows.get(inventoryItemId)
      if (!row) {
        row = {
          inventoryItemId,
          name,
          unit: typeof link.unit === 'string' && link.unit.trim() ? link.unit.trim() : null,
          totalQty: 0,
          sources: [],
        }
        rows.set(inventoryItemId, row)
      }
      row.totalQty = roundQty(row.totalQty + contribution)
      const existing = row.sources.find((source) => source.menuItemId === menuItemId)
      if (existing) {
        existing.qty = roundQty(existing.qty + contribution)
        if (!existing.note && note) existing.note = note
      } else {
        row.sources.push({
          menuItemId,
          menuItemName: dish.name,
          qty: contribution,
          note,
        })
      }
    }
  }

  return [...rows.values()]
}
