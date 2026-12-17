import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  requireWorkerKey: vi.fn(),
  createFoodSafetyRecord: vi.fn(),
  listFoodSafetyRecords: vi.fn(),
  loadFoodSafetyRecordOptions: vi.fn(),
  workerFoodSafetyAccessForVenue: vi.fn(),
  workerActorName: vi.fn(),
  prisma: {
    hsAlert: { create: vi.fn() },
    notice: { create: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: mocks.requireWorkerKey }))
vi.mock('@/lib/food-safety-records.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/food-safety-records.server')>()
  return {
    ...actual,
    createFoodSafetyRecord: mocks.createFoodSafetyRecord,
    listFoodSafetyRecords: mocks.listFoodSafetyRecords,
    loadFoodSafetyRecordOptions: mocks.loadFoodSafetyRecordOptions,
    workerFoodSafetyAccessForVenue: mocks.workerFoodSafetyAccessForVenue,
    workerActorName: mocks.workerActorName,
  }
})

import { GET, POST } from './route'
import { WORKER_FOOD_SAFETY_RECORD_TYPES } from '@/lib/food-safety-records'
import { DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER } from '@/lib/food-safety-temperature'

const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

const RECORD = {
  id: 'r1',
  venueId: 'v1',
  type: 'FRIDGE_TEMP',
  recordDate: '2026-12-14',
  recordTime: '08:00',
  title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
  summary: 'FRIDGE 1 · 3°C',
  result: 'PASS',
  recordedById: 'st1',
  recordedByName: 'ALEX CHEN',
  temperatureC: 3,
  data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3 },
}
const FAILED_RECORD = {
  ...RECORD,
  id: 'r2',
  result: 'FAIL',
  summary: 'FRIDGE 1 · 8°C',
  temperatureC: 8,
  data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 8 },
}
const OPTIONS = { suppliers: [], staff: [], menuItems: [], inventoryItems: [], methods: [] }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({
    staffId: 'st1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    role: 'STAFF',
    expiresAt: 0,
  })
  mocks.requireWorkerKey.mockResolvedValue(null)
  mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({
    enabled: true,
    today: '2026-12-15',
    temperaturePicker: DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
  })
  mocks.workerActorName.mockResolvedValue('ALEX CHEN')
  mocks.listFoodSafetyRecords.mockResolvedValue([RECORD])
  mocks.createFoodSafetyRecord.mockResolvedValue({ ok: true, record: RECORD })
  mocks.loadFoodSafetyRecordOptions.mockResolvedValue(OPTIONS)
  mocks.prisma.hsAlert.create.mockResolvedValue({ id: 'a1' })
  mocks.prisma.notice.create.mockResolvedValue({ id: 'n1' })
})

describe('GET /api/worker/food-safety/records', () => {
  it('requires a worker session and passes through a profile denial', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(null, 'worker.food-safety.view')

    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await GET(getReq())).status).toBe(403)
    expect(mocks.listFoodSafetyRecords).not.toHaveBeenCalled()
  })

  it('rejects when the venue has not enabled the worker food-safety screen', async () => {
    mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({ enabled: false, today: '2026-12-15' })
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('NOT ENABLED')
    expect(mocks.listFoodSafetyRecords).not.toHaveBeenCalled()
    expect(mocks.loadFoodSafetyRecordOptions).not.toHaveBeenCalled()
  })

  it('returns allow-listed records, the allow-list, venue today and options with parsed filters', async () => {
    const res = await GET(getReq('category=TEMPERATURES&result=fail&from=2026-12-01&type=FRIDGE_TEMP'))
    expect(res.status).toBe(200)
    expect(mocks.listFoodSafetyRecords).toHaveBeenCalledWith({
      venueId: 'v1',
      filters: { category: 'TEMPERATURES', type: 'FRIDGE_TEMP', from: '2026-12-01', result: 'FAIL' },
      types: WORKER_FOOD_SAFETY_RECORD_TYPES,
      take: 100,
    })
    expect(mocks.loadFoodSafetyRecordOptions).toHaveBeenCalledWith('v1')
    expect(await res.json()).toEqual({
      records: [RECORD],
      types: [...WORKER_FOOD_SAFETY_RECORD_TYPES],
      today: '2026-12-15',
      options: OPTIONS,
      temperaturePicker: DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
    })
  })

  it('returns the resolved venue temperature picker block (#498)', async () => {
    mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({
      enabled: true,
      today: '2026-12-15',
      temperaturePicker: { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 },
    })
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    expect((await res.json()).temperaturePicker).toEqual({
      defaultC: 2.5,
      minC: 1,
      maxC: 6,
      stepC: 0.25,
    })
  })
})

