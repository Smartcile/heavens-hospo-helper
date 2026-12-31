import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  COLLECTION_PARTNER_INCLUDE,
  parseCollectionPartnerInput,
  serializeCollectionPartner,
} from '@/lib/collection-pickups.server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

async function validatePartnerLinks(
  venueId: string,
  fields: { supplierId?: string | null; guideId?: string | null },
): Promise<{ error: string } | null> {
  if (fields.supplierId) {
    const supplier = await prisma.supplier.findFirst({
      where: { id: fields.supplierId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!supplier) {
      return { error: 'SUPPLIER MUST BE A LIVE SUPPLIER IN THIS VENUE' }
    }
  }
  if (fields.guideId) {
    const guide = await prisma.guide.findFirst({
      where: { id: fields.guideId, venueId, deletedAt: null, guideType: 'SUPPLIER_INFO' },
      select: { id: true },
    })
    if (!guide) {
      return { error: 'GUIDE MUST BE A LIVE SUPPLIER INFO GUIDE IN THIS VENUE' }
    }
  }
  return null
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const partners = await prisma.collectionPartner.findMany({
    where: { venueId: scoped.venueId, deletedAt: null },
    include: COLLECTION_PARTNER_INCLUDE,
    orderBy: { name: 'asc' },
  })
  return NextResponse.json(partners.map((partner) => serializeCollectionPartner(partner, req)))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as unknown
  if (!isRecord(body)) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const parsed = parseCollectionPartnerInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const fields = parsed.value

  const linkError = await validatePartnerLinks(venueId, fields)
  if (linkError) return NextResponse.json({ error: linkError.error }, { status: 400 })

  const partner = await prisma.collectionPartner.create({
    data: {
      venueId,
      name: fields.name as string,
      email: fields.email ?? null,
      phone: fields.phone ?? null,
      portalUrl: fields.portalUrl ?? null,
      instructions: fields.instructions ?? null,
      supplierId: fields.supplierId ?? null,
      guideId: fields.guideId ?? null,
      isActive: fields.isActive ?? true,
    },
    include: COLLECTION_PARTNER_INCLUDE,
  })
  return NextResponse.json(serializeCollectionPartner(partner, req), { status: 201 })
}
