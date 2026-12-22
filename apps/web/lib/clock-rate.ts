// Payroll-identical clock role rate preview (#580). Pure and Prisma-free.
//
// Mirrors `lib/payroll.ts` `rateForPosition`: only a role the staff member
// holds as a StaffPosition row resolves a role rate (per-person override →
// Position default → Staff base). Without that row payroll pays the session at
// the staff member's base rate — even when the Position itself has a default
// hourlyRate.

import { resolveStaffRate } from '@/lib/staff-rate'

export interface StaffPositionRateRow {
  positionId: string
  hourlyRate: number | null
}

export interface ClockRolePreview {
  positionId: string | null
  positionName: string | null
  rate: number | null
  /** True when the staff member holds a StaffPosition row for this role. */
  held: boolean
}

export interface ClockRoleOption {
  id: string
  name: string
  rate: number | null
  held: boolean
}

/** Preview the paid role + rate for a clock role selection. */
export function previewClockRole(args: {
  positionId: string | null
  positionName: string | null
  positionRate: number | null
  staffPositions: readonly StaffPositionRateRow[]
  staffRate: number | null
}): ClockRolePreview {
  const positionId = args.positionId ?? null
  const staffPosition = positionId
    ? args.staffPositions.find((row) => row.positionId === positionId)
    : undefined
  const held = Boolean(staffPosition)
  const rate = staffPosition
    ? resolveStaffRate({
        staffPositionRate: staffPosition.hourlyRate,
        positionRate: args.positionRate,
        staffRate: args.staffRate,
      })
    : resolveStaffRate({ staffRate: args.staffRate })
  return {
    positionId,
    positionName: args.positionName ?? null,
    rate,
    held,
  }
}

/** Build the selectable role options for a set of positions, previewed per person. */
export function roleOptionsForPositions(args: {
  positions: readonly { id: string; name: string; hourlyRate: number | null }[]
  staffPositions: readonly StaffPositionRateRow[]
  staffRate: number | null
}): ClockRoleOption[] {
  return (args.positions ?? []).map((position) => {
    const preview = previewClockRole({
      positionId: position.id,
      positionName: position.name,
      positionRate: position.hourlyRate,
      staffPositions: args.staffPositions,
      staffRate: args.staffRate,
    })
    return {
      id: position.id,
      name: position.name,
      rate: preview.rate,
      held: preview.held,
    }
  })
}

/** Preview the base (no-role) rate for a person; null when no layer resolves. */
export function previewBaseRate(args: {
  staffPositions: readonly StaffPositionRateRow[]
  staffRate: number | null
}): number | null {
  return previewClockRole({
    positionId: null,
    positionName: null,
    positionRate: null,
    staffPositions: args.staffPositions,
    staffRate: args.staffRate,
  }).rate
}
