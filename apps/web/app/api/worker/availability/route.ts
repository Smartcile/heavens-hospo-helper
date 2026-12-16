import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { keyOfDay } from '@/lib/date-nav'
import { resolveAvailabilityPresets, parseAvailabilityCutoff, venueNow, WORKER_EDIT_SCOPES } from '@/lib/availability'
import {
  loadPendingRequests,
  loadSeriesSummaries,
  mapAvailabilityEntry,
  parseRepeat,
  parseScope,
  saveAvailability,
} from '@/lib/availability.server'

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

function venueTodayKey(timezone?: string | null): string {
  return formatDateKey(getTodayDate(timezone ?? undefined))
}

// The worker's own availability: employment type (drives the casual UNSET
// hint), the venue's lock-out + quick-pick presets, every entry in range,
// series summaries and any pending edit requests the worker has filed.
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.availability.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const url = req.nextUrl
  const startKey = url.searchParams.get('start') || keyOfDay(new Date())
  const endKey = url.searchParams.get('end') || startKey
  const start = new Date(`${startKey}T00:00:00Z`)
  const end = new Date(`${endKey}T23:59:59Z`)

  const [staff, venue, rows] = await Promise.all([
    prisma.staff.findUnique({
      where: { id: session.staffId },
      select: { employmentType: true },
    }),
    prisma.venue.findUnique({
      where: { id: session.venueId },
      select: { availabilityLockDays: true, availabilityCutoff: true, timezone: true, availabilityPresets: true },
    }),
    prisma.staffAvailability.findMany({
      where: { staffId: session.staffId, deletedAt: null, date: { gte: start, lte: end } },
      orderBy: { date: 'asc' },
    }),
  ])

  const entries = rows.map(mapAvailabilityEntry)
  const seriesIds = rows.map((r) => r.seriesId).filter((x): x is string => !!x)
  const [series, requests] = await Promise.all([
    loadSeriesSummaries([session.staffId], seriesIds),
    loadPendingRequests(session.staffId, startKey, endKey),
  ])

  return NextResponse.json({
    employmentType: staff?.employmentType ?? null,
    lockDays: venue?.availabilityLockDays ?? 0,
    cutoff: parseAvailabilityCutoff(venue?.availabilityCutoff),
    today: venueTodayKey(venue?.timezone),
    presets: resolveAvailabilityPresets(venue?.availabilityPresets, 'WORKER'),
    entries,
    series,
    requests,
  })
}

// Save availability for a day / weekly series (workers edit, they do not
// clear). Changing a day whose row a manager has APPROVED files an edit
// request instead of touching it; past and locked days are protected
// server-side.
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.availability.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null) as {
    date?: string
    availability?: unknown
    repeat?: unknown
    scope?: unknown
    seriesId?: string | null
    reason?: string | null
    confirmOverlap?: boolean
    overlapAction?: unknown
    confirmUnlock?: boolean
  } | null

  const dateKey = body?.date
  if (!dateKey || !DATE_KEY.test(dateKey)) {
    return NextResponse.json({ error: 'PICK A DAY' }, { status: 400 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { availabilityLockDays: true, availabilityCutoff: true, timezone: true },
  })
  const now = venueNow(venue?.timezone)

  // FROM edits are anchored on the clicked day and must never reach backwards.
  if (dateKey < now.key) {
    return NextResponse.json({ error: 'THAT DAY IS IN THE PAST' }, { status: 400 })
  }

  const out = await saveAvailability(
    {
      staffId: session.staffId,
      venueId: session.venueId,
      dateKey,
      raw: body?.availability,
      repeat: parseRepeat(body?.repeat),
      scope: parseScope(body?.scope),
      seriesId: typeof body?.seriesId === 'string' && body.seriesId ? body.seriesId : null,
      reason: typeof body?.reason === 'string' ? body.reason : null,
      confirmOverlap: body?.confirmOverlap === true,
      // A worker may take over or cancel; MERGE stays with a manager.
      overlapAction: body?.overlapAction === 'KEEP_BOTH' ? 'KEEP_BOTH' : null,
      // Workers never unlock a manager's lock.
      confirmUnlock: false,
    },
    {
      todayKey: now.key,
      lockDays: venue?.availabilityLockDays ?? 0,
      cutoff: parseAvailabilityCutoff(venue?.availabilityCutoff),
      nowMinutes: now.minutes,
      bypass: false,
      // Workers may edit one day (THIS, which detaches it) or the series from
      // the clicked day onwards (FROM). ALL is excluded — a stale client that
      // sends it is clamped to THIS rather than widening the edit.
      allowedScopes: WORKER_EDIT_SCOPES,
      canMerge: false,
    },
  )

  if ('error' in out) return NextResponse.json({ error: out.error }, { status: 400 })
  if (out.mode === 'CONFLICT') {
    return NextResponse.json(
      {
        error: 'OVERLAPPING SERIES',
        conflicts: out.conflicts,
        takeoverDates: out.takeoverDates,
        locked: out.locked,
        needs: out.needs,
      },
      { status: 409 },
    )
  }
  if (out.mode === 'UNLOCKED') {
    // Workers never unlock; keep the union exhaustive for the JSON shape.
    return NextResponse.json({ mode: 'UNLOCKED', unlocked: out.unlocked })
  }
  return NextResponse.json({
    mode: out.mode,
    requestId: out.mode === 'REQUEST' ? out.requestId : null,
    skipped: out.skipped,
  })
}
