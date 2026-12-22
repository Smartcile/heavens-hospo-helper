import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { getWorkerSession, registerParking, fetchSelectTime, parkingHealthForVenue, prisma } =
  vi.hoisted(() => ({
    getWorkerSession: vi.fn(),
    registerParking: vi.fn(),
    fetchSelectTime: vi.fn(),
    parkingHealthForVenue: vi.fn(),
    prisma: {
      parkingConfig: { findUnique: vi.fn() },
      parkingRegistration: { findMany: vi.fn(), create: vi.fn() },
      venue: { findUnique: vi.fn(), findFirst: vi.fn() },
      ftpSettings: { findUnique: vi.fn() },
    },
  }))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/scan2pay.server', () => ({ registerParking, fetchSelectTime }))
vi.mock('@/lib/parking-health.server', () => ({ parkingHealthForVenue }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const CONFIG = {
  id: 'c1',
  venueId: 'v1',
  enabled: true,
  carparkId: 19,
  carparkName: 'The Landing Carpark - Vehicle Parking',
  durationMinutes: 90,
  deletedAt: null,
}

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/worker/parking', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const WINDOW = {
  entry: '2026-11-12T22:47:56',
  exit: '2026-11-13T00:17:56',
  startsAt: new Date('2026-11-12T09:47:56Z'),
  expiresAt: new Date('2026-11-12T11:17:56Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  prisma.parkingConfig.findUnique.mockResolvedValue(CONFIG)
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    name: 'VENUE ONE',
    timezone: 'Pacific/Auckland',
    isActive: true,
    deletedAt: null,
    sharingEnabled: false,
    sharingScopes: null,
    sharedFtpVenueId: null,
  }))
  prisma.ftpSettings.findUnique.mockResolvedValue(null)
  prisma.parkingRegistration.findMany.mockResolvedValue([])
  prisma.parkingRegistration.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'r1',
    ...data,
  }))
  registerParking.mockResolvedValue({
    status: 'CONFIRMED',
    ok: true,
    message: 'PARKING REGISTERED',
    licensePlate: 'QUZ69',
    window: WINDOW,
    confirmationRef: '12345',
    snippet: 'Success',
    httpStatus: 200,
  })
  fetchSelectTime.mockResolvedValue({
    ok: true,
    status: 200,
    url: 'https://scan2pay.nz/Parking/SelectTime?LicensePlate=QUZ69',
    html: '',
    token: 'token',
    jar: {},
    existing: { active: true, existingKind: 'EXPIRED', expiry: '2026-11-12T23:00:00' },
  })
  parkingHealthForVenue.mockResolvedValue({ ok: true, stale: false, message: 'FORM READY' })
})

describe('GET /api/worker/parking', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('is silent when the venue has not enabled parking', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ enabled: false })
    expect(prisma.parkingRegistration.findMany).not.toHaveBeenCalled()
  })

  it('returns only today’s registrations', async () => {
    const now = new Date()
    const old = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000)
    prisma.parkingRegistration.findMany.mockResolvedValue([
      { id: 'today', createdAt: now, licensePlate: 'QUZ69' },
      { id: 'old', createdAt: old, licensePlate: 'ABC1' },
    ])

    const res = await GET()
    const body = await res.json()

    expect(body.enabled).toBe(true)
    expect(body.registrations.map((r: { id: string }) => r.id)).toEqual(['today'])
    expect(body.config.durationMinutes).toBe(90)
    expect(body.health).toEqual({ ok: true, stale: false, message: 'FORM READY' })
  })
})

