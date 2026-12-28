import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest, NextResponse } from 'next/server'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: {
    floorPlanSetup: { findFirst: vi.fn(), update: vi.fn() },
  },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/furniture-server', () => ({ resolvePlacedFurniture: vi.fn() }))

import { GET, PUT } from './route'
import { resolvePlacedFurniture } from '@/lib/furniture-server'

const req = (body: unknown) =>
  ({ json: async () => body }) as unknown as NextRequest

describe('PUT /api/worker/floorplan/setups/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
    prisma.floorPlanSetup.findFirst.mockResolvedValue({ id: 'setup1' })
    prisma.floorPlanSetup.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'setup1',
      ...data,
    }))
  })

  it('rejects a worker without worker.floorplan.manage', async () => {
    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })

    const res = await PUT(req({ roomName: 'BAR' }), { params: { id: 'setup1' } })

    expect(res.status).toBe(403)
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('404s a setup outside the worker venue', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    const res = await PUT(req({ roomName: 'BAR' }), { params: { id: 'setup1' } })

    expect(res.status).toBe(404)
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('normalises room metadata and photos for a manager', async () => {
    const res = await PUT(
      req({
        name: ' main room setup ',
        roomName: ' function room ',
        guestCapacity: '22',
        setupStyle: ' sit down ',
        imageUrls: ['/api/upload/a.jpg', 'javascript:alert(1)'],
        notes: '  ',
      }),
      { params: { id: 'setup1' } },
    )

    expect(prisma.floorPlanSetup.update).toHaveBeenCalledWith({
      where: { id: 'setup1' },
      data: {
        name: 'MAIN ROOM SETUP',
        notes: null,
        roomName: 'FUNCTION ROOM',
        guestCapacity: 22,
        setupStyle: 'SIT DOWN',
        imageUrls: ['/api/upload/a.jpg'],
      },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ id: 'setup1', roomName: 'FUNCTION ROOM' })
  })

  it('rejects a blank setup name', async () => {
    const res = await PUT(req({ name: '   ' }), { params: { id: 'setup1' } })

    expect(res.status).toBe(400)
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })

  it('rejects an empty update', async () => {
    const res = await PUT(req({}), { params: { id: 'setup1' } })

    expect(res.status).toBe(400)
    expect(prisma.floorPlanSetup.update).not.toHaveBeenCalled()
  })
})

describe('GET /api/worker/floorplan/setups/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 'setup1',
      name: 'WEDDING',
      roomName: null,
      guestCapacity: 40,
      setupStyle: null,
      imageUrls: [],
      notes: null,
      floorPlan: { name: 'MAIN' },
      items: [{
        id: 'i1', x: 10, y: 20, rotation: 0, chairs: null, furnitureItemId: 'f1', tableProfileId: null,
        tableGroupId: 'g1', sectionId: null, assignedNumber: '1',
        furnitureItem: { id: 'f1', chairItem: { elementWidth: 42, elementDepth: 40 } },
      }],
    })
    vi.mocked(resolvePlacedFurniture).mockReturnValue({
      id: 'f1', name: 'ROUND', width: 80, depth: 80, shape: 'CIRCLE', vertices: null,
      colour: '#fff', chairCount: 8, seatingDensity: 60, maxHeadChairs: 1,
    })
  })

  it('exposes furniture chair rules and groups for the worker canvas', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/worker/floorplan/setups/setup1'),
      { params: { id: 'setup1' } },
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.items[0]).toMatchObject({
      id: 'i1',
      seatingDensity: 60,
      maxHeadChairs: 1,
      tableGroupId: 'g1',
      shape: 'CIRCLE',
      chairCount: 8,
      chairWidth: 42,
      chairDepth: 40,
    })
  })

  it('defaults chair dimensions to 45 cm when the furniture has no chair item', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      id: 'setup1',
      name: 'WEDDING',
      roomName: null,
      guestCapacity: 40,
      setupStyle: null,
      imageUrls: [],
      notes: null,
      floorPlan: { name: 'MAIN' },
      items: [{ id: 'i1', x: 0, y: 0, rotation: 0, chairs: null, furnitureItemId: 'f1', tableProfileId: null, tableGroupId: null, sectionId: null, assignedNumber: null, furnitureItem: { id: 'f1', chairItem: null } }],
    })
    const res = await GET(
      new NextRequest('http://localhost/api/worker/floorplan/setups/setup1'),
      { params: { id: 'setup1' } },
    )
    const body = await res.json()
    expect(body.items[0]).toMatchObject({ chairWidth: 45, chairDepth: 45 })
  })

  it('rejects a worker without worker.floorplan.view', async () => {
    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    const res = await GET(
      new NextRequest('http://localhost/api/worker/floorplan/setups/setup1'),
      { params: { id: 'setup1' } },
    )
    expect(res.status).toBe(403)
  })
})
