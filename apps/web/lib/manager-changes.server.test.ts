import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    publicHoliday: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    staffLicence: { findFirst: vi.fn(), findMany: vi.fn() },
    dutyManagerChange: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    managerChangeNotification: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/staff-venues.server', () => ({
  staffShareSourceVenueIds: vi.fn(async () => ['v1']),
  staffVenueAccessWhere: vi.fn(() => ({ OR: [{ venueId: { in: ['v1'] } }] })),
}))
vi.mock('@/lib/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./utils')>()),
  getTodayDate: () => new Date('2026-12-16T00:00:00.000Z'),
}))

import {
  createManagerChange,
  getManagerChange,
  listManagerChanges,
  managerChangeCalendarLane,
  managerChangeDashboardWarnings,
  managerChangePickerOptions,
  managerChangeTodayForVenue,
  notifyManagerChange,
  softDeleteManagerChange,
  toManagerChangeDetail,
  toManagerChangeRow,
  updateManagerChange,
  venueHolidayKeys,
} from './manager-changes.server'

const TODAY = '2026-12-16'

function changeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    staffId: 's1',
    kind: 'NEW_CERTIFICATE_HOLDER',
    effectiveFrom: new Date('2026-12-18T00:00:00.000Z'),
    effectiveTo: null,
    replacedStaffId: null,
    replacesName: null,
    reason: null,
    licenceId: null,
    certificateNumber: 'DM-1',
    certificateExpiry: new Date('2027-06-05T00:00:00.000Z'),
    dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
    residentialAddress: '42 SECRET ROAD',
    notes: null,
    recordedById: 'u1',
    createdAt: new Date('2026-12-16T00:00:00.000Z'),
    updatedAt: new Date('2026-12-16T00:00:00.000Z'),
    deletedAt: null,
    staff: { firstName: 'JANE', lastName: 'DOE', isActive: true, deletedAt: null },
    replacedStaff: null,
    recordedBy: { firstName: 'MAX', lastName: 'MANAGER' },
    notifications: [],
    ...overrides,
  }
}

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'n1',
    recipient: 'DLC',
    notifiedAt: new Date('2026-12-16T01:00:00.000Z'),
    notifiedById: 'u1',
    method: 'EMAIL',
    reference: 'REF-1',
    note: 'sent',
    notifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.publicHoliday.findMany.mockResolvedValue([])
  prisma.staff.findFirst.mockResolvedValue({ id: 's1' })
  prisma.staff.findMany.mockResolvedValue([
    { id: 's1', firstName: 'JANE', lastName: 'DOE' },
    { id: 's2', firstName: 'BEN', lastName: 'SMITH' },
  ])
  prisma.staffLicence.findFirst.mockResolvedValue(null)
  prisma.staffLicence.findMany.mockResolvedValue([])
  prisma.dutyManagerChange.findMany.mockResolvedValue([])
  prisma.dutyManagerChange.findFirst.mockResolvedValue(null)
  prisma.dutyManagerChange.create.mockResolvedValue(changeRow())
  prisma.dutyManagerChange.updateMany.mockResolvedValue({ count: 1 })
  prisma.managerChangeNotification.findUnique.mockResolvedValue(null)
  prisma.managerChangeNotification.update.mockResolvedValue({})
  prisma.managerChangeNotification.create.mockResolvedValue({})
  prisma.managerChangeNotification.updateMany.mockResolvedValue({ count: 1 })
})

describe('row shaping + deadlines', () => {
  it('never includes dateOfBirth or residentialAddress in the list row', () => {
    const row = toManagerChangeRow(changeRow() as never, TODAY, [])
    expect('dateOfBirth' in row).toBe(false)
    expect('residentialAddress' in row).toBe(false)
    expect(row).toMatchObject({
      staffName: 'JANE DOE',
      recordedByName: 'MAX MANAGER',
      effectiveFrom: '2026-12-18',
      certificateExpiry: '2027-06-05',
      outstanding: ['DLC', 'POLICE'],
      deadline: '2026-12-22',
      deadlineStatus: 'DUE',
      deadlineLabel: 'DUE 22-12-2026',
    })
  })

  it('computes MET and OVERDUE states from notification rows and venue holidays', () => {
    const met = toManagerChangeRow(
      changeRow({
        notifications: [
          notificationRow({ recipient: 'DLC' }),
          notificationRow({ id: 'n2', recipient: 'POLICE' }),
        ],
      }) as never,
      TODAY,
      [],
    )
    expect(met.outstanding).toEqual([])
    expect(met.deadlineStatus).toBe('MET')
    expect(met.deadlineLabel).toBe('NOTIFICATIONS MET')

    const overdue = toManagerChangeRow(
      changeRow({ effectiveFrom: new Date('2026-12-10T00:00:00.000Z') }) as never,
      TODAY,
      [],
    )
    expect(overdue.deadlineStatus).toBe('OVERDUE')
    expect(overdue.deadline).toBe('2026-12-14')

    const withHoliday = toManagerChangeRow(changeRow() as never, TODAY, ['2026-12-21'])
    expect(withHoliday.deadline).toBe('2026-12-23')
  })

  it('returns the sensitive fields only from the detail shape', () => {
    const detail = toManagerChangeDetail(changeRow() as never, TODAY, [])
    expect(detail.dateOfBirth).toBe('1990-01-01')
    expect(detail.residentialAddress).toBe('42 SECRET ROAD')
  })
})

