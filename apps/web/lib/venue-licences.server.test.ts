import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venueLicence: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  createVenueLicence,
  getVenueLicence,
  listVenueLicences,
  removeVenueLicenceAttachment,
  saveVenueLicenceAttachment,
  softDeleteVenueLicence,
  toVenueLicenceRow,
  updateVenueLicence,
  venueLicenceExpiryLane,
  venueLicenceFileForDownload,
} from './venue-licences.server'

const TODAY = '2026-12-14'

function venueLicenceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'vl1',
    venueId: 'v1',
    licenceType: 'ON-LICENCE',
    licenceNumber: 'on-2026/001',
    licenseeName: 'TEST VENUE LTD',
    premisesName: 'TEST VENUE',
    premisesAddress: '1 Example Street',
    issuedOn: new Date('2025-01-01T00:00:00.000Z'),
    expiresOn: new Date('2026-12-24T00:00:00.000Z'),
    filePath: null,
    fileName: null,
    notes: null,
    verifiedById: 'm1',
    verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    verifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
    ...overrides,
  }
}

const VALID_INPUT = {
  licenceType: 'ON-LICENCE',
  licenceNumber: 'on-2026/001',
  licenseeName: 'test venue ltd',
  premisesName: 'test venue',
  premisesAddress: '1 Example Street',
  issuedOn: '2025-01-01',
  expiresOn: '2026-12-24',
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venueLicence.findMany.mockResolvedValue([])
  prisma.venueLicence.findFirst.mockResolvedValue(null)
  prisma.venueLicence.updateMany.mockResolvedValue({ count: 1 })
})

describe('toVenueLicenceRow', () => {
  it('computes status, days left and verifier from the shared 30-day rule', () => {
    const row = toVenueLicenceRow(venueLicenceRow() as never, TODAY)
    expect(row).toMatchObject({
      id: 'vl1',
      venueId: 'v1',
      licenceType: 'ON-LICENCE',
      licenceNumber: 'on-2026/001',
      licenseeName: 'TEST VENUE LTD',
      premisesName: 'TEST VENUE',
      premisesAddress: '1 Example Street',
      issuedOn: '2025-01-01',
      expiresOn: '2026-12-24',
      daysLeft: 10,
      status: 'EXPIRING',
      reminderDays: 30,
      verifiedByName: 'MAX MANAGER',
    })
  })

  it('flags an expired or no-expiry row', () => {
    const expired = toVenueLicenceRow(
      venueLicenceRow({ expiresOn: new Date('2026-12-01T00:00:00.000Z') }) as never,
      TODAY,
    )
    expect(expired.status).toBe('EXPIRED')
    expect(expired.daysLeft).toBe(-13)

    const noExpiry = toVenueLicenceRow(
      venueLicenceRow({ expiresOn: null, verifiedBy: null }) as never,
      TODAY,
    )
    expect(noExpiry.status).toBe('NO_EXPIRY')
    expect(noExpiry.expiresOn).toBeNull()
    expect(noExpiry.verifiedByName).toBeNull()
  })
})

