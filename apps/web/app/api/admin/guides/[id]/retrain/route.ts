import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { previewGuideRetrain, scheduleGuideRetrain } from '@/lib/guide-retrain.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

/** `{ id }` from the route params — see the `{ params }` destructure at each handler. */
type GuideRef = { id: string }

/**
 * The guide a retrain action targets, or a response explaining why not. MANAGER
 * is locked to their own venue; ADMIN may act on any venue they can reach.
 */
async function resolveGuide(req: NextRequest, params: GuideRef) {
  const session = await getServerSession(authOptions)
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }

  const guide = await prisma.guide.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, deletedAt: true },
  })
  if (!guide || guide.deletedAt) {
    return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  }
  if (!sessionCanAccessVenue(session, guide.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { session, venueId: guide.venueId }
}

// Preview: who scheduling would ask, who is already current, who is already asked.
export async function GET(req: NextRequest, { params }: Params) {
  const resolved = await resolveGuide(req, params)
  if (resolved.error) return resolved.error
  const { session, venueId } = resolved
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied
  if (!(await staffHasPermission(session.user.id, venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [preview, canAssignAny] = await Promise.all([
    previewGuideRetrain({ venueId, guideId: params.id }),
    canAccess(session, req, 'training.playbook.assign'),
  ])
  const canAssign =
    canAssignAny &&
    (await staffHasPermission(session.user.id, venueId, 'training.playbook.assign'))
  if (!preview) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ...preview, canAssign })
}

// Schedule: bump the version, raise a request per applicable person and post the
// per-person must-ack notice — or write nothing and say why.
export async function POST(req: NextRequest, { params }: Params) {
  const resolved = await resolveGuide(req, params)
  if (resolved.error) return resolved.error
  const { session, venueId } = resolved
  const denied = await guardAccess(session, req, 'training.playbook.assign')
  if (denied) return denied
  if (!(await staffHasPermission(session.user.id, venueId, 'training.playbook.assign'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({}))
  const result = await scheduleGuideRetrain({
    venueId,
    guideId: params.id,
    requestedById: session.user.id,
    summary: typeof body?.summary === 'string' ? body.summary : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}
