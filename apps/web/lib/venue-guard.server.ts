import { NextResponse } from 'next/server'

/**
 * Route-shaped error for a failed `requireScopedVenueId` gate (#324).
 *
 * `VENUE_REQUIRED` means the caller is on ALL VENUES (or has no venue at all)
 * and the write names no venue. The client shows this message verbatim, so it
 * must tell the user how to fix it.
 */
export function venueScopeErrorResponse(error: 'FORBIDDEN' | 'VENUE_REQUIRED'): NextResponse {
  if (error === 'VENUE_REQUIRED') {
    return NextResponse.json(
      { error: 'SELECT A VENUE IN THE LEFT PANEL', code: 'VENUE_REQUIRED' },
      { status: 400 },
    )
  }
  return NextResponse.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 })
}
