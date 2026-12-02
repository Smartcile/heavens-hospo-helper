import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const { runParkingHealthChecks, runFtpHealthChecks, runFtpClaimPipelineHealthChecks } =
  vi.hoisted(() => ({
    runParkingHealthChecks: vi.fn(),
    runFtpHealthChecks: vi.fn(),
    runFtpClaimPipelineHealthChecks: vi.fn(),
  }))

vi.mock('@/lib/parking-health.server', () => ({ runParkingHealthChecks }))
vi.mock('@/lib/ftp-health.server', () => ({ runFtpHealthChecks }))
vi.mock('@/lib/ftp-claim-health.server', () => ({ runFtpClaimPipelineHealthChecks }))

import { GET } from './route'

function req(url = 'http://localhost/api/cron/parking-health', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

const RESULTS = [
  { venueId: 'v1', mode: 'READINESS', ok: true, message: 'FORM READY', httpStatus: 200, durationMs: 5 },
  { venueId: 'v2', mode: 'READINESS', ok: false, message: 'HTTP 502', httpStatus: 502, durationMs: 5 },
  { venueId: 'v3', mode: 'READINESS', ok: true, message: 'ALREADY CHECKED TODAY', httpStatus: 0, durationMs: 0, skipped: 'ALREADY CHECKED TODAY' },
]

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runParkingHealthChecks.mockResolvedValue(RESULTS)
  runFtpHealthChecks.mockResolvedValue([])
  runFtpClaimPipelineHealthChecks.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/parking-health', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    expect(runParkingHealthChecks).not.toHaveBeenCalled()
  })

  it('runs the checks and summarises the result', async () => {
    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(runParkingHealthChecks).toHaveBeenCalledWith({ force: false })
    expect(runFtpHealthChecks).toHaveBeenCalledWith({ force: false })
    expect(runFtpClaimPipelineHealthChecks).toHaveBeenCalled()
    expect(body).toMatchObject({ checked: 3, failed: 1, skipped: 1 })
    expect(body.ftp).toMatchObject({ checked: 0, failed: 0, skipped: 0 })
    expect(body.pipeline).toMatchObject({ checked: 0, failed: 0 })
  })

  it('summarises the claim pipeline result', async () => {
    runFtpClaimPipelineHealthChecks.mockResolvedValue([
      {
        venueId: 'v1',
        typeId: 't1',
        typeName: 'RAYC',
        mode: 'PIPELINE',
        ok: true,
        message: 'CLAIM PIPELINE OK',
        httpStatus: null,
        durationMs: 3,
      },
      {
        venueId: 'v1',
        typeId: 't2',
        typeName: 'TRUST',
        mode: 'PIPELINE',
        ok: false,
        message: 'CLAIM PIPELINE FAILED: database down',
        httpStatus: null,
        durationMs: 2,
      },
    ])

    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(body.pipeline).toMatchObject({ checked: 2, failed: 1 })
  })

  it('passes force=1 through to the runner', async () => {
    await GET(req('http://localhost/api/cron/parking-health?force=1', 'test-secret'))
    expect(runParkingHealthChecks).toHaveBeenCalledWith({ force: true })
  })
})
