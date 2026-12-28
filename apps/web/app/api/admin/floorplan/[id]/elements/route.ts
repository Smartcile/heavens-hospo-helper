import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { findAccessiblePlan } from '@/lib/floorplan-scope.server'

interface Params { params: { id: string } }

interface NormalisedLink {
  /** Incoming element id, client id, or this request's saved-element key. */
  elementKey: string
  itemId: string
  remove: boolean
  quantity: number
}

/**
 * #318: validate the whole `inventoryLinks` payload before any write. Every
 * link must target a live element of THIS plan or an element this request is
 * saving, and every item must be this venue's live inventory. A partial write
 * is never left behind by a bad link.
 */
async function validateInventoryLinks(
  raw: unknown,
  ctx: { elementKeys: Set<string>; liveElementIds: Set<string>; venueId: string },
): Promise<{ links: NormalisedLink[] } | { error: string }> {
  if (raw === undefined || raw === null) return { links: [] }
  if (!Array.isArray(raw)) return { error: 'inventoryLinks must be an array' }
  if (raw.length === 0) return { links: [] }

  const links: NormalisedLink[] = []
  for (const entry of raw) {
    const link = (entry ?? {}) as { elementId?: unknown; itemId?: unknown; remove?: unknown; quantity?: unknown }
    const elementKey = typeof link.elementId === 'string' ? link.elementId.trim() : ''
    const itemId = typeof link.itemId === 'string' ? link.itemId.trim() : ''
    if (!elementKey || (!ctx.liveElementIds.has(elementKey) && !ctx.elementKeys.has(elementKey))) {
      return { error: 'UNKNOWN ELEMENT' }
    }
    if (!itemId) return { error: 'UNKNOWN ITEM' }
    links.push({
      elementKey,
      itemId,
      remove: link.remove === true,
      quantity: Number.isFinite(Number(link.quantity)) ? Number(link.quantity) : 1,
    })
  }

  const itemIds = [...new Set(links.map((l) => l.itemId))]
  const items = await prisma.inventoryItem.findMany({
    where: { id: { in: itemIds }, venueId: ctx.venueId, deletedAt: null },
    select: { id: true },
  })
  if (items.length !== itemIds.length) return { error: 'UNKNOWN ITEM' }

  return { links }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'floorplans.plans.edit')
  if (denied) return denied

  const access = await findAccessiblePlan(params.id, getAccessibleVenueIds(session))
  if ('status' in access) {
    return NextResponse.json({ error: access.error }, { status: access.status })
  }
  const plan = access.plan
  if (!(await staffHasPermission(session.user.id, plan.venueId, 'floorplans.plans.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { elements, zones, inventoryLinks } = await req.json()
  if (!Array.isArray(elements)) {
    return NextResponse.json({ error: 'elements array is required' }, { status: 400 })
  }

  // Get existing element IDs to diff
  const existing = await prisma.floorPlanElement.findMany({
    where: { floorPlanId: params.id, deletedAt: null },
    select: { id: true },
  })
  const existingIds = new Set(existing.map((e) => e.id))
  const incomingIds = new Set(elements.filter((e: { id?: string }) => e.id).map((e: { id: string }) => e.id))

  // Every element key this request yields: an existing plan element's id, or
  // the client id / temp id the save will map to a real element.
  const elementKeys = new Set<string>()
  for (const el of elements as { id?: unknown; _clientId?: unknown }[]) {
    const key = typeof el?._clientId === 'string' ? el._clientId : el?.id
    if (typeof key === 'string' && key) elementKeys.add(key)
  }

  // Validate links BEFORE the element diff/delete loop, so a foreign element or
  // item id can never partially write (including the delete path).
  const validatedLinks = await validateInventoryLinks(inventoryLinks, {
    elementKeys,
    liveElementIds: existingIds,
    venueId: plan.venueId,
  })
  if ('error' in validatedLinks) {
    return NextResponse.json({ error: validatedLinks.error }, { status: 400 })
  }
  const pendingLinks = validatedLinks.links

  // Delete elements not in the incoming set (and their inventory links)
  const toDelete = [...existingIds].filter((id) => !incomingIds.has(id))
  if (toDelete.length > 0) {
    await prisma.elementInventoryItem.deleteMany({ where: { elementId: { in: toDelete } } })
    await prisma.floorPlanElement.updateMany({
      where: { id: { in: toDelete }, floorPlanId: params.id },
      data: { deletedAt: new Date(), isActive: false },
    })
  }

  // Upsert each incoming element
  const results: Record<string, unknown>[] = []
  for (const el of elements as Record<string, any>[]) {
    const data = {
      floorPlanId: params.id,
      type: el.type ?? 'OTHER',
      shape: el.shape ?? 'RECTANGLE',
      label: el.label ?? null,
      labelVisible: el.labelVisible ?? true,
      style: el.style ?? undefined,
      x: el.x ?? 0,
      y: el.y ?? 0,
      width: el.width ?? 80,
      depth: el.depth ?? 80,
      radius: el.radius ?? null,
      vertices: el.vertices ?? null,
      rotation: el.rotation ?? 0,
      colour: el.colour ?? null,
      fillColour: el.fillColour ?? null,
      opacity: el.opacity ?? 1,
      zIndex: el.zIndex ?? 0,
      sectionId: el.sectionId ?? null,
      capacity: el.capacity ?? null,
      chairCount: el.chairCount ?? 0,
      sortOrder: el.sortOrder ?? 0,
      isActive: el.isActive ?? true,
    }

    if (el.id && existingIds.has(el.id)) {
      const updated = await prisma.floorPlanElement.update({
        where: { id: el.id },
        data,
      })
      results.push({ id: updated.id, _clientId: el._clientId ?? el.id })
    } else {
      const created = await prisma.floorPlanElement.create({ data })
      results.push({ id: created.id, _clientId: el._clientId ?? el.id })
    }
  }

  // Process pending inventory links (already validated above)
  if (pendingLinks.length > 0) {
    // Build clientId → realId mapping from results.
    const clientToReal = new Map(results.map((r: any) => [r._clientId, r.id]))
    const savedIds = new Set(results.map((r) => r.id))
    for (const link of pendingLinks) {
      const realElementId = clientToReal.get(link.elementKey) ?? link.elementKey
      // Defence in depth: never touch a row outside this plan / this save.
      if (!existingIds.has(realElementId) && !savedIds.has(realElementId)) {
        return NextResponse.json({ error: 'UNKNOWN ELEMENT' }, { status: 400 })
      }
      if (link.remove) {
        await prisma.elementInventoryItem.deleteMany({
          where: { elementId: realElementId, itemId: link.itemId },
        })
      } else {
        await prisma.elementInventoryItem.upsert({
          where: { elementId_itemId: { elementId: realElementId, itemId: link.itemId } },
          update: { quantity: link.quantity },
          create: { elementId: realElementId, itemId: link.itemId, quantity: link.quantity },
        })
      }
    }
  }

  if (zones !== undefined) {
    await prisma.floorPlan.update({
      where: { id: params.id },
      data: { zones },
    })
  }

  // Validate table label uniqueness (plan-wide)
  const tableLabels = (elements as Record<string, any>[])
    .filter((e) => e.type === 'TABLE' && e.label)
    .map((e) => String(e.label).trim().toUpperCase())
  if (new Set(tableLabels).size !== tableLabels.length) {
    return NextResponse.json({ error: 'Duplicate table labels are not allowed within a floor plan' }, { status: 400 })
  }

  // Validate stock limits (placed on this plan ≤ totalQty). Scoped to this
  // plan's venue so a legacy foreign link can never echo another venue's stock.
  const allLinks = await prisma.elementInventoryItem.findMany({
    where: { element: { floorPlanId: params.id, deletedAt: null } },
    select: { itemId: true },
  })
  const placedByItem = new Map<string, number>()
  for (const l of allLinks) {
    placedByItem.set(l.itemId, (placedByItem.get(l.itemId) ?? 0) + 1)
  }
  const itemIds = [...placedByItem.keys()]
  if (itemIds.length > 0) {
    const items = await prisma.inventoryItem.findMany({
      where: { id: { in: itemIds }, deletedAt: null, venueId: plan.venueId },
      select: { id: true, totalQty: true },
    })
    for (const it of items) {
      const placed = placedByItem.get(it.id) ?? 0
      if (placed > (it.totalQty ?? 0)) {
        return NextResponse.json({ error: `Stock limit exceeded: ${placed} placed but only ${it.totalQty} in stock for item ${it.id}` }, { status: 400 })
      }
    }
  }

  return NextResponse.json({ saved: results, deleted: toDelete.length, zonesSaved: zones !== undefined })
}
