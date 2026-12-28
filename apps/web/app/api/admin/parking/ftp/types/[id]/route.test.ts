import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
﻿import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  typeFindFirst,
  typeUpdate,
  hashAdminPin,
  encryptSecret,
  staffFindUnique,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  typeFindFirst: vi.fn(),
  typeUpdate: vi.fn(),
  hashAdminPin: vi.fn(),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
  staffFindUnique: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/ftp-credentials.server', () => ({ hashAdminPin }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: { findFirst: typeFindFirst, update: typeUpdate },
    staff: { findUnique: staffFindUnique },
  },
}))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}
import { PUT } from './route'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    name: 'RAYC',
    windowLabel: '4 HOURS',
    durationMinutes: 240,
    claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
    claimCode: '12345',
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    useContactEmail: true,
    useContactPhone: true,
    logPlates: true,
    plateRemovalRequiresPin: false,
    showOnKiosk: true,
    adminPinEnabled: false,
    adminPinHash: null,
    adminPinHint: null,
    credentialMode: 'MEMBER',
    kioskPinHash: null,
    kioskPinHint: null,
    availableFrom: null,
    availableUntil: null,
    slotLimit: null,
    guestEntryEnabled: false,
    guestEntryLabel: null,
    guestEntryPinHash: null,
    guestEntryPinHint: null,
    guestPlateLimitEnabled: false,
    guestPlateLimit: null,
    healthCheckMode: 'BROWSER',
    healthPlate: 'STELLA',
    lastCheckAt: null,
    lastCheckOk: null,
    lastCheckMessage: null,
    sortOrder: 0,
    isActive: true,
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  }
}

const VALID = {
  name: 'RAYC',
  claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
  isActive: true,
}

function req(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/types/t1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function setLoaded(overrides: Record<string, unknown> = {}) {
  typeFindFirst.mockReset()
  typeFindFirst.mockResolvedValueOnce(row(overrides)).mockResolvedValueOnce(null)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  setLoaded()
  staffFindUnique.mockResolvedValue(mockFullStaffAccess())
  hashAdminPin.mockResolvedValue('hashed-pin')
  typeUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    row({ ...data, id: 't1' }),
  )
})

describe('PUT /api/admin/parking/ftp/types/[id]', () => {
  it('rejects plate-removal PIN without an admin PIN', async () => {
    const res = await PUT(
      req({ ...VALID, plateRemovalRequiresPin: true, adminPinEnabled: true }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(422)
    expect(await res!.json()).toEqual({
      error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL',
    })
    expect(typeUpdate).not.toHaveBeenCalled()
  })

  it('rejects plate-removal PIN when the admin PIN is disabled', async () => {
    setLoaded({ adminPinHash: 'hash', adminPinEnabled: true })
    const res = await PUT(req({ ...VALID, plateRemovalRequiresPin: true }), {
      params: { id: 't1' },
    })
    expect(res?.status).toBe(422)
    expect(await res!.json()).toEqual({
      error: 'SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL',
    })
  })

  it('accepts plate-removal PIN with an existing admin PIN enabled', async () => {
    setLoaded({ adminPinHash: 'hash', adminPinEnabled: true })
    const res = await PUT(
      req({ ...VALID, plateRemovalRequiresPin: true, adminPinEnabled: true }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(200)
    expect(typeUpdate.mock.calls[0][0].data).toMatchObject({
      plateRemovalRequiresPin: true,
      adminPinEnabled: true,
    })
  })

  it('hashes a new admin PIN, stores the encrypted copy, before allowing plate-removal PIN', async () => {
    const res = await PUT(
      req({
        ...VALID,
        plateRemovalRequiresPin: true,
        adminPinEnabled: true,
        adminPin: '1234',
      }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(200)
    expect(hashAdminPin).toHaveBeenCalledWith('1234')
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    expect(typeUpdate.mock.calls[0][0].data).toMatchObject({
      plateRemovalRequiresPin: true,
      adminPinHash: 'hashed-pin',
      adminPinEncrypted: 'v1:encrypted',
    })
  })

  it('leaves the stored admin PIN untouched when the form leaves it blank', async () => {
    setLoaded({
      adminPinEnabled: true,
      adminPinHash: 'hash',
      adminPinHint: '34',
      adminPinEncrypted: 'v1:old',
    })
    const res = await PUT(req({ ...VALID, adminPinEnabled: true }), {
      params: { id: 't1' },
    })
    expect(res?.status).toBe(200)
    const data = typeUpdate.mock.calls[0][0].data
    expect(data.adminPinHash).toBeUndefined()
    expect(data.adminPinHint).toBeUndefined()
    expect(data.adminPinEncrypted).toBeUndefined()
    expect(hashAdminPin).not.toHaveBeenCalled()
  })

  it('rejects PIN entry before an event PIN exists', async () => {
    const res = await PUT(req({ ...VALID, credentialMode: 'PIN' }), {
      params: { id: 't1' },
    })
    expect(res?.status).toBe(422)
    expect(await res!.json()).toEqual({
      error: 'SET THE EVENT PIN BEFORE CHOOSING SHARED PIN ENTRY',
    })
    expect(typeUpdate).not.toHaveBeenCalled()
  })

  it('saves PIN entry, the one-off window and the slot limit', async () => {
    setLoaded({ kioskPinHash: 'hash', kioskPinHint: '56' })
    const res = await PUT(
      req({
        ...VALID,
        credentialMode: 'PIN',
        availableFrom: '2026-11-29',
        availableUntil: '2026-11-29',
        slotLimit: 50,
      }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(200)
    expect(typeUpdate.mock.calls[0][0].data).toMatchObject({
      credentialMode: 'PIN',
      availableFrom: new Date('2026-11-29T00:00:00.000Z'),
      availableUntil: new Date('2026-11-29T00:00:00.000Z'),
      slotLimit: 50,
    })
  })

  it('clears the window and slot limit when the form leaves them blank', async () => {
    setLoaded({
      availableFrom: new Date('2026-11-29T00:00:00.000Z'),
      availableUntil: new Date('2026-11-29T00:00:00.000Z'),
      slotLimit: 50,
    })
    const res = await PUT(req(VALID), { params: { id: 't1' } })
    expect(res?.status).toBe(200)
    expect(typeUpdate.mock.calls[0][0].data).toMatchObject({
      credentialMode: 'MEMBER',
      availableFrom: null,
      availableUntil: null,
      slotLimit: null,
    })
  })

  it('lets an unrestricted manager set the admin PIN through SAVE TYPE', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    staffFindUnique.mockResolvedValue(mockFullStaffAccess())

    const res = await PUT(
      req({ ...VALID, adminPinEnabled: true, adminPin: '1234' }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(200)
    expect(hashAdminPin).toHaveBeenCalledWith('1234')
    expect(typeUpdate.mock.calls[0][0].data).toMatchObject({
      adminPinEnabled: true,
      adminPinHash: 'hashed-pin',
      adminPinEncrypted: 'v1:encrypted',
    })
  })

  it('refuses an admin PIN write from a restricted manager', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    const res = await PUT(
      req({ ...VALID, adminPinEnabled: true, adminPin: '1234' }),
      { params: { id: 't1' } },
    )
    expect(res?.status).toBe(403)
    expect(hashAdminPin).not.toHaveBeenCalled()
    expect(typeUpdate).not.toHaveBeenCalled()
  })
})
