import { describe, expect, it } from 'vitest'
import {
  STAFF_CALL_NOTE_MAX,
  toDatetimeLocalValue,
  validateStaffCallInput,
} from './staff-calls'

const NOW = new Date('2026-12-18T10:00:00.000Z')

describe('validateStaffCallInput', () => {
  it('defaults calledAt to now and a blank note to null', () => {
    expect(validateStaffCallInput({}, NOW)).toEqual({ ok: true, calledAt: NOW, note: null })
    expect(validateStaffCallInput({ calledAt: '', note: '   ' }, NOW)).toEqual({
      ok: true,
      calledAt: NOW,
      note: null,
    })
  })

  it('parses an ISO calledAt and trims the note', () => {
    const result = validateStaffCallInput(
      { calledAt: '2026-12-18T09:15:00.000Z', note: '  Left a voicemail  ' },
      NOW,
    )
    expect(result).toEqual({
      ok: true,
      calledAt: new Date('2026-12-18T09:15:00.000Z'),
      note: 'Left a voicemail',
    })
  })

  it('rejects invalid dates and timestamps more than 5 minutes in the future', () => {
    expect(validateStaffCallInput({ calledAt: 'not-a-date' }, NOW)).toEqual({
      ok: false,
      error: 'CALL TIME IS INVALID',
    })
    expect(validateStaffCallInput({ calledAt: '2026-12-18T10:05:01.000Z' }, NOW)).toEqual({
      ok: false,
      error: 'CALL TIME CANNOT BE IN THE FUTURE',
    })
    expect(validateStaffCallInput({ calledAt: '2026-12-18T10:05:00.000Z' }, NOW).ok).toBe(true)
    expect(validateStaffCallInput({ calledAt: '2026-12-18T09:00:00.000Z' }, NOW).ok).toBe(true)
  })

  it('rejects notes over the limit and non-string values', () => {
    expect(
      validateStaffCallInput({ note: 'x'.repeat(STAFF_CALL_NOTE_MAX + 1) }, NOW),
    ).toEqual({ ok: false, error: 'NOTE MUST BE 500 CHARACTERS OR LESS' })
    expect(validateStaffCallInput({ note: 123 }, NOW)).toEqual({
      ok: false,
      error: 'NOTE IS INVALID',
    })
    expect(validateStaffCallInput({ calledAt: 123 }, NOW)).toEqual({
      ok: false,
      error: 'CALL TIME IS INVALID',
    })
  })
})

describe('toDatetimeLocalValue', () => {
  it('formats a local YYYY-MM-DDTHH:mm value', () => {
    const date = new Date(2026, 11, 18, 9, 5)
    expect(toDatetimeLocalValue(date)).toBe('2026-12-18T09:05')
  })
})
