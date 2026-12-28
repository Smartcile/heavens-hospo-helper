import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
    staff: { findFirst: vi.fn(), findUnique: vi.fn() },
    staffVenue: { findFirst: vi.fn(), findMany: vi.fn() },
    breachNotice: { findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    staffParkingPlate: { findMany: vi.fn() },
    staffParkingPlateRequest: { findMany: vi.fn(), create: vi.fn() },
    staffParkingArea: { findFirst: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  autoFileBreachPlateRequest,
  createBreachNotice,
  reviewBreachNotice,
  withdrawBreachNotice,
} from './breach-notices.server'

const input = {
  subjectType: 'STAFF',
  kind: 'PARKING',
  numberplate: 'ab 123',
  noticeDetails: 'Infringement 998877',
  breachDate: '2026-11-01',
  attachmentUrls: ['/api/upload/photo.jpg'],
}

function notice(overrides: Record<string, unknown> = {}) {
  return { id: 'n1', status: 'SUBMITTED', ...overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findFirst.mockResolvedValue({
    id: 'v1',
    name: 'VENUE ONE',
    timezone: 'Pacific/Auckland',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
    sharedFtpVenueId: null,
  })
  prisma.staff.findFirst.mockResolvedValue({
    id: 's1',
    role: 'STAFF',
    venueId: 'v1',
    venue: { id: 'v1', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  })
  prisma.staffVenue.findFirst.mockResolvedValue(null)
  prisma.staffVenue.findMany.mockResolvedValue([])
  prisma.breachNotice.findFirst.mockResolvedValue(null)
  prisma.breachNotice.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    notice({ ...data }),
  )
  prisma.breachNotice.updateMany.mockResolvedValue({ count: 1 })
  prisma.breachNotice.findUnique.mockResolvedValue(notice({ status: 'WAIVED' }))
  prisma.staffParkingPlate.findMany.mockResolvedValue([])
  prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
  prisma.staffParkingPlateRequest.create.mockResolvedValue({ id: 'r1' })
  prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a1' })
})

describe('createBreachNotice', () => {
  it('stamps the venue and submitter and files a plate request', async () => {
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result.ok).toBe(true)
    expect(prisma.breachNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        submittedById: 's1',
        subjectStaffId: 's1',
        subjectType: 'STAFF',
        numberplate: 'AB123',
        status: 'SUBMITTED',
      }),
    })
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', staffId: 's1', plate: 'AB123', status: 'PENDING' }),
    })
  })

  it('rejects a subject that is not the submitter', async () => {
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, subjectStaffId: 's2' },
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.breachNotice.create).not.toHaveBeenCalled()
  })

  it('rejects a remote attachment URL before persisting', async () => {
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, attachmentUrls: ['http://169.254.169.254/latest/meta-data/'] },
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result).toMatchObject({ ok: false, status: 400 })
    expect(prisma.breachNotice.create).not.toHaveBeenCalled()
  })

  it('rejects a submitter whose staff row does not exist', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 'ghost',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.breachNotice.create).not.toHaveBeenCalled()
  })

  it('rejects a cross-venue submitter with no StaffVenue link', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      role: 'STAFF',
      venueId: 'v2',
      venue: { id: 'v2', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
    })
    prisma.staffVenue.findMany.mockResolvedValue([])
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.breachNotice.create).not.toHaveBeenCalled()
  })

  it('rejects a cross-venue submitter when no live link is returned (revoked links are filtered in SQL)', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      role: 'STAFF',
      venueId: 'v2',
      venue: { id: 'v2', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
    })
    prisma.staffVenue.findMany.mockResolvedValue([])
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.staffVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ staffId: 's1', deletedAt: null }),
      }),
    )
  })

  it('accepts a submitter linked to the acting venue through StaffVenue', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      role: 'STAFF',
      venueId: 'v2',
      venue: { id: 'v2', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
    })
    prisma.staffVenue.findMany.mockResolvedValue([{ venueId: 'v1' }])
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result.ok).toBe(true)
    expect(prisma.breachNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v1', submittedById: 's1' }),
    })
  })

  it('accepts a live Access Role holder recording a notice at another venue', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 'a1',
      venueId: 'v2',
      accessRoles: [
        {
          deletedAt: null,
          role: {
            deletedAt: null,
            isActive: true,
            permissions: [{ permissionKey: 'settings.system.manage' }],
          },
        },
      ],
    })
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 'a1',
      input: { ...input, subjectType: 'CLIENT', clientName: 'Pat' },
      today: '2026-11-26',
      allowClient: true,
    })
    expect(result.ok).toBe(true)
    expect(prisma.staffVenue.findMany).not.toHaveBeenCalled()
  })

  it('requires review permission for a CLIENT notice and keeps no staff subject', async () => {
    const denied = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, subjectType: 'CLIENT' },
      today: '2026-11-26',
      allowClient: false,
    })
    expect(denied).toMatchObject({ ok: false, status: 403 })

    const created = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, subjectType: 'CLIENT', clientName: 'Pat' },
      today: '2026-11-26',
      allowClient: true,
    })
    expect(created.ok).toBe(true)
    expect(prisma.breachNotice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ subjectType: 'CLIENT', subjectStaffId: null, clientName: 'Pat' }),
    })
  })

  it('rejects a CLIENT notice that names a staff subject', async () => {
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, subjectType: 'CLIENT', subjectStaffId: 's1' },
      today: '2026-11-26',
      allowClient: true,
    })
    expect(result).toMatchObject({ ok: false, status: 400 })
  })

  it('409s a duplicate reference', async () => {
    prisma.breachNotice.findFirst.mockResolvedValue({ id: 'existing' })
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input: { ...input, subjectType: 'CLIENT', clientReference: 'X1' },
      today: '2026-11-26',
      allowClient: true,
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(prisma.breachNotice.create).not.toHaveBeenCalled()
  })

  it('still saves the notice when the plate request fails', async () => {
    prisma.staffParkingPlateRequest.create.mockRejectedValue(new Error('db down'))
    prisma.breachNotice.findUnique.mockResolvedValue(notice())
    const result = await createBreachNotice({
      venueId: 'v1',
      submittedById: 's1',
      input,
      today: '2026-11-26',
      allowClient: false,
    })
    expect(result.ok).toBe(true)
  })
})

