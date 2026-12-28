import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

function requestedVenue(body: Record<string, unknown> | null, req: NextRequest): string | null {
  if (body && typeof body.venueId === 'string' && body.venueId.trim()) return body.venueId
  const param = req.nextUrl.searchParams.get('venueId')
  return param && param.trim() ? param : null
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string; categoryId: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  const body =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null
  const scoped = requireScopedVenueId(session, req, requestedVenue(body, req))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const category = await prisma.swiftPosPrintGroupCategory.findUnique({
    where: { id: params.categoryId },
    select: { id: true, venueId: true, printGroupId: true },
  })
  if (
    !category ||
    category.venueId !== venueId ||
    category.printGroupId !== params.id
  ) {
    return NextResponse.json({ error: 'CATEGORY NOT FOUND' }, { status: 404 })
  }

  await prisma.swiftPosPrintGroupCategory.delete({ where: { id: category.id } })
  return NextResponse.json({ ok: true })
}
