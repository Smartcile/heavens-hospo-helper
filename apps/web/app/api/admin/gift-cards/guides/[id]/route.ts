import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { GUIDE_AREA_GIFT_CARDS } from '@/lib/gift-card-guides'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

/**
 * DELETE /api/admin/gift-cards/guides/[id] — detach a guide from the Gift
 * Cards area (#568 Phase 1). `[id]` is the `GuideAreaLink` id; venue-scoped so
 * a manager can only remove links for their effective venue. Guard
 * `training.playbook.edit`. The guide itself is never touched.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'training.playbook.edit')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    req.nextUrl.searchParams.get('venueId'),
  )
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'training.playbook.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const deleted = await prisma.guideAreaLink.deleteMany({
      where: { id: params.id, venueId: scoped.venueId, area: GUIDE_AREA_GIFT_CARDS },
    })
    if (deleted.count === 0) return json({ error: 'GUIDE LINK NOT FOUND' }, 404)
    return json({ success: true })
  } catch {
    return json({ error: 'COULD NOT DETACH GUIDE' }, 500)
  }
}
