import { NextResponse } from 'next/server'

/**
 * Route-shaped error for a failed `requireScopedVenueId` gate. `VENUE_REQUIRED`
 * only happens when neither the request nor the session names a venue.
 */
export function venueScopeErrorResponse(error: 'FORBIDDEN' | 'VENUE_REQUIRED'): NextResponse {
  return NextResponse.json(
    { error: error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
    { status: error === 'VENUE_REQUIRED' ? 400 : 403 },
  )
}
