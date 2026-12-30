import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { generateGuideShareToken, guideShareLink } from '@/lib/guide-share.server'

interface Params {
  params: { id: string }
}

async function loadShareableGuide(req: NextRequest, params: Params['params']) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return { ok: false as const, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const denied = await guardAccess(session, req, 'training.playbook.edit')
  if (denied) return { ok: false as const, response: denied }

  const guide = await prisma.guide.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, deletedAt: true, status: true, guideType: true },
  })
  if (!guide || guide.deletedAt) {
    return { ok: false as const, response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  }
  if (!sessionCanAccessVenue(session, guide.venueId)) {
    return { ok: false as const, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  if (!(await staffHasPermission(session.user.id, guide.venueId, 'training.playbook.edit'))) {
    return { ok: false as const, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true as const, guide }
}

/**
 * POST /api/admin/guides/[id]/share — mint the supplier link, or rotate it when
 * one already exists. Only a live, PUBLISHED SUPPLIER_INFO guide can be shared.
 * Returns the URL and enabled state only — never the raw token in its own field.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const resolved = await loadShareableGuide(req, params)
  if (!resolved.ok) return resolved.response
  const { guide } = resolved

  if (guide.guideType !== 'SUPPLIER_INFO') {
    return NextResponse.json(
      { error: 'ONLY SUPPLIER INFO GUIDES CAN BE SHARED' },
      { status: 409 },
    )
  }
  if (guide.status !== 'PUBLISHED') {
    return NextResponse.json({ error: 'PUBLISH THE GUIDE BEFORE SHARING' }, { status: 409 })
  }

  // Rotating replaces the token, invalidating every previously shared link/QR.
  const token = generateGuideShareToken()
  await prisma.guide.update({
    where: { id: params.id },
    data: { shareToken: token, shareEnabled: true },
  })

  return NextResponse.json({
    shareUrl: guideShareLink(token, req),
    shareEnabled: true,
  })
}

/** DELETE /api/admin/guides/[id]/share — revoke the supplier link. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const resolved = await loadShareableGuide(req, params)
  if (!resolved.ok) return resolved.response

  await prisma.guide.update({
    where: { id: params.id },
    data: { shareEnabled: false, shareToken: null },
  })

  return NextResponse.json({ shareUrl: null, shareEnabled: false })
}
