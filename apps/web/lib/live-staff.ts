// Live staff-on-floor widget brain (#369).
//
// Pure and Prisma-free: `lib/live-staff.server.ts` does the DB/vendor reads and
// the route shapes the response. Everything here is deterministic with an
// injected `now` + venue timezone so the widget, route and tests agree on:
// - clocked-in people (elapsed/paid hours + estimated cost),
// - today's PUBLISHED roster (LATE / NO_SHOW / OUTSIDE ROSTER flags),
// - rostered vs actual hours/cost, variance, labour % of sales,
// - clerk sales matched to staff by SwiftPOS id (SPLH = attributed sales /
//   actual paid hours) and the unlinked-clerk count.
//
// Wage fields are stripped server-side at the resolved venue by
// `stripLiveStaffView` — never CSS-hidden in the browser.

import { resolveStaffRate } from './staff-rate'
import { shiftPaidHours } from './roster-math'
import { localDateKey, localTimeParts, zonedTimeToUtc } from './weather'

/** A clock-in later than shift start + this grace is flagged LATE. */
export const LIVE_STAFF_LATE_GRACE_MINUTES = 10
const GRACE_MS = LIVE_STAFF_LATE_GRACE_MINUTES * 60_000
const HOUR_MS = 3_600_000

export type LiveStaffShiftFlag = 'LATE' | 'NO_SHOW'
export type LiveStaffClockFlag = 'OUTSIDE_ROSTER'

export type LiveStaffPosStatus =
  | 'OK'
  | 'NO_ACCESS'
  | 'NOT_CONNECTED'
  | 'IDENTITY_BLOCKED'
  | 'AUTH_FAILED'
  | 'UNAVAILABLE'

export interface LiveStaffAccess {
  clocks: boolean
  roster: boolean
  wages: boolean
  pos: boolean
  staff: boolean
}

export const LIVE_STAFF_ALL_ACCESS: LiveStaffAccess = {
  clocks: true,
  roster: true,
  wages: true,
  pos: true,
  staff: true,
}

export const LIVE_STAFF_NO_ACCESS: LiveStaffAccess = {
  clocks: false,
  roster: false,
  wages: false,
  pos: false,
  staff: false,
}

export interface LiveStaffClockedRow {
  id: string
  staffId: string
  name: string
  role: string | null
  /** ISO clock-in instant. */
  clockInAt: string
  /** Venue-local clock-in `HH:mm`. */
  clockInLocal: string
  elapsedHours: number
  paidHours: number
  /** Wage fields — omitted by `stripLiveStaffView` without team.payroll.view. */
  hourlyRate?: number | null
  estimatedCost?: number | null
  flags: LiveStaffClockFlag[]
}

export interface LiveStaffRosterRow {
  id: string
  staffId: string
  name: string
  role: string | null
  startTime: string
  endTime: string
  paidHours: number
  /** Wage fields — omitted by `stripLiveStaffView` without team.payroll.view. */
  hourlyRate?: number | null
  plannedCost?: number | null
  flags: LiveStaffShiftFlag[]
}

export interface LiveStaffTotals {
  rosteredHours?: number
  rosteredCost?: number | null
  actualHours?: number
  actualCost?: number | null
  varianceHours?: number
  varianceCost?: number | null
  labourPercent?: number | null
}

export interface LiveStaffSalesRow {
  clerkId: string
  label: string
  staffId: string
  staffName: string
  gross: number
  net: number
  receipts: number
  splh: number | null
}

export interface LiveStaffSales {
  /** Full clerk-sales total from the report `totals` (else sum of rows). */
  gross: number
  net: number
  receipts: number
  /** Sales attributed to staff linked by `Staff.swiftPosId`. */
  attributedGross: number
  truncated: boolean
  fetchedAt: string | null
  /** Attributed sales ÷ actual paid hours today (null when hours = 0). */
  splh: number | null
  rows: LiveStaffSalesRow[]
}

