import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId, requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  CONNECTOR_SOURCES,
  CONNECTOR_SOURCE_INFO,
  CONNECTOR_UNOFFICIAL_NOTICE,
  RESDIARY_CSV_ONLY_NOTE,
  connectorConfigUrl,
  isConnectorSource,
  validateConnectorSettings,
} from '@/lib/feedback-connectors'
import { feedbackConnectorView } from '@/lib/feedback-sync.server'

// Per-venue feedback source connectors (#539).
//   GET  — configured connectors (DISHCULT/GOOGLE/TRIPADVISOR) + recent
//          SyncLog FEEDBACK runs, venue-scoped.
//   PUT  — save one connector's profile URL + enabled flag. Public URLs only;
//          HTTPS + per-source host allowlist. RESDIARY stays CSV-only.
// Both routes reuse the existing `feedback.inbox.import` grant.

function serialiseRun(run: {
  id: string
  status: string
  message: string
  detail: unknown
  externalId: string | null
  createdAt: Date
}) {
  return {
    id: run.id,
    status: run.status,
    message: run.message,
    detail: run.detail ?? null,
    externalId: run.externalId,
    createdAt: run.createdAt.toISOString(),
  }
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

  const [rows, recentRuns] = await Promise.all([
    prisma.feedbackConnector.findMany({
      where: { venueId, deletedAt: null, source: { in: [...CONNECTOR_SOURCES] } },
    }),
    prisma.syncLog.findMany({
      where: { venueId, entity: 'FEEDBACK', deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        status: true,
        message: true,
        detail: true,
        externalId: true,
        createdAt: true,
      },
    }),
  ])

  const bySource = new Map(rows.map((row) => [row.source, row]))
  const connectors = CONNECTOR_SOURCES.map((source) =>
    feedbackConnectorView(source, bySource.get(source) ?? null),
  )

  return NextResponse.json({
    venueId,
    canEdit: true,
    connectors,
    sources: CONNECTOR_SOURCES.map((source) => CONNECTOR_SOURCE_INFO[source]),
    resdiary: { csvOnly: true, note: RESDIARY_CSV_ONLY_NOTE },
    notice: CONNECTOR_UNOFFICIAL_NOTICE,
    recentRuns: recentRuns.map(serialiseRun),
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const sourceRaw = String(body.source ?? '').trim().toUpperCase()
  if (sourceRaw === 'RESDIARY') {
    return NextResponse.json({ error: RESDIARY_CSV_ONLY_NOTE }, { status: 400 })
  }
  if (!isConnectorSource(sourceRaw)) {
    return NextResponse.json({ error: 'UNKNOWN CONNECTOR SOURCE' }, { status: 400 })
  }
  const source = sourceRaw
  const isEnabled = body.isEnabled === true

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const existing = await prisma.feedbackConnector.findUnique({
    where: { venueId_source: { venueId, source } },
  })
  // A connected + mapped Google Business Profile API can run without a public
  // URL; the URL stays visible as the public-page fallback.
  const allowEmptyUrlWhenEnabled =
    source === 'GOOGLE' &&
    Boolean(
      existing &&
        existing.googleApiEnabled === true &&
        existing.googleLocationId &&
        (existing.googleConnectedAt || existing.googleAccessToken || existing.googleRefreshToken),
    )
  const checked = validateConnectorSettings(source, body.url, isEnabled, allowEmptyUrlWhenEnabled)
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 })

  const previousUrl = existing ? connectorConfigUrl(existing.config) : null
  const urlChanged = (previousUrl ?? '') !== (checked.url ?? '')
  const data = {
    config: checked.url
      ? ({ url: checked.url } as unknown as Prisma.InputJsonValue)
      : Prisma.DbNull,
    isEnabled,
    deletedAt: null,
    ...(urlChanged
      ? {
          consecutiveFailures: 0,
          nextAttemptAt: null,
          lastError: null,
          lastStatus: null,
          lastResult: Prisma.DbNull,
        }
      : {}),
  }

  const row = await prisma.feedbackConnector.upsert({
    where: { venueId_source: { venueId, source } },
    create: { venueId, source, ...data },
    update: data,
  })

  return NextResponse.json({ venueId, connector: feedbackConnectorView(source, row) })
}