describe('autoFileBreachPlateRequest', () => {
  it('does not duplicate an already-approved plate', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([{ id: 'p1', plate: 'AB123', status: 'ACTIVE' }])
      .mockResolvedValueOnce([])
    expect(await autoFileBreachPlateRequest({ venueId: 'v1', staffId: 's1', plate: 'ab123' })).toBe(false)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
  })

  it('does not duplicate a pending request', async () => {
    prisma.staffParkingPlate.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    prisma.staffParkingPlateRequest.findMany.mockResolvedValue([{ plate: 'AB123' }])
    expect(await autoFileBreachPlateRequest({ venueId: 'v1', staffId: 's1', plate: 'AB123' })).toBe(false)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
  })

  it('does not claim a plate already active for someone else', async () => {
    prisma.staffParkingPlate.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ staffId: 's2', plate: 'AB123' }])
    expect(await autoFileBreachPlateRequest({ venueId: 'v1', staffId: 's1', plate: 'AB123' })).toBe(false)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
  })

  it('files a first plate request into the first active area', async () => {
    prisma.staffParkingPlate.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
    const result = await autoFileBreachPlateRequest({
      venueId: 'v1',
      staffId: 's1',
      plate: 'ab 123',
    })
    expect(result).toBe(true)
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        staffId: 's1',
        plate: 'AB123',
        staffParkingAreaId: 'a1',
        status: 'PENDING',
      }),
    })
  })

  it('does not file a plate request when staff parking has no active area', async () => {
    prisma.staffParkingPlate.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    prisma.staffParkingArea.findFirst.mockResolvedValue(null)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await autoFileBreachPlateRequest({ venueId: 'v1', staffId: 's1', plate: 'AB123' })).toBe(false)
    expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('files a shared receiver plate request at the source venue against the source area (#424)', async () => {
    const source = {
      id: 'SRC',
      name: 'SOURCE VENUE',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { ftp: true },
      sharedFtpVenueId: null,
    }
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === 'REC') {
        return {
          id: 'REC',
          name: 'RECEIVER VENUE',
          timezone: 'Pacific/Auckland',
          isActive: true,
          deletedAt: null,
          sharingEnabled: true,
          sharingScopes: null,
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: source,
        }
      }
      return null
    })
    prisma.staffParkingPlate.findMany.mockResolvedValue([])
    prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
    // A receiver legacy area exists too; the shared query must only use SRC's.
    prisma.staffParkingArea.findFirst.mockImplementation(
      async ({ where }: { where: { venueId: string } }) =>
        where.venueId === 'SRC' ? { id: 'area-src' } : { id: 'area-rec-legacy' },
    )

    const result = await autoFileBreachPlateRequest({
      venueId: 'REC',
      staffId: 's1',
      plate: 'ab 123',
    })

    expect(result).toBe(true)
    for (const query of [
      prisma.staffParkingPlate.findMany.mock.calls[0][0],
      prisma.staffParkingPlate.findMany.mock.calls[1][0],
      prisma.staffParkingPlateRequest.findMany.mock.calls[0][0],
      prisma.staffParkingArea.findFirst.mock.calls[0][0],
    ]) {
      expect(query.where.venueId).toBe('SRC')
    }
    expect(prisma.staffParkingPlateRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'SRC',
        staffId: 's1',
        staffParkingAreaId: 'area-src',
        plate: 'AB123',
        status: 'PENDING',
      }),
    })
  })

  it('writes nothing and returns false when the shared FTP link is broken (#424)', async () => {
    for (const source of [
      {
        id: 'SRC',
        name: 'SOURCE VENUE',
        timezone: 'Pacific/Auckland',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { ftp: false },
        sharedFtpVenueId: null,
      },
      {
        id: 'SRC',
        name: 'SOURCE VENUE',
        timezone: 'Pacific/Auckland',
        isActive: false,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: { ftp: true },
        sharedFtpVenueId: null,
      },
    ]) {
      prisma.venue.findFirst.mockResolvedValue({
        id: 'REC',
        name: 'RECEIVER VENUE',
        timezone: 'Pacific/Auckland',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: null,
        sharedFtpVenueId: 'SRC',
        sharedFtpVenue: source,
      })

      const result = await autoFileBreachPlateRequest({
        venueId: 'REC',
        staffId: 's1',
        plate: 'AB123',
      })

      expect(result).toBe(false)
      expect(prisma.staffParkingPlate.findMany).not.toHaveBeenCalled()
      expect(prisma.staffParkingPlateRequest.findMany).not.toHaveBeenCalled()
      expect(prisma.staffParkingArea.findFirst).not.toHaveBeenCalled()
      expect(prisma.staffParkingPlateRequest.create).not.toHaveBeenCalled()
    }
  })
})

