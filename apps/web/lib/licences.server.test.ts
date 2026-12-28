import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    staffLicence: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    licenceType: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    venue: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/staff-venues.server', () => ({
  staffShareSourceVenueIds: vi.fn(async () => ['v1']),
  staffVenueAccessWhere: vi.fn(() => ({ OR: [{ venueId: { in: ['v1'] } }] })),
}))
vi.mock('@/lib/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./utils')>()),
  getTodayDate: () => new Date('2026-12-14T00:00:00.000Z'),
}))

import { staffVenueAccessWhere } from '@/lib/staff-venues.server'
import {
  createLicence,
  createLicenceType,
  deleteLicenceType,
  getLicence,
  licenceDashboardWarnings,
  licenceExpiryLane,
  licenceFileForDownload,
  licencePickerOptions,
  licenceStaffIdsForVenue,
  licenceTodayForVenue,
  listLicences,
  saveLicenceAttachment,
  softDeleteLicence,
  toLicenceRow,
  updateLicence,
  updateLicenceType,
} from './licences.server'

const TODAY = '2026-12-14'

function licenceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1',
    venueId: 'v1',
    staffId: 's1',
    licenceTypeId: 't1',
    licenceNumber: 'lcq-123',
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
    staff: { firstName: 'JANE', lastName: 'DOE', isActive: true, deletedAt: null },
    licenceType: {
      id: 't1',
      venueId: 'v1',
      name: 'LCQ',
      category: 'ALCOHOL',
      requiresExpiry: true,
      reminderDays: 30,
    },
    verifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
    ...overrides,
  }
}

function typeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    name: 'LCQ',
    category: 'ALCOHOL',
    issuingAuthority: null,
    requiresExpiry: true,
    reminderDays: 30,
    isActive: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    _count: { licences: 0 },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.venue.findMany.mockResolvedValue([
    { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  ])
  prisma.staff.findMany.mockResolvedValue([{ id: 's1' }])
  prisma.staff.findFirst.mockResolvedValue({ id: 's1' })
  prisma.licenceType.findMany.mockResolvedValue([])
  prisma.licenceType.findFirst.mockResolvedValue(null)
  prisma.staffLicence.findMany.mockResolvedValue([])
  prisma.staffLicence.findFirst.mockResolvedValue(null)
  prisma.staffLicence.findUnique.mockResolvedValue(null)
  prisma.staffLicence.count.mockResolvedValue(0)
  prisma.staffLicence.updateMany.mockResolvedValue({ count: 1 })
})

describe('toLicenceRow', () => {
  it('computes the venue-local status, days left and writability', () => {
    const row = toLicenceRow(licenceRow() as never, 'v1', TODAY)
    expect(row).toMatchObject({
      id: 'l1',
      staffName: 'JANE DOE',
      typeName: 'LCQ',
      typeCategory: 'ALCOHOL',
      licenceNumber: 'lcq-123',
      issuedOn: '2025-01-01',
      expiresOn: '2026-12-24',
      daysLeft: 10,
      status: 'EXPIRING',
      writable: true,
      verifiedByName: 'MAX MANAGER',
    })
  })

  it('marks a row recorded elsewhere as read-only', () => {
    const row = toLicenceRow(licenceRow({ venueId: 'v2' }) as never, 'v1', TODAY)
    expect(row.writable).toBe(false)
  })

  it('flags an expired certificate and a purged staff name', () => {
    const row = toLicenceRow(
      licenceRow({ expiresOn: new Date('2026-12-01T00:00:00.000Z'), staff: null }) as never,
      'v1',
      TODAY,
    )
    expect(row.status).toBe('EXPIRED')
    expect(row.daysLeft).toBe(-13)
    expect(row.staffName).toBe('STAFF REMOVED')
    expect(row.staffActive).toBe(false)
  })
})

