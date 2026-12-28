import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  prisma,
  bcrypt,
  fetchLookups,
  resolveSwiftPosIdentity,
  encryptSecret,
  decryptSecret,
} = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
    swiftPosStaffSyncRun: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    swiftPosStaffLinkEvent: { findMany: vi.fn(), create: vi.fn() },
    swiftPosIgnoredClerk: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  bcrypt: { hash: vi.fn(), compare: vi.fn() },
  fetchLookups: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
  decryptSecret: vi.fn((_value: string | null | undefined): string | null => null),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret, decryptSecret }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchLookups }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({ resolveSwiftPosIdentity }))

import {
  bulkLinkSuggested,
  createStaffFromClerk,
  ignoreClerk,
  linkClerkToStaff,
  loadIgnoredClerkKeys,
  loadIgnoredClerks,
  loadVenueClerkGroupMap,
  recordStaffSyncRun,
  runSwiftPosStaffSyncAll,
  runVenueStaffSync,
  saveClerkGroupMap,
  unignoreClerk,
  unlinkStaff,
} from './swiftpos-staff.server'

const VENUE = {
  id: 'v1',
  name: 'VENUE',
  timezone: 'Pacific/Auckland',
  swiftPosBaseUrl: 'http://swift:5080',
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
}

const staffRow = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  firstName: 'BEA',
  lastName: 'HORAN',
  swiftPosId: null,
  email: null,
  employeeNumber: null,
  isActive: true,
  pin: null,
  pinEncrypted: null,
  ...over,
})

const RUN_ROW = {
  id: 'run1',
  source: 'CRON',
  status: 'OK',
  actorId: null,
  clerkCount: 0,
  newCount: 0,
  renamedCount: 0,
  missingCount: 0,
  error: null,
  changes: null,
  startedAt: new Date('2026-12-15T18:00:00.000Z'),
  finishedAt: new Date('2026-12-15T18:00:01.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue(VENUE)
  prisma.venue.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([staffRow()])
  prisma.staff.findFirst.mockResolvedValue(staffRow())
  prisma.staff.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...staffRow(), ...data }),
  )
  prisma.staff.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...staffRow(), ...data }),
  )
  prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue(null)
  prisma.swiftPosStaffSyncRun.findMany.mockResolvedValue([])
  prisma.swiftPosStaffSyncRun.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      ...RUN_ROW,
      ...data,
      id: 'run1',
      startedAt: (data.startedAt as Date | undefined) ?? RUN_ROW.startedAt,
      finishedAt: (data.finishedAt as Date | undefined) ?? RUN_ROW.finishedAt,
    }),
  )
  prisma.swiftPosStaffLinkEvent.findMany.mockResolvedValue([])
  prisma.swiftPosStaffLinkEvent.create.mockResolvedValue({ id: 'event1' })
  prisma.venue.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...VENUE, ...data }),
  )
  prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([])
  prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValue(null)
  prisma.swiftPosIgnoredClerk.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'ign-1',
      ...data,
      createdAt: new Date('2026-12-15T18:00:00.000Z'),
      deletedAt: null,
    }),
  )
  prisma.swiftPosIgnoredClerk.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: where.id,
      clerkId: '9',
      clerkName: null,
      reason: null,
      createdById: null,
      createdByName: null,
      createdAt: new Date('2026-12-15T18:00:00.000Z'),
      deletedAt: null,
      ...data,
    }),
  )
  prisma.$transaction.mockImplementation(async (handler: unknown) => {
    if (typeof handler === 'function') {
      return (handler as (tx: typeof prisma) => Promise<unknown>)(prisma)
    }
    return handler
  })
  bcrypt.hash.mockResolvedValue('hashed-pin')
  bcrypt.compare.mockResolvedValue(false)
  fetchLookups.mockResolvedValue({ clerks: [] })
  resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
    canProceed: true,
  })
  decryptSecret.mockReturnValue(null)
})

