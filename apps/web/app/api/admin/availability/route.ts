import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { parseAvailabilityCutoff, requestTargetDates, resolveAvailabilityPresets, venueNow } from '@/lib/availability'
import {
  loadSeriesSummaries,
  mapAvailabilityEntry,
  mapEditRequest,
  parseRepeat,
  parseScope,
  saveAvailability,
} from '@/lib/availability.server'
import { isOperationalWorkProfile, operationalStaffWhere } from '@/lib/staff-profile'

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

type SessionLike = {
  user: { venueId: string; availableVenueIds: string[] }
}


// The admin availability page payload: venue staff, the range's entries +
// series, every pending row awaiting confirmation, and pending edit requests.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.view')
  if (denied) return denied

  const url = req.nextUrl
  const scoped = resolveScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.availability.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const startKey = url.searchParams.get('start') || formatDateKey(new Date())
  const endKey = url.searchParams.get('end') || startKey
  const start = new Date(`${startKey}T00:00:00Z`)
  const end = new Date(`${endKey}T23:59:59Z`)

  const [venue, staff, positions, rows, pendingRows, requests, leaveToProcessCount] = await Promise.all([
    prisma.venue.findUnique({
      where: { id: venueId },
      select: { availabilityPresets: true, availabilityCutoff: true, timezone: true },
    }),
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        employmentType: true,
        positions: { select: { position: { select: { id: true, name: true, colour: true } } } },
      },
      // #452: follow the Team → Staff custom order (then first name, last name).
      orderBy: [
        { sortOrder: { sort: 'asc', nulls: 'last' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
    }),
    prisma.position.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, colour: true, sortOrder: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.staffAvailability.findMany({
      where: { venueId, deletedAt: null, date: { gte: start, lte: end } },
      orderBy: [{ date: 'asc' }, { staffId: 'asc' }],
    }),
    prisma.staffAvailability.findMany({
      where: { venueId, deletedAt: null, status: 'PENDING' },
      orderBy: { date: 'asc' },
      take: 200,
    }),
    prisma.availabilityEditRequest.findMany({
      where: { venueId, deletedAt: null, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: 100,
    }),
    // #270 — approved time off that still has no paid / external-entry marker,
    // so the toolbar can badge the TIME OFF TO PROCESS list.
    prisma.staffAvailability.count({
      where: { venueId, deletedAt: null, timeOff: true, status: 'APPROVED', leaveProcessedAt: null },
    }),
  ])

  // Edit requests can target dates outside the visible range. Load the current
  // row for every target day too, so the review panel can show what is being
  // replaced (and UNLOCK & APPLY can unlock exactly those rows) instead of
  // "not in range". Deduped by staff + date against the in-range rows.
  const inRangeKeys = new Set(rows.map((r) => `${r.staffId}:${formatDateKey(r.date)}`))
  const requestedRows = new Map<string, { staffId: string; date: Date }>()
  for (const request of requests) {
    const targets = requestTargetDates(request.payload as { writeDates?: string[] | null; removeDates?: string[] | null } | null)
    const dates = targets.length > 0 ? targets : [formatDateKey(request.date)]
    for (const date of dates) {
      const key = `${request.staffId}:${date}`
      if (inRangeKeys.has(key) || requestedRows.has(key)) continue
      requestedRows.set(key, { staffId: request.staffId, date: new Date(`${date}T00:00:00Z`) })
    }
  }
  const requestRows = requestedRows.size
    ? await prisma.staffAvailability.findMany({
        where: { venueId, deletedAt: null, OR: [...requestedRows.values()] },
      })
    : []
  const entries = [...rows]
  const seen = new Set(entries.map((r) => r.id))
  for (const row of requestRows) {
    if (seen.has(row.id)) continue
    entries.push(row)
    seen.add(row.id)
  }

  const seriesIds = [...entries, ...pendingRows, ...requests]
    .map((r) => r.seriesId)
    .filter((x): x is string => !!x)
  const series = await loadSeriesSummaries(staff.map((s) => s.id), seriesIds)
  // The venue-local clock for the cut-off warning chips. Spec is to reuse the
  // exact computation the worker save gate uses (`venueNow`), so the admin view
  // and the phone agree on whether a week is past its deadline.
  const now = venueNow(venue?.timezone || 'Pacific/Auckland')

  return NextResponse.json({
    venueId,
    // Venue-local today (not UTC) — the grid must mark the correct day even when
    // the venue timezone is ahead of the server/viewer.
    today: formatDateKey(getTodayDate(venue?.timezone || 'Pacific/Auckland')),
    cutoff: parseAvailabilityCutoff(venue?.availabilityCutoff),
    nowMinutes: now.minutes,
    staff: staff.map((s) => ({
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      employmentType: s.employmentType,
      positions: s.positions.map((sp) => ({
        id: sp.position.id,
        name: sp.position.name,
        colour: sp.position.colour,
      })),
    })),
    positions,
    entries: entries.map(mapAvailabilityEntry),
    series,
    presets: resolveAvailabilityPresets(venue?.availabilityPresets, 'ADMIN'),
    queue: {
      pending: pendingRows.map(mapAvailabilityEntry),
      requests: requests.map(mapEditRequest),
    },
    leaveToProcessCount,
  })
}

