import { describe, expect, it } from 'vitest'
import {
  STAFF_EMAIL_DELETED_MESSAGE,
  STAFF_EMAIL_TAKEN_MESSAGE,
  isPrismaUniqueViolation,
  staffEmailClashBody,
  type StaffEmailClashRow,
} from './staff-email'

const LIVE_ROW: StaffEmailClashRow = {
  id: 's9',
  firstName: 'OTHER',
  lastName: 'PERSON',
  venueId: 'v2',
  deletedAt: null,
  venue: { id: 'v2', name: 'VENUE TWO' },
}

const DELETED_ROW: StaffEmailClashRow = {
  ...LIVE_ROW,
  id: 's8',
  firstName: 'OLD',
  lastName: 'STAFF',
  deletedAt: new Date('2026-01-01T00:00:00Z'),
}

describe('staffEmailClashBody', () => {
  it('returns existingStaff metadata for an admin live clash', () => {
    expect(staffEmailClashBody(LIVE_ROW, { includeExisting: true })).toEqual({
      error: STAFF_EMAIL_TAKEN_MESSAGE,
      code: 'EMAIL_TAKEN',
      existingStaff: {
        id: 's9',
        name: 'OTHER PERSON',
        venueId: 'v2',
        venueName: 'VENUE TWO',
      },
    })
  })

  it('omits existingStaff when includeExisting is false (manager / cross-venue guard)', () => {
    const body = staffEmailClashBody(LIVE_ROW, { includeExisting: false })
    expect(body).toEqual({ error: STAFF_EMAIL_TAKEN_MESSAGE, code: 'EMAIL_TAKEN' })
    expect(body.existingStaff).toBeUndefined()
  })

  it('uses the deleted message and code for a soft-deleted row, never existingStaff', () => {
    expect(staffEmailClashBody(DELETED_ROW, { includeExisting: true })).toEqual({
      error: STAFF_EMAIL_DELETED_MESSAGE,
      code: 'EMAIL_TAKEN_DELETED',
    })
  })

  it('falls back to the live generic body when no row was found (race)', () => {
    expect(staffEmailClashBody(null, { includeExisting: true })).toEqual({
      error: STAFF_EMAIL_TAKEN_MESSAGE,
      code: 'EMAIL_TAKEN',
    })
  })

  it('tolerates a row without a venue relation', () => {
    const body = staffEmailClashBody({ ...LIVE_ROW, venue: null }, { includeExisting: true })
    expect(body.existingStaff?.venueName).toBeNull()
  })
})

describe('isPrismaUniqueViolation', () => {
  it('detects a structural P2002 code without meta.target', () => {
    expect(isPrismaUniqueViolation({ code: 'P2002' })).toBe(true)
  })

  it('rejects other errors', () => {
    expect(isPrismaUniqueViolation(new Error('boom'))).toBe(false)
    expect(isPrismaUniqueViolation({ code: 'P2025' })).toBe(false)
    expect(isPrismaUniqueViolation(null)).toBe(false)
    expect(isPrismaUniqueViolation(undefined)).toBe(false)
  })
})