describe('recordStaffSyncRun', () => {
  it('saves the first OK run as a baseline with no follow-up changes', async () => {
    await recordStaffSyncRun({
      venueId: 'v1',
      source: 'CRON',
      clerks: [
        { clerkId: '1', name: 'Jane Doe' },
        { clerkId: '2', name: 'John Smith' },
      ],
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    const data = prisma.swiftPosStaffSyncRun.create.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'OK', clerkCount: 2, newCount: 0, renamedCount: 0, missingCount: 0 })
    expect(data.clerks).toEqual([
      { clerkId: '1', name: 'Jane Doe' },
      { clerkId: '2', name: 'John Smith' },
    ])
    expect(data.changes).toBeUndefined()
  })

  it('diffs against the latest OK snapshot and stores added/renamed/missing', async () => {
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue({
      clerks: [
        { clerkId: '1', name: 'Jane Doe' },
        { clerkId: '2', name: 'Old Name' },
      ],
    })

    await recordStaffSyncRun({
      venueId: 'v1',
      source: 'MANUAL',
      clerks: [
        { clerkId: '1', name: 'Jane Doe' },
        { clerkId: '2', name: 'New Name' },
        { clerkId: '3', name: 'Alice Brown' },
      ],
    })

    const data = prisma.swiftPosStaffSyncRun.create.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'OK', clerkCount: 3, newCount: 1, renamedCount: 1, missingCount: 0 })
    expect(data.changes).toEqual({
      added: [{ clerkId: '3', name: 'Alice Brown' }],
      renamed: [{ clerkId: '2', name: 'New Name', previousName: 'Old Name' }],
      missing: [],
    })
  })

  it('records a FAILED run without touching the stored baseline snapshot', async () => {
    await recordStaffSyncRun({
      venueId: 'v1',
      source: 'MANUAL',
      error: 'COULD NOT REACH SWIFTDOSNET',
    })

    expect(prisma.swiftPosStaffSyncRun.findFirst).not.toHaveBeenCalled()
    const data = prisma.swiftPosStaffSyncRun.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      status: 'FAILED',
      error: 'COULD NOT REACH SWIFTDOSNET',
    })
    expect(data.clerks).toBeUndefined()
    expect(data.changes).toBeUndefined()
  })

  it('refuses to replace a non-empty baseline with an empty clerk list', async () => {
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue({
      clerks: [{ clerkId: '1', name: 'Jane Doe' }],
    })

    const run = await recordStaffSyncRun({
      venueId: 'v1',
      source: 'CRON',
      clerks: [],
    })

    expect(run).toMatchObject({ status: 'FAILED', error: 'EMPTY CLERK LIST — BASELINE KEPT' })
    const data = prisma.swiftPosStaffSyncRun.create.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'FAILED', error: 'EMPTY CLERK LIST — BASELINE KEPT' })
    expect(data.clerks).toBeUndefined()
    expect(data.changes).toBeUndefined()
  })
})

