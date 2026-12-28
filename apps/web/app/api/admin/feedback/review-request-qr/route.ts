import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import QRCode from 'qrcode'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveFeedbackReadVenueIds } from '@/lib/feedback.server'
import { loadReviewRequestVenueSettings } from '@/lib/review-requests.server'

/**
 * GET /api/admin/feedback/review-request-qr?venueId=
 *
 * Read-only server-rendered QR for the venue's Google review URL (#616).
 * Guard `feedback.requests.view`; MANAGER is locked to their active venue and
 * an ADMIN must name one accessible venue (aggregate/all is refused). Writes
 * nothing — no QRCode rows, no review requests.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.requests.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  if (!scope.venueId) {
    return NextResponse.json(
      { error: 'SELECT A SINGLE VENUE TO LOAD THE REVIEW KIT QR CODE' },
      { status: 400 },
    )
  }

  const venue = await loadReviewRequestVenueSettings(scope.venueId)
  if (!venue) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  const url = venue.googleReviewUrl?.trim() ?? ''
  if (!url) {
    return NextResponse.json(
      { error: 'GOOGLE REVIEW URL IS NOT SET FOR THIS VENUE' },
      { status: 422 },
    )
  }

  try {
    const qrDataUrl = await QRCode.toDataURL(url, {
      width: 600,
      margin: 2,
      color: { dark: '#0A0A0A', light: '#F5F5F5' },
    })
    return NextResponse.json({ venueId: venue.id, url, qrDataUrl })
  } catch {
    return NextResponse.json(
      { error: 'COULD NOT GENERATE A QR CODE FOR THIS GOOGLE REVIEW URL - CHECK THE URL IN SETTINGS' },
      { status: 422 },
    )
  }
}
