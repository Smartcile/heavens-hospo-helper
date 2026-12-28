import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { cleanFeedbackLine, dayKeyToDate, isValidDayKey } from '@/lib/feedback'
import { parseGoogleResourceId } from '@/lib/feedback-google-api'
import {
  createGooglePacingState,
  revokeGoogleToken,
} from '@/lib/feedback-google-api.server'
import { decryptSecret } from '@/lib/secret-encryption.server'
import { feedbackConnectorView } from '@/lib/feedback-sync.server'

// Google Business Profile connection mapping + disconnect (#617).
//   PUT    — explicitly save the venue's chosen account/location (+ optional
//            syncFromDate YYYY-MM-DD and apiEnabled toggle).
//   DELETE — clear encrypted tokens + mapping and best-effort revoke; never
//            deletes FeedbackItem rows or the GOOGLE connector/public URL fallback.

async function readJsonBody(req: NextRequest): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  return body as Record<string, unknown>
}

function resolveVenueId(session: Session, req: NextRequest, body: Record<string, unknown> | null) {
  const requested =
    typeof body?.venueId === 'string'
      ? body.venueId
      : req.nextUrl.searchParams.get('venueId')
  return requireScopedVenueId(session, req, requested)
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const body = await readJsonBody(req)
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const accountId = parseGoogleResourceId(body.accountId, 'accounts')
  const locationId = parseGoogleResourceId(body.locationId, 'locations')
  if (!accountId || !locationId) {
    return NextResponse.json(
      { error: 'GOOGLE ACCOUNT AND LOCATION IDS MUST BE NUMERIC' },
      { status: 400 },
    )
  }

  let syncFromDateData: Date | null | undefined
  if (Object.prototype.hasOwnProperty.call(body, 'syncFromDate') && body.syncFromDate !== undefined) {
    const raw = body.syncFromDate
    if (raw === null || raw === '') {
      syncFromDateData = null
    } else if (typeof raw === 'string' && isValidDayKey(raw.trim())) {
      syncFromDateData = dayKeyToDate(raw.trim())
    } else {
      return NextResponse.json(
        { error: 'SYNC FROM DATE MUST BE YYYY-MM-DD' },
        { status: 400 },
      )
    }
  }

  if (body.apiEnabled !== undefined && typeof body.apiEnabled !== 'boolean') {
    return NextResponse.json({ error: 'API ENABLED MUST BE A BOOLEAN' }, { status: 400 })
  }

  const scoped = resolveVenueId(session, req, body)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const existing = await prisma.feedbackConnector.findUnique({
    where: { venueId_source: { venueId, source: 'GOOGLE' } },
  })
  if (
    !existing ||
    existing.deletedAt ||
    (!existing.googleConnectedAt && !existing.googleAccessToken && !existing.googleRefreshToken)
  ) {
    return NextResponse.json(
      { error: 'CONNECT GOOGLE BEFORE SAVING A LOCATION' },
      { status: 409 },
    )
  }

  const mappingChanged =
    existing.googleAccountId !== accountId || existing.googleLocationId !== locationId
  const providedLocationName =
    typeof body.locationName === 'string'
      ? cleanFeedbackLine(body.locationName, 200) || null
      : undefined
  const locationName =
    providedLocationName !== undefined
      ? providedLocationName
      : mappingChanged
        ? null
        : existing.googleLocationName ?? null
  const apiEnabled =
    typeof body.apiEnabled === 'boolean'
      ? body.apiEnabled
      : existing.googleApiEnabled === true

  const data: Record<string, unknown> = {
    googleAccountId: accountId,
    googleLocationId: locationId,
    googleLocationName: locationName,
    googleApiEnabled: apiEnabled,
    ...(syncFromDateData !== undefined ? { googleSyncFromDate: syncFromDateData } : {}),
    ...(mappingChanged
      ? {
          lastError: null,
          lastStatus: null,
          consecutiveFailures: 0,
          nextAttemptAt: null,
          googleBackfillPageToken: null,
          googleBackfillSkip: 0,
          googleBackfillStopAfterPage: false,
        }
      : {}),
  }

  const row = await prisma.feedbackConnector.update({
    where: { id: existing.id },
    data,
  })
  return NextResponse.json({ venueId, connector: feedbackConnectorView('GOOGLE', row) })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const body = await readJsonBody(req)
  const scoped = resolveVenueId(session, req, body)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const existing = await prisma.feedbackConnector.findUnique({
    where: { venueId_source: { venueId, source: 'GOOGLE' } },
  })
  if (!existing || existing.deletedAt) {
    return NextResponse.json({
      venueId,
      disconnected: true,
      connector: feedbackConnectorView('GOOGLE', null),
    })
  }

  const now = new Date()
  const token =
    decryptSecret(existing.googleRefreshToken) ?? decryptSecret(existing.googleAccessToken)
  if (token) {
    try {
      await revokeGoogleToken({
        connectorId: existing.id,
        token,
        now,
        pacing: createGooglePacingState(),
      })
    } catch {
      // Best-effort revoke: local disconnect must still complete.
    }
  }

  const row = await prisma.feedbackConnector.update({
    where: { id: existing.id },
    data: {
      googleAccessToken: null,
      googleRefreshToken: null,
      googleTokenExpiresAt: null,
      googleConnectedAt: null,
      googleAccountId: null,
      googleLocationId: null,
      googleLocationName: null,
      googleApiEnabled: false,
      googleBackfillPageToken: null,
      googleBackfillSkip: 0,
      googleBackfillStopAfterPage: false,
      lastError: null,
      lastStatus: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
    },
  })
  return NextResponse.json({
    venueId,
    disconnected: true,
    connector: feedbackConnectorView('GOOGLE', row),
  })
}
