import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardVenueSharingManage, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { normaliseSharingScopes, resolveSharingScopes, SHARE_SCOPES, type ShareScope } from '@/lib/venue-sharing'
import {
  applyVenueShareAction,
  buildVenueShareSummary,
  recordVenueShareEvent,
  type VenueShareAction,
} from '@/lib/venue-sharing.server'

const ACTIONS: VenueShareAction[] = ['REVOKE', 'MUTE', 'UNMUTE']

// GET /api/admin/venue-shares?venueId= — the Settings → SHARING page payload:
// master gate + per-scope switches, every outgoing/incoming share and the
// append-only audit (last 50 events).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardVenueSharingManage(session)
  if (denied) return denied

  const scoped = requireScopedVenueId(
    session,
    req,
    req.nextUrl.searchParams.get('venueId'),
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.sharing.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const summary = await buildVenueShareSummary(scoped.venueId).catch((error) => {
    console.error('Venue sharing summary failed:', error)
    return null
  })
  if (!summary) return NextResponse.json({ error: 'COULD NOT LOAD SHARING' }, { status: 500 })
  return NextResponse.json(summary)
}

// PUT /api/admin/venue-shares — save the master gate + per-scope switches.
export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardVenueSharingManage(session)
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    sharingEnabled?: unknown
    scopes?: unknown
  } | null
  const scoped = requireScopedVenueId(session, req, body?.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.sharing.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const current = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { sharingEnabled: true, sharingScopes: true },
  })
  if (!current) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  // Only write the per-scope switches when the client sent them. A master-only
  // save must leave a legacy `null` (all-on) untouched instead of freezing it
  // into an explicit object.
  const scopesProvided = body?.scopes !== undefined
  const scopes = scopesProvided
    ? normaliseSharingScopes(body?.scopes)
    : resolveSharingScopes(current.sharingScopes)
  const previousScopes = resolveSharingScopes(current.sharingScopes)
  // Mirror the presence gate for the master switch (#352): a scopes-only save
  // must not silently disable all sharing. `nextEnabled` then matches the
  // stored value, so the MASTER audit below cannot fire on a scopes-only save.
  const enabledProvided = body?.sharingEnabled !== undefined
  const nextEnabled = enabledProvided ? body?.sharingEnabled === true : current.sharingEnabled
  await prisma.venue.update({
    where: { id: scoped.venueId },
    data: {
      ...(enabledProvided ? { sharingEnabled: nextEnabled } : {}),
      ...(scopesProvided
        ? { sharingScopes: scopes as unknown as Prisma.InputJsonValue }
        : {}),
    },
  })

  // Append-only audit of every switch change. These are self-scoped events
  // (source = target) so the audit list shows who changed which gate.
  if (current.sharingEnabled !== nextEnabled) {
    await recordVenueShareEvent({
      sourceVenueId: scoped.venueId,
      targetVenueId: scoped.venueId,
      scope: 'MASTER',
      action: 'SCOPE',
      itemCount: 0,
      reason: nextEnabled ? 'MASTER SHARING ON' : 'MASTER SHARING OFF',
      session,
    })
  }
  for (const [key, enabled] of Object.entries(scopes) as Array<[keyof typeof scopes, boolean]>) {
    if (previousScopes[key] === enabled) continue
    await recordVenueShareEvent({
      sourceVenueId: scoped.venueId,
      targetVenueId: scoped.venueId,
      scope: key.toUpperCase() as ShareScope,
      action: 'SCOPE',
      itemCount: 0,
      reason: `${key.toUpperCase()} ${enabled ? 'ON' : 'OFF'}`,
      session,
    })
  }

  const summary = await buildVenueShareSummary(scoped.venueId)
  return NextResponse.json(summary)
}

// POST /api/admin/venue-shares — revoke an outgoing share or mute/unmute an
// incoming one. Soft only: rows are revived by a later re-share.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardVenueSharingManage(session)
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    direction?: string
    scope?: string
    otherVenueId?: string
    action?: string
    reason?: string | null
  } | null
  const payload = body ?? {}

  const scoped = requireScopedVenueId(session, req, payload.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.sharing.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const direction = payload.direction === 'INCOMING' || payload.direction === 'OUTGOING'
    ? payload.direction
    : null
  const scope = SHARE_SCOPES.includes(payload.scope as ShareScope) ? (payload.scope as ShareScope) : null
  const action = ACTIONS.includes(payload.action as VenueShareAction)
    ? (payload.action as VenueShareAction)
    : null
  const otherVenueId = payload.otherVenueId ?? ''
  if (!direction || !scope || !action || !otherVenueId) {
    return NextResponse.json({ error: 'INVALID SHARE ACTION' }, { status: 422 })
  }

  const result = await applyVenueShareAction({
    session,
    venueId: scoped.venueId,
    direction,
    scope,
    otherVenueId,
    action,
    reason: payload.reason ?? null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  const summary = await buildVenueShareSummary(scoped.venueId)
  return NextResponse.json({ ...result, summary })
}
