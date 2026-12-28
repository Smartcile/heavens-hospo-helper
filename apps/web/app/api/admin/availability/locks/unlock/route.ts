import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { unlockAvailabilityDays } from '@/lib/availability.server'
import { UNLOCK_IDS_CAP } from '@/lib/availability-locks'

/**
 * POST /api/admin/availability/locks/unlock — multi-select unlock (#264 PR 2).
 *
 * Body `{ ids: string[], reason?: string }` (cap 200). Only rows that are still
 * locked, live and in the effective venue are touched; each one writes an
 * UNLOCK event. This is the one bulk path used by the locked-days pop-up, the
 * grid's UNLOCK SELECTED loop and UNLOCK & APPLY — never a series-wide unlock.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    ids?: unknown
    venueId?: string
    reason?: unknown
  } | null

  const scoped = requireScopedVenueId(session, req, typeof body?.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.availability.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!Array.isArray(body?.ids) || body.ids.length === 0) {
    return NextResponse.json({ error: 'PICK AT LEAST ONE LOCKED DAY' }, { status: 400 })
  }
  const ids = [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && !!id))]
  if (ids.length === 0) {
    return NextResponse.json({ error: 'PICK AT LEAST ONE LOCKED DAY' }, { status: 400 })
  }
  if (ids.length > UNLOCK_IDS_CAP) {
    return NextResponse.json(
      { error: `UNLOCK ${UNLOCK_IDS_CAP} DAYS AT A TIME — NARROW THE SELECTION` },
      { status: 400 },
    )
  }

  const reason = typeof body?.reason === 'string' ? body.reason.trim() || null : null

  // Group by staff so the helper keeps its one-person + one-venue contract; a
  // selection spanning people still succeeds, and each group is one transaction.
  const rows = await prisma.staffAvailability.findMany({
    where: { id: { in: ids }, venueId, deletedAt: null, lockedAt: { not: null } },
    select: { id: true, staffId: true },
  })
  const byStaff = new Map<string, string[]>()
  for (const row of rows) {
    byStaff.set(row.staffId, [...(byStaff.get(row.staffId) ?? []), row.id])
  }

  const unlocked: string[] = []
  for (const [staffId, rowIds] of byStaff) {
    const result = await unlockAvailabilityDays({
      staffId,
      venueId,
      ids: rowIds,
      actorId: session.user.id,
      reason,
    })
    unlocked.push(...result.unlocked)
  }

  return NextResponse.json({
    success: true,
    unlocked: unlocked.sort(),
    count: unlocked.length,
  })
}
