import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { formatDate } from '@/lib/utils'
import {
  celebrationCardFilename,
  parseCelebrationCardRequest,
} from '@/lib/celebration-card'
import { renderCelebrationCardPdf } from '@/lib/celebration-card-pdf'
import { loadPrintImage } from '@/lib/print-media.server'
import {
  BUILTIN_PRINT_PROFILE_ID,
  DEFAULT_PRINT_PROFILE,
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

const ATTACHABLE_STATUSES = new Set(['ISSUED', 'SENT'])

/**
 * POST /api/admin/celebrations/card-pdf?venueId=&inline=1
 *
 * Renders a stateless celebration card for a Customer or Event on demand,
 * using the venue's branding and a saved PrintProfile's geometry (or the
 * built-in A5 landscape default when no profile exists). An optional existing
 * ISSUED/SENT venue voucher is placed on the detachable stub; the celebration
 * card fills the remainder. NEVER writes: no history table, no gift-card
 * fields/status/history/pdfPath changes, and it never issues a voucher.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const parsed = parseCelebrationCardRequest(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
  const input = parsed.value

  const subjectDenied = await guardAccess(
    session,
    req,
    input.subjectType === 'CUSTOMER' ? 'customers.customers.view' : 'events.events.view',
  )
  if (subjectDenied) return subjectDenied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let defaultRecipient = ''
  let eventName = ''
  if (input.subjectType === 'CUSTOMER') {
    const customer = await prisma.customer.findFirst({
      where: { id: input.subjectId, venueId: scoped.venueId, deletedAt: null },
      select: { id: true, name: true },
    })
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    defaultRecipient = customer.name?.trim() || ''
  } else {
    const event = await prisma.event.findFirst({
      where: { id: input.subjectId, venueId: scoped.venueId, deletedAt: null },
      select: { id: true, name: true, contactName: true },
    })
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    defaultRecipient = event.contactName?.trim() || event.name?.trim() || ''
    eventName = event.name ?? ''
  }
  const recipientName = input.recipientName || defaultRecipient || 'GUEST'

  // `builtin` always selects DEFAULT_PRINT_PROFILE (even when a saved venue
  // default exists); omitted/empty still resolves the saved default, falling
  // back to the built-in profile when the venue has none.
  const builtinOnly = input.profileId === BUILTIN_PRINT_PROFILE_ID
  const profileRow = builtinOnly
    ? null
    : await prisma.printProfile.findFirst({
        where: input.profileId
          ? { id: input.profileId, venueId: scoped.venueId, deletedAt: null }
          : { venueId: scoped.venueId, isDefault: true, deletedAt: null },
      })
  if (!builtinOnly && input.profileId && !profileRow) {
    return NextResponse.json({ error: 'Print profile not found' }, { status: 404 })
  }

  let profile: PrintProfileSpec = DEFAULT_PRINT_PROFILE
  if (profileRow) {
    const profileParsed = parseStoredProfile(profileRow)
    if (!profileParsed.ok) {
      return NextResponse.json(
        { error: `Print profile is invalid: ${profileParsed.error}` },
        { status: 422 },
      )
    }
    profile = profileParsed.value
  }

  let voucher: {
    number: string
    amount: number
    customerName: string | null
    issueDate: string
    message: string | null
  } | null = null
  if (input.voucherId) {
    const card = await prisma.giftCard.findFirst({
      where: { id: input.voucherId, venueId: scoped.venueId, deletedAt: null },
    })
    if (!card) return NextResponse.json({ error: 'Voucher not found' }, { status: 404 })
    if (!ATTACHABLE_STATUSES.has(card.status)) {
      return NextResponse.json(
        {
          error: `VOUCHER #${card.number} IS ${card.status} — ONLY ISSUED / SENT VOUCHERS CAN BE ATTACHED`,
        },
        { status: 409 },
      )
    }
    // Current saved values, face amount — never rewritten or decremented.
    voucher = {
      number: card.number,
      amount: card.amount,
      customerName: card.customerName,
      issueDate: formatDate(card.issuedAt ?? card.createdAt ?? new Date()),
      message: card.message,
    }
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

  const buffer = await renderCelebrationCardPdf({
    profile,
    venue: venue ?? undefined,
    celebration: {
      occasion: input.occasion,
      customOccasion: input.customOccasion,
      recipientName,
      date: input.date,
      message: input.message,
      eventName,
    },
    voucher,
    loadImage: loadPrintImage,
  })

  const inline = req.nextUrl.searchParams.get('inline') === '1'
  const filename = celebrationCardFilename({
    occasion: input.occasion,
    customOccasion: input.customOccasion,
    recipientName,
  })
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    },
  })
}
