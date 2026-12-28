import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { loadGiftCardPosLinkReport } from '@/lib/swiftpos-members.server'
import { buildGiftCardPosReconcilePreview } from '@/lib/gift-card-pos-reconcile'
import {
  currentVenueYear,
  normaliseReconcileCardIds,
  reconcileGiftCardsWithSwiftPos,
} from '@/lib/gift-cards'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

/**
 * GET /api/admin/gift-cards/reconcile-pos — read-only SwiftPOS "used numbers"
 * preview (#581). Reuses the cached `loadGiftCardPosLinkReport` (no new vendor
 * call, no SwiftPOS writes). Lists DRAFT cards in scope (default = current
 * venue-year series; `?year=` or `?allYears=1` widen it) with the POS points
 * signal; only `pointsBalance > 0` is preselected. `?refresh=1` bypasses the
 * ~60 s vendor cache. Guard `performance.giftcards.view`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const search = req.nextUrl.searchParams
  const allYears = search.get('allYears') === '1'
  const rawYear = (search.get('year') ?? '').trim()
  let requestedYear: number | null = null
  if (!allYears && rawYear) {
    const parsed = Number(rawYear)
    if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 9999) {
      return json({ error: 'YEAR MUST BE A FOUR-DIGIT YEAR' }, 400)
    }
    requestedYear = parsed
  }
  const force = search.get('refresh') === '1'

  try {
    const currentYear = await currentVenueYear(scoped.venueId)
    const loaded = await loadGiftCardPosLinkReport({
      venueId: scoped.venueId,
      force,
    })
    if (!loaded.ok) return json({ error: loaded.error }, loaded.status)
    const preview = buildGiftCardPosReconcilePreview({
      report: loaded.report,
      currentYear,
      year: requestedYear,
      allYears,
    })
    return json(preview)
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD SWIFT POS RECONCILE' }, 500)
  }
}

/**
 * POST /api/admin/gift-cards/reconcile-pos — apply the "used numbers" reconcile
 * (#581). Body `{ cardIds }` (capped 500). Marks selected DRAFT cards as ISSUED
 * with `amount` = cached POS points balance snapshot (1 point = $1) or $0,
 * `issuedAt` null, provenance columns and a `POS_RECONCILED` history event.
 * Nothing is written to SwiftPOS and no PDF is generated; a POS-disconnected
 * venue can still mark known used numbers manually. Guard
 * `performance.giftcards.redeem`.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    req.nextUrl.searchParams.get('venueId'),
  )
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as { cardIds?: unknown } | null
  let ids: string[]
  try {
    ids = normaliseReconcileCardIds(body?.cardIds)
  } catch (e) {
    return json({ error: (e as Error).message }, 400)
  }

  // Re-read the cached POS balances (never forces a vendor refresh, never
  // writes to SwiftPOS). A disconnected or failed read degrades to manual $0.
  const posBalances: Record<string, number | null> = {}
  let posState: string | null = null
  let posFetchedAt: string | null = null
  try {
    const loaded = await loadGiftCardPosLinkReport({ venueId: scoped.venueId })
    if (loaded.ok) {
      posState = loaded.report.state
      posFetchedAt = loaded.report.fetchedAt
      for (const row of loaded.report.cards) {
        if (row.linkState === 'LINKED' && row.member) {
          posBalances[row.cardId] = row.member.pointsBalance
        }
      }
    } else {
      posState = 'UNAVAILABLE'
    }
  } catch {
    posState = 'UNAVAILABLE'
  }

  const actor =
    (session.user as { name?: string | null; email?: string | null }).name ||
    (session.user as { email?: string | null }).email ||
    session.user.id ||
    null

  try {
    const result = await reconcileGiftCardsWithSwiftPos({
      venueId: scoped.venueId,
      cardIds: ids,
      actor,
      posBalances,
      posState,
      posFetchedAt,
    })
    return json({
      success: true,
      reconciled: result.reconciled,
      reconciledIds: result.reconciledIds,
      skipped: result.skipped,
    })
  } catch {
    return json({ error: 'COULD NOT RECONCILE GIFT CARDS' }, 500)
  }
}
