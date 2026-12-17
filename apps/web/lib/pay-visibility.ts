// Hidden pay visibility (#453) — pure, Prisma-free, client-safe.
//
// A staff member marked `payHidden` keeps their real hourly rate in every
// calculation (totals, labour cost, SPLH, payroll period totals), but viewers
// who are neither ADMIN nor explicitly granted `team.payroll.viewhidden` never
// receive that person's rate or rate-derived per-person amounts. Role default
// rates (`Position.hourlyRate`) are configuration and stay visible.

/** Explicit elevated grant that reveals and toggles hidden pay. */
export const HIDDEN_PAY_PERMISSION_KEY = 'team.payroll.viewhidden'

/** True when this viewer must not see the person's pay figures. */
export function isPayHiddenFromViewer(
  payHidden: boolean | null | undefined,
  canViewHiddenPay: boolean,
): boolean {
  return payHidden === true && !canViewHiddenPay
}

/** Whether this person's pay figures may be shown to the viewer. */
export function isPayVisibleToViewer(
  payHidden: boolean | null | undefined,
  canViewHiddenPay: boolean,
): boolean {
  return !isPayHiddenFromViewer(payHidden, canViewHiddenPay)
}

export interface StaffPayFields {
  hourlyRate: number | null
  positions?: { hourlyRate: number | null }[]
}

/** Null the base rate and per-position overrides for a hidden person. */
export function stripStaffPayFields<T extends StaffPayFields>(staff: T, hide: boolean): T {
  if (!hide) return staff
  return {
    ...staff,
    hourlyRate: null,
    ...(Array.isArray(staff.positions)
      ? {
          positions: staff.positions.map((position) => ({
            ...position,
            hourlyRate: null,
          })),
        }
      : {}),
  } as T
}

export interface RosterStaffPayFields {
  hourlyRate: number | null
  positions: { rate: number | null }[]
}

/** Null the base rate and resolved per-role rates in a roster staff row. */
export function stripRosterStaffPayFields<T extends RosterStaffPayFields>(
  staff: T,
  hide: boolean,
): T {
  if (!hide) return staff
  return {
    ...staff,
    hourlyRate: null,
    positions: staff.positions.map((position) => ({ ...position, rate: null })),
  }
}

export interface PayrollEntryPayFields {
  hourlyRate?: number | null
  totalPay?: number | null
  grossPay?: number | null
  holidayPay?: number | null
  paye?: number | null
  accLevy?: number | null
  kiwiSaverEmployee?: number | null
  kiwiSaverEmployer?: number | null
  studentLoan?: number | null
  netPay?: number | null
  employerCost?: number | null
  breakdown?: unknown
  payHidden?: boolean
  staff?: { hourlyRate?: number | null } & Record<string, unknown>
}

/**
 * Hide a hidden person's individual payroll figures and payslip lines from an
 * unauthorised viewer. Hours stay; period/grand totals are calculated from the
 * real entries before this runs. The `payHidden` marker lets the UI explain the
 * dashes instead of showing a misleading zero.
 */
export function stripPayrollEntryPay<T extends PayrollEntryPayFields>(entry: T, hide: boolean): T {
  if (!hide) return entry
  return {
    ...entry,
    hourlyRate: null,
    totalPay: null,
    grossPay: null,
    holidayPay: null,
    paye: null,
    accLevy: null,
    kiwiSaverEmployee: null,
    kiwiSaverEmployer: null,
    studentLoan: null,
    netPay: null,
    employerCost: null,
    breakdown: null,
    payHidden: true,
    ...(entry.staff && typeof entry.staff === 'object'
      ? { staff: { ...entry.staff, hourlyRate: null } }
      : {}),
  } as T
}
