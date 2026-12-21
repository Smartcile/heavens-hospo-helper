import { describe, expect, it } from 'vitest'
import {
  CELEBRATION_LIMITS,
  celebrationCardFilename,
  celebrationHeading,
  celebrationOccasionLabel,
  defaultCelebrationMessage,
  formatCelebrationDate,
  isValidIsoDate,
  parseCelebrationCardRequest,
} from './celebration-card'

function base(overrides: Record<string, unknown> = {}) {
  return {
    subjectType: 'CUSTOMER',
    subjectId: 'c1',
    occasion: 'BIRTHDAY',
    recipientName: 'Sue Lane',
    date: '2026-11-14',
    message: 'Have a wonderful day!',
    ...overrides,
  }
}

describe('parseCelebrationCardRequest', () => {
  it('accepts a valid customer request and trims/normalises fields', () => {
    const parsed = parseCelebrationCardRequest(
      base({
        recipientName: '  Sue Lane  ',
        message: 'Line one\r\nLine two',
        profileId: ' p1 ',
        voucherId: ' g1 ',
        extra: 'ignored',
      }),
    )
    expect(parsed).toEqual({
      ok: true,
      value: {
        subjectType: 'CUSTOMER',
        subjectId: 'c1',
        occasion: 'BIRTHDAY',
        customOccasion: '',
        recipientName: 'Sue Lane',
        date: '2026-11-14',
        message: 'Line one\nLine two',
        profileId: 'p1',
        voucherId: 'g1',
      },
    })
  })

  it('accepts an event subject and requires a custom occasion for OTHER', () => {
    const ok = parseCelebrationCardRequest(
      base({
        subjectType: 'EVENT',
        subjectId: 'e1',
        occasion: 'OTHER',
        customOccasion: '  Diwali  ',
      }),
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.value.customOccasion).toBe('Diwali')

    const missing = parseCelebrationCardRequest(base({ occasion: 'OTHER' }))
    expect(missing).toEqual({ ok: false, error: 'CUSTOM OCCASION IS REQUIRED FOR OTHER' })

    // Custom copy is ignored for standard occasions.
    const standard = parseCelebrationCardRequest(base({ occasion: 'WEDDING', customOccasion: 'X' }))
    expect(standard.ok).toBe(true)
    if (standard.ok) expect(standard.value.customOccasion).toBe('')
  })

  it('allows an omitted recipient name (route falls back to the subject contact)', () => {
    const parsed = parseCelebrationCardRequest(base({ recipientName: undefined }))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.recipientName).toBe('')
  })

  it.each([
    [null, 'REQUEST MUST BE AN OBJECT'],
    ['nope', 'REQUEST MUST BE AN OBJECT'],
    [[], 'REQUEST MUST BE AN OBJECT'],
    [base({ subjectType: 'BOOKING' }), 'SUBJECT TYPE MUST BE CUSTOMER OR EVENT'],
    [base({ subjectId: '' }), 'SUBJECT IS REQUIRED'],
    [base({ subjectId: 42 }), 'SUBJECT MUST BE TEXT'],
    [base({ occasion: 'GRADUATION' }), 'OCCASION MUST BE ONE OF'],
    [base({ occasion: 'OTHER', customOccasion: '' }), 'CUSTOM OCCASION IS REQUIRED'],
    [base({ occasion: 'OTHER', customOccasion: 'x'.repeat(61) }), 'CUSTOM OCCASION MUST BE 60'],
    [base({ occasion: 'OTHER', customOccasion: 'A\nB' }), 'CUSTOM OCCASION MUST BE A SINGLE LINE'],
    [base({ recipientName: 'x'.repeat(101) }), 'RECIPIENT NAME MUST BE 100'],
    [base({ recipientName: 'A\nB' }), 'RECIPIENT NAME MUST BE A SINGLE LINE'],
    [base({ date: '' }), 'DATE IS REQUIRED'],
    [base({ date: '14/11/2026' }), 'DATE MUST BE A REAL DATE IN YYYY-MM-DD FORMAT'],
    [base({ date: '2026-02-30' }), 'DATE MUST BE A REAL DATE IN YYYY-MM-DD FORMAT'],
    [base({ message: '' }), 'MESSAGE IS REQUIRED'],
    [base({ message: '   ' }), 'MESSAGE IS REQUIRED'],
    [base({ message: 'x'.repeat(CELEBRATION_LIMITS.messageMax + 1) }), 'MESSAGE MUST BE 800'],
    [base({ message: 'bad\u0001char' }), 'MESSAGE CONTAINS INVALID CHARACTERS'],
    [base({ profileId: 'x'.repeat(81) }), 'PROFILE ID MUST BE 80'],
    [base({ voucherId: ['x'] }), 'VOUCHER ID MUST BE TEXT'],
  ])('rejects invalid payload %#', (input, expected) => {
    const parsed = parseCelebrationCardRequest(input)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toContain(expected)
  })
})

