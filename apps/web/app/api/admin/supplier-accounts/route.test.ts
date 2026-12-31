import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  listSupplierAccounts,
  createSupplierAccount,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listSupplierAccounts: vi.fn(),
  createSupplierAccount: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/supplier-accounts.server', () => ({
  listSupplierAccounts,
  createSupplierAccount,
}))

import { GET, POST } from './route'

const getReq = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/supplier-accounts${qs ? `?${qs}` : ''}`)
const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/supplier-accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockImplementation(
    async (_staffId: string, _venueId: string, key: string) =>
      key === 'ops.inventory.view' || key === 'ops.inventory.credentials',
  )
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listSupplierAccounts.mockResolvedValue({
    ok: true,
    items: [
      {
        id: 'a1',
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        sortOrder: 0,
        hasUsername: true,
        hasPassword: true,
      },
    ],
  })
  createSupplierAccount.mockResolvedValue({
    ok: true,
    account: {
      id: 'a1',
      supplierId: 's1',
      label: 'BIDFOOD PORTAL',
      sortOrder: 0,
      hasUsername: true,
      hasPassword: true,
      url: 'https://portal.example.com',
      username: 'jane',
      notes: null,
    },
  })
})

describe('GET /api/admin/supplier-accounts', () => {
  it('requires a session and ops.inventory.view', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
  })

  it('enforces venue scope and returns metadata only without the credentials grant', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockImplementation(
      async (_staffId: string, _venueId: string, key: string) =>
        key === 'ops.inventory.view',
    )
    const res = await GET(getReq('venueId=v1&supplierId=s1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.inventory.view')
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.inventory.credentials')
    expect(listSupplierAccounts).toHaveBeenCalledWith({
      venueId: 'v1',
      supplierId: 's1',
      canSeeCredentials: false,
    })
    const body = await res.json()
    expect(body).toEqual({
      items: [
        {
          id: 'a1',
          supplierId: 's1',
          label: 'BIDFOOD PORTAL',
          sortOrder: 0,
          hasUsername: true,
          hasPassword: true,
        },
      ],
      canManage: false,
    })
    expect(JSON.stringify(body)).not.toContain('passwordEncrypted')
    expect(JSON.stringify(body)).not.toContain('v1:')
  })

  it('returns credential fields and canManage=true with the credentials grant', async () => {
    listSupplierAccounts.mockResolvedValue({
      ok: true,
      items: [
        {
          id: 'a1',
          supplierId: 's1',
          label: 'BIDFOOD PORTAL',
          sortOrder: 0,
          hasUsername: true,
          hasPassword: true,
          url: 'https://portal.example.com',
          username: 'jane',
          notes: 'ACCOUNT 123',
        },
      ],
    })
    const res = await GET(getReq('venueId=v1&supplierId=s1'))
    expect(res.status).toBe(200)
    expect(listSupplierAccounts).toHaveBeenCalledWith({
      venueId: 'v1',
      supplierId: 's1',
      canSeeCredentials: true,
    })
    const body = await res.json()
    expect(body.canManage).toBe(true)
    expect(body.items[0]).toMatchObject({
      url: 'https://portal.example.com',
      username: 'jane',
      notes: 'ACCOUNT 123',
      hasPassword: true,
    })
    expect(JSON.stringify(body)).not.toContain('passwordEncrypted')
    expect(JSON.stringify(body)).not.toContain('v1:')
  })

  it('passes through a 404 from the server for a missing supplier', async () => {
    listSupplierAccounts.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'SUPPLIER NOT FOUND',
    })
    const res = await GET(getReq('venueId=v1&supplierId=s-missing'))
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('SUPPLIER NOT FOUND')
  })
})

describe('POST /api/admin/supplier-accounts', () => {
  it('requires session and ops.inventory.credentials at the venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq({ supplierId: 's1', label: 'X' }))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ supplierId: 's1', label: 'X' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.credentials')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2', supplierId: 's1', label: 'X' }))).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValue(false)
    const denied = await POST(postReq({ venueId: 'v1', supplierId: 's1', label: 'X' }))
    expect(denied.status).toBe(403)
    expect(createSupplierAccount).not.toHaveBeenCalled()
  })

  it('rejects invalid bodies and creates with the scoped venue', async () => {
    expect((await POST(postReq(null))).status).toBe(400)

    staffHasPermission.mockResolvedValue(true)
    const res = await POST(
      postReq({
        venueId: 'v1',
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        url: 'https://portal.example.com',
        username: 'jane',
        password: 's3cret',
      }),
    )
    expect(res.status).toBe(201)
    expect(createSupplierAccount).toHaveBeenCalledWith({
      venueId: 'v1',
      canSeeCredentials: true,
      input: expect.objectContaining({
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        password: 's3cret',
      }),
    })
    const body = await res.json()
    expect(body.account).toMatchObject({
      id: 'a1',
      label: 'BIDFOOD PORTAL',
      hasPassword: true,
    })
    expect(JSON.stringify(body)).not.toContain('passwordEncrypted')
    expect(JSON.stringify(body)).not.toContain('s3cret')
  })

  it('passes validation errors through', async () => {
    staffHasPermission.mockResolvedValue(true)
    createSupplierAccount.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'URL MUST BE A VALID http(s) URL',
    })
    const res = await POST(postReq({ venueId: 'v1', supplierId: 's1', label: 'X', url: 'javascript:x' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('URL MUST BE A VALID http(s) URL')
  })
})
