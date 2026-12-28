import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

export const runtime = 'nodejs'

// WooCommerce gift-card category link (#608, phase 1 of #605).
//
// The venue's store category is entered by hand in the app (category id +
// display name) — no WooCommerce REST calls and no stored Woo credentials. The
// WordPress plugin reads the id from /api/public/config as
// `giftCardCategoryId` for its checkout gift-message field and gift-card PDF
// emails; unlinked means no gift-card behaviour.

const NO_STORE = { 'Cache-Control': 'no-store' }
const CATEGORY_NAME_MAX = 100
// Positive whole number only (WooCommerce product category term ids).
const CATEGORY_ID_PATTERN = /^[1-9]\d{0,19}$/

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function noStore(res: NextResponse) {
  res.headers.set('Cache-Control', 'no-store')
  return res
}

/**
 * GET /api/admin/gift-cards/woo-settings?venueId=
 * Guard performance.giftcards.view; managers are locked to their active venue,
 * ADMINs resolve the requested/active/accessible venue. Returns
 * `{ venueId, giftCardCategoryId, giftCardCategoryName, canEdit }`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return noStore(denied)

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const [venue, canEdit] = await Promise.all([
      prisma.venue.findUnique({
        where: { id: scoped.venueId, deletedAt: null },
        select: { giftCardWooCategoryId: true, giftCardWooCategoryName: true },
      }),
      canAccess(session, req, 'performance.giftcards.issue'),
    ])
    if (!venue) return json({ error: 'VENUE NOT FOUND' }, 404)

    return json({
      venueId: scoped.venueId,
      giftCardCategoryId: venue.giftCardWooCategoryId ?? null,
      giftCardCategoryName: venue.giftCardWooCategoryName ?? null,
      canEdit,
    })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD WOOCOMMERCE SETTINGS' }, 500)
  }
}

/**
 * PUT /api/admin/gift-cards/woo-settings
 * Guard performance.giftcards.issue; body
 * `{ venueId?, giftCardCategoryId, giftCardCategoryName? }`.
 *
 * A blank/null id unlinks the category and clears its name. A linked id must
 * be a positive whole number; the name is trimmed and capped at 100 chars
 * (blank name allowed — the UI falls back to the id). Managers are locked to
 * their active venue; ADMINs naming ALL VENUES get 400 VENUE_REQUIRED.
 */
export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return noStore(denied)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'INVALID REQUEST BODY' }, 400)
  }

  const requestedVenue =
    typeof body.venueId === 'string' && body.venueId.trim()
      ? body.venueId.trim()
      : req.nextUrl.searchParams.get('venueId')
  const scoped = requireScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) return noStore(venueScopeErrorResponse(scoped.error))
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (!Object.prototype.hasOwnProperty.call(body, 'giftCardCategoryId')) {
    return json({ error: 'GIFT CARD CATEGORY ID IS REQUIRED' }, 400)
  }
  const rawId = body.giftCardCategoryId
  let categoryId: string | null
  if (rawId === null) {
    categoryId = null
  } else if (typeof rawId === 'string') {
    const trimmed = rawId.trim()
    categoryId = trimmed === '' ? null : trimmed
  } else if (typeof rawId === 'number' && Number.isInteger(rawId)) {
    categoryId = String(rawId)
  } else {
    return json({ error: 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER' }, 400)
  }
  if (categoryId !== null && !CATEGORY_ID_PATTERN.test(categoryId)) {
    return json({ error: 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER' }, 400)
  }

  const rawName = body.giftCardCategoryName
  if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
    return json({ error: 'GIFT CARD CATEGORY NAME MUST BE TEXT' }, 400)
  }
  const trimmedName = typeof rawName === 'string' ? rawName.trim() : ''
  if (trimmedName.length > CATEGORY_NAME_MAX) {
    return json(
      { error: `GIFT CARD CATEGORY NAME MUST BE ${CATEGORY_NAME_MAX} CHARACTERS OR FEWER` },
      400,
    )
  }
  const categoryName = categoryId && trimmedName ? trimmedName : null

  try {
    const venue = await prisma.venue.findUnique({
      where: { id: scoped.venueId, deletedAt: null },
      select: { id: true },
    })
    if (!venue) return json({ error: 'VENUE NOT FOUND' }, 404)

    const updated = await prisma.venue.update({
      where: { id: scoped.venueId },
      data: {
        giftCardWooCategoryId: categoryId,
        giftCardWooCategoryName: categoryName,
      },
      select: { giftCardWooCategoryId: true, giftCardWooCategoryName: true },
    })

    return json({
      venueId: scoped.venueId,
      giftCardCategoryId: updated.giftCardWooCategoryId ?? null,
      giftCardCategoryName: updated.giftCardWooCategoryName ?? null,
    })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT SAVE WOOCOMMERCE SETTINGS' }, 500)
  }
}
