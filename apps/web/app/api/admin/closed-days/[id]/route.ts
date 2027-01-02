import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { saveVenueClosure } from '@/lib/closed-days.server'
import { canWriteClosedDays } from '@/lib/closed-days-access.server'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

interface Params {
  params: { id: string }
}

/** DELETE /api/admin/closed-days/[id] — reopen a closure (soft delete + budget restore). */
export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const closure = await prisma.venueClosedDay.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, date: true },
  })
  if (!closure) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const scoped = requireScopedVenueId(session, req, closure.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await canWriteClosedDays(session.user.id, scoped.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await saveVenueClosure({
    venueId: closure.venueId,
    date: formatDateKey(closure.date),
    closed: false,
    actorId: session.user.id,
  })
  return NextResponse.json({ success: true })
}
