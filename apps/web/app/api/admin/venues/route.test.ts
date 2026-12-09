import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  venueFindMany: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { venue: { findMany: mocks.venueFindMany } } }))

import { GET } from './route'
import { encryptSecret } from '@/lib/secret-encryption.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
})

describe('GET /api/admin/venues — SwiftDOSnet token redaction', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('never serialises the encrypted token, only the masked state', async () => {
    const ciphertext = encryptSecret('sdos_ListToken1234')
    mocks.venueFindMany.mockResolvedValue([
      {
        id: 'v1',
        name: 'VENUE',
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: ciphertext,
        departments: [],
      },
    ])

    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body[0].swiftPosAuthToken).toBeUndefined()
    expect(body[0]).toMatchObject({
      id: 'v1',
      swiftPosAuthMode: 'TOKEN',
      authConfigured: true,
      authHint: '****1234',
    })
    // Neither the raw token nor the encrypted envelope leaves the server.
    expect(JSON.stringify(body)).not.toContain('sdos_ListToken1234')
    expect(JSON.stringify(body)).not.toContain(ciphertext)
  })
})