describe('runVenueStaffSync', () => {
  it('skips a venue already run on the same venue-local day when not forced', async () => {
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue({
      startedAt: new Date('2026-12-15T17:00:00.000Z'), // 06:00 on the 16th in NZDT
    })

    const result = await runVenueStaffSync('v1', {
      source: 'CRON',
      force: false,
      now: new Date('2026-12-15T18:00:00.000Z'), // 07:00 on the 16th in NZDT
    })

    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'ALREADY RAN TODAY' })
    expect(fetchLookups).not.toHaveBeenCalled()
    expect(prisma.swiftPosStaffSyncRun.create).not.toHaveBeenCalled()
  })

  it('only lets an OK run block the rest of the venue-local day', async () => {
    // The query is filtered to status OK, so a FAILED run earlier today is not
    // returned and the plain cron retry proceeds.
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue(null)
    fetchLookups.mockResolvedValue({ clerks: [{ value: '1', text: 'Jane Doe' }] })

    const result = await runVenueStaffSync('v1', {
      source: 'CRON',
      force: false,
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    expect(result).toMatchObject({ status: 'OK' })
    expect(fetchLookups).toHaveBeenCalledTimes(1)
    expect(prisma.swiftPosStaffSyncRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', deletedAt: null, status: 'OK' }),
      }),
    )
  })

  it('reports an empty clerk list over a non-empty baseline as FAILED', async () => {
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue({
      clerks: [{ clerkId: '1', name: 'Jane Doe' }],
    })
    fetchLookups.mockResolvedValue({ clerks: [] })

    const result = await runVenueStaffSync('v1', {
      source: 'CRON',
      force: true,
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    expect(result).toMatchObject({
      status: 'FAILED',
      httpStatus: 502,
      error: 'EMPTY CLERK LIST — BASELINE KEPT',
    })
  })

  it('records a FAILED run on a vendor failure but returns the refreshed status', async () => {
    fetchLookups.mockRejectedValue(new Error('connection refused'))

    const result = await runVenueStaffSync('v1', {
      source: 'MANUAL',
      force: true,
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    expect(result).toMatchObject({
      status: 'FAILED',
      httpStatus: 502,
      error: expect.stringContaining('COULD NOT REACH SWIFTDOSNET'),
    })
    expect(prisma.swiftPosStaffSyncRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', source: 'MANUAL' }),
      }),
    )
  })

  it('records an OK run and returns the fresh clerks', async () => {
    fetchLookups.mockResolvedValue({ clerks: [{ value: '1', text: 'Jane Doe' }] })

    const result = await runVenueStaffSync('v1', {
      source: 'MANUAL',
      force: true,
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    expect(result).toMatchObject({ status: 'OK', venueName: 'VENUE' })
    if (result.status === 'OK') {
      expect(result.clerks).toEqual([{ clerkId: '1', name: 'Jane Doe' }])
      expect(result.run).toMatchObject({ source: 'MANUAL', status: 'OK', clerkCount: 1 })
    }
  })
})

describe('runSwiftPosStaffSyncAll', () => {
  it('makes no network calls when no venue is configured', async () => {
    prisma.venue.findMany.mockResolvedValue([])

    const rows = await runSwiftPosStaffSyncAll({ now: new Date('2026-12-15T18:00:00.000Z') })

    expect(rows).toEqual([])
    expect(prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          isDemo: false,
          deletedAt: null,
        }),
      }),
    )
    expect(fetchLookups).not.toHaveBeenCalled()
  })

  it('continues the other venues when one fails', async () => {
    prisma.venue.findMany.mockResolvedValue([
      VENUE,
      { ...VENUE, id: 'v2', name: 'VENUE TWO' },
    ])
    fetchLookups
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce({ clerks: [{ value: '1', text: 'Jane Doe' }] })

    const rows = await runSwiftPosStaffSyncAll({
      force: true,
      now: new Date('2026-12-15T18:00:00.000Z'),
    })

    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ venueId: 'v1', result: { status: 'FAILED' } })
    expect(rows[1]).toMatchObject({ venueId: 'v2', result: { status: 'OK' } })
    expect(fetchLookups).toHaveBeenCalledTimes(2)
  })
})

