import { describe, it, expect, vi, beforeEach } from 'vitest'

function accessForTier(tier: 'ADMIN' | 'MANAGER' | 'STAFF') {
  if (tier === 'STAFF') return []
  return [
    {
      deletedAt: null,
      role: {
        deletedAt: null,
        isActive: true,
        permissions: [
          { permissionKey: tier === 'ADMIN' ? 'settings.system.manage' : 'team.roster.view' },
        ],
      },
    },
  ]
}

const { db, capture } = vi.hoisted(() => ({
  db: {
    managerMeeting: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    meetingBlock: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    meetingAttendee: { create: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    meetingTemplate: { count: vi.fn(), findFirst: vi.fn() },
    meetingAction: { updateMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  capture: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/meeting-metrics.server', () => ({
  captureMeetingMetrics: capture,
  defaultMeetingMetricsPeriod: (date: Date) => {
    const to = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    return { from: new Date(to.getTime() - 6 * 86_400_000), to }
  },
}))

import {
  buildMeetingFields,
  parseMeetingMetricsPeriod,
  normaliseDefaultAttendees,
  resolveMeetingAttendees,
  invalidExplicitAttendees,
  normaliseMeetingAttendeeInput,
  createMeeting,
  updateMeeting,
  deleteMeeting,
  completeMeeting,
  refreshMeetingMetrics,
  getMeetingDetail,
} from '@/lib/meetings.server'

const SNAPSHOT = {
  capturedAt: '2026-12-09T01:00:00.000Z',
  period: { from: '2026-12-03', to: '2026-12-09' },
  groups: [
    {
      key: 'ROSTER',
      label: 'ROSTER / LABOUR',
      capturedAt: '2026-12-09T01:00:00.000Z',
      status: 'OK',
      values: [{ key: 'paidHours', label: 'PAID HOURS', value: 40, unit: 'hours' }],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db))
  db.managerMeeting.create.mockResolvedValue({ id: 'meeting-1' })
  db.managerMeeting.update.mockResolvedValue({})
  db.managerMeeting.updateMany.mockResolvedValue({ count: 1 })
  db.meetingBlock.create.mockResolvedValue({})
  db.meetingBlock.update.mockResolvedValue({})
  db.meetingBlock.updateMany.mockResolvedValue({ count: 0 })
  db.meetingAttendee.create.mockResolvedValue({})
  db.meetingAttendee.updateMany.mockResolvedValue({ count: 0 })
  db.meetingAttendee.upsert.mockResolvedValue({})
  db.meetingAction.updateMany.mockResolvedValue({ count: 0 })
  db.meetingTemplate.count.mockResolvedValue(1)
  db.meetingTemplate.findFirst.mockResolvedValue(null)
  db.staff.findMany.mockResolvedValue([
    {
      id: 'admin',
      accessRoles: accessForTier('ADMIN'),
      departmentId: 'dept-1',
      sections: [{ sectionId: 'sec-1' }],
      positions: [{ positionId: 'pos-1' }],
    },
    {
      id: 'manager',
      accessRoles: accessForTier('MANAGER'),
      departmentId: 'dept-1',
      sections: [],
      positions: [],
    },
    {
      id: 'floor',
      accessRoles: accessForTier('STAFF'),
      departmentId: 'dept-2',
      sections: [{ sectionId: 'sec-2' }],
      positions: [],
    },
  ])
  capture.mockResolvedValue(SNAPSHOT)
})

describe('buildMeetingFields', () => {
  it('requires a title and a valid date', () => {
    expect(buildMeetingFields({ date: '2026-12-09', startTime: '09:00' }).ok).toBe(false)
    expect(buildMeetingFields({ title: 'WEEKLY', date: '2026-02-31', startTime: '09:00' }).ok).toBe(false)
  })

  it('builds a timed meeting and an all-day multi-day meeting', () => {
    const timed = buildMeetingFields({
      title: ' weekly managers ',
      date: '2026-12-09',
      startTime: '09:00',
      endTime: '10:30',
      description: ' numbers ',
      location: ' office ',
    })
    expect(timed.ok).toBe(true)
    if (!timed.ok) return
    expect(timed.value.title).toBe('WEEKLY MANAGERS')
    expect(timed.value.startsAt.toISOString()).toBe('2026-12-09T09:00:00.000Z')
    expect(timed.value.endsAt?.toISOString()).toBe('2026-12-09T10:30:00.000Z')

    const allDay = buildMeetingFields({
      title: 'OFFSITE',
      date: '2026-12-09',
      endDate: '2026-12-10',
      allDay: true,
    })
    expect(allDay.ok).toBe(true)
    if (!allDay.ok) return
    expect(allDay.value.startsAt.toISOString()).toBe('2026-12-09T00:00:00.000Z')
    expect(allDay.value.endsAt?.toISOString()).toBe('2026-12-10T23:59:00.000Z')
  })

  it('rolls an end time at/before the start to the next day', () => {
    const result = buildMeetingFields({ title: 'LATE', date: '2026-12-09', startTime: '23:00', endTime: '00:30' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.endsAt?.toISOString()).toBe('2026-12-10T00:30:00.000Z')
  })

  it('rejects an end date before the start date and invalid times', () => {
    expect(
      buildMeetingFields({ title: 'X', date: '2026-12-10', endDate: '2026-12-09', startTime: '09:00' }).ok,
    ).toBe(false)
    expect(buildMeetingFields({ title: 'X', date: '2026-12-09', startTime: '9am' }).ok).toBe(false)
  })
})

describe('attendee helpers', () => {
  it('normalises default attendees and drops malformed entries', () => {
    expect(
      normaliseDefaultAttendees({
        audiences: [{ kind: 'SECTION', targetId: 'sec-1' }, { kind: 'NOPE', targetId: 'x' }],
        staffIds: [' a ', 'a', '', 4],
      }),
    ).toEqual({ audiences: [{ kind: 'SECTION', targetId: 'sec-1' }], staffIds: ['a'] })
    expect(normaliseDefaultAttendees(null)).toEqual({ audiences: [], staffIds: [] })
  })

  it('unions audience matches and explicit people', () => {
    const staff = [
      { id: 'a', departmentId: 'dept-1', sectionIds: new Set<string>(), positionIds: new Set<string>() },
      { id: 'b', departmentId: 'dept-2', sectionIds: new Set(['sec-2']), positionIds: new Set<string>() },
      { id: 'c', departmentId: 'dept-3', sectionIds: new Set<string>(), positionIds: new Set(['pos-3']) },
    ]
    expect(
      resolveMeetingAttendees(
        staff,
        [
          { kind: 'DEPARTMENT', targetId: 'dept-1' },
          { kind: 'SECTION', targetId: 'sec-2' },
        ],
        ['c'],
      ),
    ).toEqual(['a', 'b', 'c'])
  })

  it('reports inactive explicit people instead of dropping them', () => {
    expect(invalidExplicitAttendees([{ id: 'a' }], ['a', 'ghost'])).toEqual(['ghost'])
  })

  it('normalises the attendee list, keeping a null present', () => {
    expect(
      normaliseMeetingAttendeeInput([
        { staffId: 'a', present: true, note: ' ON TIME ' },
        { staffId: 'b' },
        { staffId: 'a', present: false },
        { staffId: '' },
      ]),
    ).toEqual([
      { staffId: 'a', present: true, note: 'ON TIME' },
      { staffId: 'b', present: null, note: null },
    ])
  })
})

describe('parseMeetingMetricsPeriod', () => {
  it('keeps a valid submitted period and falls back to the seven-day window', () => {
    expect(parseMeetingMetricsPeriod({ from: '2026-12-01', to: '2026-12-07' }, new Date('2026-12-09T09:00Z'))).toEqual({
      ok: true,
      value: { from: '2026-12-01', to: '2026-12-07' },
    })
    expect(parseMeetingMetricsPeriod({ from: '2026-12-07', to: '2026-12-01' }, new Date('2026-12-09T09:00Z'))).toEqual({
      ok: true,
      value: { from: '2026-12-03', to: '2026-12-09' },
    })
  })

  it('rejects a window longer than 366 days instead of clamping it', () => {
    expect(parseMeetingMetricsPeriod({ from: '2025-01-01', to: '2026-12-31' }, new Date('2026-12-09T09:00Z'))).toEqual({
      ok: false,
      error: 'THE DATA WINDOW IS TOO LONG',
    })
    // Exactly 366 days is allowed.
    expect(parseMeetingMetricsPeriod({ from: '2026-01-01', to: '2027-01-01' }, new Date('2026-12-09T09:00Z')).ok).toBe(
      true,
    )
  })
})

describe('createMeeting', () => {
  const input = {
    title: 'weekly managers',
    date: '2026-12-09',
    startTime: '09:00',
    endTime: '10:00',
    blocks: [
      { type: 'METRICS' },
      { type: 'AGENDA', config: { rows: [{ topic: 'ROSTER' }] } },
    ],
  }

  it('creates the meeting, blocks, default managers and a metrics snapshot', async () => {
    const result = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input,
      can: () => true,
      now: new Date('2026-12-09T01:00:00Z'),
    })
    expect(result).toEqual({ ok: true, value: { id: 'meeting-1' } })
    expect(capture).toHaveBeenCalledTimes(1)
    const data = db.managerMeeting.create.mock.calls[0][0].data
    expect(data.title).toBe('WEEKLY MANAGERS')
    expect(data.venueId).toBe('venue-1')
    // Only ADMIN + MANAGER by default, never the floor.
    expect(
      db.meetingAttendee.create.mock.calls.map(
        (c: unknown[]) => (c[0] as { data: { staffId: string } }).data.staffId,
      ),
    ).toEqual(['admin', 'manager'])
    const blocks = db.meetingBlock.create.mock.calls.map(
      (c: unknown[]) => (c[0] as { data: { type: string; config: unknown } }).data,
    )
    expect(blocks.map((b: { type: string }) => b.type)).toEqual(['METRICS', 'AGENDA'])
    expect(blocks[0].config).toEqual(SNAPSHOT)
  })

  it('copies a template blocks and its default attendees', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue({
      blocks: [{ type: 'METRICS' }, { type: 'NOTES', config: { text: 'TEMPLATE NOTE' } }],
      defaultAttendees: { audiences: [{ kind: 'DEPARTMENT', targetId: 'dept-1' }], staffIds: [] },
    })
    const result = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: { title: 'FROM TEMPLATE', date: '2026-12-09', startTime: '09:00', templateId: 'tpl-1' },
      can: () => true,
    })
    expect(result.ok).toBe(true)
    expect(
      db.meetingBlock.create.mock.calls.map(
        (c: unknown[]) => (c[0] as { data: { type: string } }).data.type,
      ),
    ).toEqual(['METRICS', 'NOTES'])
    const attendees = db.meetingAttendee.create.mock.calls.map(
      (c: unknown[]) => (c[0] as { data: { staffId: string } }).data.staffId,
    )
    expect(attendees).toEqual(['admin', 'manager'])
  })

  it('honours an empty template instead of falling back to default blocks', async () => {
    db.staff.findMany.mockResolvedValue([
      { id: 'admin', accessRoles: accessForTier('ADMIN'), departmentId: null, sections: [], positions: [] },
      { id: 'manager', accessRoles: accessForTier('MANAGER'), departmentId: null, sections: [], positions: [] },
    ])
    db.meetingTemplate.findFirst.mockResolvedValue({
      blocks: [],
      defaultAttendees: { audiences: [], staffIds: [] },
    })
    const result = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: { title: 'EMPTY TEMPLATE', date: '2026-12-09', startTime: '09:00', templateId: 'tpl-empty' },
      can: () => true,
    })
    expect(result.ok).toBe(true)
    expect(db.meetingBlock.create).not.toHaveBeenCalled()
    // The template's empty default set still falls back to managers/admins.
    expect(
      db.meetingAttendee.create.mock.calls.map(
        (c: unknown[]) => (c[0] as { data: { staffId: string } }).data.staffId,
      ),
    ).toEqual(['admin', 'manager'])
  })

  it('rejects an over-long metrics window on create', async () => {
    const result = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: {
        title: 'WEEKLY',
        date: '2026-12-09',
        startTime: '09:00',
        metricsPeriod: { from: '2024-01-01', to: '2026-12-09' },
      },
      can: () => true,
    })
    expect(result).toEqual({ ok: false, status: 422, error: 'THE DATA WINDOW IS TOO LONG' })
    expect(db.managerMeeting.create).not.toHaveBeenCalled()
  })

  it('rejects an inactive explicit attendee and an unavailable template', async () => {
    const result = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: { ...input, staffIds: ['ghost'] },
      can: () => true,
    })
    expect(result).toMatchObject({ ok: false, status: 422 })

    db.meetingTemplate.count.mockResolvedValue(0)
    const missing = await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: { ...input, templateId: 'nope' },
      can: () => true,
    })
    expect(missing).toMatchObject({ ok: false, status: 422 })
  })

  it('never accepts a client-supplied metrics snapshot', async () => {
    const fake = { capturedAt: 'FAKE', groups: [] }
    await createMeeting({
      venueId: 'venue-1',
      createdById: 'admin',
      input: {
        title: 'X',
        date: '2026-12-09',
        startTime: '09:00',
        blocks: [{ type: 'METRICS', config: fake }],
      },
      can: () => true,
    })
    const data = db.meetingBlock.create.mock.calls[0][0].data
    expect(data.config).toEqual(SNAPSHOT)
  })
})