describe('venue clock + holidays', () => {
  it('resolves the venue-local today', async () => {
    expect(await managerChangeTodayForVenue('v1')).toBe('2026-12-16')
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
  })

  it('loads national + venue holidays as day keys', async () => {
    prisma.publicHoliday.findMany.mockResolvedValue([
      { date: new Date('2026-12-25T00:00:00.000Z') },
      { date: new Date('2026-12-28T00:00:00.000Z') },
    ])
    expect(await venueHolidayKeys('v1')).toEqual(['2026-12-25', '2026-12-28'])
    expect(prisma.publicHoliday.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, OR: [{ venueId: null }, { venueId: 'v1' }] },
      }),
    )
  })
})

describe('reads', () => {
  it('lists only live changes at the venue, newest first', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])
    const rows = await listManagerChanges({ venueId: 'v1', today: TODAY, holidays: [] })
    expect(rows).toHaveLength(1)
    expect(prisma.dutyManagerChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
      }),
    )
  })

  it('returns 404 for a change outside the scoped venue', async () => {
    const result = await getManagerChange({ id: 'c1', venueId: 'v1', today: TODAY, holidays: [] })
    expect(result).toEqual({ ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' })
  })

  it('returns sensitive fields only when includeSensitive is set', async () => {
    prisma.dutyManagerChange.findFirst.mockResolvedValue(changeRow())
    const safe = await getManagerChange({ id: 'c1', venueId: 'v1', today: TODAY, holidays: [] })
    expect(safe.ok).toBe(true)
    if (safe.ok) expect('dateOfBirth' in safe.change).toBe(false)

    const detail = await getManagerChange({
      id: 'c1',
      venueId: 'v1',
      today: TODAY,
      holidays: [],
      includeSensitive: true,
    })
    expect(detail.ok).toBe(true)
    if (detail.ok) expect((detail.change as { dateOfBirth?: string }).dateOfBirth).toBe('1990-01-01')
    expect(prisma.dutyManagerChange.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('maps staff and licence picker options', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        id: 'l1',
        staffId: 's1',
        licenceNumber: 'DM-1',
        expiresOn: new Date('2027-06-05T00:00:00.000Z'),
        licenceType: { name: 'NZ MANAGERS CERTIFICATE' },
      },
    ])
    const pickers = await managerChangePickerOptions('v1')
    expect(pickers.staffOptions).toEqual([
      { id: 's1', name: 'JANE DOE' },
      { id: 's2', name: 'BEN SMITH' },
    ])
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workProfile: 'OPERATIONAL' }),
      }),
    )
    expect(pickers.licenceOptions).toEqual([
      { id: 'l1', staffId: 's1', label: 'NZ MANAGERS CERTIFICATE — DM-1 — expires 05-06-2027' },
    ])
  })
})

