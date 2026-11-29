// Server half of the FTP slot-capacity maths. Prisma work lives here; the pure
// rules live in `parking-capacity.ts`.
//
// ONE pool per type: a member, EVENT_PIN, ADMIN_PIN and guest-entry claim all
// consume the same app-side slots, so every query below deliberately has NO
// credentialKind filter. Adding one would split the pool and undercount the
// cars actually parked.

import { prisma, type FtpParkingType } from '@hospo-ops/db'
import {
  ACTIVE_CLAIM_STATUSES,
  claimSlotState,
  type CapacityClaim,
  type ClaimSlotState,
} from './parking-capacity'

export type { CapacityClaim } from './parking-capacity'

/** A type row trimmed to what the counter needs. */
export type CapacityType = Pick<
  FtpParkingType,
  'id' | 'venueId' | 'durationMinutes' | 'slotLimit'
>

const FALLBACK_MINUTES = 240

function durationOf(type: CapacityType): number {
  return type.durationMinutes > 0 ? type.durationMinutes : FALLBACK_MINUTES
}

/**
 * Load the claim rows that can occupy a slot for the given types, in one query.
 * The window is the longest type duration so each type can apply its own.
 */
export async function loadCapacityClaimsForTypes(
  types: CapacityType[],
  now = new Date(),
): Promise<Map<string, CapacityClaim[]>> {
  const byType = new Map<string, CapacityClaim[]>()
  if (types.length === 0) return byType

  const maxDuration = Math.max(...types.map(durationOf))
  const since = new Date(now.getTime() - maxDuration * 60_000)

  const rows = await prisma.ftpClaim.findMany({
    where: {
      venueId: types[0].venueId,
      typeId: { in: types.map((type) => type.id) },
      deletedAt: null,
      status: { in: [...ACTIVE_CLAIM_STATUSES] },
      createdAt: { gte: since },
    },
    select: { typeId: true, createdAt: true, status: true },
  })

  for (const row of rows) {
    if (!row.typeId) continue
    const list = byType.get(row.typeId) ?? []
    list.push({ createdAt: row.createdAt, status: row.status })
    byType.set(row.typeId, list)
  }
  return byType
}

export function slotStateFromClaims(
  type: CapacityType,
  claims: CapacityClaim[],
  now = new Date(),
): ClaimSlotState {
  return claimSlotState({
    claims,
    durationMinutes: type.durationMinutes,
    limit: type.slotLimit,
    now,
  })
}

/** The shared-pool usage for one type. */
export async function slotStateForType(
  type: CapacityType,
  now = new Date(),
): Promise<ClaimSlotState> {
  const claims = await loadCapacityClaimsForTypes([type], now)
  return slotStateFromClaims(type, claims.get(type.id) ?? [], now)
}

/** The shared-pool usage for every type, one query total. */
export async function slotStatesForTypes(
  types: CapacityType[],
  now = new Date(),
): Promise<Map<string, ClaimSlotState>> {
  const claims = await loadCapacityClaimsForTypes(types, now)
  return new Map(
    types.map((type) => [type.id, slotStateFromClaims(type, claims.get(type.id) ?? [], now)]),
  )
}

export interface SlotLimitRefusalArgs {
  venueId: string
  type: Pick<FtpParkingType, 'id' | 'name' | 'claimCode'>
  memberId: string | null
  membershipNumber: string | null
  credentialKind: string
  message?: string
}

/**
 * Audit row for a refusal that never reached vPermit. No plate is stored (the
 * request is refused before a plate is accepted) and the row never counts
 * towards capacity, so demand is measured without consuming a slot.
 */
export async function recordSlotLimitRefusal(
  args: SlotLimitRefusalArgs,
): Promise<string> {
  const row = await prisma.ftpClaim.create({
    data: {
      venueId: args.venueId,
      typeId: args.type.id,
      typeName: args.type.name,
      memberId: args.memberId,
      membershipNumber: args.membershipNumber,
      credentialKind: args.credentialKind,
      licensePlate: null,
      claimCode: args.type.claimCode,
      status: 'SLOT_LIMIT',
      message: args.message ?? 'THIS PARKING TYPE IS FULL',
    },
  })
  return row.id
}
