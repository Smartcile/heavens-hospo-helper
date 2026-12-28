import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  MAX_BULK_LINKS,
  planBulkLinks,
  type BulkLinkPair,
} from '@/lib/swiftpos-link-planner'

// Bulk SwiftPOS ↔ local menu-item linking. Local-only: writes
// `MenuItem.swiftPosId` in one transaction, never calls SwiftDOSnet and never
// pushes to WooCommerce. All-or-nothing — any conflict 409s with zero writes.
// See MENUS.md §8.

function invalid(error: string) {
  return NextResponse.json({ error }, { status: 422 })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as
    | { venueId?: unknown; pairs?: unknown }
    | null

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalid('INVALID REQUEST BODY')
  }
  if (!Array.isArray(body.pairs)) return invalid('PAIRS REQUIRED')
  if (body.pairs.length === 0) return invalid('NO PAIRS TO LINK')
  if (body.pairs.length > MAX_BULK_LINKS) {
    return invalid(`TOO MANY LINKS — MAX ${MAX_BULK_LINKS} PER BATCH`)
  }

  const pairs: BulkLinkPair[] = []
  for (const raw of body.pairs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return invalid('INVALID PAIR')
    }
    const entry = raw as Record<string, unknown>
    const menuItemId = typeof entry.menuItemId === 'string' ? entry.menuItemId.trim() : ''
    const inventoryCode =
      typeof entry.inventoryCode === 'string' ? entry.inventoryCode.trim() : ''
    if (!menuItemId) return invalid('LOCAL PRODUCT REQUIRED')
    if (!inventoryCode) return invalid('SWIFTPOS CODE REQUIRED')
    pairs.push({ menuItemId, inventoryCode })
  }

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const menuItems = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true, name: true, swiftPosId: true },
  })

  const plan = planBulkLinks(pairs, menuItems)
  if (!plan.canApply) {
    return NextResponse.json(
      { error: 'CODE CONFLICT', conflicts: plan.conflicts },
      { status: 409 },
    )
  }

  const result = await prisma.$transaction(async (tx) => {
    let applied = 0
    let replaced = 0
    let noop = 0
    let skipped = 0

    for (const row of plan.rows) {
      if (row.status === 'NOOP') {
        noop += 1
        continue
      }
      if (row.status !== 'READY' && row.status !== 'REPLACE') continue

      const updated = await tx.menuItem.updateMany({
        where: { id: row.menuItemId, venueId, deletedAt: null },
        data: { swiftPosId: row.inventoryCode.trim() },
      })
      if (updated.count === 0) {
        skipped += 1
        continue
      }
      if (row.status === 'REPLACE') replaced += 1
      else applied += 1
    }

    return { applied, replaced, noop, skipped }
  })

  return NextResponse.json({ ok: true, ...result })
}