// Admin override: write availability for a staff member directly (past/locked
// and approved days included — the manager is the authority here). Always
// stamped APPROVED.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as {
    staffId?: string
    venueId?: string
    date?: string
    availability?: unknown
    repeat?: unknown
    scope?: unknown
    seriesId?: string | null
    lock?: boolean
    lockReason?: string | null
    confirmOverlap?: boolean
    overlapAction?: unknown
    confirmUnlock?: boolean
    unlockOnly?: boolean
  } | null

  const scopedVenue = requireScopedVenueId(session, req, typeof body?.venueId === 'string' ? body.venueId : null)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: scopedVenue.error === 'VENUE_REQUIRED' ? 400 : 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'team.availability.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId
  if (!body?.staffId) return NextResponse.json({ error: 'staffId is required' }, { status: 400 })
  if (!body.date || !DATE_KEY.test(body.date)) return NextResponse.json({ error: 'PICK A DAY' }, { status: 400 })

  const staff = await prisma.staff.findFirst({
    where: { id: body.staffId, venueId, deletedAt: null },
    select: { id: true, workProfile: true },
  })
  if (!staff) return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404 })
  if (!isOperationalWorkProfile(staff.workProfile)) {
    return NextResponse.json({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' }, { status: 400 })
  }

  const out = await saveAvailability(
    {
      staffId: body.staffId,
      venueId,
      dateKey: body.date,
      raw: body.availability,
      repeat: parseRepeat(body.repeat),
      scope: parseScope(body.scope),
      seriesId: typeof body.seriesId === 'string' && body.seriesId ? body.seriesId : null,
      reason: null,
      lockById: body.lock === true ? session.user.id : null,
      lockReason: typeof body.lockReason === 'string' ? body.lockReason.trim() || null : null,
      confirmOverlap: body.confirmOverlap === true,
      overlapAction: body.overlapAction === 'MERGE' || body.overlapAction === 'KEEP_BOTH' ? body.overlapAction : null,
      confirmUnlock: body.confirmUnlock === true,
      unlockOnly: body.unlockOnly === true,
      actorId: session.user.id,
    },
    { todayKey: formatDateKey(new Date()), lockDays: 0, bypass: true, canMerge: true },
  )

  if ('error' in out) {
    return NextResponse.json(
      { error: out.error, ...(out.locked ? { locked: out.locked } : {}) },
      { status: out.locked ? 409 : 400 },
    )
  }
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
    return NextResponse.json({ mode: 'UNLOCKED', unlocked: out.unlocked })
  }
  return NextResponse.json({ mode: out.mode, skipped: out.skipped })
}