describe('audited link / unlink / create helpers', () => {
  it('links with the clerk PIN, audits before/after and never stores the PIN', async () => {
    const result = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '15',
      clerkName: 'BEA HORAN',
      staffId: 's1',
      actorId: 'u1',
      actorName: 'ADMIN ONE',
    })

    expect(result).toMatchObject({ ok: true, pinSet: true })
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { swiftPosId: '15', pin: 'hashed-pin', pinEncrypted: 'v1:encrypted' },
      }),
    )
    const event = prisma.swiftPosStaffLinkEvent.create.mock.calls[0][0].data
    expect(event).toMatchObject({
      action: 'LINK',
      actorId: 'u1',
      actorName: 'ADMIN ONE',
      pinSet: true,
      beforeJson: { swiftPosId: null },
      afterJson: { swiftPosId: '15' },
    })
    expect(JSON.stringify(event)).not.toContain('hashed-pin')
    expect(JSON.stringify(event)).not.toContain('v1:encrypted')
  })

  it('keeps an existing PIN and audits the warning note', async () => {
    prisma.staff.findMany.mockResolvedValue([staffRow({ pin: 'existing-hash' })])
    bcrypt.compare.mockResolvedValue(false)

    const result = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '15',
      staffId: 's1',
    })

    expect(result).toMatchObject({ ok: true, pinSet: false, pinWarning: 'EXISTING PIN KEPT' })
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: '15' } }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create.mock.calls[0][0].data).toMatchObject({
      pinSet: false,
      note: 'EXISTING PIN KEPT',
    })
  })

  it('uses the encrypted PIN fast path for a clash', async () => {
    prisma.staff.findMany.mockResolvedValue([
      staffRow(),
      staffRow({ id: 's2', firstName: 'SAM', lastName: 'WILSON', pin: 'other-hash', pinEncrypted: 'v1:other' }),
    ])
    decryptSecret.mockImplementation((value) => (value === 'v1:other' ? '15' : null))

    const result = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '15',
      staffId: 's1',
    })

    expect(result).toMatchObject({
      ok: true,
      pinSet: false,
      pinWarning: 'NO PIN SET — PIN 15 IS ALREADY IN USE BY SAM WILSON',
    })
    expect(bcrypt.compare).not.toHaveBeenCalled()
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: '15' } }),
    )
    // The response can name the PIN; the audit note must mask it.
    expect(prisma.swiftPosStaffLinkEvent.create.mock.calls[0][0].data.note).toBe(
      'NO PIN SET — PIN **** IS ALREADY IN USE BY SAM WILSON',
    )
  })

  it('unlinks and audits the previous clerk id', async () => {
    prisma.staff.findFirst.mockResolvedValue(staffRow({ swiftPosId: '15' }))

    const result = await unlinkStaff({ venueId: 'v1', staffId: 's1', actorId: 'u1' })

    expect(result).toMatchObject({ ok: true })
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { swiftPosId: null } }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'UNLINK',
          clerkId: '15',
          beforeJson: { swiftPosId: '15' },
          afterJson: { swiftPosId: null },
        }),
      }),
    )
  })

  it('creates a floor profile with the clerk PIN and audits it', async () => {
    prisma.staff.findMany.mockResolvedValue([])

    const result = await createStaffFromClerk({
      venueId: 'v1',
      clerkId: '15',
      clerkName: 'NEW PERSON',
      actorId: 'u1',
    })

    expect(result).toMatchObject({ ok: true })
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          firstName: 'NEW',
          lastName: 'PERSON',
          swiftPosId: '15',
          pin: 'hashed-pin',
          pinEncrypted: 'v1:encrypted',
        }),
      }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'CREATE', clerkId: '15', pinSet: true }),
      }),
    )
  })
})

describe('shared SwiftPOS source + shared staff (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }

  it('cron includes venues with a shared SwiftPOS link and records a broken source as a FAILED run', async () => {
    prisma.venue.findMany.mockResolvedValue([
      {
        ...VENUE,
        id: 'v2',
        name: 'RECEIVER',
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      },
    ])
    const rows = await runSwiftPosStaffSyncAll({ force: true, now: new Date('2026-12-15T18:00:00.000Z') })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ venueId: 'v2', result: { status: 'FAILED' } })
    if ('result' in rows[0] && rows[0].result.status === 'FAILED') {
      expect(rows[0].result.error).toContain('NOT SHARING SWIFTPOS')
      expect(rows[0].result.run?.status).toBe('FAILED')
    }
    expect(fetchLookups).not.toHaveBeenCalled()
  })

  it('includes shared staff in clerk conflict checks, blocks receiver edits unless ADMIN, and still blocks different people sharing a code', async () => {
    const sharedBea = staffRow({
      id: 's1',
      firstName: 'BEA',
      lastName: 'HORAN',
      venueId: 'HOME',
      swiftPosId: '15',
    })
    prisma.staff.findMany.mockResolvedValue([sharedBea])

    const blocked = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '16',
      staffId: 's1',
      actorId: 'm1',
    })
    expect(blocked).toMatchObject({ ok: false, status: 403 })
    if (!blocked.ok) expect(blocked.error).toContain('HOME VENUE')
    expect(prisma.staff.update).not.toHaveBeenCalled()

    // A shared person re-linking their own clerk code is not a conflict with themselves.
    const allowed = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '15',
      staffId: 's1',
      actorId: 'a1',
      allowSharedStaff: true,
    })
    expect(allowed.ok).toBe(true)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1' }, data: expect.objectContaining({ swiftPosId: '15' }) }),
    )

    // A different person still cannot hold the same clerk code at the venue.
    const localJane = staffRow({ id: 's2', firstName: 'JANE', lastName: 'DOE', venueId: 'v1', swiftPosId: null })
    prisma.staff.findMany.mockResolvedValue([sharedBea, localJane])
    const clash = await linkClerkToStaff({
      venueId: 'v1',
      clerkId: '15',
      staffId: 's2',
      actorId: 'u1',
    })
    expect(clash).toMatchObject({ ok: false, status: 409 })
    expect(clash.ok ? '' : clash.error).toContain('BEA HORAN')
  })
})

