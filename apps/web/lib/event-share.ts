// Pure shaping for the customer share page. Prisma-free so the public page and
// its tests share one definition of what a customer may see.
//
// Deliberately an explicit DENY list for blocks (STAFFING / NOTES / HISTORY /
// AWAITING are internal working notes) plus the Event's own `internalNotes`,
// which is never copied here. A new block type is customer-visible unless added
// to the list. Reserved `__`-prefixed config keys (e.g. `__state`) are stripped.

import { blockDef, blockLabel, type BlockLibrary } from '@/lib/beo-blocks'
import type { EventPriceLine, PricingUnit } from '@/lib/event-pricing'

export const INTERNAL_BLOCK_TYPES = ['STAFFING', 'NOTES', 'HISTORY', 'AWAITING', 'PACKING_LIST']

export interface ShareBlockLike {
  id: string
  type: string
  title: string | null
  config: unknown
  sortOrder: number
}

export interface PublicEventBlock {
  id: string
  type: string
  /** Resolved label (built-in or custom def) so the page never shows a raw key. */
  label: string
  /** Field key → label, so custom-block values render with their real labels. */
  fields: { key: string; label: string }[]
  title: string | null
  config: Record<string, unknown>
}

export interface PublicEventRequest {
  id: string
  kind: string
  status: string
  message: string
  responseNote: string | null
  createdAt: string
}

export interface PublicEventView {
  name: string
  eventType: string | null
  status: string
  eventDate: string
  startTime: string | null
  endTime: string | null
  guestCount: number
  diningStyle: string | null
  venueName: string
  contactName: string | null
  menuName: string | null
  setupName: string | null
  blocks: PublicEventBlock[]
  /** id → name lookup so the page can render block items as dish names. */
  menuItems: { id: string; name: string }[]
  totals: {
    subtotal: number
    deposit: number
    balance: number
    byUnit?: Record<PricingUnit, number>
    lines: EventPriceLine[]
  }
  approvedAt: string | null
  approvedByName: string | null
  requests: PublicEventRequest[]
}

export interface PublicEventInput {
  name: string
  eventType: string | null
  status: string
  eventDate: Date | string
  startTime: string | null
  endTime: string | null
  guestCount: number
  diningStyle: string | null
  contactName: string | null
  customerApprovedAt: Date | string | null
  customerApprovedByName: string | null
  blocks: ShareBlockLike[]
  venueName: string
  menuName: string | null
  setupName: string | null
  menuItems?: { id: string; name: string }[]
  totals: { subtotal: number; deposit: number; balance: number; byUnit?: Record<PricingUnit, number>; lines: EventPriceLine[] }
  requests?: PublicEventRequest[]
}

function isoDate(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

function isoOrNull(value: Date | string | null): string | null {
  if (!value) return null
  return typeof value === 'string' ? value : value.toISOString()
}

/** Whether a block is shown to the customer. */
export function isPublicBlock(type: string): boolean {
  return !INTERNAL_BLOCK_TYPES.includes(type)
}

/** A block config without the app's reserved (`__`-prefixed) working keys. */
export function publicBlockConfig(config: unknown): Record<string, unknown> {
  const base = config && typeof config === 'object' ? { ...(config as Record<string, unknown>) } : {}
  for (const key of Object.keys(base)) {
    if (key.startsWith('__')) delete base[key]
  }
  return base
}

/** Build the sanitised customer-facing view of an event. */
export function buildPublicEventView(
  input: PublicEventInput,
  library?: BlockLibrary,
): PublicEventView {
  const blocks = [...(input.blocks ?? [])]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .filter((b) => isPublicBlock(b.type))
    .map((b) => ({
      id: b.id,
      type: b.type,
      label: blockLabel(b.type, library),
      fields: (blockDef(b.type, library)?.fields ?? []).map((f) => ({ key: f.key, label: f.label })),
      title: b.title,
      config: publicBlockConfig(b.config),
    }))

  return {
    name: input.name,
    eventType: input.eventType,
    status: input.status,
    eventDate: isoDate(input.eventDate),
    startTime: input.startTime,
    endTime: input.endTime,
    guestCount: input.guestCount,
    diningStyle: input.diningStyle,
    venueName: input.venueName,
    contactName: input.contactName,
    menuName: input.menuName,
    setupName: input.setupName,
    blocks,
    menuItems: input.menuItems ?? [],
    // Customer-facing totals: unit + yield only. Internal minimums, lead times
    // and violations are never exposed on the share page (#192).
    totals: {
      subtotal: input.totals.subtotal,
      deposit: input.totals.deposit,
      balance: input.totals.balance,
      byUnit: input.totals.byUnit,
      lines: (input.totals.lines ?? []).map((l) => ({
        menuItemId: l.menuItemId,
        packageId: l.packageId,
        name: l.name,
        qty: l.qty,
        unit: l.unit,
        unitPrice: l.unitPrice,
        total: l.total,
        servesMin: l.servesMin,
        servesMax: l.servesMax,
        choices: l.choices,
      })),
    },
    approvedAt: isoOrNull(input.customerApprovedAt),
    approvedByName: input.customerApprovedByName,
    requests: (input.requests ?? []).map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      message: r.message,
      responseNote: r.responseNote,
      createdAt: r.createdAt,
    })),
  }
}
