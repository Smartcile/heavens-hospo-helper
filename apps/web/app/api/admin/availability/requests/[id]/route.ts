import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { applyEditRequest, discardEditRequest, markEditRequestApplied } from '@/lib/availability.server'
import { isOperationalWorkProfile } from '@/lib/staff-profile'

// Apply, discard or mark applied a worker's edit request to an approved
// availability day or series. APPLY executes the stored plan with manager
// authority; DISCARD leaves the approved rows as they are; MARK_APPLIED only
// retires a request the manager already superseded with their own override.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.approve')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    action?: 'APPLY' | 'DISCARD' | 'MARK_APPLIED'
    reviewNote?: string | null
  } | null
  const action = body?.action
  if (action !== 'APPLY' && action !== 'DISCARD' && action !== 'MARK_APPLIED') {
    return NextResponse.json({ error: 'action must be APPLY, DISCARD or MARK_APPLIED' }, { status: 400 })
  }

  const request = await prisma.availabilityEditRequest.findUnique({ where: { id: params.id } })
  if (!request || request.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (!sessionCanAccessVenue(session, request.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, request.venueId, 'team.availability.approve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // #421: an ADMIN_ONLY profile is not rostered — its availability requests
  // cannot be applied or resolved.
  if (request.staffId) {
    const staff = await prisma.staff.findFirst({
      where: { id: request.staffId, deletedAt: null },
      select: { workProfile: true },
    })
    if (staff && !isOperationalWorkProfile(staff.workProfile)) {
      return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' }, { status: 400 })
    }
  }

  if (action === 'APPLY') {
    const result = await applyEditRequest(params.id, session.user.id, body?.reviewNote)
    if (!result.applied) {
      if (result.reason === 'LOCKED') {
        return NextResponse.json(
          { error: 'LOCKED — UNLOCK FIRST', locked: result.skipped, skipped: result.skipped },
          { status: 409 },
        )
      }
      if (result.reason === 'PAST') {
        return NextResponse.json(
          { error: 'ALL DAYS ARE IN THE PAST — DISCARD THIS REQUEST', skipped: result.skipped },
          { status: 409 },
        )
      }
      return NextResponse.json({ error: 'REQUEST ALREADY RESOLVED' }, { status: 409 })
    }
    return NextResponse.json({ success: true, skipped: result.skipped, wrote: result.wrote })
  }

  let ok = false
  if (action === 'MARK_APPLIED') {
    ok = await markEditRequestApplied(params.id, session.user.id, body?.reviewNote)
  } else {
    ok = await discardEditRequest(params.id, session.user.id, body?.reviewNote)
  }

  if (!ok) return NextResponse.json({ error: 'REQUEST ALREADY RESOLVED' }, { status: 409 })
  return NextResponse.json({ success: true, skipped: [] })
}
