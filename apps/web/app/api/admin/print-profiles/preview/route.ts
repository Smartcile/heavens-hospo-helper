import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parsePrintProfileDraft, PRINT_PREVIEW_CARD } from '@/lib/print-profiles'
import { renderPrintSheetPdf } from '@/lib/print-a5'
import { loadPrintImage } from '@/lib/print-media.server'

/**
 * POST /api/admin/print-profiles/preview — render a DRAFT profile with sample
 * card data and the venue's print branding. Strict validation: an unknown
 * block type/key or out-of-range sheet setting returns 422.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json().catch(() => null)
  const parsed = parsePrintProfileDraft(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })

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
    card: PRINT_PREVIEW_CARD,
    loadImage: loadPrintImage,
  })

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="print-profile-preview.pdf"',
    },
  })
}
