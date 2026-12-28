import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, resolveScopedVenueId } from '@/lib/venue-scope'

interface IncomingItem {
  title: string
  description?: string | null
  completionType?: string
  scheduleType?: string
  scheduleDays?: number[]
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.view')
  if (denied) return denied

  // Built-in templates (venueId null) are visible to everyone. Custom templates
  // are visible to admins (all) or to the manager's own venue.
  const accessibleVenueIds = getAccessibleVenueIds(session)
  const permittedVenueIds: string[] = []
  for (const venueId of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, venueId, 'execution.tasks.view')) {
      permittedVenueIds.push(venueId)
    }
  }
  if (permittedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const where = {
    deletedAt: null,
    OR: [
      { isBuiltIn: true },
      { venueId: { in: permittedVenueIds } },
    ],
  }

  const templates = await prisma.taskTemplate.findMany({
    where,
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      venue: { select: { id: true, name: true } },
    },
    orderBy: [{ isBuiltIn: 'desc' }, { category: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json(templates)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.create')
  if (denied) return denied

  const body = await req.json()
  const { name, description, category, items, venueId } = body as {
    name: string
    description?: string
    category?: string
    items: IncomingItem[]
    venueId?: string | null
  }

  if (!name?.trim()) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  }
  if (!Array.isArray(items) || items.length === 0) {
    return NextResponse.json({ error: 'At least one task item is required' }, { status: 400 })
  }

  // Managers can only create templates scoped to their own venue.
  let scopedVenueId: string | null = null
  if (venueId != null) {
    const scopedVenue = resolveScopedVenueId(session, req, typeof venueId === 'string' ? venueId : null)
    if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'execution.tasks.create'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    scopedVenueId = scopedVenue.venueId
  }

  const template = await prisma.taskTemplate.create({
    data: {
      name: String(name).toUpperCase().trim(),
      description: description?.trim() ?? null,
      category: category ? String(category).toUpperCase().trim() : null,
      isBuiltIn: false,
      venueId: scopedVenueId,
      items: {
        create: items.map((item, i) => ({
          title: String(item.title).toUpperCase().trim(),
          description: item.description?.trim() ?? null,
          completionType: (item.completionType as never) ?? 'TICK',
          scheduleType: (item.scheduleType as never) ?? 'DAILY',
          scheduleDays: item.scheduleType === 'WEEKLY' ? item.scheduleDays ?? [] : [],
          sortOrder: i,
        })),
      },
    },
    include: { items: { orderBy: { sortOrder: 'asc' } } },
  })

  return NextResponse.json(template, { status: 201 })
}
