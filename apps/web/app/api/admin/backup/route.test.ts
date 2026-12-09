import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, exportDatabase, collectUploads, exec } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  exportDatabase: vi.fn(),
  collectUploads: vi.fn(),
  exec: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: {} }))
vi.mock('@/lib/backup.server', () => ({ exportDatabase, collectUploads }))
// Legacy archive tooling must never be called again — the image has no pg_dump/tar.
vi.mock('child_process', () => ({ exec }))

import { GET } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/backup${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  exportDatabase.mockResolvedValue({
    data: { Venue: [{ id: 'v1' }], Task: [{ id: 't1' }] },
    stats: { tables: 2, rows: 2 },
    failedTables: [],
  })
  collectUploads.mockResolvedValue({
    files: { 'photo.png': 'cG5n', 'evidence/ftp/claim1/shot.png': 'c2hvdA==' },
    count: 2,
    bytes: 7,
  })
})

describe('GET /api/admin/backup', () => {
  it('requires an admin session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(403)
    expect(exportDatabase).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } })
    expect((await GET(get())).status).toBe(403)
    expect(exportDatabase).not.toHaveBeenCalled()
  })

  it('returns the canonical JSON export with a .json filename', async () => {
    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('content-disposition')).toMatch(/hospo-ops-backup-\d{4}-\d{2}-\d{2}\.json/)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-backup-failed-tables')).toBeNull()
    expect(body.version).toBe(1)
    expect(typeof body.exportedAt).toBe('string')
    expect(body.data).toEqual({ Venue: [{ id: 'v1' }], Task: [{ id: 't1' }] })
    expect(body).not.toHaveProperty('uploads')
    expect(collectUploads).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
  })

  it('includes recursive uploads as base64 when ?uploads=1', async () => {
    const res = await GET(get('?uploads=1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toMatch(/-with-files\.json/)
    // `uploads` must be the files map, not the collection wrapper.
    expect(body.uploads).toEqual({
      'photo.png': 'cG5n',
      'evidence/ftp/claim1/shot.png': 'c2hvdA==',
    })
    expect(collectUploads).toHaveBeenCalledTimes(1)
    expect(exec).not.toHaveBeenCalled()
  })

  it('reports tables that failed to export without failing the download', async () => {
    exportDatabase.mockResolvedValue({
      data: { Venue: [{ id: 'v1' }] },
      stats: { tables: 2, rows: 1 },
      failedTables: ['TaskComment', 'WeatherRule'],
    })

    const res = await GET(get())

    expect(res.status).toBe(200)
    expect(res.headers.get('x-backup-failed-tables')).toBe('2')
    expect((await res.json()).data).toEqual({ Venue: [{ id: 'v1' }] })
  })

  it('refuses to return an empty export', async () => {
    exportDatabase.mockResolvedValue({ data: {}, stats: { tables: 0, rows: 0 }, failedTables: [] })

    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toMatch(/EMPTY DATABASE EXPORT/)
    expect(collectUploads).not.toHaveBeenCalled()
  })

  it('refuses an export with tables but zero rows', async () => {
    exportDatabase.mockResolvedValue({ data: {}, stats: { tables: 9, rows: 0 }, failedTables: [] })
    const res = await GET(get())
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatch(/EMPTY DATABASE EXPORT/)
  })

  it('surfaces a database failure instead of an empty file', async () => {
    exportDatabase.mockRejectedValue(new Error('connection refused'))
    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toContain('BACKUP FAILED')
    expect(body.error).toContain('connection refused')
    expect(exec).not.toHaveBeenCalled()
  })
})