describe('createManagerChange', () => {
  const base = {
    venueId: 'v1',
    actorId: 'actor-1',
    today: TODAY,
    holidays: [],
  }

  it('validates input before touching the database', async () => {
    const result = await createManagerChange({
      ...base,
      input: { kind: 'TEMPORARY_MANAGER', staffId: 's1', effectiveFrom: '2026-12-18' },
    })
    expect(result).toEqual({
      ok: false,
      status: 422,
      error: 'CHOOSE AN EFFECTIVE TO DATE FOR THIS CHANGE',
    })
    expect(prisma.dutyManagerChange.create).not.toHaveBeenCalled()
  })

  it('rejects a staff member who does not work at the venue', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    const result = await createManagerChange({
      ...base,
      input: { kind: 'NEW_CERTIFICATE_HOLDER', staffId: 's9', effectiveFrom: '2026-12-18' },
    })
    expect(result).toEqual({ ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' })
  })

  it('rejects a replacing staff member outside the venue and a licence for another person', async () => {
    prisma.staff.findFirst.mockResolvedValueOnce({ id: 's1' }).mockResolvedValueOnce(null)
    const replaced = await createManagerChange({
      ...base,
      input: {
        kind: 'ACTING_MANAGER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        effectiveTo: '2026-12-20',
        replacedStaffId: 's9',
        reason: 'Cover',
      },
    })
    expect(replaced).toEqual({
      ok: false,
      status: 404,
      error: 'REPLACING STAFF NOT FOUND AT THIS VENUE',
    })

    prisma.staff.findFirst.mockResolvedValue({ id: 's1' })
    prisma.staffLicence.findFirst.mockResolvedValue(null)
    const badLicence = await createManagerChange({
      ...base,
      input: {
        kind: 'NEW_CERTIFICATE_HOLDER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        licenceId: 'l9',
      },
    })
    expect(badLicence).toEqual({
      ok: false,
      status: 400,
      error: 'LICENCE NOT FOUND FOR THIS STAFF MEMBER',
    })
  })

  it('creates the change with the session actor and date-only fields', async () => {
    const result = await createManagerChange({
      ...base,
      input: {
        kind: 'TEMPORARY_MANAGER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        effectiveTo: '2026-12-20',
        replacedStaffId: 's2',
        reason: 'Annual leave',
        certificateNumber: 'dm-1',
        certificateExpiry: '2027-06-05',
        dateOfBirth: '1990-01-01',
        residentialAddress: '42 Secret Road',
        notes: 'note',
      },
    })
    expect(result.ok).toBe(true)
    expect(prisma.dutyManagerChange.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          staffId: 's1',
          kind: 'TEMPORARY_MANAGER',
          effectiveFrom: new Date('2026-12-18T00:00:00.000Z'),
          effectiveTo: new Date('2026-12-20T00:00:00.000Z'),
          replacedStaffId: 's2',
          reason: 'Annual leave',
          certificateNumber: 'dm-1',
          certificateExpiry: new Date('2027-06-05T00:00:00.000Z'),
          dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
          residentialAddress: '42 Secret Road',
          recordedById: 'actor-1',
        }),
      }),
    )
  })
})

describe('updateManagerChange', () => {
  const base = {
    id: 'c1',
    venueId: 'v1',
    actorId: 'actor-1',
    today: TODAY,
    holidays: [],
  }

  it('404s a change from another venue', async () => {
    const result = await updateManagerChange({
      ...base,
      input: { kind: 'TERMINATION', staffId: 's1', effectiveFrom: '2026-12-18' },
    })
    expect(result).toEqual({ ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' })
  })

  it('keeps the staff fixed, preserves sensitive fields when omitted, and keeps notifications', async () => {
    prisma.dutyManagerChange.findFirst
      .mockResolvedValueOnce({ id: 'c1', staffId: 's1' })
      .mockResolvedValueOnce(changeRow({ kind: 'TERMINATION' }))
    const result = await updateManagerChange({
      ...base,
      input: {
        kind: 'termination',
        staffId: 'someone-else',
        effectiveFrom: '2026-12-18',
        effectiveTo: '2026-12-19',
      },
    })
    expect(result.ok).toBe(true)
    const args = prisma.dutyManagerChange.updateMany.mock.calls[0][0]
    expect(args.where).toEqual({ id: 'c1', venueId: 'v1', deletedAt: null })
    expect(args.data.kind).toBe('TERMINATION')
    expect(args.data.effectiveTo).toBeNull()
    expect(args.data).not.toHaveProperty('staffId')
    expect(args.data).not.toHaveProperty('recordedById')
    expect(args.data).not.toHaveProperty('dateOfBirth')
    expect(args.data).not.toHaveProperty('residentialAddress')
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 's1' }) }),
    )
    expect(prisma.managerChangeNotification.updateMany).not.toHaveBeenCalled()
  })

  it('writes sensitive fields when the edit form supplies them', async () => {
    prisma.dutyManagerChange.findFirst
      .mockResolvedValueOnce({ id: 'c1', staffId: 's1' })
      .mockResolvedValueOnce(changeRow())
    await updateManagerChange({
      ...base,
      input: {
        kind: 'NEW_CERTIFICATE_HOLDER',
        effectiveFrom: '2026-12-18',
        dateOfBirth: '1991-02-03',
        residentialAddress: '',
      },
    })
    const data = prisma.dutyManagerChange.updateMany.mock.calls[0][0].data
    expect(data.dateOfBirth).toEqual(new Date('1991-02-03T00:00:00.000Z'))
    expect(data.residentialAddress).toBeNull()
  })
})

