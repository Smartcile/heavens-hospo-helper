import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    ftpSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    parkingConfig: { findUnique: vi.fn() },
    ftpParkingType: { count: vi.fn() },
    staff: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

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
import { GET, PUT } from './route'

const ADMIN = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/ftp${query}`)
}

function put(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/parking/ftp', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(ADMIN)
  prisma.ftpSettings.findUnique.mockResolvedValue(null)
  prisma.parkingConfig.findUnique.mockResolvedValue(null)
  prisma.ftpParkingType.count.mockResolvedValue(0)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.ftpSettings.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
    id: 'f1',
    ...create,
  }))
})

describe('GET /api/admin/parking/ftp', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('returns defaults and the kiosk URL', async () => {
    const body = await (await GET(get())).json()
    expect(body.settings).toMatchObject({
      kioskEnabled: false,
      kioskRequireCode: false,
      kioskAutoResetSeconds: 60,
      staffParkingEnabled: false,
    })
    // Legacy four-hour columns are no longer read back by the settings API.
    expect(body.settings.fourHourName).toBeUndefined()
    expect(body.settings.fourHourEntryUrl).toBeUndefined()
    expect(body.guestEntryBaseSet).toBe(false)
    expect(body.kioskUrl).toContain('/park')
  })

  it('prefers PARKING_PUBLIC_URL for the kiosk link', async () => {
    vi.stubEnv('PARKING_PUBLIC_URL', 'https://park.example.com')
    try {
      const body = await (await GET(get())).json()
      expect(body.kioskUrl).toBe('https://park.example.com/park?venue=v1')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reads an existing row', async () => {
    prisma.ftpSettings.findUnique.mockResolvedValue({
      id: 'f1',
      venueId: 'v1',
      contactEmail: 'carpark@venue.nz',
      kioskEnabled: true,
      kioskCodeHint: '12',
      deletedAt: null,
    })
    const body = await (await GET(get())).json()
    expect(body.settings.contactEmail).toBe('carpark@venue.nz')
    expect(body.settings.kioskCodeHint).toBe('12')
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await GET(get('?venueId=v2'))
    expect(prisma.ftpSettings.findUnique).toHaveBeenCalledWith({ where: { venueId: 'v1' } })
  })

  it('forbids a restricted manager', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await GET(get())
    expect(res.status).toBe(403)
    expect(prisma.ftpSettings.findUnique).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/parking/ftp', () => {
  it('rejects an invalid email', async () => {
    const res = await PUT(put({ contactEmail: 'nope' }))
    expect(res.status).toBe(422)
  })

  it('ignores legacy four-hour fields from an older client', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue({ enabled: true, carparkId: 19, deletedAt: null })
    const res = await PUT(
      put({
        fourHourEnabled: true,
        fourHourEntryUrl: 'not a url',
        fourHourName: 'long stay',
      }),
    )
    expect(res.status).toBe(200)
    const args = prisma.ftpSettings.upsert.mock.calls[0][0]
    expect(args.create.fourHourEnabled).toBeUndefined()
    expect(args.create.fourHourName).toBeUndefined()
    expect(args.create.fourHourEntryUrl).toBeUndefined()
  })

  it('refuses the kiosk until 90 minute parking is enabled', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue({ enabled: false, carparkId: 19, deletedAt: null })
    const res = await PUT(put({ kioskEnabled: true }))
    expect(res.status).toBe(422)
  })

  it('refuses to require a code before one has been set', async () => {
    const res = await PUT(put({ kioskRequireCode: true }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('SET A KIOSK CODE')
  })

  it('saves a valid FTP payload', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue({ enabled: true, carparkId: 19, deletedAt: null })
    const res = await PUT(
      put({
        kioskEnabled: true,
        kioskAutoResetSeconds: 45,
        contactEmail: 'carpark@venue.nz',
        staffParkingEnabled: true,
      }),
    )
    expect(res.status).toBe(200)
    expect(prisma.ftpSettings.upsert).toHaveBeenCalled()
    const args = prisma.ftpSettings.upsert.mock.calls[0][0]
    expect(args.create).toMatchObject({
      venueId: 'v1',
      kioskEnabled: true,
      kioskAutoResetSeconds: 45,
      staffParkingEnabled: true,
    })
  })

  it('locks a manager to their own venue on save', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await PUT(put({ venueId: 'v2' }))
    const args = prisma.ftpSettings.upsert.mock.calls[0][0]
    expect(args.where).toEqual({ venueId: 'v1' })
  })

  it('forbids a restricted manager on save', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await PUT(put({ kioskEnabled: false }))
    expect(res.status).toBe(403)
    expect(prisma.ftpSettings.upsert).not.toHaveBeenCalled()
  })
})