describe('POST /api/worker/food-safety/records', () => {
  it('requires a worker session and the record profile key', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    expect((await POST(postReq({ type: 'FRIDGE_TEMP' }))).status).toBe(401)

    mocks.getWorkerSession.mockResolvedValue({
      staffId: 'st1',
      venueId: 'v1',
      departmentId: null,
      firstName: 'ALEX',
      role: 'STAFF',
      expiresAt: 0,
    })
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await POST(postReq({ type: 'FRIDGE_TEMP' }))).status).toBe(403)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 'st1' }),
      'worker.food-safety.record',
    )
    expect(mocks.createFoodSafetyRecord).not.toHaveBeenCalled()
  })

  it('rejects when the venue toggle is off', async () => {
    mocks.workerFoodSafetyAccessForVenue.mockResolvedValue({ enabled: false, today: '2026-12-15' })
    const res = await POST(postReq({ type: 'FRIDGE_TEMP' }))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('NOT ENABLED')
    expect(mocks.createFoodSafetyRecord).not.toHaveBeenCalled()
  })

  it('rejects a malformed body with 400', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    expect((await POST(postReq([]))).status).toBe(400)
    expect(
      (await POST({ json: async () => { throw new Error('bad json') } } as unknown as NextRequest)).status,
    ).toBe(400)
    expect(mocks.createFoodSafetyRecord).not.toHaveBeenCalled()
  })

  it('rejects a type outside the floor allow-list with 403 and zero writes', async () => {
    for (const type of ['INTERNAL_AUDIT', 'cook_check', '', 42, undefined]) {
      const res = await POST(postReq({ type, data: { fridgeName: 'F1' } }))
      expect(res.status).toBe(403)
      expect((await res.json()).error).toBe('THIS RECORD TYPE IS NOT AVAILABLE ON THE FLOOR')
    }
    expect(mocks.createFoodSafetyRecord).not.toHaveBeenCalled()
    expect(mocks.workerActorName).not.toHaveBeenCalled()
  })

  it('creates the record with the session venue and actor, ignoring spoofed attribution and proof', async () => {
    const res = await POST(
      postReq({
        venueId: 'v2',
        recordedById: 'spoofed-user',
        recordedByName: 'SPOOFED NAME',
        isProof: true,
        type: 'fridge_temp',
        data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3, isProof: true },
      }),
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ record: RECORD })
    expect(mocks.workerActorName).toHaveBeenCalledWith('st1', 'ALEX')
    expect(mocks.createFoodSafetyRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        actorId: 'st1',
        actorName: 'ALEX CHEN',
        defaultDate: '2026-12-15',
      }),
    )
    const call = mocks.createFoodSafetyRecord.mock.calls[0][0] as { input: Record<string, unknown> }
    expect(call.input.type).toBe('fridge_temp')
    expect(call.input).not.toHaveProperty('venueId')
    expect(call.input).not.toHaveProperty('recordedById')
    expect(call.input).not.toHaveProperty('recordedByName')
    expect(call.input).not.toHaveProperty('isProof')
    expect((call.input.data as Record<string, unknown>)).not.toHaveProperty('isProof')
    expect(mocks.prisma.hsAlert.create).not.toHaveBeenCalled()
  })

  it('passes validation errors through as 422', async () => {
    mocks.createFoodSafetyRecord.mockResolvedValue({ ok: false, status: 422, error: 'CHOOSE A RECORD DATE' })
    const res = await POST(postReq({ type: 'FRIDGE_TEMP' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('CHOOSE A RECORD DATE')
  })

  it('raises the shared RECORD_FAIL escalation on a FAIL save', async () => {
    mocks.createFoodSafetyRecord.mockResolvedValue({ ok: true, record: FAILED_RECORD })
    const res = await POST(postReq({ type: 'FRIDGE_TEMP', data: FAILED_RECORD.data }))
    expect(res.status).toBe(201)
    expect(mocks.prisma.hsAlert.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        recordId: 'r2',
        severity: 'WARNING',
        kind: 'RECORD_FAIL',
        message: 'FRIDGE / CHILLER TEMPERATURE CHECK - FRIDGE 1 · 8°C',
        value: 8,
      },
    })
    expect(mocks.prisma.notice.create).not.toHaveBeenCalled()
  })

  it('still returns 201 when the alert insert throws', async () => {
    mocks.createFoodSafetyRecord.mockResolvedValue({ ok: true, record: FAILED_RECORD })
    mocks.prisma.hsAlert.create.mockRejectedValue(new Error('db down'))
    const res = await POST(postReq({ type: 'FRIDGE_TEMP' }))
    expect(res.status).toBe(201)
    expect(mocks.prisma.hsAlert.create).toHaveBeenCalled()
  })
})
