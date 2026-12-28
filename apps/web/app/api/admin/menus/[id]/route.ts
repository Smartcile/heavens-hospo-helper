import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { menuInclude, shapeMenuLine, filterVisibleMenuItems } from '@/lib/menu-lines.server'
import { cleanSizes } from '@/lib/menu-lines'
import { validateServingWindows } from '@/lib/menu-availability'
import { menuServiceRefs } from '@/lib/service-menus'
import { menuServicesAdminInclude } from '@/lib/service-menus.server'
import { liveProductSharesForVenue } from '@/lib/venue-sharing.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

async function loadScoped(id: string, session: { user: { id: string; venueId: string } }, key: string) {
  const menu = await prisma.menu.findFirst({ where: { id, deletedAt: null } })
  if (!menu) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (!sessionCanAccessVenue(session, menu.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  if (!(await staffHasPermission(session.user.id, menu.venueId, key))) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { menu }
}

/** Shape a menu with the receiving venue's product price overrides (#320). */
async function shapeMenu(menu: { id: string; venueId: string }) {
  const withLines = await prisma.menu.findUnique({
    where: { id: menu.id },
    include: { ...menuInclude, services: menuServicesAdminInclude },
  })
  if (!withLines) return null
  const productIds = withLines.items
    .map((i) => i.menuItemId)
    .filter((id): id is string => !!id)
  const { live, overrides } = await liveProductSharesForVenue(menu.venueId, productIds)
  return {
    ...withLines,
    services: menuServiceRefs(withLines.services ?? []),
    items: filterVisibleMenuItems(withLines.items, menu.venueId, live).map((i) =>
      shapeMenuLine(i, i.menuItemId ? overrides.get(i.menuItemId) ?? null : null),
    ),
  }
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.menus.view')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'ops.menus.view')
  if (scoped.error) return scoped.error

  return NextResponse.json(await shapeMenu(scoped.menu))
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'ops.menus.edit')
  if (scoped.error) return scoped.error

  const body = await req.json()
  const data: Record<string, unknown> = {}

  const servingValidation =
    body.servingWindows !== undefined ? validateServingWindows(body.servingWindows) : null
  if (servingValidation && !servingValidation.ok) {
    return NextResponse.json({ error: servingValidation.error }, { status: 400 })
  }
  const replaceServingWindows = servingValidation !== null

  if (Array.isArray(body.groups) && body.groups.some((g: { minSelect?: unknown; maxSelect?: unknown }) => {
    const min = toIntOrNull(g?.minSelect)
    const max = toIntOrNull(g?.maxSelect)
    return (min != null && min < 0) || (max != null && max < 0)
  })) {
    return NextResponse.json({ error: 'minSelect and maxSelect cannot be negative' }, { status: 400 })
  }

  if (body.name !== undefined) data.name = String(body.name).toUpperCase().trim()
  if (body.description !== undefined) data.description = body.description || null
  if (body.minPax !== undefined) data.minPax = toIntOrNull(body.minPax)
  if (body.maxPax !== undefined) data.maxPax = toIntOrNull(body.maxPax)
  if (body.pricingMode !== undefined) data.pricingMode = menuPricingMode(body.pricingMode)
  if (body.pricePerPerson !== undefined) data.pricePerPerson = toFloatOrNull(body.pricePerPerson)
  if (body.isActive !== undefined) data.isActive = !!body.isActive
  if (body.sortOrder !== undefined) data.sortOrder = toIntOrNull(body.sortOrder) ?? 0

  const minPax = (data.minPax as number | null) ?? scoped.menu!.minPax
  const maxPax = (data.maxPax as number | null) ?? scoped.menu!.maxPax
  if (minPax != null && maxPax != null && minPax > maxPax) {
    return NextResponse.json({ error: 'minPax cannot exceed maxPax' }, { status: 400 })
  }

  /*
   * `groups` and `items` are full replacement sets when supplied — diffed
   * rather than deleted-and-recreated so junction ids survive an edit that
   * only changes a limit. A line is a product (`menuItemId`) or a stock item
   * (`inventoryItemId`); stock lines carry their own `sizeOptions`.
   */
  if (Array.isArray(body.groups) || Array.isArray(body.items) || replaceServingWindows) {
    // Maps a group's real id (and any client-generated temp id) to its real id,
    // so items saved in the same request can reference a brand-new group.
    const groupKeyToId = new Map<string, string>()

    await prisma.$transaction(async (tx) => {
      if (Object.keys(data).length > 0) {
        await tx.menu.update({ where: { id: params.id }, data })
      }

      if (Array.isArray(body.groups)) {
        const existingGroups = await tx.menuGroup.findMany({ where: { menuId: params.id } })
        const byId = new Map(existingGroups.map((g) => [g.id, g]))
        const keep = new Set<string>()

        for (let i = 0; i < body.groups.length; i++) {
          const g = body.groups[i] as {
            id?: string
            _clientId?: string
            name?: unknown
            sortOrder?: unknown
            minSelect?: unknown
            maxSelect?: unknown
          }
          const name = String(g.name ?? '').toUpperCase().trim()
          if (!name) continue
          const groupData = {
            name,
            sortOrder: toIntOrNull(g.sortOrder) ?? i,
            minSelect: toIntOrNull(g.minSelect),
            maxSelect: toIntOrNull(g.maxSelect),
          }
          const found = g.id ? byId.get(g.id) : undefined
          if (found) {
            await tx.menuGroup.update({
              where: { id: found.id },
              data: { ...groupData, deletedAt: null },
            })
            keep.add(found.id)
            groupKeyToId.set(found.id, found.id)
            if (g._clientId) groupKeyToId.set(String(g._clientId), found.id)
          } else {
            const created = await tx.menuGroup.create({
              data: { menuId: params.id, ...groupData },
            })
            keep.add(created.id)
            groupKeyToId.set(created.id, created.id)
            if (g._clientId) groupKeyToId.set(String(g._clientId), created.id)
          }
        }

        const removedGroups = existingGroups.filter((g) => !keep.has(g.id)).map((g) => g.id)
        if (removedGroups.length > 0) {
          await tx.menuGroup.updateMany({ where: { id: { in: removedGroups } }, data: { deletedAt: new Date() } })
          await tx.menuMenuItem.updateMany({ where: { groupId: { in: removedGroups } }, data: { groupId: null } })
        }
      }

      if (Array.isArray(body.items)) {
        const existing = await tx.menuMenuItem.findMany({
          where: { menuId: params.id },
          select: { id: true, menuItemId: true, inventoryItemId: true },
        })
        const byId = new Map(existing.map((e) => [e.id, e]))
        const byMenuItem = new Map(existing.filter((e) => e.menuItemId).map((e) => [e.menuItemId as string, e]))
        const byInv = new Map(existing.filter((e) => e.inventoryItemId).map((e) => [e.inventoryItemId as string, e]))
        const keep = new Set<string>()

        for (let i = 0; i < body.items.length; i++) {
          const row = body.items[i] as {
            id?: string
            menuItemId?: unknown
            inventoryItemId?: unknown
            groupId?: unknown
            minQty?: unknown
            maxQty?: unknown
            sortOrder?: unknown
            sizeOptions?: unknown
          }
          const menuItemId = row.menuItemId ? String(row.menuItemId) : null
          const inventoryItemId = row.inventoryItemId ? String(row.inventoryItemId) : null
          if (!menuItemId && !inventoryItemId) continue
          if (menuItemId && inventoryItemId) continue

          const rawGroup = row.groupId ? String(row.groupId) : null
          const groupId = rawGroup ? groupKeyToId.get(rawGroup) ?? rawGroup : null
          // Only stock lines carry their own sizes; products read MenuItem.variations.
          const sizeOptions: Prisma.InputJsonValue | typeof Prisma.DbNull =
            !menuItemId && Array.isArray(row.sizeOptions)
              ? (cleanSizes(row.sizeOptions) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull

          const found = row.id
            ? byId.get(String(row.id))
            : menuItemId
              ? byMenuItem.get(menuItemId)
              : byInv.get(inventoryItemId as string)

          const line = {
            menuItemId,
            inventoryItemId,
            groupId,
            minQty: toIntOrNull(row.minQty),
            maxQty: toIntOrNull(row.maxQty),
            sizeOptions,
            sortOrder: toIntOrNull(row.sortOrder) ?? i,
          }

          if (found) {
            await tx.menuMenuItem.update({ where: { id: found.id }, data: line })
            keep.add(found.id)
          } else {
            const created = await tx.menuMenuItem.create({ data: { ...line, menuId: params.id } })
            keep.add(created.id)
          }
        }

        const remove = existing.filter((e) => !keep.has(e.id)).map((e) => e.id)
        if (remove.length > 0) {
          await tx.menuMenuItem.deleteMany({ where: { id: { in: remove } } })
        }
      }

      if (servingValidation) {
        await tx.menuServingWindow.deleteMany({ where: { menuId: params.id } })
        if (servingValidation.windows.length > 0) {
          await tx.menuServingWindow.createMany({
            data: servingValidation.windows.map((w) => ({
              menuId: params.id,
              dayOfWeek: w.dayOfWeek,
              fromTime: w.fromTime,
              toTime: w.toTime,
            })),
          })
        }
      }
    })
  } else if (Object.keys(data).length > 0) {
    await prisma.menu.update({ where: { id: params.id }, data })
  }

  const updated = await shapeMenu(scoped.menu!)

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.menus.delete')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'ops.menus.delete')
  if (scoped.error) return scoped.error

  await prisma.menu.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })

  return NextResponse.json({ ok: true })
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