describe('visibility', () => {
  it('resolves the staff ids working at the venue through the shared-staff rule', async () => {
    await licenceStaffIdsForVenue('v1')
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], ['v1'])
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }),
    )
  })

  it('lists own rows plus rows owned by people who work at the venue', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([licenceRow()])
    const result = await listLicences({ venueId: 'v1', today: TODAY })
    expect(prisma.staffLicence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deletedAt: null,
          staff: { deletedAt: null },
          OR: [{ venueId: 'v1' }, { staffId: { in: ['s1'] } }],
        }),
      }),
    )
    expect(result.items).toHaveLength(1)
    expect(result.summary.total).toBe(1)
  })

  it('applies the status filter after computing it', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      licenceRow(),
      licenceRow({ id: 'l2', expiresOn: new Date('2026-11-01T00:00:00.000Z') }),
    ])
    const result = await listLicences({
      venueId: 'v1',
      today: TODAY,
      filters: { status: 'EXPIRED' },
    })
    expect(result.items.map((row) => row.id)).toEqual(['l2'])
    // The strip stays the venue total, not the filtered count.
    expect(result.summary.total).toBe(2)
    expect(result.summary.expired).toBe(1)
  })

  it('excludes ADMIN_ONLY profiles from the licence picker and new-record validation (#421)', async () => {
    prisma.licenceType.findMany.mockResolvedValue([])
    await licencePickerOptions('v1')
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workProfile: 'OPERATIONAL' }),
      }),
    )
    await createLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: {
        staffId: 's1',
        licenceTypeId: 't1',
        licenceNumber: 'LCQ-1',
        issuedOn: '2025-01-10',
        expiresOn: '2026-01-10',
      },
      today: TODAY,
    })
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 's1', workProfile: 'OPERATIONAL' }),
      }),
    )
  })

  it('hides a licence outside the person’s venues', async () => {
    const result = await getLicence({ id: 'l9', venueId: 'v1', today: TODAY })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })
})

describe('licence type writes', () => {
  it('rejects a duplicate live name', async () => {
    prisma.licenceType.findFirst.mockResolvedValue({ id: 't9' })
    const result = await createLicenceType({ venueId: 'v1', input: { name: 'lcq' } })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
  })

  it('creates the type with an ALL-CAPS name', async () => {
    prisma.licenceType.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      typeRow({ ...data }),
    )
    const result = await createLicenceType({ venueId: 'v1', input: { name: 'first aid' } })
    expect(result.ok).toBe(true)
    expect(prisma.licenceType.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ venueId: 'v1', name: 'FIRST AID', category: 'ALCOHOL' }),
      }),
    )
  })

  it('409s a type delete while a live licence references it', async () => {
    prisma.licenceType.findFirst.mockResolvedValue({ id: 't1' })
    prisma.staffLicence.count.mockResolvedValue(2)
    const result = await deleteLicenceType({ id: 't1', venueId: 'v1' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(409)
      expect(result.error).toContain('2 LIVE LICENCES')
    }
    expect(prisma.licenceType.updateMany).not.toHaveBeenCalled()
  })

  it('soft-deletes an unused type', async () => {
    prisma.licenceType.findFirst.mockResolvedValue({ id: 't1' })
    const result = await deleteLicenceType({ id: 't1', venueId: 'v1' })
    expect(result.ok).toBe(true)
    expect(prisma.licenceType.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 't1', venueId: 'v1' }) }),
    )
  })

  it('updates a type only inside its own venue', async () => {
    const missing = await updateLicenceType({ id: 't1', venueId: 'v2', input: { name: 'X' } })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.status).toBe(404)
  })
})

