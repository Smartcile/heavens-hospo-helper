import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getKioskSession, ftpHealthForVenue, ftpSettingsView, resolveFtpContext, FTP_OWNING_VENUE_WHERE } =
  vi.hoisted(() => ({
    prisma: {
      ftpSettings: { findUnique: vi.fn(), findFirst: vi.fn() },
      parkingConfig: { findUnique: vi.fn() },
      venue: { findUnique: vi.fn() },
      ftpParkingType: { findMany: vi.fn() },
      ftpClaim: { findMany: vi.fn() },
    },
    getKioskSession: vi.fn(),
    ftpHealthForVenue: vi.fn(),
    ftpSettingsView: vi.fn(),
    resolveFtpContext: vi.fn(),
    FTP_OWNING_VENUE_WHERE: {
      deletedAt: null,
      isActive: true,
      sharedFtpVenueId: null,
    },
  }))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('./parking-kiosk.server', () => ({ getKioskSession }))
vi.mock('./ftp-health-state.server', () => ({ ftpHealthForVenue }))
vi.mock('./ftp-settings', () => ({ ftpSettingsView }))
vi.mock('./ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

import { loadKioskBootstrap } from './parking-kiosk-bootstrap.server'

function ownContext(venueId = 'v1', name = 'VENUE', timezone = 'Pacific/Auckland') {
  return {
    consumerVenueId: venueId,
    consumerVenueName: name,
    effectiveVenueId: venueId,
    effectiveVenueName: name,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone,
    sharedFrom: null,
  }
}

function sharedContext(consumerId = 'v2', sourceId = 'v1') {
  const sharedFrom = { venueId: sourceId, venueName: 'SOURCE VENUE' }
  return {
    consumerVenueId: consumerId,
    consumerVenueName: 'RECEIVER VENUE',
    effectiveVenueId: sourceId,
    effectiveVenueName: 'SOURCE VENUE',
    shared: true,
    sourceVenueId: sourceId,
    sourceVenueName: 'SOURCE VENUE',
    sourceVenue: { id: sourceId, name: 'SOURCE VENUE' },
    timezone: 'Pacific/Auckland',
    sharedFrom,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getKioskSession.mockResolvedValue({ venueId: 'v1', codeHash: 'hash' })
  prisma.ftpSettings.findUnique.mockResolvedValue({
    venueId: 'v1',
    kioskEnabled: true,
    kioskRequireCode: false,
    kioskCodeHash: 'hash',
    deletedAt: null,
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  })
  prisma.parkingConfig.findUnique.mockResolvedValue({
    enabled: true,
    deletedAt: null,
    carparkId: '123',
    carparkName: 'CARPARK',
    durationMinutes: 90,
  })
  prisma.venue.findUnique.mockResolvedValue({ name: 'VENUE', timezone: 'Pacific/Auckland' })
  prisma.ftpParkingType.findMany.mockResolvedValue([
    { id: 't1', venueId: 'v1', name: 'RAYC', windowLabel: null, durationMinutes: 240 },
  ])
  prisma.ftpClaim.findMany.mockResolvedValue([])
  ftpHealthForVenue.mockResolvedValue([])
  ftpSettingsView.mockReturnValue({ kioskAutoResetSeconds: 60 })
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownContext(venueId),
  }))
})

