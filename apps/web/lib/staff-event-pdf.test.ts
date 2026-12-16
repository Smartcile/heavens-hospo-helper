import { describe, expect, it } from 'vitest'
import {
  describeStaffEventWhen,
  generateStaffEventAttendancePdf,
  orderStaffEventInvites,
  staffEventPdfToBuffer,
  type StaffEventPdfData,
  type StaffEventPdfInvite,
} from '@/lib/staff-event-pdf'

const base: StaffEventPdfData = {
  venueName: 'The Eatery',
  venueTimezone: 'Pacific/Auckland',
  title: 'Team briefing',
  startsAt: new Date('2026-11-12T18:00:00Z'),
  endsAt: new Date('2026-11-12T20:00:00Z'),
  allDay: false,
  location: 'Function room',
  organiserName: 'ADA MANAGER',
  attendanceRequired: true,
  allowMaybe: true,
  responseDeadline: null,
  status: 'PUBLISHED',
  audienceLabels: ['DEPARTMENT: KITCHEN'],
  invites: [],
}

function invite(overrides: Partial<StaffEventPdfInvite> = {}): StaffEventPdfInvite {
  return { name: 'JANE DOE', department: 'KITCHEN', positions: ['CHEF'], response: 'ACCEPTED', ...overrides }
}

describe('staff event attendance PDF', () => {
  it('renders the event header, counts and one row per person', () => {
    const doc = generateStaffEventAttendancePdf({
      ...base,
      invites: [
        invite(),
        invite({ name: 'JOHN SMITH', response: 'DECLINED', reason: 'SICK', respondedAt: new Date('2026-11-01T00:00:00Z') }),
        invite({ name: 'SAM LEE', department: null, positions: [], response: 'PENDING' }),
      ],
    })
    expect(doc.getNumberOfPages()).toBe(1)
    const text = doc.output()
    expect(text).toContain('STAFF EVENT ATTENDANCE')
    expect(text).toContain('THE EATERY')
    expect(text).toContain('TEAM BRIEFING')
    expect(text).toContain('REQUIRED - MAYBE ALLOWED')
    expect(text).toContain('DEPARTMENT: KITCHEN')
    expect(text).toContain('TOTAL 3')
    expect(text).toContain('NO REPLY 1')
    expect(text).toContain('RESPONDED 2 OF 3')
    expect(text).toContain('JANE DOE')
    expect(text).toContain('REASON: SICK')
    expect(text).toContain('NO REPLY')
    const buffer = staffEventPdfToBuffer(doc)
    expect(buffer.byteLength).toBeGreaterThan(500)
  })

  it('prints the response time of a real instant in the venue timezone', () => {
    const doc = generateStaffEventAttendancePdf({
      ...base,
      invites: [invite({ respondedAt: new Date('2026-11-01T00:00:00Z') })],
    })
    // 00:00 UTC is 13:00 in Pacific/Auckland (NZDT).
    expect(doc.output()).toContain('01-11-2026 13:00')
  })

  it('renders an all-day event as a date with no times', () => {
    const doc = generateStaffEventAttendancePdf({
      ...base,
      allDay: true,
      responseDeadline: new Date('2026-11-10T23:59:00Z'),
      invites: [invite()],
    })
    const text = doc.output()
    expect(text).toContain('ALL DAY THU 12-11-2026')
    expect(text).toContain('REPLY BY')
    // The deadline is venue wall clock: read with UTC parts, never converted.
    expect(text).toContain('10-11-2026 23:59')
  })

  it('still renders with nobody invited', () => {
    const doc = generateStaffEventAttendancePdf(base)
    expect(doc.getNumberOfPages()).toBe(1)
    expect(doc.output()).toContain('NOBODY INVITED')
  })

  it('paginates a long list and numbers every page', () => {
    const invites = Array.from({ length: 80 }, (_, index) => invite({ name: `PERSON ${index + 1}` }))
    const doc = generateStaffEventAttendancePdf({ ...base, invites })
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
    const text = doc.output()
    expect(text).toContain('PAGE 1 OF')
    expect(text).toContain('NAME')
    expect(text).toContain('PERSON 80')
  })

  it('draws a multi-day event across both days', () => {
    expect(describeStaffEventWhen(new Date('2026-11-12T18:00:00Z'), new Date('2026-11-13T02:00:00Z'), false))
      .toBe('THU 12-11-2026 18:00 - FRI 13-11-2026 02:00')
    expect(describeStaffEventWhen(new Date('2026-11-12T00:00:00Z'), new Date('2026-11-13T23:59:00Z'), true))
      .toBe('ALL DAY THU 12-11-2026 - FRI 13-11-2026')
  })

  it('orders YES, NO, MAYBE, NO REPLY then by surname', () => {
    const ordered = orderStaffEventInvites([
      invite({ name: 'ZOE PENDING', response: 'PENDING' }),
      invite({ name: 'BEN MAYBE', response: 'MAYBE' }),
      invite({ name: 'AMY ZEAL', response: 'ACCEPTED' }),
      invite({ name: 'CAT ADAMS', response: 'ACCEPTED' }),
      invite({ name: 'DAN NO', response: 'DECLINED' }),
    ])
    expect(ordered.map((i) => i.name)).toEqual([
      'CAT ADAMS',
      'AMY ZEAL',
      'DAN NO',
      'BEN MAYBE',
      'ZOE PENDING',
    ])
  })
})
