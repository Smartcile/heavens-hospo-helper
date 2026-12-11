import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path, { join } from 'path'
import {
  buildBackupPayload,
  collectUploads,
  exportDatabase,
  restoreUploads,
  type RawQueryClient,
} from './backup.server'
import { EMPTY_EXPORT_ERROR } from './backup'

function fakeClient(handler: (sql: string) => unknown) {
  const query = vi.fn(async (sql: string) => handler(sql))
  return { client: { $queryRawUnsafe: query } as unknown as RawQueryClient, query }
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hospo-backup-test-'))
  process.env.UPLOAD_PATH = root
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(root, { recursive: true, force: true })
})

describe('exportDatabase', () => {
  it('reads every dumpable public table and counts the rows', async () => {
    const { client, query } = fakeClient((sql) => {
      if (sql.includes('pg_catalog.pg_tables')) {
        return [{ tablename: 'Venue' }, { tablename: 'Task' }, { tablename: 'Empty' }]
      }
      if (sql.includes('"Venue"')) return [{ id: 'v1' }]
      if (sql.includes('"Task"')) return [{ id: 't1' }, { id: 't2' }]
      return []
    })

    const result = await exportDatabase(client)

    expect(result.stats).toEqual({ tables: 3, rows: 3 })
    expect(result.data).toEqual({ Venue: [{ id: 'v1' }], Task: [{ id: 't1' }, { id: 't2' }] })
    expect(result.failedTables).toEqual([])
    expect(query).toHaveBeenCalledWith('SELECT * FROM "Empty"')
  })

  it('excludes Prisma history and postgres internals', async () => {
    const { client } = fakeClient((sql) => {
      if (sql.includes('pg_catalog.pg_tables')) {
        return [{ tablename: 'Venue' }, { tablename: '_prisma_migrations' }, { tablename: 'pg_statistic' }]
      }
      return [{ id: 'v1' }]
    })

    const result = await exportDatabase(client)

    expect(result.stats.tables).toBe(1)
    expect(Object.keys(result.data)).toEqual(['Venue'])
  })

  it('keeps going when one table cannot be read, and reports it', async () => {
    const { client } = fakeClient((sql) => {
      if (sql.includes('pg_catalog.pg_tables')) return [{ tablename: 'Venue' }, { tablename: 'Broken' }]
      if (sql.includes('"Broken"')) throw new Error('relation does not exist')
      return [{ id: 'v1' }]
    })

    const result = await exportDatabase(client)

    expect(result.stats).toEqual({ tables: 2, rows: 1 })
    expect(result.data).toEqual({ Venue: [{ id: 'v1' }] })
    expect(result.failedTables).toEqual(['Broken'])
  })
})

describe('buildBackupPayload', () => {
  it('returns the one payload shape shared by the download and the schedule', async () => {
    const { client } = fakeClient((sql) => {
      if (sql.includes('pg_catalog.pg_tables')) return [{ tablename: 'Venue' }]
      return [{ id: 'v1' }]
    })

    const result = await buildBackupPayload({ client })

    expect(result.payload).toMatchObject({ version: 1, data: { Venue: [{ id: 'v1' }] } })
    expect(typeof result.payload.exportedAt).toBe('string')
    expect(result.payload).not.toHaveProperty('uploads')
    expect(result.stats).toEqual({ tables: 1, rows: 1, files: 0, bytes: 0 })
    expect(result.failedTables).toEqual([])
  })

  it('adds the recursive upload map and its stats when requested', async () => {
    mkdirSync(join(root, 'evidence', 'ftp', 'claim1'), { recursive: true })
    writeFileSync(join(root, 'photo.png'), Buffer.from('png'))
    writeFileSync(join(root, 'evidence', 'ftp', 'claim1', 'shot.png'), Buffer.from('shot'))
    const { client } = fakeClient((sql) => {
      if (sql.includes('pg_catalog.pg_tables')) return [{ tablename: 'Venue' }]
      return [{ id: 'v1' }]
    })

    const result = await buildBackupPayload({ client, includeUploads: true })

    expect(result.payload.uploads).toEqual({
      'photo.png': Buffer.from('png').toString('base64'),
      'evidence/ftp/claim1/shot.png': Buffer.from('shot').toString('base64'),
    })
    expect(result.stats).toEqual({ tables: 1, rows: 1, files: 2, bytes: 7 })
  })

  it('refuses an empty database before reading uploads', async () => {
    // A file large enough that reading it would be obvious in stats if the
    // uploads pass ran; the rejection proves the guard runs first.
    mkdirSync(join(root, 'evidence'), { recursive: true })
    writeFileSync(join(root, 'evidence', 'big.bin'), Buffer.alloc(1024, 1))
    const { client } = fakeClient((sql) => (sql.includes('pg_catalog.pg_tables') ? [] : []))

    await expect(buildBackupPayload({ client, includeUploads: true })).rejects.toThrow(
      EMPTY_EXPORT_ERROR,
    )
  })
})