describe('reads (recording venue only)', () => {
  it('lists only live rows for the recording venue, sorted soonest-expiry first', async () => {
    prisma.venueLicence.findMany.mockResolvedValue([
      venueLicenceRow({
        id: 'later',
        expiresOn: new Date('2027-06-01T00:00:00.000Z'),
      }),
      venueLicenceRow({
        id: 'sooner',
        expiresOn: new Date('2026-12-20T00:00:00.000Z'),
      }),
    ])
    const result = await listVenueLicences({ venueId: 'v1', today: TODAY })
    expect(prisma.venueLicence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
      }),
    )
    expect(result.items.map((row) => row.id)).toEqual(['sooner', 'later'])
    expect(result.summary.total).toBe(2)
  })

  it('applies type and status filters after computing status (summary stays the venue total)', async () => {
    prisma.venueLicence.findMany.mockResolvedValue([
      venueLicenceRow({ id: 'on', licenceType: 'ON-LICENCE' }),
      venueLicenceRow({
        id: 'off-expired',
        licenceType: 'OFF-LICENCE',
        expiresOn: new Date('2026-11-01T00:00:00.000Z'),
      }),
    ])
    const result = await listVenueLicences({
      venueId: 'v1',
      today: TODAY,
      filters: { licenceType: 'OFF-LICENCE', status: 'EXPIRED' },
    })
    expect(result.items.map((row) => row.id)).toEqual(['off-expired'])
    expect(result.summary.total).toBe(2)
  })

  it('turning sellsAlcohol off does not filter or delete rows', async () => {
    prisma.venueLicence.findMany.mockResolvedValue([venueLicenceRow()])
    const result = await listVenueLicences({ venueId: 'v1', today: TODAY })
    expect(result.items).toHaveLength(1)
    // The server lib never consults Venue.sellsAlcohol or deletes anything.
    expect(prisma.venueLicence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    expect(prisma.venueLicence.updateMany).not.toHaveBeenCalled()
  })

  it('404s a licence id that belongs to another venue (never leaks existence)', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue(null)
    const result = await getVenueLicence({ id: 'vl-other', venueId: 'v1', today: TODAY })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
    expect(prisma.venueLicence.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vl-other', venueId: 'v1', deletedAt: null },
      }),
    )
  })
})

describe('writes', () => {
  it('creates a row stamped with the session verifier and exact values', async () => {
    prisma.venueLicence.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      venueLicenceRow({
        ...data,
        verifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
      }),
    )
    const result = await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: VALID_INPUT,
      today: TODAY,
    })
    expect(result.ok).toBe(true)
    expect(prisma.venueLicence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          licenceType: 'ON-LICENCE',
          licenceNumber: 'on-2026/001',
          licenseeName: 'TEST VENUE LTD',
          premisesName: 'TEST VENUE',
          issuedOn: new Date('2025-01-01T00:00:00.000Z'),
          expiresOn: new Date('2026-12-24T00:00:00.000Z'),
          verifiedById: 'm1',
        }),
      }),
    )
  })

  it('allows a blank expiry (stored as null)', async () => {
    prisma.venueLicence.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      venueLicenceRow({ ...data }),
    )
    const result = await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...VALID_INPUT, expiresOn: '' },
      today: TODAY,
    })
    expect(result.ok).toBe(true)
    expect(prisma.venueLicence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expiresOn: null }),
      }),
    )
  })

  it('422s an unknown type, an invalid date or an expiry before issue', async () => {
    const badType = await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...VALID_INPUT, licenceType: 'BYO' },
      today: TODAY,
    })
    expect(badType.ok).toBe(false)
    if (!badType.ok) expect(badType.status).toBe(422)

    const badDate = await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...VALID_INPUT, expiresOn: '2026-02-30' },
      today: TODAY,
    })
    expect(badDate.ok).toBe(false)
    if (!badDate.ok) expect(badDate.status).toBe(422)

    const reversed = await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...VALID_INPUT, issuedOn: '2026-12-01', expiresOn: '2026-11-01' },
      today: TODAY,
    })
    expect(reversed.ok).toBe(false)
    if (!reversed.ok) expect(reversed.status).toBe(422)
  })

  it('renewals are new rows — create never updates an existing row', async () => {
    prisma.venueLicence.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      venueLicenceRow({ ...data }),
    )
    await createVenueLicence({ venueId: 'v1', actorId: 'm1', input: VALID_INPUT, today: TODAY })
    await createVenueLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...VALID_INPUT, licenceNumber: 'on-2027/001', expiresOn: '2027-12-24' },
      today: TODAY,
    })
    expect(prisma.venueLicence.create).toHaveBeenCalledTimes(2)
    expect(prisma.venueLicence.updateMany).not.toHaveBeenCalled()
  })

  it('404s updates and deletes for a licence not recorded at the acting venue', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue(null)
    const update = await updateVenueLicence({
      id: 'vl1',
      venueId: 'v1',
      actorId: 'm1',
      input: VALID_INPUT,
      today: TODAY,
    })
    expect(update.ok).toBe(false)
    if (!update.ok) expect(update.status).toBe(404)

    const del = await softDeleteVenueLicence({ id: 'vl1', venueId: 'v1' })
    expect(del.ok).toBe(false)
    if (!del.ok) expect(del.status).toBe(404)
    expect(prisma.venueLicence.updateMany).not.toHaveBeenCalled()
  })

  it('updates only the scoped row and restamps the session verifier', async () => {
    prisma.venueLicence.findFirst
      .mockResolvedValueOnce({ id: 'vl1' })
      .mockResolvedValueOnce(
        venueLicenceRow({ licenceNumber: 'new-2', verifiedById: 'm2' }),
      )
    const result = await updateVenueLicence({
      id: 'vl1',
      venueId: 'v1',
      actorId: 'm2',
      input: { ...VALID_INPUT, licenceNumber: 'new-2', licenceType: 'off licence' },
      today: TODAY,
    })
    expect(result.ok).toBe(true)
    expect(prisma.venueLicence.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vl1', venueId: 'v1', deletedAt: null },
        data: expect.objectContaining({
          licenceType: 'OFF-LICENCE',
          licenceNumber: 'new-2',
          verifiedById: 'm2',
        }),
      }),
    )
  })

  it('soft deletes only (never hard-deletes the audit row)', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1' })
    const result = await softDeleteVenueLicence({ id: 'vl1', venueId: 'v1' })
    expect(result.ok).toBe(true)
    expect(prisma.venueLicence.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vl1', venueId: 'v1', deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      }),
    )
  })

  it('refuses to update another venue row before validating input', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue(null)
    const result = await updateVenueLicence({
      id: 'vl1',
      venueId: 'v1',
      actorId: 'm1',
      input: { licenceType: '' },
      today: TODAY,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })
})

