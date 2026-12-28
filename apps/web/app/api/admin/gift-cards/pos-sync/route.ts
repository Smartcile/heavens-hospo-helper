import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  applyGiftCardPosSync,
  loadGiftCardPosSyncStatus,
  previewGiftCardPosSync,
} from '@/lib/gift-card-pos-sync.server'

export const runtime = 'nodejs'

// SwiftPOS gift-card activity sync panel API (#568 Phase 3, #595).
//
// GET  /api/admin/gift-cards/pos-sync?venueId=
//      DB-only status: mapping readiness, persisted cursors/state, last run
//      counts, unmapped finalisers, drift rows and recent sanitised ledger
//      rows. Guard performance.giftcards.view. Never calls SwiftDOSnet.
//
// POST /api/admin/gift-cards/pos-sync { mode: 'PREVIEW' | 'APPLY', venueId? }
//      PREVIEW: read-only vendor GETs + pure planner, writes nothing
//               (guard performance.giftcards.view).
//      APPLY:   runs the sync and applies ledger/card/history changes
//               (guard performance.giftcards.redeem; mirrors reconcile-pos).
//      Managers are venue-locked to their active venue. 409 when busy /
//      disabled / not connected; a vendor 404 returns a friendly 404 message
//      naming the SwiftDOSnet build. Nothing is written to SwiftPOS.

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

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

  try {
    const status = await loadGiftCardPosSyncStatus(scoped.venueId)
    if (!status) return json({ error: 'Venue not found' }, 404)
    return json(status)
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD GIFT-CARD ACTIVITY STATUS' }, 500)
  }
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)

  const body = (await req.json().catch(() => null)) as
    | { mode?: unknown; venueId?: unknown }
    | null
  const mode = typeof body?.mode === 'string' ? body.mode.trim().toUpperCase() : ''
  if (mode !== 'PREVIEW' && mode !== 'APPLY') {
    return json({ error: 'MODE MUST BE PREVIEW OR APPLY' }, 400)
  }

  const permissionKey =
    mode === 'APPLY' ? 'performance.giftcards.redeem' : 'performance.giftcards.view'
  const denied = await guardAccess(session, req, permissionKey)
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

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

  const user = session.user as {
    id?: string | null
    name?: string | null
    email?: string | null
  }
  const actorName = user.name || user.email || user.id || null

  try {
    if (mode === 'PREVIEW') {
      const outcome = await previewGiftCardPosSync({
        venueId: scoped.venueId,
        actor: actorName,
      })
      if (!outcome.ok) {
        return json(
          {
            error: outcome.error,
            state: outcome.state,
            ...(outcome.authFailed ? { authFailed: true } : {}),
            ...(outcome.vendorCode ? { vendorCode: outcome.vendorCode } : {}),
            ...(outcome.build ? { build: outcome.build } : {}),
          },
          outcome.status,
        )
      }
      return json({ success: true, mode: 'PREVIEW', preview: outcome.preview })
    }

    const outcome = await applyGiftCardPosSync({
      venueId: scoped.venueId,
      trigger: 'MANUAL',
      actorId: user.id ?? null,
      actorName,
    })
    if (!outcome.ok) {
      return json(
        {
          error: outcome.error,
          state: outcome.state,
          ...(outcome.authFailed ? { authFailed: true } : {}),
          ...(outcome.vendorCode ? { vendorCode: outcome.vendorCode } : {}),
          ...(outcome.build ? { build: outcome.build } : {}),
          ...(outcome.run ? { run: outcome.run } : {}),
        },
        outcome.status,
      )
    }
    return json({ success: true, mode: 'APPLY', run: outcome.run })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json(
      {
        error:
          mode === 'APPLY'
            ? 'COULD NOT RUN SWIFT POS GIFT-CARD ACTIVITY SYNC'
            : 'COULD NOT PREVIEW SWIFT POS GIFT-CARD ACTIVITY',
      },
      500,
    )
  }
}