describe('updateMeeting', () => {
  it('preserves an existing snapshot, captures a new METRICS block and soft-deletes removed blocks', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [
        { id: 'b-metrics', type: 'METRICS', config: SNAPSHOT },
        { id: 'b-agenda', type: 'AGENDA', config: { rows: [] } },
      ],
    })
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'UPDATED',
        date: '2026-12-09',
        startTime: '09:00',
        blocks: [
          // Client sends back a filtered snapshot — must be ignored.
          { id: 'b-metrics', type: 'METRICS', config: { capturedAt: 'CLIENT', groups: [] } },
          { type: 'NOTES', config: { text: 'NEW' } },
        ],
      },
      can: () => true,
    })
    expect(result.ok).toBe(true)
    expect(db.meetingBlock.update).toHaveBeenCalledTimes(1)
    expect(db.meetingBlock.update.mock.calls[0][0].data.config).toEqual(SNAPSHOT)
    expect(db.meetingBlock.create.mock.calls[0][0].data.type).toBe('NOTES')
    expect(db.meetingBlock.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['b-agenda'] } },
      data: { deletedAt: expect.any(Date) },
    })
    // No new METRICS block was added, so no capture.
    expect(capture).not.toHaveBeenCalled()
  })

  it('captures when a METRICS block is newly added', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [{ id: 'b-agenda', type: 'AGENDA', config: { rows: [] } }],
    })
    await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'UPDATED',
        date: '2026-12-09',
        startTime: '09:00',
        blocks: [{ id: 'b-agenda', type: 'AGENDA' }, { type: 'METRICS' }],
      },
      can: () => true,
    })
    expect(capture).toHaveBeenCalledTimes(1)
    expect(db.meetingBlock.create.mock.calls[0][0].data.config).toEqual(SNAPSHOT)
  })

  it('replaces the attendee list and validates people', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [],
    })
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'UPDATED',
        date: '2026-12-09',
        startTime: '09:00',
        attendees: [{ staffId: 'manager', present: true, note: 'HERE' }],
      },
      can: () => true,
    })
    expect(result.ok).toBe(true)
    expect(db.meetingAttendee.updateMany).toHaveBeenCalled()
    expect(db.meetingAttendee.upsert).toHaveBeenCalledWith({
      where: { meetingId_staffId: { meetingId: 'meeting-1', staffId: 'manager' } },
      update: { present: true, note: 'HERE', deletedAt: null },
      create: { meetingId: 'meeting-1', staffId: 'manager', present: true, note: 'HERE' },
    })

    const invalid = await updateMeeting({
      meetingId: 'meeting-1',
      input: { title: 'X', date: '2026-12-09', startTime: '09:00', attendees: [{ staffId: 'ghost' }] },
      can: () => true,
    })
    expect(invalid).toMatchObject({ ok: false, status: 422 })
  })

  it('rejects a foreign template id and writes nothing', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [],
      attendees: [],
    })
    db.meetingTemplate.count.mockResolvedValue(0)
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: { title: 'UPDATED', date: '2026-12-09', startTime: '09:00', templateId: 'foreign-template' },
      can: () => true,
    })
    expect(result).toEqual({ ok: false, status: 422, error: 'THE TEMPLATE IS NOT AVAILABLE' })
    expect(db.managerMeeting.update).not.toHaveBeenCalled()
    expect(db.meetingTemplate.count).toHaveBeenCalledWith({
      where: {
        id: 'foreign-template',
        deletedAt: null,
        OR: [{ venueId: 'venue-1' }, { venueId: null, isBuiltIn: true }],
      },
    })
  })

  it('rejects an over-long metrics window on update', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [],
      attendees: [],
    })
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'UPDATED',
        date: '2026-12-09',
        startTime: '09:00',
        metricsPeriod: { from: '2024-01-01', to: '2026-12-09' },
      },
      can: () => true,
    })
    expect(result).toEqual({ ok: false, status: 422, error: 'THE DATA WINDOW IS TOO LONG' })
    expect(db.managerMeeting.update).not.toHaveBeenCalled()
  })

  it('preserves an existing inactive attendee and only validates newly added people', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [],
      attendees: [{ staffId: 'gone' }, { staffId: 'manager' }],
    })
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'MINUTES SAVED',
        date: '2026-12-09',
        startTime: '09:00',
        attendees: [
          { staffId: 'gone', present: true, note: 'WAS THERE' },
          { staffId: 'manager', present: false, note: null },
        ],
      },
      can: () => true,
    })
    expect(result.ok).toBe(true)
    expect(db.meetingAttendee.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { meetingId_staffId: { meetingId: 'meeting-1', staffId: 'gone' } },
      }),
    )
  })

  it('names a newly added person who is not active when rejecting the save', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
      blocks: [],
      attendees: [{ staffId: 'manager' }],
    })
    const active = [
      { id: 'admin', accessRoles: accessForTier('ADMIN'), departmentId: null, sections: [], positions: [] },
      { id: 'manager', accessRoles: accessForTier('MANAGER'), departmentId: null, sections: [], positions: [] },
    ]
    db.staff.findMany.mockImplementation(async (args: { where?: { id?: unknown } }) => {
      if (args?.where?.id) return [{ firstName: 'GONE', lastName: 'PERSON' }]
      return active
    })
    const result = await updateMeeting({
      meetingId: 'meeting-1',
      input: {
        title: 'X',
        date: '2026-12-09',
        startTime: '09:00',
        attendees: [{ staffId: 'manager' }, { staffId: 'ghost' }],
      },
      can: () => true,
    })
    expect(result).toEqual({ ok: false, status: 422, error: 'NOT ACTIVE AT THIS VENUE: GONE PERSON' })
    expect(db.managerMeeting.update).not.toHaveBeenCalled()
  })

  it('404s a missing meeting', async () => {
    db.managerMeeting.findFirst.mockResolvedValue(null)
    const result = await updateMeeting({ meetingId: 'none', input: {}, can: () => true })
    expect(result).toMatchObject({ ok: false, status: 404 })
  })
})