describe('notifyManagerChange', () => {
  const base = { id: 'c1', venueId: 'v1', actorId: 'actor-1', today: TODAY, holidays: [] }

  it('rejects an invalid recipient and a missing change', async () => {
    expect(
      await notifyManagerChange({ ...base, recipient: 'COUNCIL' }),
    ).toEqual({ ok: false, status: 422, error: 'CHOOSE DLC, POLICE OR BOTH' })

    prisma.dutyManagerChange.findFirst.mockResolvedValue(null)
    expect(await notifyManagerChange({ ...base, recipient: 'DLC' })).toEqual({
      ok: false,
      status: 404,
      error: 'MANAGER CHANGE NOT FOUND',
    })
  })

  it('creates a DLC notification with the session actor, default method and note', async () => {
    prisma.dutyManagerChange.findFirst
      .mockResolvedValueOnce({ id: 'c1' })
      .mockResolvedValueOnce(changeRow({ notifications: [notificationRow()] }))
    const result = await notifyManagerChange({
      ...base,
      recipient: 'dlc',
      reference: ' REF-9 ',
      note: 'sent by email',
    })
    expect(result.ok).toBe(true)
    expect(prisma.managerChangeNotification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        changeId: 'c1',
        recipient: 'DLC',
        notifiedById: 'actor-1',
        method: 'EMAIL',
        reference: 'REF-9',
        note: 'sent by email',
        notifiedAt: expect.any(Date),
      }),
    })
  })

  it('BOTH revives a soft-deleted DLC row and creates the missing POLICE row', async () => {
    prisma.dutyManagerChange.findFirst
      .mockResolvedValueOnce({ id: 'c1' })
      .mockResolvedValueOnce(changeRow({ notifications: [notificationRow()] }))
    prisma.managerChangeNotification.findUnique
      .mockResolvedValueOnce({
        id: 'n1',
        method: 'EMAIL',
        reference: 'OLD',
        note: 'old note',
        deletedAt: new Date(),
      })
      .mockResolvedValueOnce(null)
    await notifyManagerChange({
      ...base,
      recipient: 'BOTH',
      method: 'PHONE',
    })
    expect(prisma.managerChangeNotification.findUnique).toHaveBeenNthCalledWith(1, {
      where: { changeId_recipient: { changeId: 'c1', recipient: 'DLC' } },
    })
    expect(prisma.managerChangeNotification.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n1' },
        data: expect.objectContaining({
          notifiedById: 'actor-1',
          method: 'PHONE',
          reference: 'OLD',
          note: 'old note',
          deletedAt: null,
        }),
      }),
    )
    expect(prisma.managerChangeNotification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        recipient: 'POLICE',
        notifiedById: 'actor-1',
        method: 'PHONE',
      }),
    })
  })

  it('keeps the existing method/reference/note when re-notifying without them', async () => {
    prisma.dutyManagerChange.findFirst
      .mockResolvedValueOnce({ id: 'c1' })
      .mockResolvedValueOnce(changeRow())
    prisma.managerChangeNotification.findUnique.mockResolvedValueOnce({
      id: 'n1',
      method: 'EMAIL',
      reference: 'REF-1',
      note: 'kept',
      deletedAt: null,
    })
    await notifyManagerChange({ ...base, recipient: 'DLC' })
    const data = prisma.managerChangeNotification.update.mock.calls[0][0].data
    expect(data.method).toBe('EMAIL')
    expect(data.reference).toBe('REF-1')
    expect(data.note).toBe('kept')
  })
})

describe('softDeleteManagerChange', () => {
  it('soft-deletes the change and its notifications', async () => {
    prisma.dutyManagerChange.findFirst.mockResolvedValue({ id: 'c1' })
    const result = await softDeleteManagerChange({ id: 'c1', venueId: 'v1' })
    expect(result).toEqual({ ok: true })
    expect(prisma.dutyManagerChange.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c1', venueId: 'v1', deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      }),
    )
    expect(prisma.managerChangeNotification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { changeId: 'c1', deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      }),
    )
  })

  it('404s a missing or other-venue change', async () => {
    expect(await softDeleteManagerChange({ id: 'c1', venueId: 'v1' })).toEqual({
      ok: false,
      status: 404,
      error: 'MANAGER CHANGE NOT FOUND',
    })
    expect(prisma.dutyManagerChange.updateMany).not.toHaveBeenCalled()
  })
})

