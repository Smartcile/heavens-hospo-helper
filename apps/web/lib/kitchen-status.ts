/**
 * Kitchen line status rules (#120) — the shared, Prisma-free brain behind the
 * worker pass. `WooOrderItem.kitchenStatus` already existed but nothing wrote
 * it; this is the single vocabulary for the per-line buttons, the qty counts
 * in the header and the "waiting too long" colour cue.
 *
 * The view is day-scoped and nothing resets: a line keeps its status until the
 * order is finalised, so yesterday's SERVED can never leak into today.
 */

export const KITCHEN_STATUSES = ['PENDING', 'COOKING', 'READY', 'SERVED'] as const
export type KitchenStatusValue = (typeof KITCHEN_STATUSES)[number]

/** A READY dish on the pass for more than this is being waited on too long. */
export const READY_WAIT_MINUTES = 5
/** A dish cooking for more than this is worth a second look. */
export const COOKING_WAIT_MINUTES = 20

export function isKitchenStatus(value: unknown): value is KitchenStatusValue {
  return typeof value === 'string' && (KITCHEN_STATUSES as readonly string[]).includes(value)
}

export type KitchenStatusTone = 'grey' | 'warning' | 'success'

/**
 * PENDING grey, COOKING amber, READY green, SERVED grey. Colour only in v1 —
 * a sound alert needs a user gesture on a shared, usually muted tablet.
 */
export function kitchenStatusTone(status: string): KitchenStatusTone {
  if (status === 'READY') return 'success'
  if (status === 'COOKING') return 'warning'
  return 'grey'
}

/** Plain-English label for the status. The buttons use COOK, not COOKING. */
export function kitchenStatusLabel(status: string): string {
  switch (status) {
    case 'COOKING':
      return 'COOKING'
    case 'READY':
      return 'READY'
    case 'SERVED':
      return 'SERVED'
    default:
      return 'TO COOK'
  }
}

export interface KitchenLineLike {
  id: string
  qty: number
  kitchenStatus: string
}

export interface KitchenCounts {
  pending: number
  cooking: number
  ready: number
  served: number
  /** Everything not yet READY or SERVED — what is still cooking. */
  outstanding: number
}

/**
 * Qty-weighted counts, deduped by line id: the kitchen payload repeats a line
 * once per table the order sits at, but the header must not triple.
 */
export function kitchenCounts(lines: readonly KitchenLineLike[]): KitchenCounts {
  const seen = new Set<string>()
  let pending = 0
  let cooking = 0
  let ready = 0
  let served = 0

  for (const line of lines) {
    if (seen.has(line.id)) continue
    seen.add(line.id)
    const qty = Number.isFinite(line.qty) ? line.qty : 0
    if (line.kitchenStatus === 'COOKING') cooking += qty
    else if (line.kitchenStatus === 'READY') ready += qty
    else if (line.kitchenStatus === 'SERVED') served += qty
    else pending += qty
  }

  return { pending, cooking, ready, served, outstanding: pending + cooking }
}

function toMillis(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

/** Whole minutes since the status was set — display elapsed only, never a clock time. */
export function waitingMinutes(
  statusAt: Date | string | number | null | undefined,
  now: Date | string | number = Date.now(),
): number | null {
  const at = toMillis(statusAt)
  const current = toMillis(now)
  if (at === null || current === null) return null
  return Math.max(0, Math.floor((current - at) / 60_000))
}

/**
 * Has a COOKING or READY line sat for longer than its threshold? PENDING and
 * SERVED never alert. Thresholds are strict (>), so exactly 5 minutes is not
 * yet late.
 */
export function isWaitingTooLong(
  status: string,
  statusAt: Date | string | number | null | undefined,
  now: Date | string | number = Date.now(),
): boolean {
  if (status !== 'READY' && status !== 'COOKING') return false
  const at = toMillis(statusAt)
  const current = toMillis(now)
  if (at === null || current === null) return false
  const limit = status === 'READY' ? READY_WAIT_MINUTES : COOKING_WAIT_MINUTES
  return current - at > limit * 60_000
}
