import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import QRCode from 'qrcode'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'team.staff.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const where = {
    deletedAt: null,
    venueId: venueIdFilter(scope.venueIds),
  }

  const codes = await prisma.qRCode.findMany({
    where,
    include: {
      venue: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
  })

  const appUrl = process.env.APP_URL ?? 'http://localhost:3000'

  const codesWithUrls = await Promise.all(
    codes.map(async (code) => {
      const url = `${appUrl}/w/login?venue=${code.venueId}`
      const qrDataUrl = await QRCode.toDataURL(url, {
        width: 300,
        margin: 2,
        color: { dark: '#0A0A0A', light: '#F5F5F5' },
      })
      return { ...code, url, qrDataUrl }
    })
  )

  return NextResponse.json(codesWithUrls)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const body = await req.json()
  const { venueId, label } = body

  if (!venueId || !label?.trim()) {
    return NextResponse.json({ error: 'venueId and label are required' }, { status: 400 })
  }
  const scopedVenue = resolveScopedVenueId(session, req, typeof venueId === 'string' ? venueId : null)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'team.staff.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const code = await prisma.qRCode.create({
    data: {
      venueId: scopedVenue.venueId,
      label: String(label).toUpperCase().trim(),
    },
  })

  const appUrl = process.env.APP_URL ?? 'http://localhost:3000'
  const url = `${appUrl}/w/login?venue=${code.venueId}`
  const qrDataUrl = await QRCode.toDataURL(url, {
    width: 300,
    margin: 2,
    color: { dark: '#0A0A0A', light: '#F5F5F5' },
  })

  return NextResponse.json({ ...code, url, qrDataUrl }, { status: 201 })
}