describe('loadKioskBootstrap', () => {
  it('only includes parking types marked SHOW ON KIOSK', async () => {
    const result = await loadKioskBootstrap()
    expect(result.locked).toBe(false)
    expect(prisma.ftpParkingType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          isActive: true,
          showOnKiosk: true,
          deletedAt: null,
          claimUrl: { not: null },
        }),
      }),
    )
    if (!result.locked) {
      expect(result.config.fourHourTypes.map((type) => type.id)).toEqual(['t1'])
    }
  })

  it('asks for the sanitised public FTP health view', async () => {
    await loadKioskBootstrap()
    expect(ftpHealthForVenue).toHaveBeenCalledWith('v1', undefined, {
      publicView: true,
    })
  })

  it('hides a PIN-mode type with no event PIN set', async () => {
    prisma.ftpParkingType.findMany.mockResolvedValue([
      {
        id: 't1',
        venueId: 'v1',
        name: 'RAYC',
        windowLabel: null,
        durationMinutes: 240,
        credentialMode: 'MEMBER',
        kioskPinHash: null,
        availableFrom: null,
        availableUntil: null,
        slotLimit: null,
      },
      {
        id: 't2',
        venueId: 'v1',
        name: 'EVENT',
        windowLabel: null,
        durationMinutes: 360,
        credentialMode: 'PIN',
        kioskPinHash: null,
        availableFrom: null,
        availableUntil: null,
        slotLimit: 50,
      },
    ])

    const result = await loadKioskBootstrap()
    expect(result.locked).toBe(false)
    if (!result.locked) {
      expect(result.config.fourHourTypes.map((type) => type.id)).toEqual(['t1'])
    }
  })

  it('filters a type outside its one-off date window', async () => {
    prisma.ftpParkingType.findMany.mockResolvedValue([
      {
        id: 't1',
        venueId: 'v1',
        name: 'EVENT',
        windowLabel: null,
        durationMinutes: 360,
        credentialMode: 'PIN',
        kioskPinHash: 'hash',
        availableFrom: new Date('2020-01-01T00:00:00.000Z'),
        availableUntil: new Date('2020-01-02T00:00:00.000Z'),
        slotLimit: 50,
      },
    ])

    const result = await loadKioskBootstrap()
    expect(result.locked).toBe(false)
    if (!result.locked) expect(result.config.fourHourTypes).toEqual([])
  })

  it('resolves a shared receiver at the source venue but keeps config.venueId = consumer (#424)', async () => {
    getKioskSession.mockResolvedValue({ venueId: 'v2', codeHash: 'hash' })
    resolveFtpContext.mockResolvedValue({ ok: true, context: sharedContext('v2', 'v1') })
    prisma.ftpSettings.findUnique.mockResolvedValue({
      venueId: 'v1',
      kioskEnabled: true,
      kioskRequireCode: false,
      kioskCodeHash: 'hash',
      deletedAt: null,
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    })

    const result = await loadKioskBootstrap()
    expect(result.locked).toBe(false)
    if (result.locked) return
    expect(result.config.venueId).toBe('v2')
    expect(result.config.venueName).toBe('RECEIVER VENUE')
    expect(prisma.ftpSettings.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1' } }),
    )
    expect(prisma.parkingConfig.findUnique).toHaveBeenCalledWith({
      where: { venueId: 'v1' },
    })
    expect(prisma.ftpParkingType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1' }),
      }),
    )
    expect(ftpHealthForVenue).toHaveBeenCalledWith('v1', undefined, {
      publicView: true,
    })
  })

  it('fails closed as locked when the share is broken (#424)', async () => {
    resolveFtpContext.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE FREE THE PARKING LINK',
    })
    const result = await loadKioskBootstrap('v2')
    expect(result.locked).toBe(true)
    expect(prisma.ftpParkingType.findMany).not.toHaveBeenCalled()
  })

  it('rotating the source kiosk code locks an existing receiver cookie (#424)', async () => {
    getKioskSession.mockResolvedValue({ venueId: 'v2', codeHash: 'old-hash' })
    resolveFtpContext.mockResolvedValue({ ok: true, context: sharedContext('v2', 'v1') })
    prisma.ftpSettings.findUnique.mockResolvedValue({
      venueId: 'v1',
      kioskEnabled: true,
      kioskRequireCode: true,
      kioskCodeHash: 'new-hash',
      deletedAt: null,
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    })

    const result = await loadKioskBootstrap()
    expect(result).toEqual({
      locked: true,
      message: 'KIOSK CODE HAS CHANGED — ENTER THE NEW CODE',
    })
  })

  it('a source settings edit is visible to every receiver on the next request (#424)', async () => {
    getKioskSession.mockResolvedValue({ venueId: 'v2', codeHash: 'hash' })
    resolveFtpContext.mockResolvedValue({ ok: true, context: sharedContext('v2', 'v1') })
    ftpSettingsView.mockImplementation(
      (row: { kioskAutoResetSeconds?: number } | null) => ({
        kioskAutoResetSeconds: row?.kioskAutoResetSeconds ?? 60,
      }),
    )
    prisma.ftpSettings.findUnique.mockResolvedValueOnce({
      venueId: 'v1',
      kioskEnabled: true,
      kioskRequireCode: false,
      kioskCodeHash: 'hash',
      deletedAt: null,
      updatedAt: new Date('2026-11-01T00:00:00Z'),
      kioskAutoResetSeconds: 60,
    })
    prisma.parkingConfig.findUnique.mockResolvedValue({
      enabled: true,
      deletedAt: null,
      carparkId: 19,
      carparkName: 'OLD CARPARK',
      durationMinutes: 90,
    })
    const first = await loadKioskBootstrap()
    expect(first.locked).toBe(false)
    if (!first.locked) expect(first.config.carparkName).toBe('OLD CARPARK')

    // Owner edits the source: the very next receiver request sees the new value.
    prisma.ftpSettings.findUnique.mockResolvedValueOnce({
      venueId: 'v1',
      kioskEnabled: true,
      kioskRequireCode: false,
      kioskCodeHash: 'hash',
      deletedAt: null,
      updatedAt: new Date('2026-11-01T00:05:00Z'),
      kioskAutoResetSeconds: 120,
    })
    prisma.parkingConfig.findUnique.mockResolvedValue({
      enabled: true,
      deletedAt: null,
      carparkId: 19,
      carparkName: 'NEW CARPARK',
      durationMinutes: 120,
    })
    const second = await loadKioskBootstrap()
    expect(second.locked).toBe(false)
    if (!second.locked) {
      expect(second.config.carparkName).toBe('NEW CARPARK')
      expect(second.config.durationMinutes).toBe(120)
      expect(second.config.resetSeconds).toBe(120)
    }
  })

  it('open-kiosk fallback only queries live owning venues (#424)', async () => {
    getKioskSession.mockResolvedValue(null)
    prisma.ftpSettings.findFirst.mockResolvedValue({
      venueId: 'v1',
      kioskEnabled: true,
      kioskRequireCode: false,
      kioskCodeHash: 'hash',
      deletedAt: null,
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    })
    await loadKioskBootstrap()
    expect(prisma.ftpSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kioskEnabled: true,
          kioskRequireCode: false,
          deletedAt: null,
          venue: FTP_OWNING_VENUE_WHERE,
        }),
      }),
    )
  })

  it('exposes credentialMode and shared-slot usage but never the PIN hash', async () => {
    prisma.ftpParkingType.findMany.mockResolvedValue([
      {
        id: 't1',
        venueId: 'v1',
        name: 'EVENT',
        windowLabel: '6 HOURS',
        durationMinutes: 360,
        credentialMode: 'PIN',
        kioskPinHash: 'secret-hash',
        availableFrom: null,
        availableUntil: null,
        slotLimit: 1,
      },
    ])
    prisma.ftpClaim.findMany.mockResolvedValue([
      { typeId: 't1', createdAt: new Date(), status: 'CONFIRMED' },
    ])

    const result = await loadKioskBootstrap()
    expect(result.locked).toBe(false)
    if (result.locked) return
    const [type] = result.config.fourHourTypes
    expect(type.credentialMode).toBe('PIN')
    expect(type.usage).toMatchObject({ used: 1, limit: 1, remaining: 0, full: true })
    expect(type.usage?.nextFreeAt).toEqual(expect.any(String))
    expect(JSON.stringify(result.config)).not.toContain('secret-hash')
  })
})
