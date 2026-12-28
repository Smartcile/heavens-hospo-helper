import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseIncludeStatuses, normaliseIvvyHost } from '@/lib/ivvy'
import { ivvyConfigView, ivvyVenueContext } from '@/lib/ivvy.server'

// Per-venue read-only iVvy connection (#233).
//   GET  — manager: own venue; admin: any accessible venue. The secret is never
//          returned; a consumer venue reads the source venue's config read-only.
//   PUT  — ADMIN only, source venue only.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await ivvyVenueContext(scoped.venueId)
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  const { context } = resolved

  return NextResponse.json({
    venue: { id: context.venueId, name: context.venueName },
    sourceVenue: context.shared
      ? { id: context.sourceVenueId, name: context.sourceVenueName }
      : null,
    shared: context.shared,
    canEdit: !context.shared && (await staffHasPermission(session.user.id, context.venueId, 'settings.integrations.manage')),
    config: ivvyConfigView(context.integration),
  })
}

function clampDays(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(3650, Math.round(n)))
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'ONLY A SETTINGS MANAGER CAN CHANGE THE IVVY CONNECTION' }, { status: 403 })
  }

  const resolved = await ivvyVenueContext(scoped.venueId)
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (resolved.context.shared) {
    return NextResponse.json(
      { error: 'THIS VENUE SHARES ITS IVVY CONNECTION — EDIT IT AT THE SOURCE VENUE' },
      { status: 409 },
    )
  }

  const host = normaliseIvvyHost(body.host)
  if (!host) {
    return NextResponse.json(
      { error: 'HOST MUST BE AN IVVY API HOST (e.g. api.ap-southeast-2.ivvy.com)' },
      { status: 422 },
    )
  }

  const ivvyVenueIdRaw = body.ivvyVenueId
  const ivvyVenueId =
    ivvyVenueIdRaw === null || ivvyVenueIdRaw === '' || ivvyVenueIdRaw === undefined
      ? null
      : Number(ivvyVenueIdRaw)
  if (ivvyVenueId !== null && (!Number.isInteger(ivvyVenueId) || ivvyVenueId <= 0)) {
    return NextResponse.json({ error: 'IVVY VENUE ID MUST BE A WHOLE NUMBER' }, { status: 422 })
  }

  const apiKeyInput = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const apiSecretInput = typeof body.apiSecret === 'string' ? body.apiSecret.trim() : ''
  const existing = resolved.context.integration
  const apiKey = apiKeyInput || existing?.apiKey || null
  const apiSecret = apiSecretInput || existing?.apiSecret || null
  const isActive = body.isActive === true

  if (isActive && (!apiKey || !apiSecret || ivvyVenueId == null)) {
    return NextResponse.json(
      { error: 'SET THE IVVY VENUE ID, API KEY AND API SECRET BEFORE ENABLING' },
      { status: 422 },
    )
  }

  const data = {
    host,
    ivvyVenueId,
    apiKey,
    apiSecret,
    isActive,
    syncPastDays: clampDays(body.syncPastDays, 30),
    syncFutureDays: clampDays(body.syncFutureDays, 365),
    includeStatuses: normaliseIncludeStatuses(body.includeStatuses),
    deletedAt: null,
  }

  const integration = await prisma.ivvyIntegration.upsert({
    where: { venueId: scoped.venueId },
    create: { venueId: scoped.venueId, ...data },
    update: data,
  })

  return NextResponse.json({
    config: ivvyConfigView(integration),
    venue: { id: resolved.context.venueId, name: resolved.context.venueName },
  })
}
