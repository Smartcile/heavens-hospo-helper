import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { getWorkerSession, prisma } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  prisma: {
    ftpSettings: { findUnique: vi.fn() },
    venue: { findFirst: vi.fn() },
    staffParkingArea: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    staffParkingPlate: { findMany: vi.fn() },
    staffParkingPlateRequest: { findMany: vi.fn(), create: vi.fn() },
  },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const SETTINGS = {
  venueId: 'v1',
  staffParkingEnabled: true,
  staffCarparkName: 'STAFF',
  staffCarparkNotes: null,
  deletedAt: null,
}

const AREA = { id: 'a1', name: 'BACK LOT', venueId: 'v1', isActive: true, deletedAt: null }

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/worker/parking/staff-plate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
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
  prisma.ftpSettings.findUnique.mockResolvedValue(SETTINGS)
  prisma.staffParkingArea.findMany.mockResolvedValue([
    { id: 'a1', name: 'BACK LOT', notes: null, isActive: true, sortOrder: 0 },
  ])
  prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a1' })
  prisma.staffParkingArea.findUnique.mockResolvedValue(AREA)
  prisma.staffParkingPlate.findMany.mockResolvedValue([])
  prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
  prisma.staffParkingPlateRequest.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'r1',
      ...data,
    }),
  )
})

describe('GET /api/worker/parking/staff-plate', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('is silent when staff plates are off', async () => {
    prisma.ftpSettings.findUnique.mockResolvedValue(null)
    expect(await (await GET()).json()).toEqual({ enabled: false })
  })

  it('returns per-area plates and requests plus the legacy flat arrays', async () => {
    const plate = {
      id: 'p1',
      plate: 'ABC123',
      status: 'ACTIVE',
      staffParkingAreaId: 'a1',
      area: { id: 'a1', name: 'BACK LOT' },
    }
    prisma.staffParkingPlate.findMany.mockResolvedValue([plate])
    const body = await (await GET()).json()
    expect(body.enabled).toBe(true)
    expect(body.areas).toHaveLength(1)
    expect(body.areas[0].name).toBe('BACK LOT')
    expect(body.areas[0].plates).toEqual([plate])
    // One-release compatibility for a cached worker page.
    expect(body.plates).toEqual([plate])
    expect(body.settings.name).toBe('STAFF')
  })

  it('hides an inactive area unless the person has history there', async () => {
    prisma.staffParkingArea.findMany.mockResolvedValue([
      { id: 'a1', name: 'BACK LOT', notes: null, isActive: true, sortOrder: 0 },
      { id: 'a2', name: 'BASEMENT', notes: null, isActive: false, sortOrder: 1 },
    ])
    expect((await (await GET()).json()).areas).toHaveLength(1)

    prisma.staffParkingPlate.findMany.mockResolvedValue([
      {
        id: 'p1',
        plate: 'OLD1',
        status: 'RETIRED',
        staffParkingAreaId: 'a2',
        area: { id: 'a2', name: 'BASEMENT' },
      },
    ])
    const body = await (await GET()).json()
    expect(body.areas.map((area: { id: string }) => area.id)).toEqual(['a1', 'a2'])
    expect(body.areas[1].isActive).toBe(false)
  })

  it('keeps a live null-area plate visible under a non-assignable UNASSIGNED area', async () => {
    prisma.staffParkingArea.findMany.mockResolvedValue([])
    prisma.staffParkingPlate.findMany.mockResolvedValue([
      {
        id: 'p1',
        plate: 'OLD1',
        status: 'ACTIVE',
        staffParkingAreaId: null,
        area: null,
      },
    ])
    const body = await (await GET()).json()
    expect(body.areas).toHaveLength(1)
    expect(body.areas[0]).toMatchObject({
      id: 'unassigned',
      name: 'UNASSIGNED',
      assignable: false,
    })
    expect(body.areas[0].plates).toHaveLength(1)
  })
})

