import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { matchRecalls, type RecallPageStatus } from '@/lib/mpi-recalls'
import { fetchMpiRecalls } from '@/lib/mpi-recalls.server'

/**
 * GET /api/admin/food-safety/recalls/check?venueId=
 * Read-only cross-check of the live MPI recalled-food-products list against
 * the venue's suppliers, inventory items and menu items. Never writes.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const [fetched, suppliers, inventoryItems, menuItems] = await Promise.all([
    fetchMpiRecalls(),
    prisma.supplier.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      take: 2000,
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      take: 5000,
    }),
    prisma.menuItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      take: 2000,
    }),
  ])

  const matches = matchRecalls({
    recalls: fetched.recalls,
    suppliers,
    inventoryItems,
    menuItems,
  })
  const checkedAt = new Date().toISOString()
  const status: RecallPageStatus =
    fetched.status ?? (fetched.error ? 'UNEXPECTED' : fetched.recalls.length > 0 ? 'OK' : 'EMPTY')

  return NextResponse.json(
    {
      checkedAt,
      status,
      recallCount: fetched.recalls.length,
      recalls: fetched.recalls.map((entry) => ({
        title: entry.title,
        url: entry.url,
        ...(entry.year ? { year: entry.year } : {}),
      })),
      matches,
      ...(fetched.error ? { error: fetched.error } : {}),
      ...(fetched.warning ? { warning: fetched.warning } : {}),
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
