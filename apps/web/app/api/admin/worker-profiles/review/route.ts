import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  computeWorkerPermissionReview,
  currentWorkerPermissionKeySet,
} from '@/lib/worker-permission-review'

// Per-venue new-worker-permission review marker (#450). Same CRUD guard +
// venue lock as the worker-profiles routes: `team.staff.access`.

async function loadVenue(venueId: string) {
  return prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, deletedAt: true, workerPermissionsReviewedKeys: true },
  })
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, new URL(req.url).searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venue = await loadVenue(scoped.venueId)
  if (!venue || venue.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json(
    computeWorkerPermissionReview(venue.workerPermissionsReviewedKeys ?? []),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const requested =
    (typeof body.venueId === 'string' && body.venueId.trim()) ||
    new URL(req.url).searchParams.get('venueId') ||
    null

  const scoped = requireScopedVenueId(session, req, requested)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { venueId } = scoped

  const venue = await loadVenue(venueId)
  if (!venue || venue.deletedAt) return NextResponse.json({ error: 'UNKNOWN VENUE' }, { status: 400 })

  const currentKeys = currentWorkerPermissionKeySet()
  await prisma.venue.update({
    where: { id: venueId },
    data: { workerPermissionsReviewedKeys: currentKeys },
  })
  return NextResponse.json(computeWorkerPermissionReview(currentKeys))
}
