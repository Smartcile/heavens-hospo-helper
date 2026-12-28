import { describe, it, expect, vi, beforeEach } from 'vitest'

const { db } = vi.hoisted(() => ({
  db: {
    meetingTemplate: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      aggregate: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    managerMeeting: { updateMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { count: vi.fn() },
    section: { count: vi.fn() },
    position: { count: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import {
  listMeetingTemplates,
  createMeetingTemplate,
  updateMeetingTemplate,
  duplicateMeetingTemplate,
  deleteMeetingTemplate,
  reorderMeetingTemplates,
  buildMeetingTemplateFields,
} from '@/lib/meeting-templates.server'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tpl-1',
    venueId: 'venue-1',
    isBuiltIn: false,
    name: 'WEEKLY MANAGERS',
    description: null,
    blocks: [{ type: 'METRICS' }, { type: 'AGENDA', config: { rows: [] } }],
    defaultAttendees: { audiences: [], staffIds: [] },
    defaultDurationMinutes: 60,
    isActive: true,
    sortOrder: 0,
    _count: { meetings: 2 },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => Promise<unknown>)(db),
  )
  db.meetingTemplate.aggregate.mockResolvedValue({ _max: { sortOrder: 2 } })
  db.meetingTemplate.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    row({ ...data, id: 'tpl-new' }),
  )
  db.meetingTemplate.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    row({ ...data }),
  )
  db.managerMeeting.updateMany.mockResolvedValue({ count: 1 })
  db.staff.findMany.mockResolvedValue([{ id: 'admin' }, { id: 'manager' }])
  db.department.count.mockResolvedValue(1)
  db.section.count.mockResolvedValue(1)
  db.position.count.mockResolvedValue(1)
})

describe('listMeetingTemplates', () => {
  it('returns venue + built-in templates with parsed blocks and defaults', async () => {
    db.meetingTemplate.findMany.mockResolvedValue([
      row({ id: 'built-in', venueId: null, isBuiltIn: true, name: 'WEEKLY MANAGERS' }),
      row({
        id: 'venue-tpl',
        blocks: [{ type: 'NOTES', config: { text: 'X' } }],
        defaultAttendees: { audiences: [{ kind: 'SECTION', targetId: 'sec-1' }], staffIds: ['admin'] },
      }),
    ])
    const rows = await listMeetingTemplates('venue-1')
    expect(rows.map((r) => r.id)).toEqual(['built-in', 'venue-tpl'])
    expect(rows[1].blocks).toEqual([{ type: 'NOTES', title: null, config: { text: 'X' } }])
    expect(rows[1].defaultAttendees).toEqual({
      audiences: [{ kind: 'SECTION', targetId: 'sec-1' }],
      staffIds: ['admin'],
    })
    expect(rows[1].meetingCount).toBe(2)
    expect(db.meetingTemplate.findMany.mock.calls[0][0].where.OR).toEqual([
      { venueId: 'venue-1' },
      { venueId: null, isBuiltIn: true },
    ])
  })
})

describe('buildMeetingTemplateFields', () => {
  it('uppercases the name and rejects a blank one', async () => {
    expect((await buildMeetingTemplateFields('venue-1', { name: '  ' })).ok).toBe(false)
    const fields = await buildMeetingTemplateFields('venue-1', {
      name: ' weekly managers ',
      blocks: [{ type: 'METRICS', config: { capturedAt: 'STALE' } }],
      defaultDurationMinutes: '60',
    })
    expect(fields.ok).toBe(true)
    if (!fields.ok) return
    expect(fields.value.name).toBe('WEEKLY MANAGERS')
    expect(fields.value.blocks).toEqual([{ type: 'METRICS', title: null, config: {} }])
    expect(fields.value.defaultDurationMinutes).toBe(60)
  })

  it('rejects a default attendee from another venue', async () => {
    db.staff.findMany.mockResolvedValue([{ id: 'admin' }])
    const fields = await buildMeetingTemplateFields('venue-1', {
      name: 'X',
      defaultAttendees: { staffIds: ['ghost'] },
    })
    expect(fields.ok).toBe(false)
  })

  it('rejects an audience target that is not live in the venue', async () => {
    db.section.count.mockResolvedValue(0)
    const fields = await buildMeetingTemplateFields('venue-1', {
      name: 'X',
      defaultAttendees: { audiences: [{ kind: 'SECTION', targetId: 'sec-other' }] },
    })
    expect(fields.ok).toBe(false)
  })

  it('rejects a duration outside 1–480 minutes', async () => {
    expect((await buildMeetingTemplateFields('venue-1', { name: 'X', defaultDurationMinutes: 0 })).ok).toBe(false)
    expect((await buildMeetingTemplateFields('venue-1', { name: 'X', defaultDurationMinutes: 900 })).ok).toBe(false)
  })
})

