import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  createGooglePacingState,
  hasDecryptableGoogleToken,
  listGoogleAccountsAndLocations,
  recordGoogleConnectorFailure,
} from '@/lib/feedback-google-api.server'

// Google Business Profile account/location picker (#617). Uses the venue's
// connected token (refreshing through the budgeted client if needed) and
// returns only non-secret picker data; one location is explicitly saved via
// PUT /api/admin/feedback/google/connection.

function failureStatus(code: string, budget: boolean): number {
  if (budget) return 429
  if (code === 'AUTH' || code === 'CONFIG') return 409
  return 502
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const row = await prisma.feedbackConnector.findUnique({
    where: { venueId_source: { venueId, source: 'GOOGLE' } },
  })
  if (
    !row ||
    row.deletedAt ||
    (!row.googleConnectedAt && !row.googleAccessToken && !row.googleRefreshToken)
  ) {
    return NextResponse.json(
      { error: 'GOOGLE ACCOUNT IS NOT CONNECTED - CONNECT GOOGLE FIRST' },
      { status: 409 },
    )
  }

  const now = new Date()
  if (!hasDecryptableGoogleToken(row)) {
    const failure = {
      ok: false as const,
      code: 'AUTH' as const,
      error: 'NOT AUTHORISED - RECONNECT GOOGLE',
      needsReconnect: true,
    }
    await recordGoogleConnectorFailure({ connector: row, now, failure })
    return NextResponse.json({ error: failure.error, code: failure.code }, { status: 409 })
  }

  const outcome = await listGoogleAccountsAndLocations({
    row,
    now,
    pacing: createGooglePacingState(),
  })
  if (!outcome.ok) {
    await recordGoogleConnectorFailure({ connector: row, now, failure: outcome.failure })
    const status = failureStatus(outcome.failure.code, Boolean(outcome.failure.budget))
    return NextResponse.json(
      {
        error: outcome.failure.error,
        code: outcome.failure.code,
        ...(outcome.failure.budget
          ? {
              budget: {
                scope: outcome.failure.budget.scope,
                window: outcome.failure.budget.windowKey,
                used: outcome.failure.budget.used,
                limit: outcome.failure.budget.limit,
              },
            }
          : {}),
      },
      { status },
    )
  }

  return NextResponse.json({
    venueId,
    accounts: outcome.accounts,
    locations: outcome.locations,
  })
}
