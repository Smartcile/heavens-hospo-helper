import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { cleanServes, validateServe, type UomKind } from '@/lib/menu-serves'
import { cleanServePricePeriods, parseServePrice } from '@/lib/serve-pricing'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

// The serve spec = the app's POS item link: how selling one unit of a product
// draws from a recipe or a stock item. Authored on the Menus page. See MENUS.md.

const serveInclude = {
  uom: { select: { id: true, name: true, kind: true } },
  recipe: { select: { id: true, name: true } },
  inventoryItem: { select: { id: true, name: true, unit: true } },
  pricePeriods: { orderBy: { sortOrder: 'asc' as const } },
}

async function scopedItem(id: string, session: { user: { venueId: string } }) {
  const item = await prisma.menuItem.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!item) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { item }
}

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.menus.view')
  if (denied) return denied

  const scoped = await scopedItem(params.id, session)
  if (scoped.error) return scoped.error
  if (!(await staffHasPermission(session.user.id, scoped.item!.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const serves = await prisma.menuItemServe.findMany({
    where: { menuItemId: params.id, deletedAt: null },
    orderBy: { sortOrder: 'asc' },
    include: serveInclude,
  })
  return NextResponse.json(serves)
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const scoped = await scopedItem(params.id, session)
  if (scoped.error) return scoped.error
  const venueId = scoped.item!.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json()) as { serves?: unknown }
  const rawServes = Array.isArray(body.serves) ? body.serves : []

  // #666: validate the new serve fields before the legacy cleaner drops
  // target-less rows — invalid prices/periods are a 400, never coerced.
  for (const raw of rawServes) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as { price?: unknown; pricePeriods?: unknown }
    if (row.price !== undefined && parseServePrice(row.price) === undefined) {
      return NextResponse.json(
        { error: 'SERVE PRICE MUST BE A FINITE NUMBER ZERO OR MORE' },
        { status: 400 },
      )
    }
    if (row.pricePeriods !== undefined) {
      const periods = cleanServePricePeriods(row.pricePeriods)
      if (!periods.ok) {
        return NextResponse.json({ error: periods.error ?? 'INVALID PRICE PERIOD' }, { status: 400 })
      }
    }
  }

  const clean = cleanServes(body.serves)

  for (const s of clean) {
    const err = validateServe(s)
    if (err) return NextResponse.json({ error: err }, { status: 400 })
  }

  // Targets must belong to this venue.
  const recipeIds = [...new Set(clean.map((s) => s.recipeId).filter((x): x is string => !!x))]
  const itemIds = [...new Set(clean.map((s) => s.inventoryItemId).filter((x): x is string => !!x))]
  const uomIds = [...new Set(clean.map((s) => s.uomId).filter((x): x is string => !!x))]

  const [recipes, invItems, uoms] = await Promise.all([
    recipeIds.length
      ? prisma.recipe.findMany({ where: { id: { in: recipeIds }, venueId, deletedAt: null }, select: { id: true } })
      : [],
    itemIds.length
      ? prisma.inventoryItem.findMany({
          where: { id: { in: itemIds }, venueId, deletedAt: null },
          select: { id: true, countingUnit: { select: { kind: true } } },
        })
      : [],
    uomIds.length
      ? prisma.unitOfMeasure.findMany({ where: { id: { in: uomIds } }, select: { id: true, kind: true } })
      : [],
  ])

  const recipeSet = new Set(recipes.map((r) => r.id))
  const itemKind = new Map<string, UomKind>(invItems.map((i) => [i.id, i.countingUnit?.kind as UomKind]))
  const uomKind = new Map<string, UomKind>(uoms.map((u) => [u.id, u.kind as UomKind]))

  if (recipeIds.some((id) => !recipeSet.has(id))) {
    return NextResponse.json({ error: 'A linked recipe is missing' }, { status: 400 })
  }
  if (itemIds.some((id) => !itemKind.has(id))) {
    return NextResponse.json({ error: 'A linked stock item is missing' }, { status: 400 })
  }

  // Unit consistency: a pour may not mix kinds with its stock item
  // (Volume↔Volume, Count↔Count) — the "bottle sold as a cup" safeguard.
  for (const s of clean) {
    if (!s.inventoryItemId || !s.uomId) continue
    const target = itemKind.get(s.inventoryItemId)
    const uom = uomKind.get(s.uomId)
    if (target && uom && target !== uom) {
      return NextResponse.json(
        { error: `UNIT MISMATCH — THE STOCK ITEM IS ${target}, THE SERVE IS ${uom}` },
        { status: 400 },
      )
    }
  }

  // #666: diff by serve id so ids stay stable (and price periods survive).
  // Omitted live serves are still soft-deleted; payload rows without an id
  // are created; an existing serve's price periods are replaced wholesale.
  const existing = await prisma.menuItemServe.findMany({
    where: { menuItemId: params.id, deletedAt: null },
    select: { id: true },
  })
  const existingIds = new Set(existing.map((e) => e.id))
  const seenIds = new Set<string>()
  for (const s of clean) {
    if (!s.id) continue
    if (!existingIds.has(s.id)) {
      return NextResponse.json({ error: 'A LINKED SERVE IS MISSING' }, { status: 400 })
    }
    if (seenIds.has(s.id)) {
      return NextResponse.json({ error: 'DUPLICATE SERVE' }, { status: 400 })
    }
    seenIds.add(s.id)
  }

  await prisma.$transaction(async (tx) => {
    const keep = new Set<string>()
    for (let i = 0; i < clean.length; i++) {
      const s = clean[i]
      const data = {
        menuItemId: params.id,
        venueId,
        label: s.label ?? null,
        method: s.method ?? 'OTHER',
        recipeId: s.recipeId ?? null,
        inventoryItemId: s.inventoryItemId ?? null,
        qty: s.qty ?? 1,
        uomId: s.uomId ?? null,
        swiftPosId: s.swiftPosId ?? null,
        price: s.price ?? null,
        sortOrder: i,
        deletedAt: null,
      }
      const saved = s.id
        ? await tx.menuItemServe.update({ where: { id: s.id }, data })
        : await tx.menuItemServe.create({ data })
      keep.add(saved.id)

      const periods = s.pricePeriods ?? []
      await tx.menuItemServePricePeriod.deleteMany({ where: { menuItemServeId: saved.id } })
      if (periods.length) {
        await tx.menuItemServePricePeriod.createMany({
          data: periods.map((p, idx) => ({
            menuItemServeId: saved.id,
            label: p.label ?? null,
            price: p.price,
            dayOfWeek: p.dayOfWeek,
            fromTime: p.fromTime,
            toTime: p.toTime ?? null,
            sortOrder: p.sortOrder ?? idx,
          })),
        })
      }
    }
    const removed = existing.filter((e) => !keep.has(e.id)).map((e) => e.id)
    if (removed.length) {
      await tx.menuItemServe.updateMany({
        where: { id: { in: removed } },
        data: { deletedAt: new Date() },
      })
    }
  })

  const serves = await prisma.menuItemServe.findMany({
    where: { menuItemId: params.id, deletedAt: null },
    orderBy: { sortOrder: 'asc' },
    include: serveInclude,
  })
  return NextResponse.json(serves)
}
