import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma, type GiftCardStatus } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { GIFT_CARD_GROUP_SLUG } from '@/lib/customer-groups'
import { GIFT_CARD_BULK_DELETE_MAX } from '@/lib/gift-cards'
import { toSwiftPosGiftCardCsv } from '@/lib/member-import'

export const runtime = 'nodejs'

const GIFT_CARD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type IdParseResult = { ok: true; ids: string[] } | { ok: false; error: string }
type ExportAuth = { ok: true; venueId: string; url: URL } | { ok: false; response: NextResponse }

/**
 * GET /api/admin/gift-cards/export — SwiftPOS gift-card detail CSV.
 *
 * Without `ids` the rows are the cards matching the current search/status/year
 * filters (the header link). With selected cards use `POST` with `{ cardIds }`
 * so a large selection (up to 500 UUIDs) never hits the URL length limit; GET
 * `?ids=a,b` stays available for small selections, validated/deduped/capped.
 * The GIFT CARDS group supplies the Member Type / Member Status codes: DRAFT
 * and active cards use the active codes, other inactive cards the removed
 * codes. No balances or extra columns; nothing is written to SwiftPOS.
 */
async function resolveExportRequest(req: NextRequest): Promise<ExportAuth> {
  const session = await getServerSession(authOptions)
  if (!session) return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return { ok: false, response: denied }

  const url = new URL(req.url)
  const scoped = resolveScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { ok: true, venueId: scoped.venueId, url }
}

function parseGiftCardIds(raw: unknown): IdParseResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'SELECT AT LEAST ONE GIFT CARD' }
  }
  if (raw.length > GIFT_CARD_BULK_DELETE_MAX) {
    return { ok: false, error: `TOO MANY CARDS — MAX ${GIFT_CARD_BULK_DELETE_MAX}` }
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    if (typeof value !== 'string') {
      return { ok: false, error: 'INVALID CARD ID — SELECTED CARD IDS MUST BE UUIDS' }
    }
    const id = value.trim()
    if (!GIFT_CARD_ID_PATTERN.test(id)) {
      return { ok: false, error: 'INVALID CARD ID — SELECTED CARD IDS MUST BE UUIDS' }
    }
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return { ok: true, ids }
}

async function exportCsvResponse(venueId: string, where: Prisma.GiftCardWhereInput): Promise<NextResponse> {
  const group = await prisma.customerGroup.findFirst({
    where: {
      venueId,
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

  const cards = await prisma.giftCard.findMany({
    where,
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

export async function GET(req: NextRequest) {
  const auth = await resolveExportRequest(req)
  if (!auth.ok) return auth.response
  const { venueId, url } = auth

  const rawIds = url.searchParams.get('ids')
  let where: Prisma.GiftCardWhereInput = { venueId, deletedAt: null }
  if (rawIds !== null && rawIds.trim() !== '') {
    const parsed = parseGiftCardIds(rawIds.split(',').map((id) => id.trim()))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
    where = { ...where, id: { in: parsed.ids } }
  } else {
    const status = url.searchParams.get('status')
    const search = url.searchParams.get('search')
    const year = url.searchParams.get('year')
    if (status) where.status = status.toUpperCase() as GiftCardStatus
    if (year) where.number = { startsWith: year }
    if (search) {
      where.OR = [
        { number: { contains: search } },
        { customerName: { contains: search, mode: 'insensitive' } },
        { customerEmail: { contains: search, mode: 'insensitive' } },
      ]
    }
  }

  return exportCsvResponse(venueId, where)
}

export async function POST(req: NextRequest) {
  const auth = await resolveExportRequest(req)
  if (!auth.ok) return auth.response

  const body = (await req.json().catch(() => null)) as { cardIds?: unknown } | null
  const parsed = parseGiftCardIds(body?.cardIds)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })

  return exportCsvResponse(auth.venueId, {
    venueId: auth.venueId,
    deletedAt: null,
    id: { in: parsed.ids },
  })
}
