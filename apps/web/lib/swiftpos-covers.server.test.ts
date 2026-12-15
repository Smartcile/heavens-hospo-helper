import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchCoversReport: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchCoversReport: mocks.fetchCoversReport }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { runSwiftPosCoversReport, SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE } from '@/lib/swiftpos-covers.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'
import { encryptSecret } from '@/lib/secret-encryption.server'
import type { CoversQuery, CoversReport } from '@/lib/swiftpos-covers'

const venue = (overrides: Record<string, unknown> = {}) => ({
  id: 'v1',
  name: 'DEMO',
  swiftPosBaseUrl: 'http://swift:5080',
  timezone: 'Pacific/Auckland',
  swiftPosLastCheck: null,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  ...overrides,
})

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'OK',
  canProceed: true,
}

const QUERY: CoversQuery = {
  from: '2026-11-01',
  to: '2026-11-02',
  groupBy: 'day',
  location: null,
  terminal: null,
  clerk: null,
  table: null,
  compareFrom: null,
  compareTo: null,
}

const REPORT: CoversReport = {
  groupBy: 'day',
  rows: [
    {
      key: '2026-11-01',
      label: '2026-11-01',
      adultCovers: 20,
      childCovers: 3,
      covers: 23,
      receipts: 10,
      coversPerReceipt: 2.3,
      gross: 460.5,
      avgSpendPerCover: 20.02,
    },
  ],
  totals: {
    key: 'TOTAL',
    label: 'Total',
    adultCovers: 20,
    childCovers: 3,
    covers: 23,
    receipts: 10,
    coversPerReceipt: 2.3,
    gross: 460.5,
    avgSpendPerCover: 20.02,
  },
  comparison: null,
  truncated: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.venue.findUnique.mockResolvedValue(venue())
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchCoversReport.mockResolvedValue(REPORT)
})

describe('runSwiftPosCoversReport', () => {
  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const result = await runSwiftPosCoversReport({ venueId: 'missing', query: QUERY })
    expect(result).toEqual({ ok: false, status: 404, body: { error: 'Venue not found' } })
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('returns the not-connected error without calling the vendor', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue({ swiftPosBaseUrl: null }))
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(400)
      expect(result.body.error).toContain('SWIFTPOS NOT CONNECTED')
    }
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('rejects an invalid query with 400 before any vendor call', async () => {
    const result = await runSwiftPosCoversReport({
      venueId: 'v1',
      query: {
        ...QUERY,
        compareFrom: '2026-11-02',
        compareTo: '2026-11-03',
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(400)
      expect(result.body.error).toBe('COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE')
    }
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('fails closed on an identity mismatch (409)', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      ...OK_IDENTITY,
      status: 'MISMATCH',
      canProceed: false,
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(409)
      expect(result.body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    }
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('returns the parsed report, query, venue and duration on success', async () => {
    const truncated = { ...REPORT, truncated: true }
    mocks.fetchCoversReport.mockResolvedValue(truncated)

    const result = await runSwiftPosCoversReport({
      venueId: 'v1',
      query: QUERY,
      venue: venue(),
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.venue.swiftPosBaseUrl).toBe('http://swift:5080')
      expect(result.query).toEqual(QUERY)
      expect(result.report).toEqual(truncated)
      expect(result.report.truncated).toBe(true)
      expect(result.durationMs).toBeGreaterThanOrEqual(0)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('passes the stored Bearer token via the connection and never in the query', async () => {
    const token = 'sdos_CoversToken1234'
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue({ swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(token) }),
    )
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result.ok).toBe(true)
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift:5080', authMode: 'TOKEN', authToken: token }),
      QUERY,
    )
  })

  it('maps a 401/403 auth failure to 502 authFailed with the vendor code only', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result).toEqual({
      ok: false,
      status: 502,
      body: {
        error: SWIFTPOS_AUTH_FAILED_MESSAGE,
        authFailed: true,
        vendorCode: 'AUTH_INVALID',
      },
    })

    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const forbidden = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(forbidden).toEqual({
      ok: false,
      status: 502,
      body: {
        error: SWIFTPOS_AUTH_FAILED_MESSAGE,
        authFailed: true,
        vendorCode: 'SCOPE_DENIED',
      },
    })
  })

  it('passes through a vendor 400 validation error with its detail', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(400, 'SwiftDOSnet returned 400 Bad Request — LOCATION MUST BE A SHORT'),
    )
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(400)
      expect(result.body.error).toContain('LOCATION MUST BE A SHORT')
    }
  })

  it('maps a missing endpoint (404) to a clear 502 unavailable message', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const result = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(result).toEqual({
      ok: false,
      status: 502,
      body: { error: SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE },
    })
  })

  it('maps a vendor 500 or network failure to 502 unavailable, never an empty report', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error — covers query failed'),
    )
    const serverError = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(serverError.ok).toBe(false)
    if (!serverError.ok) {
      expect(serverError.status).toBe(502)
      expect(serverError.body.error).toContain('COULD NOT REACH SWIFTDOSNET')
      expect(serverError.body.error).toContain('covers query failed')
      expect(serverError.body).not.toHaveProperty('rows')
    }

    mocks.fetchCoversReport.mockRejectedValue(new Error('connection refused'))
    const network = await runSwiftPosCoversReport({ venueId: 'v1', query: QUERY })
    expect(network.ok).toBe(false)
    if (!network.ok) {
      expect(network.status).toBe(502)
      expect(network.body.error).toContain('connection refused')
    }
  })
})
