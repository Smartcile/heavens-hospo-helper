import { describe, expect, it } from 'vitest'
import {
  decideDemoSeed,
  findSeedEmailConflicts,
  SEED_STAFF,
  SEED_STAFF_EMAILS,
  SEED_STAFF_IDENTITIES,
  type SeedEmailRow,
} from './demo-seed-guard'

const LEGACY_BOH_ID = '00000000-0000-0000-0000-000000000021'
const LEGACY_FOH_ID = '00000000-0000-0000-0000-000000000023'
const LEGACY_CHEF_ID = '00000000-0000-0000-0000-000000000030'

const liveBackupStaff: SeedEmailRow[] = [
  { id: LEGACY_BOH_ID, email: 'boh@demo.com' },
  { id: LEGACY_FOH_ID, email: 'foh@demo.com' },
  { id: LEGACY_CHEF_ID, email: 'chef@demo.com' },
  { id: '00000000-0000-0000-0000-000000000020', email: 'admin@demo.com' },
]

describe('SEED_STAFF identities', () => {
  it('shares the fixed seed staff ids and emails', () => {
    expect(SEED_STAFF_IDENTITIES).toHaveLength(5)
    expect(SEED_STAFF_EMAILS).toEqual([
      'admin@demo.com',
      'boh@demo.com',
      'foh@demo.com',
      'hs@demo.com',
      'chef@demo.com',
    ])
    expect(SEED_STAFF.admin.id).toBe('00000000-0000-0000-0000-000000000020')
    expect(SEED_STAFF.boh.id).toBe('00000000-0000-0000-00d0-000000000021')
    expect(SEED_STAFF.foh.id).toBe('00000000-0000-0000-00d0-000000000022')
    expect(SEED_STAFF.hs.id).toBe('00000000-0000-0000-00d0-000000000023')
    expect(SEED_STAFF.chef.id).toBe('00000000-0000-0000-00d0-000000000030')
  })
})

describe('findSeedEmailConflicts', () => {
  it('accepts every seed email on its own fixed seed id', () => {
    expect(findSeedEmailConflicts([...SEED_STAFF_IDENTITIES])).toEqual([])
    expect(findSeedEmailConflicts([])).toEqual([])
  })

  it('does not treat admin@demo.com on the seed admin id as a conflict', () => {
    expect(
      findSeedEmailConflicts([
        { id: SEED_STAFF.admin.id, email: 'admin@demo.com' },
      ]),
    ).toEqual([])
  })

  it('detects legacy -0000- ids holding seed emails (live backup fixture)', () => {
    expect(findSeedEmailConflicts(liveBackupStaff)).toEqual([
      { id: LEGACY_BOH_ID, email: 'boh@demo.com', seedId: SEED_STAFF.boh.id },
      { id: LEGACY_FOH_ID, email: 'foh@demo.com', seedId: SEED_STAFF.foh.id },
      { id: LEGACY_CHEF_ID, email: 'chef@demo.com', seedId: SEED_STAFF.chef.id },
    ])
  })

  it('still detects a soft-deleted row holding a seed email', () => {
    expect(
      findSeedEmailConflicts([
        { id: LEGACY_BOH_ID, email: 'boh@demo.com', deletedAt: new Date('2026-12-29T00:00:00Z') },
      ]),
    ).toEqual([{ id: LEGACY_BOH_ID, email: 'boh@demo.com', seedId: SEED_STAFF.boh.id }])
  })

  it('ignores non-demo emails and rows without an email', () => {
    expect(
      findSeedEmailConflicts([
        { id: 'someone-else', email: 'manager@venue.co.nz' },
        { id: 'no-email', email: null },
        { id: 'empty-email', email: '' },
      ]),
    ).toEqual([])
  })
})

describe('decideDemoSeed', () => {
  it('runs on a fresh database', () => {
    expect(
      decideDemoSeed({ restoredAt: null, existingNonDemo: false, seedEmailConflicts: [] }),
    ).toEqual({ run: true, reason: null, message: null, conflicts: [] })

    expect(
      decideDemoSeed({
        restoredAt: undefined,
        existingNonDemo: false,
        seedEmailConflicts: [],
      }).run,
    ).toBe(true)
  })

  it('skips when a backup restore marker is set and explains how to clear it', () => {
    const decision = decideDemoSeed({
      restoredAt: new Date('2026-12-30T00:00:00Z'),
      existingNonDemo: false,
      seedEmailConflicts: [],
    })

    expect(decision.run).toBe(false)
    if (decision.run) throw new Error('expected skip')
    expect(decision.reason).toBe('RESTORED')
    expect(decision.message).toContain('[seed] skipped: RESTORED')
    expect(decision.message).toContain('BackupSettings.restoredAt')
    expect(decision.message).toContain('NULL')
  })

  it('prefers RESTORED over the other skip reasons', () => {
    const decision = decideDemoSeed({
      restoredAt: '2026-12-30T00:00:00Z',
      existingNonDemo: true,
      seedEmailConflicts: findSeedEmailConflicts(liveBackupStaff),
    })

    expect(decision.run).toBe(false)
    if (decision.run) throw new Error('expected skip')
    expect(decision.reason).toBe('RESTORED')
  })

  it('skips when a live non-demo venue exists', () => {
    const decision = decideDemoSeed({
      restoredAt: null,
      existingNonDemo: true,
      seedEmailConflicts: [],
    })

    expect(decision.run).toBe(false)
    if (decision.run) throw new Error('expected skip')
    expect(decision.reason).toBe('REAL_VENUES')
    expect(decision.message).toContain('[seed] skipped: REAL_VENUES')
    expect(decision.message).toContain('non-demo venue')
  })

  it('prefers REAL_VENUES over a seed email conflict', () => {
    const decision = decideDemoSeed({
      restoredAt: null,
      existingNonDemo: true,
      seedEmailConflicts: findSeedEmailConflicts(liveBackupStaff),
    })

    expect(decision.run).toBe(false)
    if (decision.run) throw new Error('expected skip')
    expect(decision.reason).toBe('REAL_VENUES')
  })

  it('skips on a seed email conflict and names the conflicting row + expected id', () => {
    const conflicts = findSeedEmailConflicts([liveBackupStaff[0]])
    const decision = decideDemoSeed({
      restoredAt: null,
      existingNonDemo: false,
      seedEmailConflicts: conflicts,
    })

    expect(decision.run).toBe(false)
    if (decision.run) throw new Error('expected skip')
    expect(decision.reason).toBe('SEED_EMAIL_CONFLICT')
    expect(decision.conflicts).toEqual([
      { id: LEGACY_BOH_ID, email: 'boh@demo.com', seedId: SEED_STAFF.boh.id },
    ])
    expect(decision.message).toContain('[seed] skipped: SEED_EMAIL_CONFLICT')
    expect(decision.message).toContain(`boh@demo.com on ${LEGACY_BOH_ID}`)
    expect(decision.message).toContain(SEED_STAFF.boh.id)
  })
})