describe('celebration card formatting', () => {
  it('validates real ISO calendar dates (including leap years)', () => {
    expect(isValidIsoDate('2026-11-14')).toBe(true)
    expect(isValidIsoDate('2028-02-29')).toBe(true)
    expect(isValidIsoDate('2027-02-29')).toBe(false)
    expect(isValidIsoDate('2026-13-01')).toBe(false)
    expect(isValidIsoDate('2026-1-1')).toBe(false)
    expect(isValidIsoDate('not-a-date')).toBe(false)
  })

  it('formats print dates deterministically without timezone drift', () => {
    expect(formatCelebrationDate('2026-11-14')).toBe('14 NOVEMBER 2026')
    expect(formatCelebrationDate('2026-01-01')).toBe('1 JANUARY 2026')
    expect(formatCelebrationDate('bad')).toBe('')
  })

  it('derives occasion labels, headings and starter messages', () => {
    expect(celebrationOccasionLabel('BIRTHDAY')).toBe('BIRTHDAY')
    expect(celebrationOccasionLabel('OTHER', ' Diwali ')).toBe('Diwali')
    expect(celebrationOccasionLabel('OTHER', '')).toBe('CELEBRATION')

    expect(celebrationHeading('BIRTHDAY')).toBe('HAPPY BIRTHDAY')
    expect(celebrationHeading('ANNIVERSARY')).toBe('HAPPY ANNIVERSARY')
    expect(celebrationHeading('WEDDING')).toBe('HAPPY WEDDING DAY')
    expect(celebrationHeading('OTHER', 'Diwali')).toBe('Diwali')
    expect(celebrationHeading('OTHER', '')).toBe('CELEBRATION')

    expect(defaultCelebrationMessage('BIRTHDAY', 'Sue')).toContain('Happy birthday, Sue!')
    expect(defaultCelebrationMessage('BIRTHDAY', '')).not.toContain(',')
    expect(defaultCelebrationMessage('ANNIVERSARY', 'Sue')).toContain('Happy anniversary, Sue!')
    expect(defaultCelebrationMessage('WEDDING', 'Sue')).toContain('Congratulations, Sue!')
    expect(defaultCelebrationMessage('OTHER', 'Sue')).toBe('Best wishes, Sue!')
  })

  it('builds an ASCII-safe, sanitised PDF filename', () => {
    expect(
      celebrationCardFilename({
        occasion: 'BIRTHDAY',
        recipientName: 'Sue Lane',
      }),
    ).toBe('Celebration Card - Sue Lane - BIRTHDAY.pdf')

    const odd = celebrationCardFilename({
      occasion: 'OTHER',
      customOccasion: 'Diwali → Lights',
      recipientName: 'Ann — “Ace” / <Guest>',
    })
    expect(odd.endsWith('.pdf')).toBe(true)
    expect(odd).not.toMatch(/[<>:"/\\|?*]/)
    expect(odd).toContain('Ann - Ace')
    // ">" is illegal in filenames, so the arrow marker is dropped by sanitisePdfFilename.
    expect(odd).toContain('Diwali - Lights')

    expect(
      celebrationCardFilename({ occasion: 'OTHER', customOccasion: 'Diwali', recipientName: '  ' }),
    ).toContain('GUEST')
  })
})
