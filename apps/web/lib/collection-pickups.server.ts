// Server-only helpers for keg/crate collection partners + pickups (#662).
// Prisma-backed selects/serialisers plus partner input validation. Never
// imported by a client component.

import { guideShareLinkForRow } from '@/lib/guide-share.server'
import { parseOptionalHttpUrl } from '@/lib/supplier-terms'

type RequestLike = { url: string }

export const COLLECTION_GUIDE_SELECT = {
  id: true,
  title: true,
  status: true,
  guideType: true,
  deletedAt: true,
  shareEnabled: true,
  shareToken: true,
} as const

export const COLLECTION_SUPPLIER_SELECT = {
  id: true,
  name: true,
  email: true,
  repEmail: true,
} as const

export const COLLECTION_PARTNER_INCLUDE = {
  supplier: { select: COLLECTION_SUPPLIER_SELECT },
  guide: { select: COLLECTION_GUIDE_SELECT },
} as const

export const COLLECTION_PICKUP_INCLUDE = {
  partner: { include: COLLECTION_PARTNER_INCLUDE },
  lines: {
    orderBy: { createdAt: 'asc' },
    include: {
      inventoryItem: {
        select: {
          id: true,
          name: true,
          unit: true,
          kegSizeLitres: true,
          kegBrand: true,
          deletedAt: true,
        },
      },
    },
  },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} as const

export interface CollectionGuideRow {
  id: string
  title: string
  status: string
  guideType: string | null
  deletedAt: Date | null
  shareEnabled: boolean
  shareToken: string | null
}

export interface CollectionSupplierRow {
  id: string
  name: string
  email: string | null
  repEmail: string | null
}

export interface CollectionPartnerRow {
  id: string
  venueId: string
  name: string
  email: string | null
  phone: string | null
  portalUrl: string | null
  instructions: string | null
  supplierId: string | null
  guideId: string | null
  isActive: boolean
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  supplier?: CollectionSupplierRow | null
  guide?: CollectionGuideRow | null
}

export interface CollectionPickupLineRow {
  id: string
  pickupId: string
  inventoryItemId: string
  qty: number
  note: string | null
  createdAt?: Date
  updatedAt?: Date
  inventoryItem: {
    id: string
    name: string
    unit: string
    kegSizeLitres: number | null
    kegBrand: string | null
    deletedAt: Date | null
  }
}

export interface CollectionPickupRow {
  id: string
  venueId: string
  partnerId: string
  status: string
  pickupDate: Date | null
  reference: string | null
  notes: string | null
  createdById: string | null
  bookedAt: Date | null
  collectedAt: Date | null
  cancelledAt: Date | null
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  partner: CollectionPartnerRow
  lines: CollectionPickupLineRow[]
  createdBy?: { id: string; firstName: string; lastName: string } | null
}

/**
 * Shape a partner for the API/UI: strips the raw share token and exposes the
 * public pickup guide link only when #661's share link is live + published.
 */
export function serializeCollectionPartner(
  partner: CollectionPartnerRow,
  req?: RequestLike,
) {
  const { guide, supplier, ...rest } = partner
  const liveGuide =
    guide && !guide.deletedAt && guide.guideType === 'SUPPLIER_INFO' ? guide : null
  const shareUrl = liveGuide ? guideShareLinkForRow(liveGuide, req) : null
  const guidePayload = liveGuide
    ? {
        id: liveGuide.id,
        title: liveGuide.title,
        status: liveGuide.status,
        guideType: liveGuide.guideType,
        shareEnabled: Boolean(liveGuide.shareEnabled),
        shareUrl,
      }
    : null
  return {
    ...rest,
    supplier: supplier ?? null,
    guide: guidePayload,
    pickupGuideUrl: liveGuide && liveGuide.status === 'PUBLISHED' ? shareUrl : null,
  }
}

export function serializeCollectionPickup(
  pickup: CollectionPickupRow,
  req?: RequestLike,
) {
  const { partner, lines, createdBy, ...rest } = pickup
  return {
    ...rest,
    partner: serializeCollectionPartner(partner, req),
    lines,
    createdBy: createdBy
      ? { id: createdBy.id, name: `${createdBy.firstName} ${createdBy.lastName}`.trim() }
      : null,
  }
}

export interface CollectionPartnerFields {
  name: string
  email: string | null
  phone: string | null
  portalUrl: string | null
  instructions: string | null
  supplierId: string | null
  guideId: string | null
  isActive: boolean
}

export type PartnerInputResult =
  | { ok: true; value: Partial<CollectionPartnerFields> }
  | { ok: false; error: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

/**
 * Validate collection partner fields. `partial` skips absent fields so PUT can
 * patch a single property; POST requires a non-empty name.
 */
export function parseCollectionPartnerInput(
  raw: unknown,
  options: { partial?: boolean } = {},
): PartnerInputResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID REQUEST' }
  }
  const body = raw as Record<string, unknown>
  const out: Partial<CollectionPartnerFields> = {}
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key)

  if (has('name') || !options.partial) {
    const name = typeof body.name === 'string' ? body.name.trim().toUpperCase() : ''
    if (!name) return { ok: false, error: 'NAME IS REQUIRED' }
    out.name = name
  }

  if (has('email')) {
    if (body.email === null || body.email === undefined) {
      out.email = null
    } else if (typeof body.email !== 'string') {
      return { ok: false, error: 'EMAIL MUST BE A VALID EMAIL ADDRESS' }
    } else {
      const email = body.email.trim()
      if (!email) {
        out.email = null
      } else if (email.length > 254 || !EMAIL_RE.test(email)) {
        return { ok: false, error: 'EMAIL MUST BE A VALID EMAIL ADDRESS' }
      } else {
        out.email = email
      }
    }
  }

  if (has('phone')) out.phone = cleanText(body.phone)
  if (has('instructions')) out.instructions = cleanText(body.instructions)

  if (has('portalUrl')) {
    const parsed = parseOptionalHttpUrl(body.portalUrl, 'PORTAL URL')
    if (!parsed.ok) return { ok: false, error: parsed.error }
    out.portalUrl = parsed.value
  }

  if (has('supplierId')) {
    out.supplierId = typeof body.supplierId === 'string' ? body.supplierId.trim() || null : null
  }
  if (has('guideId')) {
    out.guideId = typeof body.guideId === 'string' ? body.guideId.trim() || null : null
  }
  if (has('isActive')) {
    if (typeof body.isActive !== 'boolean') {
      return { ok: false, error: 'ACTIVE MUST BE TRUE OR FALSE' }
    }
    out.isActive = body.isActive
  }

  return { ok: true, value: out }
}