export interface LiveStaffView {
  venueId: string
  venueName: string
  /** Venue-local YYYY-MM-DD. */
  date: string
  timezone: string
  generatedAt: string
  /** Original POS vendor read time (preserved across cache hits). */
  fetchedAt: string | null
  posStatus: LiveStaffPosStatus
  posMessage?: string | null
  access: LiveStaffAccess
  clockedIn: LiveStaffClockedRow[]
  roster: LiveStaffRosterRow[]
  totals: LiveStaffTotals
  sales: LiveStaffSales | null
  unlinkedClerks?: number
}

export interface LiveStaffPositionRef {
  positionId: string
  hourlyRate?: number | null
  positionRate?: number | null
  positionName?: string | null
}

export interface LiveStaffPerson {
  id: string
  firstName: string
  lastName: string
  hourlyRate?: number | null
  swiftPosId?: string | null
  positions?: LiveStaffPositionRef[]
}

export interface LiveStaffPositionInput {
  name?: string | null
  hourlyRate?: number | null
}

export interface LiveStaffClockInput {
  id: string
  staffId: string
  positionId?: string | null
  clockIn: Date | string | number
  clockOut?: Date | string | number | null
  isActive?: boolean | null
  breaksMinutes?: number | null
  staff?: LiveStaffPerson | null
  position?: LiveStaffPositionInput | null
}

export interface LiveStaffShiftInput {
  id: string
  staffId: string
  positionId?: string | null
  startTime: string
  endTime: string
  breakMinutes?: number | null
  status?: string | null
  staff?: LiveStaffPerson | null
  position?: LiveStaffPositionInput | null
}

export interface LiveStaffClerkSaleInput {
  clerkId: string
  label: string
  gross: number
  net: number
  receipts: number
}

export interface LiveStaffSalesInput {
  rows: LiveStaffClerkSaleInput[]
  totals?: { gross?: number | null; net?: number | null; receipts?: number | null } | null
  truncated?: boolean
  fetchedAt?: string | null
}

export interface LiveStaffClerkInput {
  clerkId: string
  name: string
}

export interface BuildLiveStaffInput {
  venueId: string
  venueName: string
  now: Date | string | number
  timezone?: string | null
  clocks?: LiveStaffClockInput[]
  shifts?: LiveStaffShiftInput[]
  staff?: LiveStaffPerson[]
  sales?: LiveStaffSalesInput | null
  lookups?: LiveStaffClerkInput[] | null
  access?: LiveStaffAccess
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function safeNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function nextDateKey(dayKey: string): string {
  const [year, month, day] = dayKey.split('-').map(Number)
  return new Date(Date.UTC(year, (month || 1) - 1, (day || 1) + 1)).toISOString().slice(0, 10)
}

function parseTimeMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return hours * 60 + minutes
}

function shiftWindow(
  dayKey: string,
  startTime: string,
  endTime: string,
  timezone: string,
): { startMs: number; endMs: number } | null {
  const startMinutes = parseTimeMinutes(startTime)
  const endMinutes = parseTimeMinutes(endTime)
  if (startMinutes === null || endMinutes === null) return null
  const start = zonedTimeToUtc(dayKey, startTime, timezone)
  const endKey = endMinutes < startMinutes ? nextDateKey(dayKey) : dayKey
  const end = zonedTimeToUtc(endKey, endTime, timezone)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd
}

