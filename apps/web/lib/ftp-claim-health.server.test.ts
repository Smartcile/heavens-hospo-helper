import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  typeFindMany,
  healthCreate,
  transaction,
  queryRaw,
  claimCreate,
} = vi.hoisted(() => ({
  typeFindMany: vi.fn(),
  healthCreate: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  claimCreate: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: { findMany: typeFindMany },
    parkingHealthCheck: { create: healthCreate },
    $transaction: transaction,
  },
}))

import { runFtpClaimPipelineHealthChecks } from './ftp-claim-health.server'

const NOW = new Date('2026-12-03T10:00:00.000Z')

const TYPE = {
  id: 't1',
  venueId: 'v1',
  name: 'RAYC',
  claimCode: '12345',
}

function lockSql(): string {
  const [strings] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
  return strings.join('?')
}

beforeEach(() => {
  vi.clearAllMocks()
  typeFindMany.mockResolvedValue([TYPE])
  queryRaw.mockResolvedValue([{ locked: 1 }])
  claimCreate.mockResolvedValue({ id: 'health-claim' })
  healthCreate.mockResolvedValue({})
  transaction.mockImplementation(
    async (callback: (tx: unknown) => unknown) =>
      callback({ $queryRaw: queryRaw, ftpClaim: { create: claimCreate } }),
  )
})

describe('runFtpClaimPipelineHealthChecks', () => {
  it('probes the advisory lock and FtpClaim insert, then records a pass', async () => {
    const results = await runFtpClaimPipelineHealthChecks({ now: NOW })

    expect(typeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, deletedAt: null },
      }),
    )
    expect(transaction).toHaveBeenCalledTimes(1)

    // Same supported outer-column shape as submitFtpClaim, with a namespaced
    // key so the probe can never block a real claim.
    expect(lockSql()).toContain('SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock')
    expect(lockSql()).toContain('AS lock_acquired')
    expect((queryRaw.mock.calls[0] as unknown[]).slice(1)).toEqual(['health:t1'])

    expect(claimCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        typeId: 't1',
        typeName: 'RAYC',
        credentialKind: 'HEALTH',
        licensePlate: null,
        status: 'PENDING',
        message: 'CLAIM PIPELINE HEALTH CHECK',
      }),
    })
    expect(healthCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        typeId: 't1',
        source: 'FTP_CLAIM_PIPELINE',
        mode: 'PIPELINE',
        ok: true,
        message: 'CLAIM PIPELINE OK',
        checkedAt: NOW,
      }),
    })
    expect(results).toEqual([
      {
        venueId: 'v1',
        typeId: 't1',
        typeName: 'RAYC',
        mode: 'PIPELINE',
        ok: true,
        message: 'CLAIM PIPELINE OK',
        httpStatus: null,
        durationMs: expect.any(Number),
      },
    ])
  })

  it('rolls the transaction back and does not report the sentinel as a failure', async () => {
    let rolledBack = false
    transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => {
      try {
        return await callback({ $queryRaw: queryRaw, ftpClaim: { create: claimCreate } })
      } catch (error) {
        rolledBack = true
        throw error
      }
    })

    const [result] = await runFtpClaimPipelineHealthChecks({ now: NOW })

    expect(rolledBack).toBe(true)
    expect(result.ok).toBe(true)
    expect(result.message).toBe('CLAIM PIPELINE OK')
  })

  it('records a failure when the lock/insert transaction throws (the #241 P2010)', async () => {
    queryRaw.mockRejectedValue(
      new Error("Failed to deserialize column of type 'void'."),
    )

    const [result] = await runFtpClaimPipelineHealthChecks({ now: NOW })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('CLAIM PIPELINE FAILED')
    expect(result.message).toContain("Failed to deserialize column of type 'void'")
    expect(healthCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'FTP_CLAIM_PIPELINE',
        mode: 'PIPELINE',
        ok: false,
      }),
    })
  })

  it('probes every active type and isolates a failing type', async () => {
    typeFindMany.mockResolvedValue([
      TYPE,
      { id: 't2', venueId: 'v1', name: 'TRUST', claimCode: null },
    ])
    queryRaw.mockImplementation(async (_strings: TemplateStringsArray, key: string) => {
      if (key === 'health:t1') throw new Error('DATABASE DOWN')
      return [{ locked: 1 }]
    })

    const results = await runFtpClaimPipelineHealthChecks({ now: NOW })

    expect(results.map((result) => [result.typeId, result.ok])).toEqual([
      ['t1', false],
      ['t2', true],
    ])
    expect(healthCreate).toHaveBeenCalledTimes(2)
  })

  it('does nothing when no active FTP types exist', async () => {
    typeFindMany.mockResolvedValue([])

    await expect(runFtpClaimPipelineHealthChecks({ now: NOW })).resolves.toEqual([])
    expect(transaction).not.toHaveBeenCalled()
    expect(healthCreate).not.toHaveBeenCalled()
  })

  it('still returns the verdict when the health row cannot be recorded', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    healthCreate.mockRejectedValue(new Error('write failed'))
    try {
      const [result] = await runFtpClaimPipelineHealthChecks({ now: NOW })
      expect(result.ok).toBe(true)
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})