describe('completeMeeting / deleteMeeting', () => {
  it('completes a scheduled meeting and 409s on a second attempt', async () => {
    db.managerMeeting.updateMany.mockResolvedValueOnce({ count: 1 })
    expect(await completeMeeting('meeting-1')).toEqual({ ok: true, value: { id: 'meeting-1' } })
    db.managerMeeting.updateMany.mockResolvedValueOnce({ count: 0 })
    db.managerMeeting.count.mockResolvedValue(1)
    expect(await completeMeeting('meeting-1')).toMatchObject({ ok: false, status: 409 })
  })

  it('soft-deletes the meeting and its children', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({ id: 'meeting-1' })
    expect(await deleteMeeting('meeting-1')).toBe(true)
    expect(db.managerMeeting.update).toHaveBeenCalled()
    expect(db.meetingBlock.updateMany).toHaveBeenCalled()
    expect(db.meetingAttendee.updateMany).toHaveBeenCalled()
    expect(db.meetingAction.updateMany).toHaveBeenCalled()
  })
})

describe('refreshMeetingMetrics', () => {
  it('merges only permitted groups and returns the filtered block', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
    })
    db.meetingBlock.findFirst.mockResolvedValue({
      id: 'b-metrics',
      type: 'METRICS',
      title: null,
      config: SNAPSHOT,
      sortOrder: 0,
    })
    const result = await refreshMeetingMetrics({
      meetingId: 'meeting-1',
      blockId: 'b-metrics',
      can: (key) => key === 'team.roster.view',
      now: new Date('2026-12-09T02:00:00Z'),
    })
    expect(result.ok).toBe(true)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(db.meetingBlock.update).toHaveBeenCalled()
    if (!result.ok) return
    expect(result.value.block.config.groups.map((g) => g.key)).toEqual(['ROSTER'])
  })

  it('rejects a block with nothing the caller may refresh', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
    })
    db.meetingBlock.findFirst.mockResolvedValue({
      id: 'b-metrics',
      type: 'METRICS',
      title: null,
      config: SNAPSHOT,
      sortOrder: 0,
    })
    capture.mockResolvedValue({
      ...SNAPSHOT,
      groups: [{ ...SNAPSHOT.groups[0], status: 'SKIPPED', values: [] }],
    })
    const result = await refreshMeetingMetrics({
      meetingId: 'meeting-1',
      blockId: 'b-metrics',
      can: () => false,
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
  })

  it('422s an over-long refresh window without capturing', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
    })
    db.meetingBlock.findFirst.mockResolvedValue({
      id: 'b-metrics',
      type: 'METRICS',
      title: null,
      config: SNAPSHOT,
      sortOrder: 0,
    })
    const result = await refreshMeetingMetrics({
      meetingId: 'meeting-1',
      blockId: 'b-metrics',
      can: () => true,
      from: '2024-01-01',
      to: '2026-12-09',
    })
    expect(result).toEqual({ ok: false, status: 422, error: 'THE DATA WINDOW IS TOO LONG' })
    expect(capture).not.toHaveBeenCalled()
    expect(db.meetingBlock.update).not.toHaveBeenCalled()
  })

  it('422s a non-METRICS block', async () => {
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      startsAt: new Date('2026-12-09T09:00:00Z'),
    })
    db.meetingBlock.findFirst.mockResolvedValue({
      id: 'b-agenda',
      type: 'AGENDA',
      title: null,
      config: {},
      sortOrder: 0,
    })
    const result = await refreshMeetingMetrics({ meetingId: 'meeting-1', blockId: 'b-agenda', can: () => true })
    expect(result).toMatchObject({ ok: false, status: 422 })
  })
})

