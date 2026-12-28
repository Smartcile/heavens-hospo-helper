import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { formatDate } from '@/lib/utils'
import { renderPrintSheetPdf } from '@/lib/print-a5'
import { loadPrintImage } from '@/lib/print-media.server'
import {
  parsePrintProfileDraft,
  type PrintProfileSpec,
} from '@/lib/print-profiles'

function parseStoredProfile(row: {
  name: string
  paper: string
  orientation: string
  marginMm: number
  stubRatio: number
  stubSide: string
  remainderKind: string
  blocks: unknown
  isDefault: boolean
}): { ok: true; value: PrintProfileSpec } | { ok: false; error: string } {
  return parsePrintProfileDraft({
    name: row.name,
    paper: row.paper,
    orientation: row.orientation,
    marginMm: row.marginMm,
    stubRatio: row.stubRatio,
    stubSide: row.stubSide,
    remainderKind: row.remainderKind,
    blocks: row.blocks,
    isDefault: row.isDefault,
  })
}

/**
 * GET /api/admin/gift-cards/[id]/print-pdf?profileId=&inline=1
 *
 * Renders an A5/A4 voucher sheet ON THE FLY from the card's CURRENT saved
 * values plus the venue print profile (named `profileId`, else the venue
 * default). It NEVER writes: no card fields, status, redeemed amount, stored
 * `pdfPath` or history are changed, and no file is written. `UPDATE PDF`
 * (POST /pdf) remains the only action that rewrites `pdfPath`.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const card = await prisma.giftCard.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
  })
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const profileId = req.nextUrl.searchParams.get('profileId')?.trim() || ''
  const row = profileId
    ? await prisma.printProfile.findFirst({
        where: { id: profileId, venueId: scoped.venueId, deletedAt: null },
      })
    : await prisma.printProfile.findFirst({
        where: { venueId: scoped.venueId, isDefault: true, deletedAt: null },
      })
  if (!row) {
    return NextResponse.json(
      { error: profileId ? 'Print profile not found' : 'No default print profile' },
      { status: 404 },
    )
  }

  const parsed = parseStoredProfile(row)
  if (!parsed.ok) {
    return NextResponse.json({ error: `Print profile is invalid: ${parsed.error}` }, { status: 422 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: {
      name: true,
      address: true,
      brandName: true,
      brandPhone: true,
      brandEmail: true,
      brandWebsite: true,
      brandLogoFile: true,
    },
  })

  const buffer = await renderPrintSheetPdf({
    profile: parsed.value,
    venue: venue ?? undefined,
    // Current saved values — face amount (not remaining balance), never mutated.
    card: {
      number: card.number,
      amount: card.amount,
      customerName: card.customerName,
      issueDate: formatDate(card.issuedAt ?? card.createdAt ?? new Date()),
      message: card.message,
    },
    loadImage: loadPrintImage,
  })

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="Gift Card - ${card.number}.pdf"`,
    },
  })
}
