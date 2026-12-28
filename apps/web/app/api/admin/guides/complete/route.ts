import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { reconcileSectionWork } from '@/lib/section-work.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.signoff')
  if (denied) return denied

  const body = await req.json()
  const { guideId, staffId } = body as { guideId: string; staffId: string }
  if (!guideId || !staffId) {
    return NextResponse.json({ error: 'guideId and staffId required' }, { status: 400 })
  }

  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: { venueId: true },
  })
  if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, staff.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, staff.venueId, 'training.playbook.signoff'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const completion = await prisma.guideCompletion.upsert({
    where: { guideId_staffId: { guideId, staffId } },
    update: { selfCompleted: false, signedOffById: session.user.id, completedAt: new Date() },
    create: {
      guideId,
      staffId,
      selfCompleted: false,
      signedOffById: session.user.id,
    },
  })

  // Sign-off can complete the last section guide; raise the manager review.
  try {
    await reconcileSectionWork(staffId)
  } catch { /* ignore */ }

  return NextResponse.json(completion, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.signoff')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const guideId = searchParams.get('guideId')
  const staffId = searchParams.get('staffId')
  if (!guideId || !staffId) {
    return NextResponse.json({ error: 'guideId and staffId required' }, { status: 400 })
  }

  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: { venueId: true },
  })
  if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, staff.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, staff.venueId, 'training.playbook.signoff'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.guideCompletion.deleteMany({
    where: { guideId, staffId },
  })

  // Evidence removed → a still-PENDING review is auto-dismissed. A confirmed
  // section grant is never revoked automatically.
  try {
    await reconcileSectionWork(staffId)
  } catch { /* ignore */ }

  return NextResponse.json({ success: true })
}
