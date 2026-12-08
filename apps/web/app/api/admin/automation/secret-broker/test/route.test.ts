import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, testSecretBroker } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  testSecretBroker: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/automation/secret-broker.server', () => ({ testSecretBroker }))

import { POST } from './route'

const ADMIN = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }
const MANAGER = { user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } }

function req(body: Record<string, unknown> | null) {
  return new NextRequest('http://localhost/api/admin/automation/secret-broker/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  testSecretBroker.mockResolvedValue({
    ok: true,
    broker: 'vaultwarden',
    fields: { username: true, password: true, totp: false, notes: false },
    durationMs: 42,
  })
})

describe('POST /api/admin/automation/secret-broker/test', () => {
  it('is 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req({ secretRef: 'vaultwarden://item/x' }))).status).toBe(401)
    expect(testSecretBroker).not.toHaveBeenCalled()
  })

  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    expect((await POST(req({ secretRef: 'vaultwarden://item/x' }))).status).toBe(403)
    expect(testSecretBroker).not.toHaveBeenCalled()
  })

  it('rejects a missing or blank reference', async () => {
    expect((await POST(req({}))).status).toBe(422)
    expect((await POST(req({ secretRef: '   ' }))).status).toBe(422)
    expect((await POST(req(null))).status).toBe(422)
    expect(testSecretBroker).not.toHaveBeenCalled()
  })

  it('returns metadata only and never a credential value', async () => {
    const res = await POST(req({ secretRef: '  vaultwarden://item/BIDFOOD  ' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      broker: 'vaultwarden',
      fields: { username: true, password: true, totp: false, notes: false },
      durationMs: 42,
    })
    expect(Object.keys(body).sort()).toEqual(['broker', 'durationMs', 'fields', 'ok'])
    expect(Object.values(body.fields).every((value) => typeof value === 'boolean')).toBe(true)
    expect(testSecretBroker).toHaveBeenCalledWith('vaultwarden://item/BIDFOOD')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('passes a typed failure through as metadata', async () => {
    testSecretBroker.mockResolvedValue({
      ok: false,
      broker: 'vaultwarden',
      error: 'VAULT_UNAVAILABLE',
      message: 'LOGIN FAILED — [REDACTED]',
      durationMs: 12,
    })

    const res = await POST(req({ secretRef: 'vaultwarden://item/BIDFOOD' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: false,
      broker: 'vaultwarden',
      error: 'VAULT_UNAVAILABLE',
      message: 'LOGIN FAILED — [REDACTED]',
      durationMs: 12,
    })
  })
})
