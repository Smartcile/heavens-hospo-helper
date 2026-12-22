// Venue playbook guides attached to the Gift Cards admin area (#568 Phase 1).
//
// A `GuideAreaLink` is a venue-scoped join between a venue guide and an admin
// area (`GIFT_CARDS`). Multiple guides may be attached. Listing/opening reuses
// the existing `training.playbook.view` grant and attaching/detaching reuses
// `training.playbook.edit` — there are no new permission keys. Prisma-free and
// client-safe.

export const GUIDE_AREA_GIFT_CARDS = 'GIFT_CARDS' as const

export interface GiftCardGuideLinkRow {
  /** GuideAreaLink id — the handle used to detach the link. */
  linkId: string
  guideId: string
  title: string
  status: string
  guideType: string | null
  description: string | null
  createdAt: string
  updatedAt: string | null
}

export interface GiftCardGuideOption {
  id: string
  title: string
  status: string
  guideType: string | null
}

export interface GiftCardGuidesPayload {
  venueId: string
  canEdit: boolean
  guides: GiftCardGuideLinkRow[]
  /** Live venue guides not yet attached to this area. */
  availableGuides: GiftCardGuideOption[]
}

export function guideStatusLabel(status: string | null | undefined): string {
  const text = String(status ?? '').trim().toUpperCase()
  return text || 'DRAFT'
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  const text = value.trim()
  return text || null
}

export function normaliseGuideTimestamp(value: Date | string | null | undefined): string | null {
  return isoOrNull(value)
}
