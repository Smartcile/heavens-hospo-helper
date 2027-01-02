import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { normaliseWindows } from '@/lib/availability'
import { loadRosterWeekMetrics } from '@/lib/roster-metrics.server'
import { resolveStaffRate } from '@/lib/staff-rate'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripRosterStaffPayFields } from '@/lib/pay-visibility'
import { loadVenueClosedDays } from '@/lib/closed-days.server'

// The week grid payload for the Roster Editor: staff (with rates, positions,
// departments), their shifts (with position colours), approved time-off that
// blocks days, and the Budget module's daily REVENUE allocations for the
// "Budgeted Sales" footer. The shift/rate/summary read is shared with meeting
// metrics through `lib/roster-metrics.server.ts` (Phase 0 of #269).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.view')
  if (denied) return denied

  const url = req.nextUrl
  // ?venueId= is a request, not a grant: a manager only reads their active
  // venue and an admin only reads a venue they can access (#326/B3).
  const scoped = requireScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const startKey = url.searchParams.get('start') || formatDateKey(new Date())
  const endKey = url.searchParams.get('end') || startKey
  const start = new Date(`${startKey}T00:00:00Z`)
  const end = new Date(`${endKey}T23:59:59Z`)
  const canSeeHiddenPay = await canViewHiddenPay(session, venueId)

  const [staff, availability, metrics, closures] = await Promise.all([
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        hourlyRate: true,
        payHidden: true,
        employmentType: true,
        minHoursPerWeek: true,
        wantedHoursPerWeek: true,
        targetHoursPerWeek: true,
        department: { select: { name: true } },
        positions: {
          select: {
            positionId: true,
            hourlyRate: true,
            position: { select: { id: true, name: true, colour: true, hourlyRate: true } },
          },
        },
      },
      // #452: follow the Team → Staff custom order (then first name, last name).
      orderBy: [
        { sortOrder: { sort: 'asc', nulls: 'last' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
    }),
    prisma.staffAvailability.findMany({
      where: { venueId, deletedAt: null, date: { gte: start, lte: end } },
    }),
    loadRosterWeekMetrics(venueId, start, end),
    loadVenueClosedDays(venueId, start, end),
  ])
  // Roster-deselected operational closures show nothing extra on the roster.
  const closedDays = closures.filter((closure) => closure.areas.roster)

  // Approved time-off (the unified availability calendar) blocks day cells.
  const blockedDays: Record<string, string[]> = {} // staffId -> date keys
  for (const a of availability) {
    if (!a.timeOff || a.status !== 'APPROVED') continue
    const key = formatDateKey(a.date)
    blockedDays[a.staffId] = [...(blockedDays[a.staffId] ?? []), key]
  }

  // Declared availability overlays the grid: staffId → dateKey → entry.
  const availabilityByStaff: Record<string, Record<string, {
    id: string
    type: string
    isAllDay: boolean
    startTime: string | null
    endTime: string | null
    windows: { type: string; startTime: string; endTime: string }[]
    status: string
    timeOff: boolean
    notes: string | null
  }>> = {}
  for (const a of availability) {
    const day = formatDateKey(a.date)
    availabilityByStaff[a.staffId] = availabilityByStaff[a.staffId] ?? {}
    availabilityByStaff[a.staffId][day] = {
      id: a.id,
      type: a.type,
      isAllDay: a.isAllDay,
      startTime: a.startTime,
      endTime: a.endTime,
      windows: a.isAllDay ? [] : normaliseWindows(a.segments ?? []),
      status: a.status,
      timeOff: a.timeOff,
      notes: a.notes,
    }
  }

  const hiddenStaffIds = new Set<string>()
  const staffRows = staff.map((s) => {
    const payHidden = s.payHidden === true
    const hide = isPayHiddenFromViewer(payHidden, canSeeHiddenPay)
    if (hide) hiddenStaffIds.add(s.id)
    const row = {
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      payHidden,
      payVisible: !hide,
      hourlyRate: s.hourlyRate,
      employmentType: s.employmentType,
      minHoursPerWeek: s.minHoursPerWeek,
      wantedHoursPerWeek: s.wantedHoursPerWeek,
      targetHoursPerWeek: s.targetHoursPerWeek,
      departmentName: s.department?.name ?? null,
      positions: s.positions.map((sp) => ({
        id: sp.position.id,
        name: sp.position.name,
        colour: sp.position.colour,
        rate: resolveStaffRate({
          staffPositionRate: sp.hourlyRate,
          positionRate: sp.position.hourlyRate,
          staffRate: s.hourlyRate,
        }),
      })),
    }
    return stripRosterStaffPayFields(row, hide)
  })

  // Server-computed totals always use real rates (hidden people included in
  // the aggregate summary and role totals). A hidden person's own cost is
  // withheld from unauthorised viewers; their hours stay.
  const staffTotals: Record<string, { hours: number; cost: number | null; shiftCount: number }> = {}
  for (const [staffId, total] of Object.entries(metrics.staffTotals)) {
    staffTotals[staffId] = {
      hours: total.hours,
      cost: hiddenStaffIds.has(staffId) ? null : total.cost,
      shiftCount: total.shiftCount,
    }
  }

  return NextResponse.json({
    staff: staffRows,
    shifts: metrics.shifts,
    blockedDays,
    availability: availabilityByStaff,
    budgetedSalesByDate: metrics.budgetedSalesByDate,
    summary: metrics.summary,
    staffTotals,
    positionTotals: metrics.positionTotals,
    closedDays,
  })
}
