import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { buildKegTally, type KegTallyItemInput } from '@/lib/keg-tally'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const rows = await prisma.inventoryItem.findMany({
    where: { venueId: scoped.venueId, deletedAt: null, kegSizeLitres: { not: null } },
    select: {
      id: true,
      name: true,
      unit: true,
      totalQty: true,
      densityGramsPerMl: true,
      weightPerUnitGrams: true,
      kegSizeLitres: true,
      kegBrand: true,
      collectionPartnerId: true,
      countingUnit: { select: { kind: true, conversionRatio: true } },
      collectionPartner: { select: { name: true, deletedAt: true } },
    },
    orderBy: { name: 'asc' },
  })

  const ids = rows.map((row) => row.id)
  const balances =
    ids.length > 0
      ? await prisma.stockBalance.findMany({
          where: { inventoryItemId: { in: ids }, deletedAt: null },
          select: { inventoryItemId: true, qty: true, unit: true },
        })
      : []

  const items: KegTallyItemInput[] = rows.map((row) => {
    const partner =
      row.collectionPartner && !row.collectionPartner.deletedAt ? row.collectionPartner : null
    return {
      id: row.id,
      name: row.name,
      unit: row.unit,
      totalQty: row.totalQty,
      densityGramsPerMl: row.densityGramsPerMl,
      weightPerUnitGrams: row.weightPerUnitGrams,
      countingKind: row.countingUnit?.kind ?? null,
      countingRatio: row.countingUnit?.conversionRatio ?? 1,
      kegSizeLitres: row.kegSizeLitres,
      kegBrand: row.kegBrand,
      collectionPartnerId: row.collectionPartnerId,
      partnerName: partner?.name ?? null,
    }
  })

  return NextResponse.json(buildKegTally(items, balances))
}
