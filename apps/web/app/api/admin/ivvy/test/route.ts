import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { IvvyApiError, ivvyVenueContext, testIvvyConnection } from '@/lib/ivvy.server'

// TEST CONNECTION — identity check via `getVenueList`. Reads only; no config is
// changed. A consumer venue tests the source credentials server-side.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const resolved = await ivvyVenueContext(scoped.venueId)
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }

  try {
    const result = await testIvvyConnection(resolved.context)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof IvvyApiError) {
      const status = e.status >= 400 ? 502 : 422
      return NextResponse.json({ error: e.message, code: e.code }, { status })
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
