import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { GIFT_CARD_GROUP_SLUG } from '@/lib/customer-groups'
import { toSwiftPosGiftCardCsv } from '@/lib/member-import'

export const runtime = 'nodejs'

/**
 * GET /api/admin/gift-cards/export — SwiftPOS gift-card detail CSV.
 *
 * Rows are the checked cards (`?ids=a,b`) when any are selected, otherwise the
 * cards matching the current search/status/year filters. The GIFT CARDS group
 * supplies the Member Type / Member Status codes (active vs removed). No
 * balances or extra columns; nothing is written to SwiftPOS.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const url = new URL(req.url)
  const scoped = resolveScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const group = await prisma.customerGroup.findFirst({
    where: {
      venueId: scoped.venueId,
      slug: GIFT_CARD_GROUP_SLUG,
      kind: 'GIFT_CARD',
      deletedAt: null,
    },
    select: {
      swiftPosTypeActive: true,
      swiftPosStatusActive: true,
      swiftPosTypeRemoved: true,
      swiftPosStatusRemoved: true,
      exportEncoding: true,
    },
  })
  if (!group) {
    return NextResponse.json(
      { error: 'GIFT CARDS GROUP NOT FOUND — OPEN CUSTOMERS → CUSTOMER DATABASES AND SYNC GIFT CARD MEMBERS FIRST' },
      { status: 422 },
    )
  }

  const mapping = {
    typeActive: group.swiftPosTypeActive,
    statusActive: group.swiftPosStatusActive,
    typeRemoved: group.swiftPosTypeRemoved,
    statusRemoved: group.swiftPosStatusRemoved,
  }
  if (
    ![mapping.typeActive, mapping.statusActive, mapping.typeRemoved, mapping.statusRemoved].every(
      (value) => Number.isInteger(value) && value >= 0,
    )
  ) {
    return NextResponse.json(
      { error: 'GIFT CARDS GROUP SWIFT POS MAPPING IS MISSING — SET THE MEMBER TYPE AND STATUS CODES IN SETTINGS → SWIFT POS → MEMBERS' },
      { status: 422 },
    )
  }

  const ids = (url.searchParams.get('ids') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)

  const where: Record<string, unknown> = { venueId: scoped.venueId, deletedAt: null }
  if (ids.length > 0) {
    where.id = { in: ids }
  } else {
    const status = url.searchParams.get('status')
    const search = url.searchParams.get('search')
    const year = url.searchParams.get('year')
    if (status) where.status = status.toUpperCase()
    if (year) where.number = { startsWith: year }
    if (search) {
      where.OR = [
        { number: { contains: search } },
        { customerName: { contains: search, mode: 'insensitive' } },
        { customerEmail: { contains: search, mode: 'insensitive' } },
      ]
    }
  }

  const cards = await prisma.giftCard.findMany({
    where: where as any,
    orderBy: { number: 'desc' },
    select: { number: true, status: true, expiresAt: true },
  })

  const csv = toSwiftPosGiftCardCsv(cards, mapping)
  const payload = group.exportEncoding === 'UTF8_BOM' ? `\uFEFF${csv}` : csv
  const stamp = new Date().toISOString().slice(0, 10)
  return new NextResponse(payload, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gift-cards-swiftpos-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}
