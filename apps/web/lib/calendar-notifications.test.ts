import { describe, expect, it } from 'vitest'
import {
  CALENDAR_NOTIFICATION_KINDS,
  buildCalendarNotificationFields,
  buildNotificationRecipients,
  buildRecurrenceRule,
  calendarNotificationKind,
  calendarNotificationOccurrences,
  describeNotificationRecurrence,
  normaliseRecurrenceRule,
  notificationVisibleToRole,
  parseRecurrenceBuilder,
  type NotificationAudienceStaff,
} from '@/lib/calendar-notifications'
import { noticeAppliesTo } from '@/lib/notice-audience'

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

function fields(overrides: Record<string, unknown> = {}) {
  return buildCalendarNotificationFields({
    kind: 'ACCESS_CLOSURE',
    title: 'ROAD CLOSURE',
    body: 'USE THE SIDE ENTRANCE',
    date: '2026-11-12',
    startTime: '09:00',
    endTime: '17:00',
    visibility: 'EVERYONE',
    ...overrides,
  })
}

describe('buildCalendarNotificationFields', () => {
  it('builds a one-off timed notification', () => {
    const result = fields()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.kind).toBe('ACCESS_CLOSURE')
      expect(result.value.startsAt.toISOString()).toBe('2026-11-12T09:00:00.000Z')
      expect(result.value.endsAt?.toISOString()).toBe('2026-11-12T17:00:00.000Z')
      expect(result.value.noticeEndsAt?.toISOString()).toBe('2026-11-12T17:00:00.000Z')
      expect(result.value.recurrenceRule).toBeNull()
      expect(result.value.visibility).toBe('EVERYONE')
    }
  })

  it('rolls an overnight timed end to the next day', () => {
    const result = fields({ endTime: '01:00' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.endsAt?.toISOString()).toBe('2026-11-13T01:00:00.000Z')
  })

  it('keeps a multi-day all-day block through the closing day 23:59', () => {
    const result = fields({ allDay: true, endDate: '2026-11-14', startTime: '', endTime: '' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.startsAt.toISOString()).toBe('2026-11-12T00:00:00.000Z')
      expect(result.value.endsAt?.toISOString()).toBe('2026-11-14T23:59:00.000Z')
    }
  })

  it('rejects missing title/body/date and an end before the start', () => {
    expect(fields({ title: '' })).toEqual({ ok: false, error: 'TITLE IS REQUIRED' })
    expect(fields({ body: '' })).toEqual({ ok: false, error: 'BODY IS REQUIRED' })
    expect(fields({ date: 'nope' })).toEqual({ ok: false, error: 'A VALID DATE IS REQUIRED' })
    expect(fields({ date: '2026-11-14', endDate: '2026-11-12' })).toEqual({
      ok: false,
      error: 'THE END DATE IS BEFORE THE START DATE',
    })
  })

  it('rejects unknown kinds/visibility/priority and invalid times', () => {
    expect(fields({ kind: 'PARTY' })).toMatchObject({ ok: false })
    expect(fields({ visibility: 'STAFF' })).toMatchObject({ ok: false })
    expect(fields({ priority: 'LOUD' })).toMatchObject({ ok: false })
    expect(fields({ startTime: '9am' })).toEqual({ ok: false, error: 'A VALID START TIME IS REQUIRED' })
    expect(fields({ endTime: '5pm' })).toEqual({ ok: false, error: 'A VALID END TIME IS REQUIRED' })
  })

  it('sets an infinite repeat as a notice that stays active', () => {
    const result = fields({
      visibility: 'MANAGERS',
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.recurrenceRule).toBe('FREQ=WEEKLY;BYDAY=MO')
      expect(result.value.noticeEndsAt).toBeNull()
    }
  })

  it('ends the linked notice on an UNTIL date', () => {
    const result = fields({ recurrenceRule: 'FREQ=DAILY;UNTIL=20261120' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.noticeEndsAt?.toISOString()).toBe('2026-11-20T23:59:00.000Z')
  })

  it('ends the linked notice on the last COUNT occurrence', () => {
    const result = fields({ recurrenceRule: 'FREQ=DAILY;COUNT=3' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      // Starts 12 Nov 09:00, three daily occurrences → 14 Nov.
      expect(result.value.noticeEndsAt?.toISOString()).toBe('2026-11-14T17:00:00.000Z')
    }
  })

  it('computes the true last COUNT occurrence beyond the old expansion cap', () => {
    // 100 daily occurrences every 52 days spans ~5,148 days. A capped
    // expansion would claim a wrong (earlier) end date.
    const result = fields({ recurrenceRule: 'FREQ=DAILY;INTERVAL=52;COUNT=100' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      const startsAt = new Date('2026-11-12T09:00:00Z')
      const expected = new Date(startsAt.getTime() + 99 * 52 * 86_400_000 + 8 * 3_600_000)
      expect(result.value.noticeEndsAt?.toISOString()).toBe(expected.toISOString())
    }
  })
})

describe('recurrence builder', () => {
  it('serialises and parses the simple builder', () => {
    expect(buildRecurrenceRule({ mode: 'NONE', interval: 1, byDay: [], until: '' })).toBeNull()
    expect(buildRecurrenceRule({ mode: 'DAILY', interval: 1, byDay: [], until: '' })).toBe('FREQ=DAILY')
    expect(buildRecurrenceRule({ mode: 'DAILY', interval: 3, byDay: [], until: '2026-11-20' })).toBe(
      'FREQ=DAILY;INTERVAL=3;UNTIL=20261120',
    )
    expect(
      buildRecurrenceRule({ mode: 'WEEKLY', interval: 2, byDay: [3, 1, 1], until: '' }),
    ).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE')

    expect(parseRecurrenceBuilder('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261120')).toEqual({
      mode: 'WEEKLY',
      interval: 2,
      byDay: [1, 3],
      until: '2026-11-20',
    })
    expect(parseRecurrenceBuilder(null).mode).toBe('NONE')
  })

  it('validates the RRULE subset used by notifications', () => {
    expect(normaliseRecurrenceRule('')).toEqual({ ok: true, rule: null })
    expect(normaliseRecurrenceRule('freq=weekly;byday=mo')).toEqual({ ok: true, rule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(normaliseRecurrenceRule('FREQ=MONTHLY')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('FREQ=DAILY;BYDAY=MO')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('FREQ=DAILY;UNTIL=20261120;COUNT=2')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('FREQ=DAILY;COUNT=501')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('FREQ=DAILY;INTERVAL=53')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('FREQ=WEEKLY;INTERVAL=53;BYDAY=MO')).toMatchObject({ ok: false })
    expect(normaliseRecurrenceRule('NONSENSE')).toMatchObject({ ok: false })
  })
})

describe('visibility and targets', () => {
  const staff: NotificationAudienceStaff[] = [
    { id: 'admin', role: 'ADMIN', departmentId: 'bar', sectionIds: new Set(), positionIds: new Set() },
    { id: 'mgr', role: 'MANAGER', departmentId: 'bar', sectionIds: new Set(['front']), positionIds: new Set() },
    { id: 'chef', role: 'MANAGER', departmentId: 'kitchen', sectionIds: new Set(), positionIds: new Set() },
    { id: 'floor', role: 'STAFF', departmentId: 'bar', sectionIds: new Set(['front']), positionIds: new Set() },
  ]

  it('gates visibility by role', () => {
    expect(notificationVisibleToRole('EVERYONE', 'STAFF')).toBe(true)
    expect(notificationVisibleToRole('MANAGERS', 'STAFF')).toBe(false)
    expect(notificationVisibleToRole('MANAGERS', 'MANAGER')).toBe(true)
    expect(notificationVisibleToRole('ADMIN', 'MANAGER')).toBe(false)
    expect(notificationVisibleToRole('ADMIN', 'ADMIN')).toBe(true)
  })

  it('EVERYONE keeps the notice targeting and explicit people', () => {
    const result = buildNotificationRecipients(
      'EVERYONE',
      [{ kind: 'DEPARTMENT', targetId: 'bar' }],
      ['floor'],
      staff,
    )
    expect(result).toEqual({
      ok: true,
      value: { audiences: [{ kind: 'DEPARTMENT', targetId: 'bar' }], recipientIds: ['floor'] },
    })
  })

  it('EVERYONE with only specific people is recipient-targeted, not whole-venue', () => {
    const result = buildNotificationRecipients('EVERYONE', [], ['floor'], staff)
    expect(result).toEqual({ ok: true, value: { audiences: [], recipientIds: ['floor'] } })

    // The notice predicate must agree: one recipient, not the whole venue.
    const targeting = { departmentId: null, audiences: [], recipientIds: ['floor'] }
    expect(
      noticeAppliesTo(targeting, {
        staffId: 'floor',
        departmentId: 'bar',
        sectionIds: new Set(),
        positionIds: new Set(),
      }),
    ).toBe(true)
    expect(
      noticeAppliesTo(targeting, {
        staffId: 'mgr',
        departmentId: 'bar',
        sectionIds: new Set(),
        positionIds: new Set(),
      }),
    ).toBe(false)
  })

  it('MANAGERS with only specific people keeps exactly that list', () => {
    const result = buildNotificationRecipients('MANAGERS', [], ['chef'], staff)
    expect(result).toEqual({ ok: true, value: { audiences: [], recipientIds: ['chef'] } })
  })

  it('ADMIN with a specific admin keeps only that admin', () => {
    const result = buildNotificationRecipients('ADMIN', [], ['admin'], staff)
    expect(result).toEqual({ ok: true, value: { audiences: [], recipientIds: ['admin'] } })
  })

  it('MANAGERS resolves managers and admins matching the audience, with no audiences', () => {
    const result = buildNotificationRecipients(
      'MANAGERS',
      [{ kind: 'DEPARTMENT', targetId: 'bar' }],
      [],
      staff,
    )
    expect(result).toEqual({ ok: true, value: { audiences: [], recipientIds: ['admin', 'mgr'] } })
  })

  it('MANAGERS with no audience targets every manager/admin but excludes floor staff', () => {
    const result = buildNotificationRecipients('MANAGERS', [], [], staff)
    expect(result).toEqual({ ok: true, value: { audiences: [], recipientIds: ['admin', 'chef', 'mgr'] } })
  })

  it('ADMIN resolves admins only and rejects a manager as an explicit person', () => {
    const auto = buildNotificationRecipients('ADMIN', [], [], staff)
    expect(auto).toEqual({ ok: true, value: { audiences: [], recipientIds: ['admin'] } })

    const explicit = buildNotificationRecipients('ADMIN', [], ['mgr'], staff)
    expect(explicit.ok).toBe(false)
    if (!explicit.ok) expect(explicit.invalidStaffIds).toEqual(['mgr'])
  })

  it('rejects an empty manager/admin target instead of letting it become whole-venue', () => {
    const kitOnly = buildNotificationRecipients(
      'MANAGERS',
      [{ kind: 'DEPARTMENT', targetId: 'kitchen' }],
      [],
      staff.filter((s) => s.id !== 'chef'),
    )
    expect(kitOnly.ok).toBe(false)
    if (!kitOnly.ok) expect(kitOnly.error).toContain('NO MANAGERS OR ADMINS MATCH')

    const adminless = buildNotificationRecipients('ADMIN', [], [], staff.filter((s) => s.id !== 'admin'))
    expect(adminless.ok).toBe(false)
  })

  it('rejects an explicit person who is not active at the venue', () => {
    const result = buildNotificationRecipients('EVERYONE', [], ['ghost'], staff)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.invalidStaffIds).toEqual(['ghost'])
  })
})

describe('occurrences', () => {
  it('returns a one-off that overlaps the window', () => {
    const out = calendarNotificationOccurrences(
      { startsAt: day('2026-11-12'), endsAt: new Date('2026-11-12T23:59:00Z') },
      day('2026-11-01'),
      new Date('2026-11-30T23:59:00Z'),
    )
    expect(out).toHaveLength(1)
  })

  it('keeps a multi-day block duration on the occurrence', () => {
    const out = calendarNotificationOccurrences(
      {
        startsAt: day('2026-11-12'),
        endsAt: new Date('2026-11-14T23:59:00Z'),
      },
      day('2026-11-01'),
      new Date('2026-11-30T23:59:00Z'),
    )
    expect(out).toHaveLength(1)
    expect(out[0].endsAt?.toISOString()).toBe('2026-11-14T23:59:00.000Z')
  })

  it('includes the final timed occurrence on a date-only UNTIL', () => {
    const out = calendarNotificationOccurrences(
      {
        startsAt: new Date('2026-11-12T09:00:00Z'),
        endsAt: new Date('2026-11-12T17:00:00Z'),
        recurrenceRule: 'FREQ=DAILY;UNTIL=20261114',
      },
      day('2026-11-12'),
      day('2026-11-30'),
    )
    expect(out.map((o) => o.startsAt.toISOString().slice(0, 10))).toEqual([
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
    ])
  })

  it('expands a recurring notification and keeps the first duration', () => {
    const out = calendarNotificationOccurrences(
      {
        startsAt: new Date('2026-11-02T09:00:00Z'),
        endsAt: new Date('2026-11-02T17:00:00Z'),
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
      },
      day('2026-11-01'),
      new Date('2026-11-30T23:59:00Z'),
    )
    expect(out.map((o) => o.startsAt.toISOString().slice(0, 10))).toEqual([
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
      '2026-11-30',
    ])
    expect(out[1].endsAt?.toISOString()).toBe('2026-11-09T17:00:00.000Z')
  })

  it('keeps an infinite rule bounded by the window', () => {
    const out = calendarNotificationOccurrences(
      { startsAt: day('2026-01-01'), recurrenceRule: 'FREQ=DAILY' },
      day('2026-11-01'),
      new Date('2026-11-05T23:59:00Z'),
    )
    expect(out).toHaveLength(5)
  })

  it('labels the recurrence and the kind library carries tones', () => {
    expect(
      describeNotificationRecurrence({
        startsAt: day('2026-11-02'),
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20261231',
      }),
    ).toBe('EVERY WEEK ON MON · UNTIL 31-12-2026')
    expect(calendarNotificationKind('ACCESS_CLOSURE').tone).toBe('danger')
    expect(calendarNotificationKind('ACTIVATION').tone).toBe('success')
    expect(calendarNotificationKind('NOTICE').tone).toBe('default')
    expect(CALENDAR_NOTIFICATION_KINDS).toHaveLength(3)
  })
})
