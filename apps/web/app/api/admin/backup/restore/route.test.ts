import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type { NextRequest } from 'next/server'

const { getServerSession, transaction, executeRaw, queryRaw } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
  queryRaw: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { $transaction: transaction, $queryRawUnsafe: queryRaw } }))

import { POST } from './route'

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

let uploadRoot: string

function upload(content: string, fileName = 'backup.json'): NextRequest {
  const form = new FormData()
  form.append('file', new File([content], fileName, { type: 'application/json' }))
  return { formData: async () => form } as unknown as NextRequest
}

const b64 = (value: string) => Buffer.from(value).toString('base64')

beforeEach(() => {
  vi.clearAllMocks()
  uploadRoot = mkdtempSync(join(tmpdir(), 'hospo-restore-test-'))
  process.env.UPLOAD_PATH = uploadRoot
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  queryRaw.mockResolvedValue([])
  transaction.mockImplementation(
    async (fn: (tx: { $executeRawUnsafe: typeof executeRaw }) => Promise<void>) =>
      fn({ $executeRawUnsafe: executeRaw }),
  )
  executeRaw.mockResolvedValue(1)
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(uploadRoot, { recursive: true, force: true })
})

describe('POST /api/admin/backup/restore', () => {
  it('requires an admin session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(upload('{}'))).status).toBe(403)

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } })
    expect((await POST(upload('{}'))).status).toBe(403)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('refuses a SQL dump before touching the database', async () => {
    const res = await POST(upload('-- pg_dump\nDROP SCHEMA public CASCADE;', 'backup.sql'))
    const body = await res.json()

    expect(res.status).toBe(422)
    expect(body.error).toBe('SQL RESTORE NEEDS psql — USE A JSON BACKUP')
    expect(transaction).not.toHaveBeenCalled()
    expect(executeRaw).not.toHaveBeenCalled()
    expect(executeRaw.mock.calls.flat().join(' ')).not.toMatch(/DROP SCHEMA/i)
  })

  it('restores JSON tables and writes uploads beneath the storage root', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { Task: [{ id: 't1', title: 'CLEAN', deletedAt: '2026-01-01T00:00:00.000Z' }] },
          uploads: { 'nested/dir/file.txt': b64('hello') },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ success: true, type: 'json', models: 1, restored: ['Task'], failed: [] })
    expect(body.uploads).toEqual({ written: 1, skipped: [], failed: [] })
    expect(executeRaw).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO "Task" ("id", "title")'),
    )
    // Timestamps keep the historical restore behaviour (fresh on insert).
    expect(executeRaw.mock.calls[0][0]).not.toContain('deletedAt')

    const written = join(uploadRoot, 'nested', 'dir', 'file.txt')
    expect(readFileSync(written, 'utf-8')).toBe('hello')
    expect(written.startsWith(uploadRoot)).toBe(true)
    expect(written.replace(/\\/g, '/')).not.toContain('/public/uploads/')
  })

  it('updates the Venue row but never overwrites existing rows in other tables', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            Venue: [{ id: 'v1', name: 'TEST' }],
            Task: [{ id: 't1', title: 'CLEAN' }],
          },
        }),
      ),
    )

    expect(res.status).toBe(200)
    const sqls = executeRaw.mock.calls.map(([sql]) => String(sql))
    expect(sqls.find((sql) => sql.includes('INSERT INTO "Venue"'))).toContain(
      'ON CONFLICT (id) DO UPDATE SET "name" = \'TEST\'',
    )
    expect(sqls.find((sql) => sql.includes('INSERT INTO "Task"'))).toContain('ON CONFLICT (id) DO NOTHING')
  })

  it('restores supplier master groups after departments and memberships after suppliers (#663)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            SupplierGroupMember: [{ id: 'm1' }],
            Supplier: [{ id: 's1' }],
            SupplierGroup: [{ id: 'g1' }],
            Department: [{ id: 'd1' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const sqls = executeRaw.mock.calls.map(([sql]) => String(sql))
    const tableOrder = sqls.map((sql) => sql.match(/INSERT INTO "([^"]+)"/)?.[1])
    expect(tableOrder).toEqual(['Department', 'SupplierGroup', 'Supplier', 'SupplierGroupMember'])
    expect(body.restored).toEqual(['Department', 'SupplierGroup', 'Supplier', 'SupplierGroupMember'])
  })

  it('restores ordering accounts after suppliers and reveal audit rows after accounts (#679)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            SupplierCredentialReveal: [{ id: 'r1' }],
            SupplierOrderingAccount: [{ id: 'a1' }],
            Supplier: [{ id: 's1' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executeRaw.mock.calls.map(
      ([sql]) => String(sql).match(/INSERT INTO "([^"]+)"/)?.[1],
    )
    expect(tableOrder).toEqual([
      'Supplier',
      'SupplierOrderingAccount',
      'SupplierCredentialReveal',
    ])
    expect(body.restored).toEqual([
      'Supplier',
      'SupplierOrderingAccount',
      'SupplierCredentialReveal',
    ])
  })

  it('restores supplier delivery exceptions after venues and suppliers (#680)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            SupplierDeliveryException: [{ id: 'de1' }],
            Supplier: [{ id: 's1' }],
            Venue: [{ id: 'v1' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executeRaw.mock.calls.map(
      ([sql]) => String(sql).match(/INSERT INTO "([^"]+)"/)?.[1],
    )
    expect(tableOrder).toEqual(['Venue', 'Supplier', 'SupplierDeliveryException'])
    expect(body.restored).toEqual(['Venue', 'Supplier', 'SupplierDeliveryException'])
  })

  it('restores collection partners and pickups after their parent tables (#662)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            CollectionPickupLine: [{ id: 'l1' }],
            CollectionPickup: [{ id: 'p1' }],
            CollectionPartner: [{ id: 'cp1' }],
            InventoryItem: [{ id: 'i1' }],
            SupplierItemCode: [{ id: 'sic1' }],
            Supplier: [{ id: 's1' }],
            Staff: [{ id: 'st1' }],
            Guide: [{ id: 'g1' }],
            Venue: [{ id: 'v1' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executeRaw.mock.calls
      .map(([sql]) => String(sql).match(/INSERT INTO "([^"]+)"/)?.[1])
      .filter((model): model is string => Boolean(model))
    const idx = (model: string) => tableOrder.indexOf(model)

    // Relative FK ordering, not just membership:
    // Supplier.dropOffGuideId -> Guide; CollectionPartner -> Venue/Supplier/Guide;
    // InventoryItem.collectionPartnerId -> CollectionPartner;
    // SupplierItemCode.inventoryItemId -> InventoryItem;
    // CollectionPickup -> Venue/CollectionPartner/Staff;
    // CollectionPickupLine -> CollectionPickup/InventoryItem.
    expect(idx('Venue')).toBeGreaterThanOrEqual(0)
    expect(idx('Staff')).toBeGreaterThanOrEqual(0)
    expect(idx('Guide')).toBeLessThan(idx('Supplier'))
    expect(idx('Venue')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('Supplier')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('Guide')).toBeLessThan(idx('CollectionPartner'))
    expect(idx('CollectionPartner')).toBeLessThan(idx('InventoryItem'))
    expect(idx('InventoryItem')).toBeLessThan(idx('SupplierItemCode'))
    expect(idx('Staff')).toBeLessThan(idx('CollectionPickup'))
    expect(idx('CollectionPartner')).toBeLessThan(idx('CollectionPickup'))
    expect(idx('InventoryItem')).toBeLessThan(idx('CollectionPickupLine'))
    expect(idx('CollectionPickup')).toBeLessThan(idx('CollectionPickupLine'))
    expect(tableOrder).toEqual([
      'Venue',
      'Staff',
      'Guide',
      'Supplier',
      'CollectionPartner',
      'InventoryItem',
      'SupplierItemCode',
      'CollectionPickup',
      'CollectionPickupLine',
    ])
    expect(body.restored).toEqual(tableOrder)
  })

  it('restores calls after their venue and staff parents (#665)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            StaffCall: [{ id: 'sc1', venueId: 'v1', staffId: 'st1', calledById: 'st1' }],
            Staff: [{ id: 'st1' }],
            Venue: [{ id: 'v1' }],
          },
        }),
      ),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    const tableOrder = executeRaw.mock.calls.map(
      ([sql]) => String(sql).match(/INSERT INTO "([^"]+)"/)?.[1],
    )
    expect(tableOrder).toEqual(['Venue', 'Staff', 'StaffCall'])
    expect(body.restored).toEqual(['Venue', 'Staff', 'StaffCall'])
  })

  it('inserts a row that only has an id without an empty SET clause', async () => {
    const res = await POST(upload(JSON.stringify({ version: 1, data: { Venue: [{ id: 'v1' }] } })))

    expect(res.status).toBe(200)
    expect((await res.json()).restored).toEqual(['Venue'])
    expect(executeRaw).toHaveBeenCalledWith(
      `INSERT INTO "Venue" ("id") VALUES ('v1') ON CONFLICT (id) DO NOTHING`,
    )
  })

  it('restores String[] columns as PostgreSQL array literals', async () => {
    queryRaw.mockResolvedValueOnce([{ column_name: 'imageUrls' }])

    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { GuideStep: [{ id: 'g1', imageUrls: ['/api/upload/a.png', "/api/upload/b'c.png"] }] },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['GuideStep'])
    expect(queryRaw).toHaveBeenCalledWith(
      expect.stringContaining('table_name = $1'),
      'GuideStep',
    )
    expect(executeRaw).toHaveBeenCalledWith(
      expect.stringContaining(`ARRAY['/api/upload/a.png', '/api/upload/b''c.png']`),
    )
  })

  it('emits an empty array column as {} and keeps JSON arrays as JSON', async () => {
    queryRaw.mockResolvedValueOnce([{ column_name: 'imageUrls' }])

    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { GuideStep: [{ id: 'g2', imageUrls: [] }] },
        }),
      ),
    )

    expect(res.status).toBe(200)
    expect(String(executeRaw.mock.calls[0][0])).toContain(`VALUES ('g2', '{}')`)
  })

  it('still writes JSON array columns as JSON strings', async () => {
    queryRaw.mockResolvedValue([])

    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { Guide: [{ id: 'g1', tableColumns: [{ kind: 'TEXT', label: 'X' }] }] },
        }),
      ),
    )

    expect(res.status).toBe(200)
    expect(String(executeRaw.mock.calls[0][0])).toContain(`'[{"kind":"TEXT","label":"X"}]'`)
  })

  it('keeps the restore successful when an upload cannot be written', async () => {
    // A directory where the file should go (EISDIR) must not throw out of the route.
    mkdirSync(join(uploadRoot, 'blocked'))

    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { Venue: [{ id: 'v1' }] },
          uploads: { blocked: b64('x'), 'ok/after.txt': b64('fine') },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.uploads).toEqual({ written: 1, skipped: [], failed: ['blocked'] })
    expect(readFileSync(join(uploadRoot, 'ok', 'after.txt'), 'utf-8')).toBe('fine')
  })

  it('rejects traversal paths in uploads without writing them', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { Venue: [{ id: 'v1', name: 'TEST' }] },
          uploads: { '../escaped.txt': b64('escape'), 'ok.txt': b64('ok') },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.uploads).toEqual({ written: 1, skipped: ['../escaped.txt'], failed: [] })
    expect(existsSync(resolve(uploadRoot, '..', 'escaped.txt'))).toBe(false)
    expect(readFileSync(join(uploadRoot, 'ok.txt'), 'utf-8')).toBe('ok')
  })

  it('keeps successful tables and reports the failed ones', async () => {
    executeRaw.mockImplementation(async (sql: string) => {
      if (String(sql).includes('"Task"')) throw new Error('null value in column "title"')
      return 1
    })

    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: { Venue: [{ id: 'v1', name: 'TEST' }], Task: [{ id: 't1' }] },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.restored).toEqual(['Venue'])
    expect(body.failed).toEqual([{ model: 'Task', error: 'null value in column "title"' }])
  })

  it('fails loudly when no table could be restored', async () => {
    executeRaw.mockRejectedValue(new Error('relation "Task" does not exist'))

    const res = await POST(
      upload(JSON.stringify({ version: 1, data: { Task: [{ id: 't1' }] } })),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('RESTORE FAILED — NO TABLES RESTORED')
    expect(body.failed).toHaveLength(1)
  })

  it('rejects invalid table and column names instead of interpolating them', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            'Bad"Name': [{ id: 'x' }],
            Venue: [{ id: 'v1', 'bad"column': 'x' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.failed).toEqual(
      expect.arrayContaining([
        { model: 'Bad"Name', error: 'INVALID TABLE NAME IN BACKUP' },
        { model: 'Venue', error: 'INVALID COLUMN IN BACKUP: bad"column' },
      ]),
    )
    expect(executeRaw).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads before writing anything', async () => {
    const notJson = await POST(upload('not json at all'))
    expect(notJson.status).toBe(400)

    const missingData = await POST(
      upload(JSON.stringify({ version: 1, uploads: { 'x.txt': b64('x') } })),
    )
    expect(missingData.status).toBe(400)
    expect(existsSync(join(uploadRoot, 'x.txt'))).toBe(false)
    expect(transaction).not.toHaveBeenCalled()

    const emptyData = await POST(
      upload(JSON.stringify({ version: 1, data: {}, uploads: { 'y.txt': b64('y') } })),
    )
    expect(emptyData.status).toBe(400)
    expect(existsSync(join(uploadRoot, 'y.txt'))).toBe(false)

    const noFile = await POST({ formData: async () => new FormData() } as unknown as NextRequest)
    expect(noFile.status).toBe(400)
  })

  it('restores SwiftPOS promotions and sync state after venues (#671)', async () => {
    const res = await POST(
      upload(
        JSON.stringify({
          version: 1,
          data: {
            SwiftPosPromotionSyncState: [{ id: 's1', venueId: 'v1' }],
            SwiftPosPromotion: [{ id: 'p1', venueId: 'v1' }],
            Venue: [{ id: 'v1' }],
          },
        }),
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    const tableOrder = executeRaw.mock.calls.map(
      ([sql]) => String(sql).match(/INSERT INTO "([^"]+)"/)?.[1],
    )
    expect(tableOrder).toEqual(['Venue', 'SwiftPosPromotion', 'SwiftPosPromotionSyncState'])
    expect(body.restored).toEqual(['Venue', 'SwiftPosPromotion', 'SwiftPosPromotionSyncState'])
  })
})
