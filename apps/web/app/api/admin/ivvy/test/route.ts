import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ivvyErrorInfo } from '@/lib/ivvy'
import { ivvyVenueContext, testIvvyConnection } from '@/lib/ivvy.server'

// TEST CONNECTION — identity check via `getVenueList`. Reads only; no config is
// changed. A consumer venue tests the source credentials server-side.
//
// The WHOLE handler is wrapped: a throw in the session/guard/venue lookup (or
// the test itself) must still answer JSON. The previous version only wrapped
// `testIvvyConnection`, so anything else escaped as an opaque platform 502.
export async function POST(req: NextRequest) {
  try {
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
    if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.view'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const resolved = await ivvyVenueContext(scoped.venueId)
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    }

    const result = await testIvvyConnection(resolved.context)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    // Duck-typed on purpose: an `IvvyApiError` from a second module copy fails
    // `instanceof`. A 4xx app error (connection off, missing credentials, the
    // key cannot see the venue) keeps its status; an upstream/transport
    // failure is a 502 with iVvy's specificCode in `code`.
    const info = ivvyErrorInfo(e)
    const upstream = info.status === 0 || info.code != null
    const status = !upstream && info.status >= 400 && info.status < 500 ? info.status : 502
    console.error('[ivvy] TEST CONNECTION failed', {
      status: info.status,
      code: info.code,
      message: info.message,
    })
    return NextResponse.json({ error: info.message, code: info.code }, { status })
  }
}
