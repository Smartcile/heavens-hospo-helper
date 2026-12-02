import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getKioskSession, ftpHealthForVenue, ftpSettingsView } = vi.hoisted(() => ({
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
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('./parking-kiosk.server', () => ({ getKioskSession }))
vi.mock('./ftp-health-state.server', () => ({ ftpHealthForVenue }))
vi.mock('./ftp-settings', () => ({ ftpSettingsView }))

import { loadKioskBootstrap } from './parking-kiosk-bootstrap.server'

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