describe('managerChangeDashboardWarnings', () => {
  it('counts outstanding changes, recipients, overdue deadlines and the nearest deadline', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      // Overdue: effectiveFrom 10-12 → deadline Mon 14-12; both outstanding.
      changeRow({ id: 'c1', effectiveFrom: new Date('2026-12-10T00:00:00.000Z') }),
      // POLICE outstanding, DLC notified, effectiveFrom 16-12 → deadline Fri 18-12.
      changeRow({
        id: 'c2',
        effectiveFrom: new Date('2026-12-16T00:00:00.000Z'),
        notifications: [notificationRow({ recipient: 'DLC' })],
      }),
      // Fully notified — ignored.
      changeRow({
        id: 'c3',
        effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
        notifications: [
          notificationRow({ recipient: 'DLC' }),
          notificationRow({ id: 'n2', recipient: 'POLICE' }),
        ],
      }),
    ])
    const warnings = await managerChangeDashboardWarnings('v1')
    expect(warnings).toEqual({
      outstandingChanges: 2,
      outstandingRecipients: 3,
      overdueChanges: 1,
      dlcOutstanding: 1,
      policeOutstanding: 2,
      nearestDeadline: '2026-12-14',
    })
  })

  it('is all zero when every change is notified', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({
        notifications: [
          notificationRow({ recipient: 'DLC' }),
          notificationRow({ id: 'n2', recipient: 'POLICE' }),
        ],
      }),
    ])
    expect(await managerChangeDashboardWarnings('v1')).toEqual({
      outstandingChanges: 0,
      outstandingRecipients: 0,
      overdueChanges: 0,
      dlcOutstanding: 0,
      policeOutstanding: 0,
      nearestDeadline: null,
    })
  })
})

describe('managerChangeCalendarLane (#438)', () => {
  const first = new Date('2026-12-01T00:00:00.000Z')
  const last = new Date('2026-12-31T00:00:00.000Z')

  it('projects live venue rows via listManagerChanges into a day map', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])
    const lane = await managerChangeCalendarLane({
      venueId: 'v1',
      first,
      last,
      today: TODAY,
      holidays: [],
    })
    expect(prisma.dutyManagerChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    // Default row: effective Fri 18-12, 2 working days → Tue 22-12.
    expect(lane['2026-12-18']).toEqual([
      expect.objectContaining({
        id: 'c1',
        staffName: 'JANE DOE',
        phase: 'EFFECTIVE',
        deadline: '2026-12-22',
        deadlineStatus: 'DUE',
        outstanding: ['DLC', 'POLICE'],
      }),
    ])
    expect(lane['2026-12-22']).toEqual([
      expect.objectContaining({ id: 'c1', phase: 'DEADLINE', outstanding: ['DLC', 'POLICE'] }),
    ])
  })

  it('moves the deadline entry over a weekend and public holiday', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({ effectiveFrom: new Date('2026-12-18T00:00:00.000Z') }),
    ])
    const lane = await managerChangeCalendarLane({
      venueId: 'v1',
      first,
      last,
      today: TODAY,
      holidays: ['2026-12-21'],
    })
    expect(lane['2026-12-22']).toBeUndefined()
    expect(lane['2026-12-23']).toEqual([
      expect.objectContaining({ id: 'c1', phase: 'DEADLINE', deadline: '2026-12-23' }),
    ])
  })

  it('emits EFFECTIVE only when the notifications are MET', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({
        notifications: [
          notificationRow({ recipient: 'DLC' }),
          notificationRow({ id: 'n2', recipient: 'POLICE' }),
        ],
      }),
    ])
    const lane = await managerChangeCalendarLane({
      venueId: 'v1',
      first,
      last,
      today: TODAY,
      holidays: [],
    })
    expect(lane['2026-12-18']).toHaveLength(1)
    for (const entries of Object.values(lane)) {
      expect(entries.some((entry) => entry.phase === 'DEADLINE')).toBe(false)
    }
  })

  it('clips a temporary manager span at the month boundary', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({
        kind: 'TEMPORARY_MANAGER',
        effectiveFrom: new Date('2026-11-29T00:00:00.000Z'),
        effectiveTo: new Date('2026-12-02T00:00:00.000Z'),
      }),
    ])
    const lane = await managerChangeCalendarLane({
      venueId: 'v1',
      first,
      last,
      today: TODAY,
      holidays: [],
    })
    expect(Object.keys(lane).filter((key) => key.startsWith('2026-11-'))).toEqual([])
    expect(lane['2026-12-01']?.[0]).toMatchObject({ id: 'c1', phase: 'EFFECTIVE' })
    expect(lane['2026-12-02']).toEqual([
      expect.objectContaining({ id: 'c1', phase: 'EFFECTIVE' }),
    ])
  })
})
