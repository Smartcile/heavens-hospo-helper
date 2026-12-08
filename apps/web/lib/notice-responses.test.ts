import { describe, expect, it } from 'vitest'
import {
  buildNoticeResponseRows,
  noticeAudienceRows,
  summariseNoticeResponses,
  type NoticeResponseStaff,
} from './notice-responses'

function person(overrides: Partial<NoticeResponseStaff> & { id: string }): NoticeResponseStaff {
  return {
    firstName: 'ALEX',
    lastName: 'SMITH',
    departmentId: 'bar',
    sectionIds: new Set(['bar-top']),
    positionIds: new Set(['bartender']),
    ...overrides,
  }
}

const staff: NoticeResponseStaff[] = [
  person({ id: 's1' }),
  person({ id: 's2', firstName: 'BEA', departmentId: 'kitchen', sectionIds: new Set(['pass']), positionIds: new Set(['chef']) }),
  person({ id: 's3', firstName: 'CAM', departmentId: 'bar', sectionIds: new Set(['floor']), positionIds: new Set(['waiter']) }),
]

describe('buildNoticeResponseRows', () => {
  it('includes the whole venue when nothing narrows the notice', () => {
    const rows = buildNoticeResponseRows({ departmentId: null, audiences: [] }, staff, [])
    expect(rows.map((r) => r.id)).toEqual(['s1', 's2', 's3'])
  })

  it('honours the legacy single-department target', () => {
    const rows = buildNoticeResponseRows({ departmentId: 'bar', audiences: [] }, staff, [])
    expect(rows.map((r) => r.id)).toEqual(['s1', 's3'])
  })

  it('honours a DEPARTMENT audience', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }] },
      staff,
      [],
    )
    expect(rows.map((r) => r.id)).toEqual(['s2'])
  })

  it('honours a SECTION audience (the admin modal used to ignore it)', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [{ kind: 'SECTION', targetId: 'bar-top' }] },
      staff,
      [],
    )
    expect(rows.map((r) => r.id)).toEqual(['s1'])
  })

  it('honours a POSITION audience', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [{ kind: 'POSITION', targetId: 'waiter' }] },
      staff,
      [],
    )
    expect(rows.map((r) => r.id)).toEqual(['s3'])
  })

  it('treats a recipient-only notice as per-person, not whole-venue or department', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [], recipientIds: ['s2'] },
      staff,
      [],
    )
    expect(rows.map((r) => r.id)).toEqual(['s2'])
  })

  it('unions explicit recipients with audience matches', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [{ kind: 'DEPARTMENT', targetId: 'kitchen' }], recipientIds: ['s3'] },
      staff,
      [],
    )
    expect(rows.map((r) => r.id)).toEqual(['s2', 's3'])
  })

  it('marks acked and unacked people with their ack time', () => {
    const ackedAt = new Date('2026-11-01T09:00:00Z')
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [] },
      staff,
      [{ staffId: 's2', ackedAt }],
    )
    expect(rows.find((r) => r.id === 's2')).toMatchObject({ acked: true, ackedAt })
    expect(rows.find((r) => r.id === 's1')).toMatchObject({ acked: false, ackedAt: null })
  })

  it('excludes inactive and soft-deleted staff, even when an ack exists', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [] },
      [
        ...staff,
        person({ id: 'left', isActive: false }),
        person({ id: 'gone', deletedAt: new Date('2026-10-01T00:00:00Z') }),
      ],
      [
        { staffId: 'left', ackedAt: new Date() },
        { staffId: 'gone', ackedAt: new Date() },
      ],
    )
    expect(rows.map((r) => r.id)).toEqual(['s1', 's2', 's3'])
  })

  it('ignores an ack for someone outside the applicable set', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: 'kitchen', audiences: [] },
      staff,
      [{ staffId: 's1', ackedAt: new Date() }],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 's2', acked: false })
  })
})

describe('summariseNoticeResponses', () => {
  it('counts applicable and acknowledged rows', () => {
    const rows = buildNoticeResponseRows(
      { departmentId: null, audiences: [] },
      staff,
      [{ staffId: 's1', ackedAt: new Date() }, { staffId: 's3', ackedAt: new Date() }],
    )
    expect(summariseNoticeResponses(rows)).toEqual({ applicable: 3, acked: 2 })
    expect(summariseNoticeResponses([])).toEqual({ applicable: 0, acked: 0 })
  })
})

describe('noticeAudienceRows', () => {
  it('normalises Prisma rows to the targeting shape', () => {
    expect(noticeAudienceRows([{ kind: 'SECTION', targetId: 'bar-top' }])).toEqual([
      { kind: 'SECTION', targetId: 'bar-top' },
    ])
  })
})
