import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma, type GiftCardStatus } from '@hospo-ops/db'
import { premadeCards } from '@/lib/gift-cards'
import { giftCardSortValue } from '@/lib/gift-card-numbers'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { enrichCardsWithWooState } from '@/lib/gift-card-woo-purchases.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const url = new URL(req.url)
  const status = url.searchParams.get('status')
  const search = url.searchParams.get('search')
  const year = url.searchParams.get('year')

  const where: Prisma.GiftCardWhereInput = { deletedAt: null }

  const scoped = resolveScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  where.venueId = scoped.venueId

  if (status) where.status = status.toUpperCase() as GiftCardStatus
  if (year) where.number = { startsWith: year }
  if (search) {
    where.OR = [
      { number: { contains: search } },
      { customerName: { contains: search, mode: 'insensitive' } },
      { customerEmail: { contains: search, mode: 'insensitive' } },
    ]
  }

  const cards = await prisma.giftCard.findMany({
    where,
    orderBy: { number: 'desc' },
    take: 500,
    include: { wooOrder: { select: { orderNumber: true } } },
  })
  // Numeric order: newest year-series number first (e.g. 20260018 → 20260001).
  cards.sort((a, b) => giftCardSortValue(b.number) - giftCardSortValue(a.number))

  // Attach the linked WooCommerce purchase (when any) + its derived SwiftPOS
  // credit state. Legacy cards keep their WooOrder link untouched.
  const enriched = await enrichCardsWithWooState(scoped.venueId, cards)

  // Flat `wooOrderNumber` for the list UI (legacy WooOrder first, then the
  // purchase's store order number); the nested wooOrder stays for anything
  // else that wants it.
  const flat = enriched.map((c) => ({
    ...c,
    wooOrderNumber:
      (c.wooOrder as { orderNumber: string | null } | null)?.orderNumber ??
      c.wooPurchase?.orderNumber ??
      c.wooPurchase?.wooOrderId ??
      null,
  }))

  return NextResponse.json(flat)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  // Premake ONE blank draft — the next number in the current (or requested
  // future) year's series. Issuing never invents numbers; it consumes these
  // premade drafts. `year` is optional and backward compatible when omitted.
  const body = (await req.json().catch(() => null)) as { year?: unknown } | null
  const rawYear = body?.year
  let year: number | undefined
  if (rawYear !== undefined && rawYear !== null && rawYear !== '') {
    if (typeof rawYear !== 'number' || !Number.isInteger(rawYear)) {
      return NextResponse.json({ error: 'YEAR MUST BE A WHOLE NUMBER' }, { status: 400 })
    }
    year = rawYear
  }

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  let numbers: string[]
  try {
    numbers = await premadeCards(scoped.venueId, 1, 0, year)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }

  const card = await prisma.giftCard.findFirst({
    where: { venueId: scoped.venueId, number: numbers[0], deletedAt: null },
  })

  return NextResponse.json(card, { status: 201 })
}
