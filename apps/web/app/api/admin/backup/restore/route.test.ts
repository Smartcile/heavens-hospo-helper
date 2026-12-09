import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type { NextRequest } from 'next/server'

const { getServerSession, transaction, executeRaw } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { $transaction: transaction } }))

import { POST } from './route'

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
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN' } })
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

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER' } })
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
    expect(body.uploads).toEqual({ written: 1, skipped: [] })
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
    expect(body.uploads).toEqual({ written: 1, skipped: ['../escaped.txt'] })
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
})