describe('getMeetingDetail', () => {
  it('strips metric groups the viewer lacks and sorts actions', async () => {
    const fullSnapshot = {
      ...SNAPSHOT,
      groups: [
        SNAPSHOT.groups[0],
        {
          key: 'BUDGET',
          label: 'BUDGETED REVENUE',
          capturedAt: '2026-12-09T01:00:00.000Z',
          status: 'OK',
          values: [{ key: 'budgetedRevenue', label: 'BUDGETED REVENUE', value: 1000, unit: 'money' }],
        },
      ],
    }
    db.managerMeeting.findFirst.mockResolvedValue({
      id: 'meeting-1',
      venueId: 'venue-1',
      title: 'WEEKLY MANAGERS',
      description: null,
      location: null,
      startsAt: new Date('2026-12-09T09:00:00Z'),
      endsAt: null,
      allDay: false,
      status: 'SCHEDULED',
      templateId: null,
      template: null,
      minutes: null,
      createdById: 'admin',
      completedAt: null,
      blocks: [
        { id: 'b-metrics', type: 'METRICS', title: null, config: fullSnapshot, sortOrder: 0 },
        { id: 'b-actions', type: 'ACTIONS', title: null, config: {}, sortOrder: 1 },
      ],
      attendees: [
        {
          staffId: 'manager',
          present: null,
          note: null,
          staff: { firstName: 'BOH', lastName: 'MANAGER' },
        },
      ],
      actions: [
        {
          id: 'done',
          meetingId: 'meeting-1',
          venueId: 'venue-1',
          text: 'DONE',
          ownerStaffId: null,
          ownerName: null,
          dueDate: null,
          status: 'DONE',
          completedAt: new Date('2026-12-09T01:00:00Z'),
          taskId: null,
          createdAt: new Date('2026-12-01T00:00:00Z'),
        },
        {
          id: 'open',
          meetingId: 'meeting-1',
          venueId: 'venue-1',
          text: 'OPEN',
          ownerStaffId: null,
          ownerName: null,
          dueDate: new Date('2026-12-10T00:00:00Z'),
          status: 'OPEN',
          completedAt: null,
          taskId: null,
          createdAt: new Date('2026-12-01T00:00:00Z'),
        },
      ],
    })

    const detail = await getMeetingDetail('meeting-1', (key) => key === 'team.roster.view')
    expect(detail).not.toBeNull()
    const metrics = detail!.blocks.find((b) => b.type === 'METRICS')!
    const snapshot = metrics.config as unknown as { groups: { key: string }[] }
    expect(snapshot.groups.map((g) => g.key)).toEqual(['ROSTER'])
    expect(detail!.attendees).toEqual([
      { staffId: 'manager', name: 'MANAGER, BOH', present: null, note: null },
    ])
    expect(detail!.actions.map((a) => a.id)).toEqual(['open', 'done'])
  })

  it('404s a missing meeting', async () => {
    db.managerMeeting.findFirst.mockResolvedValue(null)
    expect(await getMeetingDetail('none', () => true)).toBeNull()
  })
})