describe('collectUploads', () => {
  it('walks nested directories and keys files by root-relative path', async () => {
    mkdirSync(join(root, 'gift-cards', 'templates'), { recursive: true })
    mkdirSync(join(root, 'evidence', 'ftp', 'claim1'), { recursive: true })
    writeFileSync(join(root, 'photo.png'), Buffer.from('png'))
    writeFileSync(join(root, 'gift-cards', 'templates', 'card.pdf'), Buffer.from('pdf'))
    writeFileSync(join(root, 'evidence', 'ftp', 'claim1', 'shot.png'), Buffer.from('shot'))

    const result = await collectUploads(root)

    expect(Object.keys(result.files).sort()).toEqual([
      'evidence/ftp/claim1/shot.png',
      'gift-cards/templates/card.pdf',
      'photo.png',
    ])
    expect(Buffer.from(result.files['gift-cards/templates/card.pdf'], 'base64').toString()).toBe('pdf')
    expect(result.count).toBe(3)
    expect(result.bytes).toBe(10)
  })

  it('skips the backups archive root, dot entries and symlinks', async () => {
    mkdirSync(join(root, 'backups'), { recursive: true })
    mkdirSync(join(root, '.thumbs'), { recursive: true })
    writeFileSync(join(root, 'backups', 'backup-2026-12-09.json'), Buffer.from('archive'))
    writeFileSync(join(root, '.thumbs', 'thumb.jpg'), Buffer.from('thumb'))
    writeFileSync(join(root, '.gitkeep'), '')
    writeFileSync(join(root, 'real.txt'), Buffer.from('real'))

    const outside = mkdtempSync(join(tmpdir(), 'hospo-backup-outside-'))
    writeFileSync(join(outside, 'secret.txt'), Buffer.from('secret'))
    let linked = false
    try {
      symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'), 'file')
      linked = true
    } catch {
      // Windows without symlink permission — nothing to assert.
    }

    const result = await collectUploads(root)

    expect(Object.keys(result.files)).toEqual(['real.txt'])
    if (linked) expect(result.files['link.txt']).toBeUndefined()
    rmSync(outside, { recursive: true, force: true })
  })

  it('returns an empty collection when the upload root does not exist', async () => {
    const result = await collectUploads(join(root, 'missing'))
    expect(result).toEqual({ files: {}, count: 0, bytes: 0 })
  })
})

describe('restoreUploads', () => {
  it('writes nested paths beneath the storage root, recreating directories', async () => {
    const result = await restoreUploads({
      'nested/dir/file.txt': Buffer.from('hello').toString('base64'),
      'gift-cards/templates/card.pdf': Buffer.from('pdf').toString('base64'),
    })

    expect(result).toEqual({ written: 2, skipped: [], failed: [] })
    expect(readFileSync(join(root, 'nested', 'dir', 'file.txt'), 'utf-8')).toBe('hello')
    expect(readFileSync(join(root, 'gift-cards', 'templates', 'card.pdf'), 'utf-8')).toBe('pdf')
  })

  it('never writes outside the storage root', async () => {
    const outside = path.resolve(root, '..', 'escaped.txt')
    const result = await restoreUploads({
      '../escaped.txt': Buffer.from('escape').toString('base64'),
      '/absolute.txt': Buffer.from('escape').toString('base64'),
      'backups/backup-2026.json': Buffer.from('escape').toString('base64'),
      'safe.txt': Buffer.from('ok').toString('base64'),
    })

    expect(result.written).toBe(1)
    expect(result.skipped.sort()).toEqual(['../escaped.txt', '/absolute.txt', 'backups/backup-2026.json'])
    expect(result.failed).toEqual([])
    expect(existsSync(outside)).toBe(false)
    expect(readFileSync(join(root, 'safe.txt'), 'utf-8')).toBe('ok')
  })

  it('reports a write failure instead of aborting the whole restore', async () => {
    // A directory where a file must go (EISDIR), and a file where a directory
    // must go (ENOTDIR/EEXIST) — neither may throw out of the route.
    mkdirSync(join(root, 'blocked'))
    writeFileSync(join(root, 'plain'), 'x')

    const result = await restoreUploads({
      blocked: Buffer.from('x').toString('base64'),
      'plain/child.txt': Buffer.from('y').toString('base64'),
      'deep/fine.txt': Buffer.from('ok').toString('base64'),
    })

    expect(result.written).toBe(1)
    expect(result.skipped).toEqual([])
    expect(result.failed.sort()).toEqual(['blocked', 'plain/child.txt'])
    expect(readFileSync(join(root, 'deep', 'fine.txt'), 'utf-8')).toBe('ok')
  })

  it('skips non-object payloads and non-string values', async () => {
    expect(await restoreUploads(null)).toEqual({ written: 0, skipped: [], failed: [] })
    expect(await restoreUploads(['x'])).toEqual({ written: 0, skipped: [], failed: [] })
    expect(await restoreUploads({ 'a.txt': 123 })).toEqual({ written: 0, skipped: ['a.txt'], failed: [] })
  })
})