describe('POST /api/worker/parking/staff-plate', () => {
  it('refuses when staff plates are off', async () => {
    prisma.ftpSettings.findUnique.mockResolvedValue(null)
    expect((await POST(post({ licensePlate: 'ABC123' }))).status).toBe(403)
  })

  it('requires a note once a plate already exists in the target area', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([
        {
          id: 'p1',
          plate: 'OLD1',
          status: 'ACTIVE',
          staffParkingAreaId: 'a1',
          area: { id: 'a1', name: 'BACK LOT' },
        },
      ])
      .mockResolvedValueOnce([])
    const res = await POST(post({ licensePlate: 'NEW99' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('NOTE')
  })

  it('falls back to the first active area for a cached client that omits it', async () => {
    const res = await POST(post({ licensePlate: 'abc123', reason: 'first car' }))
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.findFirst).toHaveBeenCalled()
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        staffId: 's1',
        staffParkingAreaId: 'a1',
        plate: 'ABC123',
        previousPlate: null,
        reason: 'first car',
        status: 'PENDING',
      }),
    })
  })

  it('sends the explicit area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, id: 'a2', name: 'BASEMENT' })
    const res = await POST(
      post({ licensePlate: 'ABC123', staffParkingAreaId: 'a2' }),
    )
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'a2' } }),
    )
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ staffParkingAreaId: 'a2' }),
    })
  })

  it('asks a manager to set up an area when none exist', async () => {
    prisma.staffParkingArea.findFirst.mockResolvedValue(null)
    const res = await POST(post({ licensePlate: 'ABC123' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('ASK A MANAGER')
  })

  it('rejects an inactive area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, isActive: false })
    const res = await POST(post({ licensePlate: 'ABC123', staffParkingAreaId: 'a1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('NOT ACTIVE')
  })

  it('reads and writes a shared receiver at the source venue and returns sharedFrom (#424)', async () => {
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
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { ftp: true },
        sharedFtpVenueId: null,
      },
    })
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, venueId: 'SRC' })
    prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a1' })

    const body = await (await GET()).json()
    expect(body.sharedFrom).toEqual({ venueId: 'SRC', venueName: 'SOURCE VENUE' })
    expect(prisma.ftpSettings.findUnique).toHaveBeenCalledWith({ where: { venueId: 'SRC' } })
    expect(prisma.staffParkingArea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )

    const res = await POST(post({ licensePlate: 'ABC123', staffParkingAreaId: 'a1' }))
    expect(res.status).toBe(200)
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'SRC', staffId: 's1', plate: 'ABC123' }),
    })
  })

  it('fails closed when the shared link is broken (#424)', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'REC', role: 'STAFF' })
    prisma.venue.findFirst.mockResolvedValue({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: false,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: null,
    })
    expect(await (await GET()).json()).toEqual({ enabled: false })
    const res = await POST(post({ licensePlate: 'ABC123' }))
    expect(res.status).toBe(403)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
  })

  it('rejects a cross-venue area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, venueId: 'v2' })
    const res = await POST(post({ licensePlate: 'ABC123', staffParkingAreaId: 'a1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('NOT FOUND')
  })

  it('captures the previous plate when changing a plate', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([
        {
          id: 'p1',
          plate: 'OLD1',
          status: 'ACTIVE',
          staffParkingAreaId: 'a1',
          area: { id: 'a1', name: 'BACK LOT' },
        },
      ])
      .mockResolvedValueOnce([])
    const res = await POST(
      post({ licensePlate: 'NEW99', reason: 'new car', replacePlateId: 'p1' }),
    )
    expect(res.status).toBe(200)
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ previousPlate: 'OLD1', plate: 'NEW99' }),
    })
  })

  it('refuses to change a plate that belongs to another area (MOVE is manager-only)', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([
        {
          id: 'p1',
          plate: 'OLD1',
          status: 'ACTIVE',
          staffParkingAreaId: 'a2',
          area: { id: 'a2', name: 'BASEMENT' },
        },
      ])
      .mockResolvedValueOnce([])
    const res = await POST(
      post({ licensePlate: 'NEW99', reason: 'new car', replacePlateId: 'p1' }),
    )
    expect(res.status).toBe(404)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
  })

  it("refuses another staff member's plate", async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ staffId: 's2', plate: 'ABC123' }])
    const res = await POST(post({ licensePlate: 'ABC123', reason: 'mine now' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('ANOTHER STAFF MEMBER')
  })

  it('rejects a plate already active for this person in another area and names it', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([
        {
          id: 'p1',
          plate: 'ABC123',
          status: 'ACTIVE',
          staffParkingAreaId: 'a2',
          area: { id: 'a2', name: 'BASEMENT' },
        },
      ])
      .mockResolvedValueOnce([])
    const res = await POST(post({ licensePlate: 'abc123', reason: 'x' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('IN BASEMENT')
  })

  it('rejects a plate already pending in another area and names it', async () => {
    prisma.staffParkingPlateRequest.findMany.mockResolvedValue([
      {
        plate: 'ABC123',
        staffParkingAreaId: 'a2',
        area: { id: 'a2', name: 'BASEMENT' },
      },
    ])
    const res = await POST(post({ licensePlate: 'ABC123' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('ALREADY WAITING FOR APPROVAL IN BASEMENT')
  })

  it('allows a different plate in a second area without a reason', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([
        {
          id: 'p1',
          plate: 'OLD1',
          status: 'ACTIVE',
          staffParkingAreaId: 'a2',
          area: { id: 'a2', name: 'BASEMENT' },
        },
      ])
      .mockResolvedValueOnce([])
    const res = await POST(post({ licensePlate: 'NEW99', staffParkingAreaId: 'a1' }))
    expect(res.status).toBe(200)
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ staffParkingAreaId: 'a1', plate: 'NEW99' }),
    })
  })
})
