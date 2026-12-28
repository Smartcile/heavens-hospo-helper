import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { menuInclude, shapeMenuLine, filterVisibleMenuItems } from '@/lib/menu-lines.server'
import { validateServingWindows } from '@/lib/menu-availability'
import { menuServiceRefs } from '@/lib/service-menus'
import { menuServicesAdminInclude } from '@/lib/service-menus.server'
import { liveProductSharesForVenue } from '@/lib/venue-sharing.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const venueParam = req.nextUrl.searchParams.get('venueId')
  const venueId =
    isVenueLocked(session) ? session.user.venueId : venueParam || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const menus = await prisma.menu.findMany({
    where: { venueId, deletedAt: null },
    include: { ...menuInclude, services: menuServicesAdminInclude },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  })

  // #320: apply the receiving venue's product price overrides to menu lines.
  // Revoked/disabled shared products are removed entirely (fail closed).
  const productIds = menus.flatMap((m) =>
    m.items.map((i) => i.menuItemId).filter((id): id is string => !!id),
  )
  const { live, overrides } = await liveProductSharesForVenue(venueId, productIds)

  return NextResponse.json(
    menus.map((m) => ({
      ...m,
      services: menuServiceRefs(m.services ?? []),
      items: filterVisibleMenuItems(m.items, venueId, live).map((i) =>
        shapeMenuLine(i, i.menuItemId ? overrides.get(i.menuItemId) ?? null : null),
      ),
    })),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.create')
  if (denied) return denied

  const body = await req.json()
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const name = String(body.name ?? '').toUpperCase().trim()
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const serving = validateServingWindows(body.servingWindows)
  if (!serving.ok) return NextResponse.json({ error: serving.error }, { status: 400 })

  const minPax = toIntOrNull(body.minPax)
  const maxPax = toIntOrNull(body.maxPax)
  if (minPax != null && maxPax != null && minPax > maxPax) {
    return NextResponse.json({ error: 'minPax cannot exceed maxPax' }, { status: 400 })
  }
  const pricingMode = menuPricingMode(body.pricingMode)
  const pricePerPerson = toFloatOrNull(body.pricePerPerson)

  // A soft-deleted menu still holds the [venueId, name] unique slot — revive it
  // rather than failing on a constraint the user cannot see. Any legacy
  // WooCommerce category link is left untouched (the integration is frozen).
  const existing = await prisma.menu.findFirst({ where: { venueId, name } })
  if (existing) {
    if (!existing.deletedAt) {
      return NextResponse.json({ error: 'A menu with that name already exists' }, { status: 409 })
    }
    const revived = await prisma.menu.update({
      where: { id: existing.id },
      data: {
        deletedAt: null,
        description: body.description ?? null,
        minPax,
        maxPax,
        pricingMode,
        pricePerPerson,
        isActive: body.isActive ?? true,
        ...(body.servingWindows !== undefined
          ? { servingWindows: { deleteMany: {}, create: serving.windows } }
          : {}),
      },
    })
    return NextResponse.json(revived, { status: 201 })
  }

  const menu = await prisma.menu.create({
    data: {
      venueId,
      name,
      description: body.description ?? null,
      minPax,
      maxPax,
      pricingMode,
      pricePerPerson,
      isActive: body.isActive ?? true,
      sortOrder: toIntOrNull(body.sortOrder) ?? 0,
      ...(serving.windows.length > 0 ? { servingWindows: { create: serving.windows } } : {}),
    },
  })

  return NextResponse.json(menu, { status: 201 })
}

function toIntOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = parseInt(String(v), 10)
  return isNaN(n) ? null : n
}

/** Menu-level pricing mode: EACH (the default) or PER_PERSON (#192). */
function menuPricingMode(v: unknown): string | null {
  const raw = String(v ?? '').trim().toUpperCase()
  if (!raw || raw === 'EACH') return null
  return raw === 'PER_PERSON' ? 'PER_PERSON' : null
}

function toFloatOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = parseFloat(String(v))
  return Number.isFinite(n) && n >= 0 ? n : null
}