describe('createMeetingTemplate', () => {
  it('creates a venue template at the end of the order', async () => {
    const result = await createMeetingTemplate('venue-1', {
      name: 'friday wrap',
      blocks: [{ type: 'AGENDA' }],
      defaultAttendees: { staffIds: ['manager'] },
    })
    expect(result.ok).toBe(true)
    const data = db.meetingTemplate.create.mock.calls[0][0].data
    expect(data.venueId).toBe('venue-1')
    expect(data.name).toBe('FRIDAY WRAP')
    expect(data.sortOrder).toBe(3)
    expect(data.blocks).toEqual([{ type: 'AGENDA', title: null, config: { rows: [] } }])
  })

  it('422s an invalid template payload', async () => {
    const result = await createMeetingTemplate('venue-1', { name: 'X', blocks: [{ type: 'ALIEN' }] })
    expect(result).toMatchObject({ ok: false, status: 422 })
  })
})

describe('updateMeetingTemplate', () => {
  it('edits a venue template', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(row())
    const result = await updateMeetingTemplate('venue-1', 'tpl-1', { name: 'renamed' })
    expect(result.ok).toBe(true)
    expect(db.meetingTemplate.update.mock.calls[0][0].data.name).toBe('RENAMED')
  })

  it('refuses a built-in and another venue template', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(row({ venueId: null, isBuiltIn: true }))
    expect(await updateMeetingTemplate('venue-1', 'tpl-1', { name: 'X' })).toMatchObject({
      ok: false,
      status: 403,
    })
    db.meetingTemplate.findFirst.mockResolvedValue(row({ venueId: 'venue-2' }))
    expect(await updateMeetingTemplate('venue-1', 'tpl-1', { name: 'X' })).toMatchObject({
      ok: false,
      status: 403,
    })
  })

  it('preserves description and stored default attendees when omitted', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(
      row({
        description: 'KEEP ME',
        defaultAttendees: { audiences: [], staffIds: ['gone'] },
      }),
    )
    db.staff.findMany.mockResolvedValue([])
    const result = await updateMeetingTemplate('venue-1', 'tpl-1', { name: 'RENAMED' })
    expect(result.ok).toBe(true)
    const data = db.meetingTemplate.update.mock.calls[0][0].data
    expect(data.description).toBe('KEEP ME')
    expect(data.defaultAttendees).toEqual({ audiences: [], staffIds: ['gone'] })
    // A stored departed default person must not block a rename.
    expect(db.staff.findMany).not.toHaveBeenCalled()
  })

  it('404s a missing template', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(null)
    expect(await updateMeetingTemplate('venue-1', 'nope', { name: 'X' })).toMatchObject({
      ok: false,
      status: 404,
    })
  })
})

describe('duplicateMeetingTemplate', () => {
  it('copies a built-in into a new venue row', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(
      row({ id: 'built-in', venueId: null, isBuiltIn: true, defaultAttendees: { staffIds: ['admin'] } }),
    )
    const result = await duplicateMeetingTemplate('venue-1', 'built-in')
    expect(result.ok).toBe(true)
    const data = db.meetingTemplate.create.mock.calls[0][0].data
    expect(data.name).toBe('WEEKLY MANAGERS COPY')
    expect(data.isBuiltIn).toBe(false)
    expect(data.venueId).toBe('venue-1')
    expect(data.defaultAttendees).toEqual({ staffIds: ['admin'] })
  })

  it('honours a supplied duplicate name and 404s an unknown source', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(row())
    await duplicateMeetingTemplate('venue-1', 'tpl-1', ' my copy ')
    expect(db.meetingTemplate.create.mock.calls[0][0].data.name).toBe('MY COPY')

    db.meetingTemplate.findFirst.mockResolvedValue(null)
    expect(await duplicateMeetingTemplate('venue-1', 'nope')).toMatchObject({ ok: false, status: 404 })
  })
})

describe('deleteMeetingTemplate', () => {
  it('soft-deletes a venue template and nulls the link on meetings', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(row())
    const result = await deleteMeetingTemplate('venue-1', 'tpl-1')
    expect(result.ok).toBe(true)
    expect(db.meetingTemplate.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date)
    expect(db.managerMeeting.updateMany).toHaveBeenCalledWith({
      where: { templateId: 'tpl-1', deletedAt: null },
      data: { templateId: null },
    })
  })

  it('refuses a built-in', async () => {
    db.meetingTemplate.findFirst.mockResolvedValue(row({ venueId: null, isBuiltIn: true }))
    expect(await deleteMeetingTemplate('venue-1', 'built-in')).toMatchObject({ ok: false, status: 403 })
    expect(db.meetingTemplate.update).not.toHaveBeenCalled()
  })
})

describe('reorderMeetingTemplates', () => {
  it('requires every venue template exactly once and writes the order', async () => {
    db.meetingTemplate.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }])
    expect(await reorderMeetingTemplates('venue-1', ['a'])).toMatchObject({ ok: false, status: 422 })
    const result = await reorderMeetingTemplates('venue-1', ['b', 'a', 'b'])
    expect(result).toEqual({ ok: true, value: { updated: 2 } })
    expect(
      db.meetingTemplate.update.mock.calls.map((c: unknown[]) => {
        const call = c[0] as { where: { id: string }; data: { sortOrder: number } }
        return [call.where.id, call.data.sortOrder]
      }),
    ).toEqual([
      ['b', 0],
      ['a', 1],
    ])
  })
})
