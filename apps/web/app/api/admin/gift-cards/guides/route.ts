import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  GUIDE_AREA_GIFT_CARDS,
  normaliseGuideTimestamp,
  type GiftCardGuideLinkRow,
  type GiftCardGuideOption,
  type GiftCardGuidesPayload,
} from '@/lib/gift-card-guides'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

/**
 * GET /api/admin/gift-cards/guides — venue playbook guides attached to the
 * Gift Cards area plus the live venue guides still available to attach (#568
 * Phase 1). Venue-scoped; guard `training.playbook.view` so a manager without
 * training access never sees guides. `canEdit` reports `training.playbook.edit`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  try {
    const [links, canEdit] = await Promise.all([
      prisma.guideAreaLink.findMany({
        where: { venueId, area: GUIDE_AREA_GIFT_CARDS },
        include: {
          guide: {
            select: {
              id: true,
              title: true,
              status: true,
              guideType: true,
              description: true,
              updatedAt: true,
              deletedAt: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
      canAccess(session, req, 'training.playbook.edit'),
    ])

    const guides: GiftCardGuideLinkRow[] = []
    for (const link of links) {
      const guide = link.guide
      if (!guide || guide.deletedAt) continue
      guides.push({
        linkId: link.id,
        guideId: guide.id,
        title: guide.title,
        status: guide.status,
        guideType: guide.guideType ?? null,
        description: guide.description ?? null,
        createdAt: normaliseGuideTimestamp(link.createdAt) ?? '',
        updatedAt: normaliseGuideTimestamp(guide.updatedAt),
      })
    }

    const linkedGuideIds = new Set(guides.map((guide) => guide.guideId))
    const liveGuides = await prisma.guide.findMany({
      where: {
        venueId,
        deletedAt: null,
        ...(linkedGuideIds.size > 0 ? { id: { notIn: [...linkedGuideIds] } } : {}),
      },
      select: { id: true, title: true, status: true, guideType: true },
      orderBy: [{ title: 'asc' }],
    })
    const availableGuides: GiftCardGuideOption[] = liveGuides.map((guide) => ({
      id: guide.id,
      title: guide.title,
      status: guide.status,
      guideType: guide.guideType ?? null,
    }))

    const payload: GiftCardGuidesPayload = {
      venueId,
      canEdit,
      guides,
      availableGuides,
    }
    return json(payload)
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return json({ error: 'COULD NOT LOAD GIFT CARD GUIDES' }, 500)
  }
}

/**
 * POST /api/admin/gift-cards/guides — attach a live venue guide to the Gift
 * Cards area (#568 Phase 1). Body `{ guideId }`. Guard
 * `training.playbook.edit`; a guide from another venue is never linked. The
 * link is idempotent (unique `venueId + guideId + area`).
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'training.playbook.edit')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const body = (await req.json().catch(() => null)) as
    | { guideId?: unknown; venueId?: unknown }
    | null
  const requestedVenue =
    typeof body?.venueId === 'string' && body.venueId.trim()
      ? body.venueId.trim()
      : req.nextUrl.searchParams.get('venueId')
  const scoped = requireScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'training.playbook.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const guideId = typeof body?.guideId === 'string' ? body.guideId.trim() : ''
  if (!guideId) return json({ error: 'GUIDE ID IS REQUIRED' }, 400)

  try {
    const guide = await prisma.guide.findFirst({
      where: { id: guideId, venueId: scoped.venueId, deletedAt: null },
      select: { id: true, title: true, status: true, guideType: true, description: true },
    })
    if (!guide) return json({ error: 'GUIDE NOT FOUND' }, 404)

    const link = await prisma.guideAreaLink.upsert({
      where: {
        venueId_guideId_area: {
          venueId: scoped.venueId,
          guideId: guide.id,
          area: GUIDE_AREA_GIFT_CARDS,
        },
      },
      create: {
        venueId: scoped.venueId,
        guideId: guide.id,
        area: GUIDE_AREA_GIFT_CARDS,
      },
      update: {},
      select: { id: true, createdAt: true },
    })

    return json(
      {
        success: true,
        link: {
          linkId: link.id,
          guideId: guide.id,
          title: guide.title,
          status: guide.status,
          guideType: guide.guideType ?? null,
          description: guide.description ?? null,
          createdAt: normaliseGuideTimestamp(link.createdAt) ?? '',
        },
      },
      201,
    )
  } catch {
    return json({ error: 'COULD NOT ATTACH GUIDE' }, 500)
  }
}