describe('POST /api/worker/parking', () => {
  it('refuses when parking is disabled', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue({ ...CONFIG, enabled: false })
    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    expect(res.status).toBe(403)
    expect(registerParking).not.toHaveBeenCalled()
  })

  it('rejects an invalid plate', async () => {
    const res = await POST(post({ licensePlate: 'TOOLONG', arrivedAt: new Date().toISOString() }))
    expect(res.status).toBe(422)
    expect(registerParking).not.toHaveBeenCalled()
  })

  it('rejects an arrival whose free window has passed', async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: old }))
    expect(res.status).toBe(422)
    expect(registerParking).not.toHaveBeenCalled()
  })

  it('blocks a plate already registered today and returns the vendor state', async () => {
    prisma.parkingRegistration.findMany.mockResolvedValue([
      { id: 'r0', createdAt: new Date(), status: 'CONFIRMED', licensePlate: 'QUZ69' },
    ])

    const res = await POST(post({ licensePlate: 'quz 69', arrivedAt: new Date().toISOString() }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.registration.id).toBe('r0')
    expect(body.extendUrl).toContain('/Parking/SelectTime?')
    expect(body.extendUrl).toContain('LicensePlate=QUZ69')
    expect(body.existingKind).toBe('EXPIRED')
    expect(body.existingExpiry).toBe('2026-11-12T23:00:00')
    expect(fetchSelectTime).toHaveBeenCalledWith(
      expect.objectContaining({ carparkId: 19, durationMinutes: 90 }),
      'QUZ69',
      { timeoutMs: 4000 },
    )
    expect(registerParking).not.toHaveBeenCalled()
  })

  it('blocks an overlapping CONFIRMED window even from an earlier local day (#424)', async () => {
    const now = new Date()
    prisma.parkingRegistration.findMany.mockResolvedValue([
      {
        id: 'r-yesterday',
        createdAt: new Date(now.getTime() - 23 * 60 * 60 * 1000),
        expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        status: 'CONFIRMED',
        licensePlate: 'QUZ69',
      },
    ])

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: now.toISOString() }))
    expect(res.status).toBe(409)
    expect(registerParking).not.toHaveBeenCalled()
  })

  it('reports a live duplicate as LIVE so nothing-to-pay copy is shown', async () => {
    prisma.parkingRegistration.findMany.mockResolvedValue([
      { id: 'r0', createdAt: new Date(), status: 'CONFIRMED', licensePlate: 'QUZ69' },
    ])
    fetchSelectTime.mockResolvedValue({
      ok: true,
      status: 200,
      url: '',
      html: '',
      token: 'token',
      jar: {},
      existing: { active: true, existingKind: 'LIVE', expiry: '2026-11-12T23:00:00' },
    })

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.existingKind).toBe('LIVE')
  })

  it('falls back to the registration window when the vendor probe fails', async () => {
    prisma.parkingRegistration.findMany.mockResolvedValue([
      { id: 'r0', createdAt: new Date(), status: 'CONFIRMED', licensePlate: 'QUZ69' },
    ])
    fetchSelectTime.mockRejectedValue(new Error('network down'))

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.existingKind).toBe('EXPIRED')
  })

  it('falls back to LIVE when the probe fails and the free window is still open', async () => {
    prisma.parkingRegistration.findMany.mockResolvedValue([
      {
        id: 'r0',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        status: 'CONFIRMED',
        licensePlate: 'QUZ69',
      },
    ])
    fetchSelectTime.mockRejectedValue(new Error('network down'))

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.existingKind).toBe('LIVE')
  })

  it('returns the already-registered shape when the vendor reports ALREADY_ACTIVE (EXPIRED)', async () => {
    registerParking.mockResolvedValue({
      status: 'ALREADY_ACTIVE',
      ok: true,
      message: 'THIS PLATE ALREADY HAS A SESSION TODAY',
      licensePlate: 'QUZ69',
      window: WINDOW,
      snippet: '',
      httpStatus: 200,
      existing: {
        active: true,
        existingKind: 'EXPIRED',
        expiry: '2026-11-12T23:00:00',
      },
    })

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('THIS PLATE IS ALREADY REGISTERED TODAY')
    expect(body.alreadyActive).toBe(true)
    expect(body.existingKind).toBe('EXPIRED')
    expect(body.existingExpiry).toBe('2026-11-12T23:00:00')
    expect(body.extendUrl).toContain('LicensePlate=QUZ69')
    expect(body.registration.status).toBe('ALREADY_ACTIVE')
    expect(body.result.status).toBe('ALREADY_ACTIVE')
    expect(prisma.parkingRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'ALREADY_ACTIVE' }),
    })
  })

  it('returns the already-registered shape when the vendor reports ALREADY_ACTIVE (LIVE)', async () => {
    registerParking.mockResolvedValue({
      status: 'ALREADY_ACTIVE',
      ok: true,
      message: 'THIS PLATE ALREADY HAS A SESSION TODAY',
      licensePlate: 'KIOSK1',
      window: WINDOW,
      snippet: '',
      httpStatus: 200,
      existing: {
        active: true,
        existingKind: 'LIVE',
        expiry: '2026-11-12T10:30:00',
      },
    })

    const res = await POST(post({ licensePlate: 'KIOSK1', arrivedAt: new Date().toISOString() }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.alreadyActive).toBe(true)
    expect(body.existingKind).toBe('LIVE')
    expect(body.existingExpiry).toBe('2026-11-12T10:30:00')
    expect(body.registration.licensePlate).toBe('KIOSK1')
    expect(body.registration.status).toBe('ALREADY_ACTIVE')
  })

  it('registers the plate, persists the result and returns the extend link', async () => {
    const arrivedAt = new Date().toISOString()
    const res = await POST(post({ licensePlate: 'quz 69', arrivedAt }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(registerParking).toHaveBeenCalledWith(
      expect.objectContaining({
        plate: 'QUZ69',
        arrivedAt: new Date(arrivedAt),
        timezone: 'Pacific/Auckland',
        target: expect.objectContaining({ carparkId: 19, durationMinutes: 90 }),
      }),
    )
    expect(prisma.parkingRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        staffId: 's1',
        licensePlate: 'QUZ69',
        status: 'CONFIRMED',
        confirmationRef: '12345',
      }),
    })
    expect(body.result.status).toBe('CONFIRMED')
    expect(body.registration.id).toBe('r1')
    expect(body.extendUrl).toContain('LicensePlate=QUZ69')
    expect(body.existingKind).toBeNull()
  })

  it('resolves a shared receiver at the source, stamps the registration at the source and returns sharedFrom (#424)', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'REC', role: 'STAFF' })
    prisma.venue.findFirst.mockResolvedValueOnce({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: {
        id: 'SRC',
        name: 'SOURCE VENUE',
        timezone: 'Australia/Sydney',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { ftp: true },
        sharedFtpVenueId: null,
      },
    })
    prisma.parkingConfig.findUnique.mockResolvedValue({ ...CONFIG, venueId: 'SRC' })
    prisma.ftpSettings.findUnique.mockResolvedValue({ contactEmail: 'src@venue.nz' })

    const arrivedAt = new Date().toISOString()
    const res = await POST(post({ licensePlate: 'quz 69', arrivedAt }))
    expect(res.status).toBe(200)
    expect(prisma.parkingConfig.findUnique).toHaveBeenCalledWith({ where: { venueId: 'SRC' } })
    expect(prisma.parkingRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'SRC', staffId: 's1' }),
    })
    expect(registerParking).toHaveBeenCalledWith(
      expect.objectContaining({ timezone: 'Australia/Sydney', customerEmail: 'src@venue.nz' }),
    )
    expect((await res.json()).sharedFrom).toEqual({ venueId: 'SRC', venueName: 'SOURCE VENUE' })
  })

  it('fails closed when the shared FTP link is broken (#424)', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'REC', role: 'STAFF' })
    prisma.venue.findFirst.mockResolvedValue({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: {
        id: 'SRC',
        name: 'SOURCE VENUE',
        timezone: 'Pacific/Auckland',
        isActive: false,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { ftp: true },
        sharedFtpVenueId: null,
      },
    })
    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    expect(res.status).toBe(403)
    expect(prisma.parkingConfig.findUnique).not.toHaveBeenCalled()
    expect(await (await GET()).json()).toEqual({ enabled: false })
  })

  it('returns 502 when Scan2Pay does not confirm', async () => {
    registerParking.mockResolvedValue({
      status: 'FAILED',
      ok: false,
      message: 'SCAN2PAY RETURNED 503',
      licensePlate: 'QUZ69',
      window: WINDOW,
      snippet: '',
      httpStatus: 503,
    })

    const res = await POST(post({ licensePlate: 'QUZ69', arrivedAt: new Date().toISOString() }))
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBe('SCAN2PAY RETURNED 503')
  })
})