describe('ignored clerks + location/group map (#444)', () => {
  it('ignores a clerk, revives a soft-deleted row in place and audits IGNORE_CLERK', async () => {
    prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValue({
      id: 'ign-old',
      clerkId: '99',
      clerkName: 'OLD NAME',
      reason: null,
      createdById: null,
      createdByName: null,
      createdAt: new Date('2026-12-10T00:00:00.000Z'),
      deletedAt: new Date('2026-12-11T00:00:00.000Z'),
    })

    const result = await ignoreClerk({
      venueId: 'v1',
      clerkId: ' 99 ',
      clerkName: 'POS VENDOR',
      reason: 'Vendor login',
      actorId: 'u1',
      actorName: 'ADMIN ONE',
    })

    expect(result).toMatchObject({
      ok: true,
      ignored: { clerkId: '99', clerkName: 'POS VENDOR', reason: 'Vendor login' },
    })
    expect(prisma.swiftPosIgnoredClerk.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ign-old' },
        data: expect.objectContaining({
          clerkId: '99',
          clerkName: 'POS VENDOR',
          reason: 'Vendor login',
          deletedAt: null,
          createdById: 'u1',
          createdByName: 'ADMIN ONE',
        }),
      }),
    )
    expect(prisma.swiftPosIgnoredClerk.create).not.toHaveBeenCalled()
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'IGNORE_CLERK',
          clerkId: '99',
          clerkName: 'POS VENDOR',
          actorId: 'u1',
          actorName: 'ADMIN ONE',
          note: 'Vendor login',
        }),
      }),
    )
  })

  it('requires a clerk id and creates a new ignore row when none exists', async () => {
    expect(await ignoreClerk({ venueId: 'v1', clerkId: '  ' })).toMatchObject({
      ok: false,
      status: 400,
    })
    const result = await ignoreClerk({ venueId: 'v1', clerkId: '7', clerkName: 'API LOGIN' })
    expect(result).toMatchObject({ ok: true, ignored: { clerkId: '7', clerkName: 'API LOGIN' } })
    expect(prisma.swiftPosIgnoredClerk.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ venueId: 'v1', clerkId: '7', clerkName: 'API LOGIN' }),
      }),
    )
  })

  it('unignores by soft delete + UNIGNORE_CLERK audit and 404s when not ignored', async () => {
    prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValue(null)
    expect(await unignoreClerk({ venueId: 'v1', clerkId: '7' })).toMatchObject({
      ok: false,
      status: 404,
    })

    prisma.swiftPosIgnoredClerk.findFirst.mockResolvedValue({
      id: 'ign-1',
      clerkId: '7',
      clerkName: 'API LOGIN',
      reason: 'old',
      createdById: 'u1',
      createdByName: 'ADMIN ONE',
      createdAt: new Date('2026-12-15T00:00:00.000Z'),
      deletedAt: null,
    })
    const result = await unignoreClerk({
      venueId: 'v1',
      clerkId: '7',
      actorId: 'u2',
      actorName: 'ADMIN TWO',
    })
    expect(result).toEqual({ ok: true, clerkId: '7' })
    expect(prisma.swiftPosIgnoredClerk.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ign-1' },
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
    expect(prisma.swiftPosStaffLinkEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'UNIGNORE_CLERK',
          clerkId: '7',
          actorId: 'u2',
          actorName: 'ADMIN TWO',
        }),
      }),
    )
  })

  it('loads live ignored clerks and their uppercase key set', async () => {
    prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([
      {
        id: 'ign-1',
        clerkId: 'ab',
        clerkName: 'API',
        reason: 'login',
        createdById: 'u1',
        createdByName: 'ADMIN',
        createdAt: new Date('2026-12-15T00:00:00.000Z'),
        deletedAt: null,
      },
    ])
    expect(await loadIgnoredClerks('v1')).toEqual([
      {
        id: 'ign-1',
        clerkId: 'ab',
        clerkName: 'API',
        reason: 'login',
        createdById: 'u1',
        createdByName: 'ADMIN',
        createdAt: '2026-12-15T00:00:00.000Z',
      },
    ])
    expect(await loadIgnoredClerkKeys('v1')).toEqual(new Set(['AB']))
    expect(prisma.swiftPosIgnoredClerk.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
  })

  it('excludes ignored clerks from sync run NEW counts/changes while keeping the raw snapshot', async () => {
    prisma.swiftPosStaffSyncRun.findFirst.mockResolvedValue({
      clerks: [{ clerkId: '1', name: 'Jane Doe' }],
    })
    prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([{ clerkId: '3' }])

    await recordStaffSyncRun({
      venueId: 'v1',
      source: 'MANUAL',
      clerks: [
        { clerkId: '1', name: 'Jane Doe' },
        { clerkId: '3', name: 'API LOGIN' },
      ],
    })

    const data = prisma.swiftPosStaffSyncRun.create.mock.calls[0][0].data
    expect(data).toMatchObject({ status: 'OK', clerkCount: 2, newCount: 0 })
    expect(data.changes).toEqual({ added: [], renamed: [], missing: [] })
    expect(data.clerks).toEqual([
      { clerkId: '1', name: 'Jane Doe' },
      { clerkId: '3', name: 'API LOGIN' },
    ])
  })

  it('saves the normalised location -> groups map as arrays and reloads it, upgrading legacy strings (#484)', async () => {
    const saved = await saveClerkGroupMap({
      venueId: 'v1',
      clerkGroupMap: { ' 1 ': [' 3 ', '3', ''], '2': '', '3': ' 4 ' },
    })
    expect(saved).toEqual({ ok: true, clerkGroupMap: { '1': ['3'], '3': ['4'] } })
    expect(prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v1' },
        data: { swiftPosClerkGroupMap: { '1': ['3'], '3': ['4'] } },
      }),
    )
    prisma.venue.findUnique.mockResolvedValue({
      swiftPosClerkGroupMap: { '1': '3', '2': [' 4 ', '2'] },
    })
    expect(await loadVenueClerkGroupMap('v1')).toEqual({ '1': ['3'], '2': ['2', '4'] })
  })

  it('bulk link skips an ignored clerk with reason IGNORED', async () => {
    fetchLookups.mockResolvedValue({ clerks: [{ value: '2', text: 'Jane Doe' }] })
    prisma.staff.findMany.mockResolvedValue([
      staffRow({ id: 's1', firstName: 'JANE', lastName: 'DOE', swiftPosId: null }),
    ])
    prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([{ clerkId: '2' }])

    const result = await bulkLinkSuggested({ venueId: 'v1', clerkIds: ['2'] })

    expect(result).toMatchObject({ ok: true, linked: 0, skipped: 1 })
    if (result.ok) {
      expect(result.results[0]).toMatchObject({
        clerkId: '2',
        status: 'SKIPPED',
        reason: 'IGNORED',
      })
    }
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })
})