describe('licence writes', () => {
  const input = {
    staffId: 's1',
    licenceTypeId: 't1',
    licenceNumber: 'lcq-123',
    issuedOn: '2025-01-10',
    expiresOn: '2026-01-10',
  }

  it('rejects a person who does not work at the venue', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const result = await createLicence({ venueId: 'v1', actorId: 'm1', input, today: TODAY })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })

  it('rejects a type from another venue or an inactive type', async () => {
    prisma.licenceType.findFirst.mockResolvedValue(null)
    const result = await createLicence({ venueId: 'v1', actorId: 'm1', input, today: TODAY })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(400)
  })

  it('creates the row at the acting venue with the session verifier', async () => {
    prisma.licenceType.findFirst.mockResolvedValue({ id: 't1', requiresExpiry: true })
    prisma.staffLicence.create.mockResolvedValue(licenceRow())
    const result = await createLicence({ venueId: 'v1', actorId: 'm1', input, today: TODAY })
    expect(result.ok).toBe(true)
    expect(prisma.staffLicence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          staffId: 's1',
          licenceTypeId: 't1',
          licenceNumber: 'lcq-123',
          expiresOn: new Date('2026-01-10T00:00:00.000Z'),
          verifiedById: 'm1',
        }),
      }),
    )
  })

  it('422s when the type requires an expiry and none is supplied', async () => {
    prisma.licenceType.findFirst.mockResolvedValue({ id: 't1', requiresExpiry: true })
    const result = await createLicence({
      venueId: 'v1',
      actorId: 'm1',
      input: { ...input, expiresOn: '' },
      today: TODAY,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(422)
  })

  it('refuses to edit a licence recorded at another venue', async () => {
    prisma.staffLicence.findFirst.mockResolvedValue({ id: 'l1', venueId: 'v2', staffId: 's1' })
    const result = await updateLicence({
      id: 'l1',
      venueId: 'v1',
      actorId: 'm1',
      input,
      today: TODAY,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
  })

  it('refuses to delete a licence recorded at another venue', async () => {
    prisma.staffLicence.findFirst.mockResolvedValue({ id: 'l1', venueId: 'v2' })
    const result = await softDeleteLicence({ id: 'l1', venueId: 'v1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
  })
})

describe('private certificate storage', () => {
  async function withUploadPath<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(path.join(tmpdir(), 'hospo-licence-'))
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
    prisma.staffLicence.findFirst.mockResolvedValue({ id: 'l1', filePath: null })
    const result = await saveLicenceAttachment({
      id: 'l1',
      venueId: 'v1',
      file: { name: 'cert.png', type: 'image/png', size: 10, bytes: new Uint8Array([1]) },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('PDF')
  })

  it('writes under licences/<venue>/<licence>/ and records the relative path', async () => {
    await withUploadPath(async (dir) => {
      prisma.staffLicence.findFirst.mockResolvedValue({ id: 'l1', filePath: null })
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
      const result = await saveLicenceAttachment({
        id: 'l1',
        venueId: 'v1',
        file: { name: 'My Cert.pdf', type: 'application/pdf', size: bytes.length, bytes },
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.filePath.startsWith('licences/v1/l1/')).toBe(true)
      expect(result.filePath.endsWith('.pdf')).toBe(true)
      const stored = await readFile(path.join(dir, result.filePath))
      expect([...stored]).toEqual([...bytes])
      expect(prisma.staffLicence.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            filePath: result.filePath,
            fileName: 'My Cert.pdf',
          }),
        }),
      )
    })
  })

  it('refuses to serve a path that escapes the storage root', async () => {
    prisma.staffLicence.findFirst.mockResolvedValue({
      id: 'l1',
      filePath: '../../etc/passwd',
      fileName: 'x.pdf',
    })
    const result = await licenceFileForDownload({ id: 'l1', venueId: 'v1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })

  it('404s when the row has no certificate', async () => {
    prisma.staffLicence.findFirst.mockResolvedValue({ id: 'l1', filePath: null, fileName: null })
    const result = await licenceFileForDownload({ id: 'l1', venueId: 'v1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })
})

describe('derived lanes', () => {
  it('keys the calendar lane by expiry day and skips a deleted type', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        id: 'l1',
        staffId: 's1',
        expiresOn: new Date('2026-12-20T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ', deletedAt: null },
      },
      {
        id: 'l2',
        staffId: 's2',
        expiresOn: new Date('2026-12-21T00:00:00.000Z'),
        staff: { firstName: 'BEN', lastName: 'SMITH' },
        licenceType: { name: 'REMOVED', deletedAt: new Date() },
      },
    ])
    const lane = await licenceExpiryLane({
      venueId: 'v1',
      first: new Date('2026-12-01T00:00:00.000Z'),
      last: new Date('2026-12-31T00:00:00.000Z'),
    })
    expect(Object.keys(lane)).toEqual(['2026-12-20'])
    expect(lane['2026-12-20'][0]).toMatchObject({
      id: 'l1',
      staffName: 'JANE DOE',
      typeName: 'LCQ',
    })
  })

  it('counts expired / expiring and reports the nearest expiry', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        expiresOn: new Date('2026-12-01T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ', reminderDays: 30, deletedAt: null },
      },
      {
        expiresOn: new Date('2026-12-20T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ', reminderDays: 30, deletedAt: null },
      },
      {
        expiresOn: new Date('2027-06-01T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ', reminderDays: 30, deletedAt: null },
      },
    ])
    const warnings = await licenceDashboardWarnings('v1')
    expect(warnings.expired).toBe(1)
    expect(warnings.expiring).toBe(1)
    expect(warnings.nearest).toMatchObject({ typeName: 'LCQ', daysLeft: 6 })
  })

  it('uses the venue timezone for today', async () => {
    prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
    expect(await licenceTodayForVenue('v1')).toBe('2026-12-14')
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
  })
})
