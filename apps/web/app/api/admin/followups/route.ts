import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { generateVenueFollowUps } from '@/lib/followups'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

// GET /api/admin/followups?generate=1
// Lists OPEN follow-ups. When generate=1, first runs the MISSED-task scan for
// the in-scope venue(s) so the list is fresh.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.followups.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const generate = searchParams.get('generate') === '1'

  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'execution.followups.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const venueFilter = venueIdFilter(scope.venueIds)

  if (generate) {
    // A scan writes follow-ups: it needs a concrete venue. ALL VENUES is a
    // read-only aggregate, and scanning every venue on page open was a silent
    // cross-venue write (#324).
    const scoped = requireScopedVenueId(session, req, searchParams.get('venueId'))
    if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'execution.followups.view'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    try { await generateVenueFollowUps(scoped.venueId) } catch { /* best-effort */ }
  }

  const followUps = await prisma.followUp.findMany({
    where: { status: 'OPEN', venueId: venueFilter },
    include: {
      staff: { select: { firstName: true, lastName: true } },
      task: { select: { title: true } },
      guide: { select: { title: true } },
      module: { select: { title: true } }, // legacy rows raised before the guide rewire
      venue: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })

  return NextResponse.json(
    followUps.map((f) => ({
      id: f.id,
      kind: f.kind,
      detail: f.detail,
      dueDate: f.dueDate,
      staffName: `${f.staff.firstName} ${f.staff.lastName}`,
      staffId: f.staffId,
      taskTitle: f.task?.title ?? null,
      guideId: f.guideId ?? f.moduleId,
      guideTitle: f.guide?.title ?? f.module?.title ?? null,
      venueName: f.venue.name,
      createdAt: f.createdAt,
    }))
  )
}
