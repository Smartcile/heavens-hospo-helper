import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { validateBlockPayload, type EventBlockInput } from '@/lib/events.server'
import { loadBlockLibrary } from '@/lib/beo-block-defs.server'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

/** GET /api/admin/event-templates — venue templates plus built-ins (venueId null). */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.templates.view')
  if (denied) return denied

  const scope = resolveVenueScopeIds(session, new URL(req.url).searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'events.templates.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const templates = await prisma.beoTemplate.findMany({
    where: {
      deletedAt: null,
      OR: [{ venueId: venueIdFilter(scope.venueIds) }, { venueId: null }],
    },
    orderBy: [{ isBuiltIn: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json(templates)
}

/** POST /api/admin/event-templates — create a template. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.templates.create')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.templates.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scoped.venueId

  const name = String(body.name ?? '').trim()
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

  const blocks = Array.isArray(body.blocks) ? (body.blocks as EventBlockInput[]) : []
  const library = await loadBlockLibrary(scopedVenueId)
  const invalid = validateBlockPayload(blocks, library)
  if (invalid.length > 0) {
    return NextResponse.json({ error: `Unknown block type: ${invalid.join(', ')}` }, { status: 400 })
  }

  const template = await prisma.beoTemplate.create({
    data: {
      venueId: scopedVenueId,
      name: name.toUpperCase(),
      description: (body.description as string | undefined) ?? null,
      category: (body.category as string | undefined) ?? null,
      defaultPax: body.defaultPax == null ? null : Number(body.defaultPax),
      defaultStyle: (body.defaultStyle as string | undefined) ?? null,
      defaultMenuId: (body.defaultMenuId as string | undefined) || null,
      defaultServiceId: (body.defaultServiceId as string | undefined) || null,
      defaultSetupId: (body.defaultSetupId as string | undefined) || null,
      blocks: blocks as unknown as Prisma.InputJsonValue,
    },
  })

  return NextResponse.json(template, { status: 201 })
}
