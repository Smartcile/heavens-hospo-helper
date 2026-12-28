import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId, requireScopedVenueId, isVenueLocked } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  shapeWorkerProfile,
  validateWorkerProfileInput,
  type WorkerProfileRow,
} from '@/lib/worker-profiles'
import {
  replaceWorkerProfilePermissions,
  WORKER_PROFILE_SELECT,
} from '@/lib/worker-profiles.server'

// Worker-app access profiles (#450). CRUD guard `team.staff.access` with a
// venue lock: ADMIN and unrestricted managers pass; a restricted manager needs
// the grant and is locked to their effective venue. Profiles are venue-owned and
// only narrow the existing worker baseline.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const requested = new URL(req.url).searchParams.get('venueId')?.trim() || null
  const accessible = getAccessibleVenueIds(session)
  let venueIds: string[] = []
  if (isVenueLocked(session)) {
    const venueId = getManagerVenueId(session, req)
    if (!venueId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    if (requested && requested !== venueId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    venueIds = [venueId]
  } else if (requested) {
    if (!accessible.includes(requested)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    venueIds = [requested]
  } else {
    venueIds = accessible
  }

  const profiles = await prisma.workerProfile.findMany({
    where: { venueId: { in: venueIds }, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: WORKER_PROFILE_SELECT,
  })
  return NextResponse.json(profiles.map((profile) => shapeWorkerProfile(profile as WorkerProfileRow)))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object') {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const body = raw as Record<string, unknown>
  const requestedVenueId = typeof body.venueId === 'string' ? body.venueId.trim() : ''
  if (!requestedVenueId) {
    return NextResponse.json({ error: 'VENUE IS REQUIRED' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(session, req, requestedVenueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId

  const { error, value } = validateWorkerProfileInput(body)
  if (error) return NextResponse.json({ error }, { status: 422 })

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, deletedAt: true },
  })
  if (!venue || venue.deletedAt) {
    return NextResponse.json({ error: 'UNKNOWN VENUE' }, { status: 400 })
  }

  const existing = await prisma.workerProfile.findUnique({
    where: { venueId_name: { venueId, name: value.name } },
    select: { id: true, deletedAt: true },
  })
  if (existing && existing.deletedAt === null) {
    return NextResponse.json({ error: 'PROFILE NAME ALREADY EXISTS' }, { status: 409 })
  }

  const sortOrder =
    typeof body.sortOrder === 'number' && Number.isInteger(body.sortOrder) ? body.sortOrder : 0

  try {
    const saved = await prisma.$transaction(async (tx) => {
      let profileId: string
      if (existing) {
        // Recreating a deleted name revives the existing row in place.
        await tx.workerProfile.update({
          where: { id: existing.id },
          data: {
            name: value.name,
            description: value.description,
            isActive: true,
            sortOrder,
            deletedAt: null,
          },
        })
        profileId = existing.id
      } else {
        const created = await tx.workerProfile.create({
          data: {
            venueId,
            name: value.name,
            description: value.description,
            isActive: true,
            sortOrder,
          },
          select: { id: true },
        })
        profileId = created.id
      }
      await replaceWorkerProfilePermissions(tx, profileId, value.permissionKeys)
      return tx.workerProfile.findUnique({ where: { id: profileId }, select: WORKER_PROFILE_SELECT })
    })
    return NextResponse.json(shapeWorkerProfile(saved as WorkerProfileRow), { status: 201 })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'PROFILE NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}
