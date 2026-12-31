// Issue #655 — pure boot-seed guard. Prisma-free and pure so both
// packages/db/prisma/seed.ts and vitest can import it.
//
// The boot entrypoint runs `db:seed` on every start. On a restored or real
// database the demo seed must not write anything: it would resurrect demo rows
// a restore wiped, and its fixed-id staff upserts would hit P2002 on
// `Staff.email` when a legacy `-0000-` staff row holds a `@demo.com` email.

export interface SeedStaffIdentity {
  readonly id: string
  readonly email: string
}

/**
 * Fixed seed staff identities (id + email). Shared with seed.ts so the guard's
 * conflict check and the seed's upserts cannot drift.
 */
export const SEED_STAFF = {
  admin: { id: '00000000-0000-0000-0000-000000000020', email: 'admin@demo.com' },
  boh: { id: '00000000-0000-0000-00d0-000000000021', email: 'boh@demo.com' },
  foh: { id: '00000000-0000-0000-00d0-000000000022', email: 'foh@demo.com' },
  hs: { id: '00000000-0000-0000-00d0-000000000023', email: 'hs@demo.com' },
  chef: { id: '00000000-0000-0000-00d0-000000000030', email: 'chef@demo.com' },
} as const satisfies Record<string, SeedStaffIdentity>

export const SEED_STAFF_IDENTITIES: readonly SeedStaffIdentity[] = Object.values(SEED_STAFF)

/** The `@demo.com` emails the demo seed owns. */
export const SEED_STAFF_EMAILS: readonly string[] = SEED_STAFF_IDENTITIES.map(
  (staff) => staff.email,
)

export interface SeedEmailRow {
  id: string
  email: string | null
  /** Soft-deleted rows still hold the unique email — never filter them out. */
  deletedAt?: Date | null
}

export interface SeedEmailConflict {
  id: string
  email: string
  /** The fixed seed id that owns this email. */
  seedId: string
}

/**
 * Detect Staff rows (live or soft-deleted) that hold a demo seed email on an id
 * other than its fixed seed id — e.g. a restored legacy `-0000-` row holding
 * `boh@demo.com` while the seed would insert `-00d0-`.
 */
export function findSeedEmailConflicts(staff: readonly SeedEmailRow[]): SeedEmailConflict[] {
  const seedIdByEmail = new Map<string, string>(
    SEED_STAFF_IDENTITIES.map((identity) => [identity.email, identity.id]),
  )
  const conflicts: SeedEmailConflict[] = []
  for (const row of staff) {
    if (!row.email) continue
    const seedId = seedIdByEmail.get(row.email)
    if (!seedId || seedId === row.id) continue
    conflicts.push({ id: row.id, email: row.email, seedId })
  }
  return conflicts
}

export type DemoSeedSkipReason = 'RESTORED' | 'REAL_VENUES' | 'SEED_EMAIL_CONFLICT'

export interface DemoSeedDecisionInput {
  /** `BackupSettings.restoredAt` for the global singleton, when set. */
  restoredAt: Date | string | null | undefined
  /** True when any live non-demo venue exists. */
  existingNonDemo: boolean
  /** From `findSeedEmailConflicts` over every Staff row (soft-deleted included). */
  seedEmailConflicts: readonly SeedEmailConflict[]
}

export type DemoSeedDecision =
  | {
      run: true
      reason: null
      message: null
      conflicts: readonly SeedEmailConflict[]
    }
  | {
      run: false
      reason: DemoSeedSkipReason
      message: string
      conflicts: readonly SeedEmailConflict[]
    }

const RESTORED_CLEAR_HINT =
  'clear BackupSettings.restoredAt (set it to NULL) to allow demo seeding again'

function conflictSummary(conflicts: readonly SeedEmailConflict[]): string {
  return conflicts
    .map((conflict) => `${conflict.email} on ${conflict.id} (expected ${conflict.seedId})`)
    .join(', ')
}

/**
 * Decide whether the boot demo seed should run. Returns a skip reason and log
 * line when it should not; callers must then return without writing anything.
 */
export function decideDemoSeed(input: DemoSeedDecisionInput): DemoSeedDecision {
  const conflicts = [...input.seedEmailConflicts]
  if (input.restoredAt) {
    return {
      run: false,
      reason: 'RESTORED',
      message: `[seed] skipped: RESTORED — ${RESTORED_CLEAR_HINT}.`,
      conflicts,
    }
  }
  if (input.existingNonDemo) {
    return {
      run: false,
      reason: 'REAL_VENUES',
      message:
        '[seed] skipped: REAL_VENUES — a live non-demo venue exists; demo seeding only runs on a fresh or demo-only database.',
      conflicts,
    }
  }
  if (conflicts.length > 0) {
    return {
      run: false,
      reason: 'SEED_EMAIL_CONFLICT',
      message: `[seed] skipped: SEED_EMAIL_CONFLICT — ${conflictSummary(conflicts)}.`,
      conflicts,
    }
  }
  return { run: true, reason: null, message: null, conflicts }
}