function fullName(person: LiveStaffPerson | null | undefined): string {
  if (!person) return ''
  return `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim()
}

function formatLocalClock(atMs: number, timezone: string): string {
  const parts = localTimeParts(atMs, timezone)
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
}

function rateForStaff(
  staff: LiveStaffPerson | null | undefined,
  positionId: string | null | undefined,
  inlinePositionRate: number | null | undefined,
): number | null {
  const matched = positionId
    ? staff?.positions?.find((position) => position.positionId === positionId)
    : undefined
  const positionRate = matched?.positionRate ?? (positionId ? (inlinePositionRate ?? null) : null)
  return resolveStaffRate({
    staffPositionRate: matched?.hourlyRate ?? null,
    positionRate,
    staffRate: staff?.hourlyRate ?? null,
  })
}

function roleNameFor(
  staff: LiveStaffPerson | null | undefined,
  positionId: string | null | undefined,
  inlineName: string | null | undefined,
): string | null {
  const name = inlineName?.trim()
  if (name) return name
  const matched = positionId
    ? staff?.positions?.find((position) => position.positionId === positionId)
    : undefined
  return matched?.positionName?.trim() || null
}

/**
 * Paid milliseconds from one session clipped to [windowStart, windowEnd).
 * The session's clocked breaks are allocated proportionally across the clipped
 * part so a session crossing venue-local midnight does not push yesterday's
 * breaks into today.
 */
function paidMsInWindow(
  startMs: number,
  endMs: number,
  breaksMinutes: number,
  windowStartMs: number,
  windowEndMs: number,
): number {
  const totalMs = endMs - startMs
  if (!(totalMs > 0)) return 0
  const clipStart = Math.max(startMs, windowStartMs)
  const clipEnd = Math.min(endMs, windowEndMs)
  if (!(clipEnd > clipStart)) return 0
  const breakMs = Math.min(Math.max(0, breaksMinutes) * 60_000, totalMs)
  const clippedBreakMs = breakMs * ((clipEnd - clipStart) / totalMs)
  return Math.max(0, clipEnd - clipStart - clippedBreakMs)
}

export function buildLiveStaffView(input: BuildLiveStaffInput): LiveStaffView {
  const timezone = input.timezone?.trim() || 'Pacific/Auckland'
  const nowDate = toDate(input.now) ?? new Date()
  const nowMs = nowDate.getTime()
  const dayKey = localDateKey(nowMs, timezone)
  const dayStartMs = zonedTimeToUtc(dayKey, '00:00', timezone).getTime()
  const dayEndMs = zonedTimeToUtc(nextDateKey(dayKey), '00:00', timezone).getTime()

  const staffById = new Map<string, LiveStaffPerson>()
  const mergeStaff = (person: LiveStaffPerson | null | undefined) => {
    if (!person) return
    const existing = staffById.get(person.id)
    if (!existing) {
      staffById.set(person.id, {
        ...person,
        positions: person.positions ? [...person.positions] : undefined,
      })
      return
    }
    staffById.set(person.id, {
      ...existing,
      firstName: existing.firstName || person.firstName,
      lastName: existing.lastName || person.lastName,
      hourlyRate: existing.hourlyRate ?? person.hourlyRate ?? null,
      swiftPosId: existing.swiftPosId ?? person.swiftPosId ?? null,
      positions: existing.positions ?? person.positions,
    })
  }
  for (const person of input.staff ?? []) mergeStaff(person)
  for (const clock of input.clocks ?? []) mergeStaff(clock.staff)
  for (const shift of input.shifts ?? []) mergeStaff(shift.staff)

  interface SessionInfo {
    clock: LiveStaffClockInput
    staffId: string
    staff: LiveStaffPerson | undefined
    start: Date
    startMs: number
    endMs: number
    active: boolean
    breaksMinutes: number
    rate: number | null
    paidMsInDay: number
  }

  const sessions: SessionInfo[] = []
  const staffActualMs = new Map<string, number>()
  for (const clock of input.clocks ?? []) {
    const start = toDate(clock.clockIn)
    if (!start) continue
    const clockOut = toDate(clock.clockOut)
    const active =
      clockOut === null && (clock.isActive === undefined || clock.isActive === null || clock.isActive === true)
    const endMs = clockOut ? clockOut.getTime() : nowMs
    const startMs = start.getTime()
    const breaksMinutes = Math.max(0, safeNumber(clock.breaksMinutes))
    const staff = staffById.get(clock.staffId) ?? clock.staff ?? undefined
    const rate = rateForStaff(staff, clock.positionId, clock.position?.hourlyRate)
    const paidMsInDay = paidMsInWindow(startMs, endMs, breaksMinutes, dayStartMs, dayEndMs)
    sessions.push({
      clock,
      staffId: clock.staffId,
      staff,
      start,
      startMs,
      endMs,
      active,
      breaksMinutes,
      rate,
      paidMsInDay,
    })
    staffActualMs.set(clock.staffId, (staffActualMs.get(clock.staffId) ?? 0) + paidMsInDay)
  }

  const sessionsByStaff = new Map<string, SessionInfo[]>()
  for (const session of sessions) {
    const list = sessionsByStaff.get(session.staffId) ?? []
    list.push(session)
    sessionsByStaff.set(session.staffId, list)
  }

  interface ShiftInfo {
    shift: LiveStaffShiftInput
    staffId: string
    staff: LiveStaffPerson | undefined
    startMs: number
    endMs: number
    paidHours: number
    rate: number | null
    plannedCostRaw: number | null
  }

  const shiftInfos: ShiftInfo[] = []
  for (const shift of input.shifts ?? []) {
    // Defensive: only PUBLISHED shifts count even if a caller passes drafts.
    if (shift.status && shift.status !== 'PUBLISHED') continue
    const window = shiftWindow(dayKey, shift.startTime, shift.endTime, timezone)
    if (!window) continue
    const staff = staffById.get(shift.staffId) ?? shift.staff ?? undefined
    const paid = shiftPaidHours({
      id: shift.id,
      staffId: shift.staffId,
      date: dayKey,
      startTime: shift.startTime,
      endTime: shift.endTime,
      breakMinutes: shift.breakMinutes ?? 0,
      positionId: shift.positionId ?? null,
    })
    const paidHours = Number.isFinite(paid) && paid > 0 ? paid : 0
    const rate = rateForStaff(staff, shift.positionId, shift.position?.hourlyRate)
    shiftInfos.push({
      shift,
      staffId: shift.staffId,
      staff,
      startMs: window.startMs,
      endMs: window.endMs,
      paidHours,
      rate,
      plannedCostRaw: rate === null ? null : paidHours * rate,
    })
  }

  const roster: LiveStaffRosterRow[] = shiftInfos
    .map((info) => {
      const staffSessions = sessionsByStaff.get(info.staffId) ?? []
      const overlapping = staffSessions.filter((session) =>
        overlaps(session.startMs, session.endMs, info.startMs, info.endMs),
      )
      const flags: LiveStaffShiftFlag[] = []
      if (overlapping.length > 0) {
        const earliest = overlapping.reduce((min, session) =>
          session.startMs < min.startMs ? session : min,
        )
        if (earliest.startMs > info.startMs + GRACE_MS) flags.push('LATE')
      } else if (nowMs >= info.startMs + GRACE_MS) {
        flags.push('NO_SHOW')
      }
      const role = roleNameFor(info.staff, info.shift.positionId, info.shift.position?.name)
      return {
        id: info.shift.id,
        staffId: info.staffId,
        name: fullName(info.staff) || 'UNKNOWN',
        role,
        startTime: info.shift.startTime,
        endTime: info.shift.endTime,
        paidHours: info.paidHours,
        hourlyRate: info.rate,
        plannedCost: info.plannedCostRaw === null ? null : round2(info.plannedCostRaw),
        flags,
      }
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name))

  const clockedIn: LiveStaffClockedRow[] = sessions
    .filter((session) => session.active)
    .sort((a, b) => a.startMs - b.startMs)
    .map((session) => {
      const elapsedMs = Math.max(0, nowMs - session.startMs)
      const breaksMs = session.breaksMinutes * 60_000
      const paidMs = Math.max(0, elapsedMs - breaksMs)
      const staff = session.staff ?? staffById.get(session.staffId)
      const staffShifts = shiftInfos.filter((info) => info.staffId === session.staffId)
      const overlapsAny = staffShifts.some((info) =>
        overlaps(session.startMs, nowMs, info.startMs, info.endMs),
      )
      const flags: LiveStaffClockFlag[] = overlapsAny ? [] : ['OUTSIDE_ROSTER']
      const role = roleNameFor(staff, session.clock.positionId, session.clock.position?.name)
      return {
        id: session.clock.id,
        staffId: session.staffId,
        name: fullName(staff) || 'UNKNOWN',
        role,
        clockInAt: session.start.toISOString(),
        clockInLocal: formatLocalClock(session.startMs, timezone),
        elapsedHours: round2(elapsedMs / HOUR_MS),
        paidHours: round2(paidMs / HOUR_MS),
        hourlyRate: session.rate,
        estimatedCost: session.rate === null ? null : round2((paidMs / HOUR_MS) * session.rate),
        flags,
      }
    })

  const rosteredHoursRaw = shiftInfos.reduce((sum, info) => sum + info.paidHours, 0)
  const rosteredCostRaw = shiftInfos.reduce((sum, info) => sum + (info.plannedCostRaw ?? 0), 0)
  const actualHoursRaw = sessions.reduce((sum, session) => sum + session.paidMsInDay / HOUR_MS, 0)
  const actualCostRaw = sessions.reduce(
    (sum, session) => sum + (session.paidMsInDay / HOUR_MS) * (session.rate ?? 0),
    0,
  )

  let sales: LiveStaffSales | null = null
  if (input.sales) {
    const allRows = Array.isArray(input.sales.rows) ? input.sales.rows : []
    const byCode = new Map<string, LiveStaffPerson[]>()
    for (const person of staffById.values()) {
      const code = person.swiftPosId?.trim()
      if (!code) continue
      const key = code.toUpperCase()
      const list = byCode.get(key) ?? []
      list.push(person)
      byCode.set(key, list)
    }
    const matchedRows: LiveStaffSalesRow[] = []
    for (const row of allRows) {
      const clerkId = String(row.clerkId ?? '').trim()
      if (!clerkId) continue
      const candidates = byCode.get(clerkId.toUpperCase()) ?? []
      // Duplicate swiftPosId on several staff is reported as unattributed,
      // never silently attributed to one person.
      if (candidates.length !== 1) continue
      const person = candidates[0]
      const staffHours = (staffActualMs.get(person.id) ?? 0) / HOUR_MS
      const gross = round2(safeNumber(row.gross))
      matchedRows.push({
        clerkId,
        label: row.label ?? '',
        staffId: person.id,
        staffName: fullName(person) || person.id,
        gross,
        net: round2(safeNumber(row.net)),
        receipts: safeNumber(row.receipts),
        splh: staffHours > 0 ? round2(gross / staffHours) : null,
      })
    }
    matchedRows.sort((a, b) => b.gross - a.gross || a.label.localeCompare(b.label))
    const gross =
      input.sales.totals?.gross !== undefined && input.sales.totals?.gross !== null
        ? round2(safeNumber(input.sales.totals.gross))
        : round2(allRows.reduce((sum, row) => sum + safeNumber(row.gross), 0))
    const net =
      input.sales.totals?.net !== undefined && input.sales.totals?.net !== null
        ? round2(safeNumber(input.sales.totals.net))
        : round2(allRows.reduce((sum, row) => sum + safeNumber(row.net), 0))
    const receipts =
      input.sales.totals?.receipts !== undefined && input.sales.totals?.receipts !== null
        ? safeNumber(input.sales.totals.receipts)
        : allRows.reduce((sum, row) => sum + safeNumber(row.receipts), 0)
    const attributedGross = round2(matchedRows.reduce((sum, row) => sum + row.gross, 0))
    sales = {
      gross,
      net,
      receipts,
      attributedGross,
      truncated: input.sales.truncated === true,
      fetchedAt: input.sales.fetchedAt ?? null,
      splh: actualHoursRaw > 0 ? round2(attributedGross / actualHoursRaw) : null,
      rows: matchedRows,
    }
  }

  const totals: LiveStaffTotals = {
    rosteredHours: round2(rosteredHoursRaw),
    rosteredCost: round2(rosteredCostRaw),
    actualHours: round2(actualHoursRaw),
    actualCost: round2(actualCostRaw),
    varianceHours: round2(actualHoursRaw - rosteredHoursRaw),
    varianceCost: round2(actualCostRaw - rosteredCostRaw),
    labourPercent:
      sales && sales.gross > 0 ? round2((actualCostRaw / sales.gross) * 100) : null,
  }

  let unlinkedClerks: number | undefined
  if (Array.isArray(input.lookups)) {
    const linkedCodes = new Set<string>()
    for (const person of staffById.values()) {
      const code = person.swiftPosId?.trim()
      if (code) linkedCodes.add(code.toUpperCase())
    }
    unlinkedClerks = input.lookups.filter((clerk) => {
      const id = String(clerk.clerkId ?? '').trim().toUpperCase()
      return id !== '' && !linkedCodes.has(id)
    }).length
  }

  const view: LiveStaffView = {
    venueId: input.venueId,
    venueName: input.venueName,
    date: dayKey,
    timezone,
    generatedAt: nowDate.toISOString(),
    fetchedAt: input.sales?.fetchedAt ?? null,
    posStatus: sales ? 'OK' : 'NOT_CONNECTED',
    access: input.access ?? { ...LIVE_STAFF_ALL_ACCESS },
    clockedIn,
    roster,
    totals,
    sales,
  }
  if (unlinkedClerks !== undefined) view.unlinkedClerks = unlinkedClerks
  return view
}

/**
 * Remove every section/field the viewer is not permitted to see. The route
 * calls this server-side at the resolved venue so wages never reach the
 * browser for a viewer without team.payroll.view.
 *
 * - team.clocks.view  → clocked-in rows + actual/variance/labour totals
 * - team.roster.view  → roster rows + rostered totals
 * - team.payroll.view → hourly rates, estimated/planned/actual cost, variance $,
 *                       labour %
 * - ops.inventory.view → POS sales/SPLH section
 * - team.staff.view   → unlinked clerk count
 */
export function stripLiveStaffView(view: LiveStaffView, access: LiveStaffAccess): LiveStaffView {
  const clockedIn: LiveStaffClockedRow[] = access.clocks
    ? view.clockedIn.map((row) => {
        const base: LiveStaffClockedRow = {
          id: row.id,
          staffId: row.staffId,
          name: row.name,
          role: row.role,
          clockInAt: row.clockInAt,
          clockInLocal: row.clockInLocal,
          elapsedHours: row.elapsedHours,
          paidHours: row.paidHours,
          flags: [...row.flags],
        }
        if (access.wages) {
          base.hourlyRate = row.hourlyRate ?? null
          base.estimatedCost = row.estimatedCost ?? null
        }
        return base
      })
    : []

  const roster: LiveStaffRosterRow[] = access.roster
    ? view.roster.map((row) => {
        const base: LiveStaffRosterRow = {
          id: row.id,
          staffId: row.staffId,
          name: row.name,
          role: row.role,
          startTime: row.startTime,
          endTime: row.endTime,
          paidHours: row.paidHours,
          flags: [...row.flags],
        }
        if (access.wages) {
          base.hourlyRate = row.hourlyRate ?? null
          base.plannedCost = row.plannedCost ?? null
        }
        return base
      })
    : []

  const totals: LiveStaffTotals = {}
  if (access.roster) totals.rosteredHours = view.totals.rosteredHours ?? 0
  if (access.roster && access.wages) totals.rosteredCost = view.totals.rosteredCost ?? null
  if (access.clocks) totals.actualHours = view.totals.actualHours ?? 0
  if (access.clocks && access.wages) totals.actualCost = view.totals.actualCost ?? null
  if (access.roster && access.clocks) totals.varianceHours = view.totals.varianceHours ?? 0
  if (access.roster && access.clocks && access.wages) {
    totals.varianceCost = view.totals.varianceCost ?? null
  }
  if (access.wages && access.clocks && access.pos && view.sales !== null) {
    totals.labourPercent = view.totals.labourPercent ?? null
  }

  const sales: LiveStaffSales | null =
    access.pos && view.sales
      ? {
          gross: view.sales.gross,
          net: view.sales.net,
          receipts: view.sales.receipts,
          attributedGross: view.sales.attributedGross,
          truncated: view.sales.truncated,
          fetchedAt: view.sales.fetchedAt,
          splh: view.sales.splh,
          rows: view.sales.rows.map((row) => ({
            clerkId: row.clerkId,
            label: row.label,
            staffId: row.staffId,
            staffName: row.staffName,
            gross: row.gross,
            net: row.net,
            receipts: row.receipts,
            splh: row.splh,
          })),
        }
      : null

  const out: LiveStaffView = {
    venueId: view.venueId,
    venueName: view.venueName,
    date: view.date,
    timezone: view.timezone,
    generatedAt: view.generatedAt,
    fetchedAt: view.fetchedAt,
    posStatus: access.pos ? view.posStatus : 'NO_ACCESS',
    access: { ...access },
    clockedIn,
    roster,
    totals,
    sales,
  }
  if (access.pos && view.posMessage) out.posMessage = view.posMessage
  if (access.staff && typeof view.unlinkedClerks === 'number') {
    out.unlinkedClerks = view.unlinkedClerks
  }
  return out
}

// ── Client-side response parsing ─────────────────────────────────────────────

export type LiveStaffFeedResult =
  | { status: 'OK'; view: LiveStaffView }
  | { status: 'NEEDS_VENUE'; message: string }
  | { status: 'NO_ACCESS' }
  | { status: 'ERROR'; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function errorText(value: unknown, fallback: string): string {
  const message = text(value)
  return message || fallback
}

function normaliseSales(raw: unknown): LiveStaffSales | null {
  if (!isRecord(raw)) return null
  const rows: LiveStaffSalesRow[] = Array.isArray(raw.rows)
    ? raw.rows.flatMap((entry) => {
        if (!isRecord(entry)) return []
        return [
          {
            clerkId: text(entry.clerkId),
            label: text(entry.label),
            staffId: text(entry.staffId),
            staffName: text(entry.staffName),
            gross: num(entry.gross),
            net: num(entry.net),
            receipts: num(entry.receipts),
            splh: numOrNull(entry.splh),
          },
        ]
      })
    : []
  return {
    gross: num(raw.gross),
    net: num(raw.net),
    receipts: num(raw.receipts),
    attributedGross: num(raw.attributedGross),
    truncated: raw.truncated === true,
    fetchedAt: typeof raw.fetchedAt === 'string' && raw.fetchedAt.trim() ? raw.fetchedAt : null,
    splh: numOrNull(raw.splh),
    rows,
  }
}

function normaliseLiveStaffView(o: Record<string, unknown>): LiveStaffView {
  const accessRaw = isRecord(o.access) ? o.access : {}
  const access: LiveStaffAccess = {
    clocks: accessRaw.clocks === true,
    roster: accessRaw.roster === true,
    wages: accessRaw.wages === true,
    pos: accessRaw.pos === true,
    staff: accessRaw.staff === true,
  }
  const clockedIn: LiveStaffClockedRow[] = Array.isArray(o.clockedIn)
    ? o.clockedIn.flatMap((entry, index) => {
        if (!isRecord(entry)) return []
        const row: LiveStaffClockedRow = {
          id: text(entry.id) || `clock-${index}`,
          staffId: text(entry.staffId),
          name: text(entry.name),
          role: typeof entry.role === 'string' && entry.role.trim() ? entry.role.trim() : null,
          clockInAt: text(entry.clockInAt),
          clockInLocal: text(entry.clockInLocal),
          elapsedHours: num(entry.elapsedHours),
          paidHours: num(entry.paidHours),
          flags: Array.isArray(entry.flags)
            ? entry.flags.filter((flag): flag is LiveStaffClockFlag => flag === 'OUTSIDE_ROSTER')
            : [],
        }
        if ('hourlyRate' in entry) row.hourlyRate = numOrNull(entry.hourlyRate)
        if ('estimatedCost' in entry) row.estimatedCost = numOrNull(entry.estimatedCost)
        return [row]
      })
    : []
  const roster: LiveStaffRosterRow[] = Array.isArray(o.roster)
    ? o.roster.flatMap((entry, index) => {
        if (!isRecord(entry)) return []
        const row: LiveStaffRosterRow = {
          id: text(entry.id) || `shift-${index}`,
          staffId: text(entry.staffId),
          name: text(entry.name),
          role: typeof entry.role === 'string' && entry.role.trim() ? entry.role.trim() : null,
          startTime: text(entry.startTime),
          endTime: text(entry.endTime),
          paidHours: num(entry.paidHours),
          flags: Array.isArray(entry.flags)
            ? entry.flags.filter(
                (flag): flag is LiveStaffShiftFlag => flag === 'LATE' || flag === 'NO_SHOW',
              )
            : [],
        }
        if ('hourlyRate' in entry) row.hourlyRate = numOrNull(entry.hourlyRate)
        if ('plannedCost' in entry) row.plannedCost = numOrNull(entry.plannedCost)
        return [row]
      })
    : []
  const totalsRaw = isRecord(o.totals) ? o.totals : {}
  const totals: LiveStaffTotals = {}
  if ('rosteredHours' in totalsRaw) totals.rosteredHours = num(totalsRaw.rosteredHours)
  if ('rosteredCost' in totalsRaw) totals.rosteredCost = numOrNull(totalsRaw.rosteredCost)
  if ('actualHours' in totalsRaw) totals.actualHours = num(totalsRaw.actualHours)
  if ('actualCost' in totalsRaw) totals.actualCost = numOrNull(totalsRaw.actualCost)
  if ('varianceHours' in totalsRaw) totals.varianceHours = num(totalsRaw.varianceHours)
  if ('varianceCost' in totalsRaw) totals.varianceCost = numOrNull(totalsRaw.varianceCost)
  if ('labourPercent' in totalsRaw) totals.labourPercent = numOrNull(totalsRaw.labourPercent)

  const rawStatus = text(o.posStatus).toUpperCase()
  const posStatus: LiveStaffPosStatus =
    rawStatus === 'OK' ||
    rawStatus === 'NO_ACCESS' ||
    rawStatus === 'NOT_CONNECTED' ||
    rawStatus === 'IDENTITY_BLOCKED' ||
    rawStatus === 'AUTH_FAILED' ||
    rawStatus === 'UNAVAILABLE'
      ? rawStatus
      : 'UNAVAILABLE'

  const view: LiveStaffView = {
    venueId: text(o.venueId),
    venueName: text(o.venueName),
    date: text(o.date),
    timezone: text(o.timezone) || 'Pacific/Auckland',
    generatedAt: text(o.generatedAt),
    fetchedAt: typeof o.fetchedAt === 'string' && o.fetchedAt.trim() ? o.fetchedAt : null,
    posStatus,
    access,
    clockedIn,
    roster,
    totals,
    sales: normaliseSales(o.sales),
  }
  if (typeof o.posMessage === 'string' && o.posMessage.trim()) view.posMessage = o.posMessage.trim()
  if (typeof o.unlinkedClerks === 'number' && Number.isFinite(o.unlinkedClerks)) {
    view.unlinkedClerks = o.unlinkedClerks
  }
  return view
}

/**
 * Classify a response from `GET /api/admin/dashboard/live-staff`:
 * 200 view, `needsVenue` / `VENUE_REQUIRED` → NEEDS_VENUE, 401/403 → NO_ACCESS,
 * everything else → ERROR. A malformed 200 is an ERROR (never a fake empty view).
 */
export function parseLiveStaffResponse(status: number, body: unknown): LiveStaffFeedResult {
  if (status === 401 || status === 403) return { status: 'NO_ACCESS' }
  const o = isRecord(body) ? body : null
  if (
    o &&
    (o.needsVenue === true ||
      o.code === 'VENUE_REQUIRED' ||
      o.reason === 'SELECT_VENUE')
  ) {
    return {
      status: 'NEEDS_VENUE',
      message: errorText(o.error, 'SELECT A VENUE IN THE LEFT PANEL'),
    }
  }
  if (status === 200 && o) {
    return { status: 'OK', view: normaliseLiveStaffView(o) }
  }
  return {
    status: 'ERROR',
    message: errorText(o?.error, 'COULD NOT LOAD LIVE STAFF'),
  }
}
