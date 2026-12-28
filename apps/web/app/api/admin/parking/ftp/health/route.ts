import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpContextFlags, ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import {
  runFtpHealthCheck,
  runFtpHealthChecksForVenue,
} from '@/lib/ftp-health.server'
import { ftpHealthForVenue } from '@/lib/ftp-health-state.server'

// Manual 4-hour health checks. BROWSER is read-only; FULL submits a real test
// claim and consumes a slot, so it needs an explicit confirmation flag.

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  // Manual health runs are owner-only (cron probes the source once) (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const mode = body.mode === 'FULL' ? 'FULL' : body.mode === 'BROWSER' ? 'BROWSER' : undefined
  if (mode === 'FULL' && body.confirm !== true) {
    return NextResponse.json(
      { error: 'FULL CHECK USES A REAL PARKING SLOT — CONFIRM TO CONTINUE' },
      { status: 422 },
    )
  }

  const typeId = typeof body.typeId === 'string' ? body.typeId : ''
  const results = typeId
    ? [
        await runFtpHealthCheck({
          venueId: effectiveVenueId,
          typeId,
          mode,
          force: true,
        }),
      ].filter((result): result is NonNullable<typeof result> => Boolean(result))
    : await runFtpHealthChecksForVenue({ venueId: effectiveVenueId, mode, force: true })

  return NextResponse.json({
    results,
    health: await ftpHealthForVenue(effectiveVenueId),
    ...ftpContextFlags(ctx),
  })
}
