import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  prisma,
  generateKioskCode,
  hashKioskCode,
  kioskCodeHint,
  encryptSecret,
  decryptSecret,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: { ftpSettings: { upsert: vi.fn(), findFirst: vi.fn() } },
  generateKioskCode: vi.fn(() => 'ABCD2345'),
  hashKioskCode: vi.fn(() => 'hashed'),
  kioskCodeHint: vi.fn(() => '45'),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
  decryptSecret: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/parking-kiosk.server', () => ({
  generateKioskCode,
  hashKioskCode,
  kioskCodeHint,
}))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret, decryptSecret }))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}
import { GET, POST } from './route'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

const ADMIN = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(body: Record<string, unknown> = {}, method = 'POST', query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/ftp/kiosk-code${query}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(ADMIN)
  prisma.ftpSettings.upsert.mockResolvedValue({ id: 'f1' })
  prisma.ftpSettings.findFirst.mockResolvedValue(null)
  decryptSecret.mockReturnValue(null)
})

describe('POST /api/admin/parking/ftp/kiosk-code', () => {
  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    expect((await POST(req({ generate: true }))).status).toBe(403)
  })

  it('rejects a blank request instead of silently generating', async () => {
    const res = await POST(req())
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'ENTER A CODE OR PRESS GENERATE' })
    expect(generateKioskCode).not.toHaveBeenCalled()
    expect(prisma.ftpSettings.upsert).not.toHaveBeenCalled()
  })

  it('stores a manually entered code as hash + encrypted copy', async () => {
    const res = await POST(req({ code: ' rc-2026 ' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ code: 'RC2026', hint: '45' })
    expect(generateKioskCode).not.toHaveBeenCalled()
    expect(hashKioskCode).toHaveBeenCalledWith('RC2026')
    expect(encryptSecret).toHaveBeenCalledWith('RC2026')
    expect(prisma.ftpSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          venueId: 'v1',
          kioskCodeHash: 'hashed',
          kioskCodeHint: '45',
          kioskCodeEncrypted: 'v1:encrypted',
        }),
      }),
    )
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('generates only when asked', async () => {
    const res = await POST(req({ generate: true }))
    expect(res.status).toBe(200)
    expect(generateKioskCode).toHaveBeenCalledWith(8)
    expect(await res.json()).toEqual({ code: 'ABCD2345', hint: '45' })
  })

  it('rejects a too-short code', async () => {
    const res = await POST(req({ code: 'AB' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/AT LEAST 6/)
    expect(prisma.ftpSettings.upsert).not.toHaveBeenCalled()
  })

  it('uses the requested venue for an admin', async () => {
    await POST(req({ code: 'RC2026', venueId: 'v2' }))
    expect(prisma.ftpSettings.upsert.mock.calls[0][0].create.venueId).toBe('v2')
  })
})

describe('GET /api/admin/parking/ftp/kiosk-code', () => {
  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    expect((await GET(req({}, 'GET'))).status).toBe(403)
  })

  it('reveals the stored code without caching', async () => {
    prisma.ftpSettings.findFirst.mockResolvedValue({
      kioskCodeHash: 'hashed',
      kioskCodeEncrypted: 'v1:encrypted',
    })
    decryptSecret.mockReturnValue('RC2026')

    const res = await GET(req({}, 'GET', '?venueId=v2'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ code: 'RC2026' })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(prisma.ftpSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
  })

  it('404s a legacy hash-only row with a clear message', async () => {
    prisma.ftpSettings.findFirst.mockResolvedValue({
      kioskCodeHash: 'hashed',
      kioskCodeEncrypted: null,
    })
    const res = await GET(req({}, 'GET'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'SET A NEW CODE TO REVEAL' })
  })

  it('404s when no code has ever been set', async () => {
    const res = await GET(req({}, 'GET'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'NO KIOSK CODE SET' })
  })
})
