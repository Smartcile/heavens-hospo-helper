import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { SWIFTPOS_PROMOTION_SECTION_LABELS } from '@/lib/swiftpos-promotions'
import {
  loadVenuePromotionState,
  syncVenuePromotions,
  type SwiftPosPromotionSyncState,
} from '@/lib/swiftpos-promotions.server'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

// SwiftPOS promotion / discount / happy-hour definitions (#671).
//
// GET  /api/admin/swiftpos/promotions?venueId=
//      Local DB only: imported definitions (lifecycle computed from the
//      venue-local wall clock), per-section counts and the sync state. Guard
//      `ops.menus.view`; no SwiftDOSnet call. `connected` reflects the resolved
//      source locally (no vendor probe) so the panel can show NOT CONNECTED.
//
// POST /api/admin/swiftpos/promotions { venueId? }
//      Triggers one read-only sync from SwiftDOSnet `GET /api/promotions`
//      (contract §5.13). Guard `ops.menus.edit`; MANAGER is venue-locked to the
//      active venue via the strict `requireScopedVenueId` mutation gate.
//      Expected states are JSON envelopes (OK 200, NOT_AVAILABLE 200, BUSY 409,
//      AUTH_FAILED 502, FAILED 502). Nothing is written to SwiftPOS.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  let canEdit = false
  try {
    canEdit = await canAccessAtVenue(session, venueId, 'ops.menus.edit')
  } catch {
    canEdit = false
  }

  // Local source resolution only — never a vendor call on GET.
  let connected = false
  let sourceError: string | null = null
  try {
    const resolved = await resolveSwiftPosVenue(venueId, {
      venue: venue as unknown as SwiftPosConsumerVenueRow,
    })
    if (!resolved.ok) {
      sourceError = resolved.error
    } else if (!resolved.context.connection || !resolved.context.baseUrl) {
      sourceError = 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE'
    } else {
      connected = true
    }
  } catch {
    sourceError = 'COULD NOT RESOLVE THE SWIFTPOS CONNECTION'
  }

  try {
    const state = await loadVenuePromotionState({
      venueId,
      timezone: venue.timezone?.trim() || 'Pacific/Auckland',
    })
    return json({
      venueId,
      venueName: venue.name,
      canEdit,
      connected,
      sourceError,
      sections: SWIFTPOS_PROMOTION_SECTION_LABELS,
      generatedAt: new Date().toISOString(),
      ...state,
    })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD SWIFT POS PROMOTIONS' }, 500)
  }
}

function statusForState(state: SwiftPosPromotionSyncState): number {
  switch (state) {
    case 'OK':
    case 'NOT_AVAILABLE':
      return 200
    case 'BUSY':
      return 409
    case 'AUTH_FAILED':
    case 'FAILED':
      return 502
  }
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return json({ error: 'INVALID REQUEST BODY' }, 400)
  }
  const body = raw as Record<string, unknown>

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  try {
    const result = await syncVenuePromotions({
      venueId: scoped.venueId,
      trigger: 'MANUAL',
    })
    return json({ ok: result.state === 'OK', ...result }, statusForState(result.state))
  } catch {
    return json({ error: 'COULD NOT RUN SWIFT POS PROMOTIONS SYNC' }, 500)
  }
}