describe('reviewBreachNotice', () => {
  it('409s when the row is already closed', async () => {
    prisma.breachNotice.findFirst.mockResolvedValue({ id: 'n1', status: 'WAIVED' })
    const result = await reviewBreachNotice({
      id: 'n1',
      venueId: 'v1',
      reviewedById: 'm1',
      action: 'WAIVE',
      note: 'goodwill',
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(prisma.breachNotice.updateMany).not.toHaveBeenCalled()
  })

  it('requires a reason', async () => {
    const result = await reviewBreachNotice({
      id: 'n1',
      venueId: 'v1',
      reviewedById: 'm1',
      action: 'PAID',
      note: '  ',
    })
    expect(result).toMatchObject({ ok: false, status: 400 })
  })

  it('records the decision with a conditional update', async () => {
    prisma.breachNotice.findFirst.mockResolvedValue({ id: 'n1', status: 'SUBMITTED' })
    const result = await reviewBreachNotice({
      id: 'n1',
      venueId: 'v1',
      reviewedById: 'm1',
      action: 'MARK PAID',
      note: 'Venue paid',
    })
    expect(result.ok).toBe(true)
    expect(prisma.breachNotice.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'n1', venueId: 'v1', status: 'SUBMITTED' }),
      data: expect.objectContaining({ status: 'PAID', reviewedById: 'm1' }),
    })
  })
})

describe('withdrawBreachNotice', () => {
  it("refuses another person's notice", async () => {
    prisma.breachNotice.findFirst.mockResolvedValue({ id: 'n1', status: 'SUBMITTED', submittedById: 's2' })
    const result = await withdrawBreachNotice({ id: 'n1', venueId: 'v1', staffId: 's1', allowAny: false })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.breachNotice.updateMany).not.toHaveBeenCalled()
  })

  it('withdraws an own SUBMITTED notice', async () => {
    prisma.breachNotice.findFirst.mockResolvedValue({ id: 'n1', status: 'SUBMITTED', submittedById: 's1' })
    prisma.breachNotice.findUnique.mockResolvedValue(notice({ status: 'WITHDRAWN' }))
    const result = await withdrawBreachNotice({ id: 'n1', venueId: 'v1', staffId: 's1', allowAny: false })
    expect(result.ok).toBe(true)
    expect(prisma.breachNotice.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'n1', status: 'SUBMITTED' }),
      data: { status: 'WITHDRAWN' },
    })
  })
})