describe('private PDF storage', () => {
  async function withUploadPath<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(path.join(tmpdir(), 'hospo-venue-licence-'))
    const previous = process.env.UPLOAD_PATH
    process.env.UPLOAD_PATH = dir
    try {
      return await fn(dir)
    } finally {
      process.env.UPLOAD_PATH = previous
      await rm(dir, { recursive: true, force: true })
    }
  }

  it('rejects a non-PDF file', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1', filePath: null })
    const result = await saveVenueLicenceAttachment({
      id: 'vl1',
      venueId: 'v1',
      file: { name: 'cert.png', type: 'image/png', size: 10, bytes: new Uint8Array([1]) },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('PDF')
  })

  it('writes under venue-licences/<venue>/<licence>/ and records the relative path', async () => {
    await withUploadPath(async (dir) => {
      prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1', filePath: null })
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
      const result = await saveVenueLicenceAttachment({
        id: 'vl1',
        venueId: 'v1',
        file: { name: 'My Licence.pdf', type: 'application/pdf', size: bytes.length, bytes },
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.filePath.startsWith('venue-licences/v1/vl1/')).toBe(true)
      expect(result.filePath.endsWith('.pdf')).toBe(true)
      expect(result.fileName).toBe('My Licence.pdf')
      const stored = await readFile(path.join(dir, result.filePath))
      expect([...stored]).toEqual([...bytes])
      expect(prisma.venueLicence.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'vl1', venueId: 'v1', deletedAt: null },
          data: expect.objectContaining({
            filePath: result.filePath,
            fileName: 'My Licence.pdf',
          }),
        }),
      )
    })
  })

  it('replacing a PDF removes the previous file', async () => {
    await withUploadPath(async (dir) => {
      const oldRelative = 'venue-licences/v1/vl1/old.pdf'
      await mkdir(path.join(dir, 'venue-licences', 'v1', 'vl1'), { recursive: true })
      await writeFile(path.join(dir, oldRelative), 'old')
      prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1', filePath: oldRelative })
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
      const result = await saveVenueLicenceAttachment({
        id: 'vl1',
        venueId: 'v1',
        file: { name: 'new.pdf', type: 'application/pdf', size: bytes.length, bytes },
      })
      expect(result.ok).toBe(true)
      await expect(readFile(path.join(dir, oldRelative))).rejects.toThrow()
    })
  })

  it('refuses to serve a path that escapes the storage root', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue({
      id: 'vl1',
      filePath: '../../etc/passwd',
      fileName: 'x.pdf',
    })
    const result = await venueLicenceFileForDownload({ id: 'vl1', venueId: 'v1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })

  it('404s when the row has no PDF or belongs to another venue', async () => {
    prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1', filePath: null, fileName: null })
    const none = await venueLicenceFileForDownload({ id: 'vl1', venueId: 'v1' })
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.status).toBe(404)

    prisma.venueLicence.findFirst.mockResolvedValue(null)
    const missing = await venueLicenceFileForDownload({ id: 'vl-other', venueId: 'v1' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.status).toBe(404)
  })

  it('returns the absolute path and file name for the private stream route', async () => {
    await withUploadPath(async (dir) => {
      const relative = 'venue-licences/v1/vl1/licence.pdf'
      await mkdir(path.join(dir, 'venue-licences', 'v1', 'vl1'), { recursive: true })
      await writeFile(path.join(dir, relative), '%PDF')
      prisma.venueLicence.findFirst.mockResolvedValue({
        id: 'vl1',
        filePath: relative,
        fileName: 'licence.pdf',
      })
      const result = await venueLicenceFileForDownload({ id: 'vl1', venueId: 'v1' })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.absolutePath).toBe(path.join(dir, relative))
      expect(result.fileName).toBe('licence.pdf')
    })
  })

  it('clears the attachment reference without deleting the stored file', async () => {
    await withUploadPath(async (dir) => {
      const relative = 'venue-licences/v1/vl1/licence.pdf'
      await mkdir(path.join(dir, 'venue-licences', 'v1', 'vl1'), { recursive: true })
      await writeFile(path.join(dir, relative), '%PDF')
      prisma.venueLicence.findFirst.mockResolvedValue({ id: 'vl1', filePath: relative })
      const result = await removeVenueLicenceAttachment({ id: 'vl1', venueId: 'v1' })
      expect(result.ok).toBe(true)
      expect(prisma.venueLicence.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { filePath: null, fileName: null },
        }),
      )
      await expect(readFile(path.join(dir, relative))).resolves.toBeDefined()
    })
  })
})

describe('venueLicenceExpiryLane', () => {
  it('keys live venue licences by expiry day inside the window with kind VENUE', async () => {
    prisma.venueLicence.findMany.mockResolvedValue([
      {
        id: 'vl-1',
        licenceType: 'ON-LICENCE',
        expiresOn: new Date('2026-11-12T00:00:00.000Z'),
      },
      {
        id: 'vl-2',
        licenceType: 'CLUB LICENCE',
        expiresOn: null,
      },
    ])
    const first = new Date('2026-11-01T00:00:00.000Z')
    const last = new Date('2026-11-30T00:00:00.000Z')
    const lane = await venueLicenceExpiryLane({ venueId: 'v1', first, last })
    expect(Object.keys(lane)).toEqual(['2026-11-12'])
    expect(lane['2026-11-12']).toEqual([
      {
        kind: 'VENUE',
        id: 'vl-1',
        staffId: null,
        staffName: null,
        typeName: 'ON-LICENCE',
        expiresOn: '2026-11-12',
      },
    ])
    expect(prisma.venueLicence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          expiresOn: { gte: first, lte: last },
        },
      }),
    )
  })
})
