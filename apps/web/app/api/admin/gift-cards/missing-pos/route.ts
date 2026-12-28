import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { loadGiftCardPosLinkReport } from '@/lib/swiftpos-members.server'
import {
  buildGiftCardPosMissingPreview,
  normaliseGiftCardPosMissingMemberNumbers,
} from '@/lib/gift-card-pos-missing'
import { createGiftCardsFromSwiftPos } from '@/lib/gift-cards'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

/**
 * GET /api/admin/gift-cards/missing-pos — read-only SwiftPOS missing-card
 * preview (#568 Phase 4). Reuses the cached `loadGiftCardPosLinkReport` (no new
 * vendor call, no SwiftPOS writes): mapped gift-card-type POS members with no
 * HHH card (`posGiftCardsNotInHhh`), their type/status/points balance and any
 * number collision (soft-deleted rows included, which still occupy the unique
 * key). `?refresh=1` bypasses the ~60 s vendor cache. Guard
 * `performance.giftcards.view`.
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

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  try {
    const loaded = await loadGiftCardPosLinkReport({
      venueId: scoped.venueId,
      force,
    })
    if (!loaded.ok) return json({ error: loaded.error }, loaded.status)

    const numbers = loaded.report.posGiftCardsNotInHhh.map((member) =>
      String(member.memberNumber),
    )
    const existingCards =
      numbers.length > 0
        ? await prisma.giftCard.findMany({
            where: { venueId: scoped.venueId, number: { in: numbers } },
            select: { id: true, number: true, status: true, deletedAt: true },
          })
        : []
    const preview = buildGiftCardPosMissingPreview({
      report: loaded.report,
      existingCards,
    })
    return json(preview)
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD SWIFT POS MISSING CARDS' }, 500)
  }
}

/**
 * POST /api/admin/gift-cards/missing-pos — create selected missing SwiftPOS
 * gift cards in HHH (#568 Phase 4). Body `{ memberNumbers }` (capped 500,
 * explicit selection only). Cards are created ISSUED with amount = cached POS
 * points balance snapshot (1 point = $1; $0 when zero/unknown), redeemedAmount
 * 0, issuedAt null, no PDF, `POS_RECONCILED` history and the #581 provenance
 * columns. Duplicates/races are skipped; nothing is written to SwiftPOS. Guard
 * `performance.giftcards.issue`.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const body = (await req.json().catch(() => null)) as
    | { memberNumbers?: unknown; venueId?: unknown }
    | null
  const requestedVenue =
    typeof body?.venueId === 'string' && body.venueId.trim()
      ? body.venueId.trim()
      : req.nextUrl.searchParams.get('venueId')
  const scoped = requireScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let memberNumbers: number[]
  try {
    memberNumbers = normaliseGiftCardPosMissingMemberNumbers(body?.memberNumbers)
  } catch (e) {
    return json({ error: (e as Error).message }, 400)
  }

  // Re-read the cached POS member list (never forces a vendor refresh, never
  // writes to SwiftPOS) so the snapshot amounts and membership come from the
  // same read the preview used.
  let report: Awaited<ReturnType<typeof loadGiftCardPosLinkReport>>
  try {
    report = await loadGiftCardPosLinkReport({ venueId: scoped.venueId })
  } catch {
    return json({ error: 'COULD NOT LOAD SWIFT POS MISSING CARDS' }, 500)
  }
  if (!report.ok) return json({ error: report.error }, report.status)
  if (report.report.state !== 'OK') {
    return json(
      {
        error:
          report.report.error ??
          `SWIFT POS ${report.report.state} — REFRESH AND TRY AGAIN`,
        state: report.report.state,
      },
      409,
    )
  }

  const posBalances: Record<string, number | null> = {}
  for (const member of report.report.posGiftCardsNotInHhh) {
    posBalances[String(member.memberNumber)] = member.pointsBalance
  }

  const actor =
    (session.user as { name?: string | null; email?: string | null }).name ||
    (session.user as { email?: string | null }).email ||
    session.user.id ||
    null

  try {
    const result = await createGiftCardsFromSwiftPos({
      venueId: scoped.venueId,
      memberNumbers,
      posBalances,
      posState: report.report.state,
      posFetchedAt: report.report.fetchedAt,
      actor,
    })
    return json({
      success: true,
      created: result.created,
      createdCards: result.createdCards,
      skipped: result.skipped,
    })
  } catch {
    return json({ error: 'COULD NOT CREATE GIFT CARDS' }, 500)
  }
}
