import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getServerSession, brokerStatus } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  brokerStatus: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/automation/secret-broker.server', () => ({ brokerStatus }))

import { GET } from './route'

const ADMIN = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }
const MANAGER = { user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  brokerStatus.mockReturnValue({
    mode: 'none',
    configured: false,
    missing: [],
    serverUrl: null,
    lastError: null,
  })
})

describe('GET /api/admin/automation/secret-broker/status', () => {
  it('is 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET()
    expect(res.status).toBe(403)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('returns configuration and the redacted last error without caching', async () => {
    brokerStatus.mockReturnValue({
      mode: 'vaultwarden',
      configured: true,
      missing: [],
      serverUrl: 'https://vault.internal',
      lastError: { code: 'VAULT_UNLOCK_FAILED', message: 'UNLOCK FAILED', at: '2026-12-08T00:00:00Z' },
    })

    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      mode: 'vaultwarden',
      configured: true,
      missing: [],
      serverUrl: 'https://vault.internal',
      lastError: { code: 'VAULT_UNLOCK_FAILED', message: 'UNLOCK FAILED', at: '2026-12-08T00:00:00Z' },
    })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
