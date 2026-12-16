// Pure slot-capacity maths for the FTP 4-hour parking types.
//
// ONE pool per type: a member claim, an EVENT_PIN claim, an ADMIN_PIN claim and
// a guest-entry claim all occupy the same app-side slots. Do NOT add a
// credentialKind filter here — that would split the pool and undercount what is
// actually parked. The type's `durationMinutes` is the "set time": a car frees
// its slot after that many minutes, so capacity is always rolling.
//
// Prisma-free (the server half is `parking-capacity.server.ts`) so the kiosk,
// the admin list and the tests share one rule.

import { DEFAULT_FOUR_HOUR_MINUTES } from './ftp-settings'

export const SLOT_LIMIT_MIN = 1
export const SLOT_LIMIT_MAX = 9999

/**
 * A PENDING row reserves an in-flight slot (the browser is driving vPermit).
 * After this long it is treated as stale and the slot is freed, so a crashed
 * claim cannot block the carpark for the rest of the day.
 */
export const PENDING_RESERVE_MINUTES = 10

/** Statuses that can occupy a slot. Everything else (failed, already, soft
 *  limit, exhausted) never counts. */
export const ACTIVE_CLAIM_STATUSES = ['PENDING', 'CONFIRMED', 'MANUAL_CONFIRMED'] as const

export interface CapacityClaim {
  createdAt: Date | string
  /** Optional so a legacy caller without status still counts its rows. */
  status?: string | null
  /** Diagnostic only. The counter deliberately ignores the credential kind. */
  credentialKind?: string | null
}

export interface ClaimSlotInput {
  claims: CapacityClaim[]
  durationMinutes: number | null | undefined
  limit?: number | null
  now?: Date
}

export interface ClaimSlotState {
  used: number
  limit: number | null
  remaining: number | null
  full: boolean
  /** When the oldest occupied slot expires and a new car can enter. */
  nextFreeAt: Date | null
}

export interface ActiveSlotSession {
  createdAt: Date
  expiresAt: Date
  pending: boolean
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function durationOf(value: number | null | undefined): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FOUR_HOUR_MINUTES
}

export function normaliseSlotLimit(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return Math.min(SLOT_LIMIT_MAX, Math.max(SLOT_LIMIT_MIN, Math.round(n)))
}

function occupiesSlot(claim: CapacityClaim, now: Date, pendingSince: Date): boolean {
  const at = toDate(claim.createdAt)
  if (Number.isNaN(at.getTime())) return false
  if (claim.status == null) return true
  if (claim.status === 'CONFIRMED' || claim.status === 'MANUAL_CONFIRMED') return true
  if (claim.status === 'PENDING') return at.getTime() >= pendingSince.getTime() && at <= now
  return false
}

function activeClaims(input: ClaimSlotInput): Date[] {
  const now = input.now ?? new Date()
  const duration = durationOf(input.durationMinutes)
  const windowStart = now.getTime() - duration * 60_000
  const pendingSince = new Date(now.getTime() - PENDING_RESERVE_MINUTES * 60_000)

  return input.claims
    .filter((claim) => occupiesSlot(claim, now, pendingSince))
    .map((claim) => toDate(claim.createdAt))
    .filter((at) => at.getTime() > windowStart && at <= now)
    .sort((a, b) => a.getTime() - b.getTime())
}

/**
 * Rolling used/limit/remaining for one type. A null limit means no app limit
 * (vPermit is the hard authority); `remaining` is then unknown.
 */
export function claimSlotState(input: ClaimSlotInput): ClaimSlotState {
  const now = input.now ?? new Date()
  const duration = durationOf(input.durationMinutes)
  const active = activeClaims(input)
  const used = active.length
  const limit = normaliseSlotLimit(input.limit)
  const remaining = limit == null ? null : Math.max(0, limit - used)
  const full = limit != null && used >= limit

  // The slot frees when enough of the oldest sessions expire to get back under
  // the limit. When used === limit that is the oldest session; after a limit
  // reduction (used > limit) it is the (used - limit)-th oldest (0-based).
  const freeIndex =
    limit == null || active.length === 0
      ? 0
      : Math.max(0, Math.min(active.length - 1, used - limit))
  const nextFreeAt =
    full && active.length > 0
      ? new Date(active[freeIndex].getTime() + duration * 60_000)
      : null

  return { used, limit, remaining, full, nextFreeAt }
}

/**
 * The same rows as `claimSlotState`, with the expiry each one frees at and the
 * original row. Used by the live parking board (and by `claimSlotState`, so the
 * two cannot disagree). The claim is generic so the board keeps its plate and
 * credential fields without a second lookup.
 */
export function activeSlotSessions<T extends CapacityClaim>(
  input: Omit<ClaimSlotInput, 'claims'> & { claims: T[] },
): (ActiveSlotSession & { claim: T })[] {
  const now = input.now ?? new Date()
  const duration = durationOf(input.durationMinutes)
  const pendingSince = new Date(now.getTime() - PENDING_RESERVE_MINUTES * 60_000)

  return input.claims
    .filter((claim) => occupiesSlot(claim, now, pendingSince))
    .map((claim) => {
      const at = toDate(claim.createdAt)
      return {
        claim,
        createdAt: at,
        expiresAt: new Date(at.getTime() + duration * 60_000),
        pending: claim.status === 'PENDING',
      }
    })
    .filter(
      (session) =>
        !Number.isNaN(session.createdAt.getTime()) &&
        session.createdAt <= now &&
        session.expiresAt > now,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}
