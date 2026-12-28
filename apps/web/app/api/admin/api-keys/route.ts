import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { generateApiKey, hashApiKey } from '@/lib/public-api'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const venueId = new URL(req.url).searchParams.get('venueId')
  const scopedVenue = resolveScopedVenueId(session, req, venueId)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scopedVenue.venueId

  const keys = await prisma.apiKey.findMany({
    where: { deletedAt: null, venueId: scopedVenueId },
    select: {
      id: true,
      name: true,
      isActive: true,
      lastUsedAt: true,
      createdAt: true,
      keyHash: true,
    },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json(
    keys.map((k) => ({ ...k, masked: `${k.keyHash.slice(0, 8)}…` })),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const body = await req.json()
  const { name, venueId } = body as { name?: string; venueId?: string }

  const scoped = requireScopedVenueId(session, req, venueId ?? null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scoped.venueId

  const key = generateApiKey()
  const apiKey = await prisma.apiKey.create({
    data: {
      venueId: scopedVenueId,
      name: (name || 'API KEY').toUpperCase().trim(),
      keyHash: hashApiKey(key),
    },
  })

  // The raw key is shown exactly once — only the hash is stored.
  return NextResponse.json({ id: apiKey.id, name: apiKey.name, key }, { status: 201 })
}
