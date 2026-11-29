import { describe, expect, it } from 'vitest'
import {
  STAFF_BREACH_DETAIL_MAX,
  STAFF_BREACH_KINDS,
  STAFF_BREACH_SEVERITIES,
  STAFF_BREACH_SUMMARY_MAX,
  breachSummary,
  breachTransitionError,
  canTransitionBreach,
  dayKeyInTimeZone,
  describeBreachDate,
  describeBreachInstant,
  isDayKey,
  normaliseBreachInput,
  parseBreachFilters,
  sortBreaches,
  staffBreachAckLabel,
  staffBreachKindLabel,
  staffBreachSeverityLabel,
} from './staff-breach'

const base = {
  staffId: 's1',
  kind: 'SAFETY',
  severity: 'SERIOUS',
  occurredOn: '2026-11-10',
  summary: 'no gloves on the fryer',
}

const opts = { today: '2026-11-29' }

describe('normaliseBreachInput', () => {
  it('accepts the four mandatory fields and uppercases the summary', () => {
    const result = normaliseBreachInput(base, opts)
    expect(result).toEqual({
      ok: true,
      value: {
        staffId: 's1',
        kind: 'SAFETY',
        severity: 'SERIOUS',
        occurredOn: '2026-11-10',
        summary: 'NO GLOVES ON THE FRYER',
        detail: null,
        linkedGuideId: null,
      },
    })
  })

  it('uppercases kind/severity from the body', () => {
    const result = normaliseBreachInput({ ...base, kind: 'policy', severity: 'minor' }, opts)
    expect(result).toMatchObject({ ok: true, value: { kind: 'POLICY', severity: 'MINOR' } })
  })

  it('requires a severity (the form defaults it to MINOR)', () => {
    expect(normaliseBreachInput({ ...base, severity: undefined }, opts)).toEqual({
      ok: false,
      error: 'CHOOSE A SEVERITY',
    })
  })

  it('rejects a missing staff member', () => {
    expect(normaliseBreachInput({ ...base, staffId: '  ' }, opts)).toEqual({
      ok: false,
      error: 'CHOOSE A STAFF MEMBER',
    })
  })

  it('rejects an unknown kind', () => {
    expect(normaliseBreachInput({ ...base, kind: 'PARKING' }, opts)).toEqual({
      ok: false,
      error: 'CHOOSE A BREACH TYPE',
    })
  })

  it('rejects an unknown severity', () => {
    expect(normaliseBreachInput({ ...base, severity: 'HIGH' }, opts)).toEqual({
      ok: false,
      error: 'CHOOSE A SEVERITY',
    })
  })

  it('requires a real calendar date (no month rollover)', () => {
    expect(normaliseBreachInput({ ...base, occurredOn: '2026-02-30' }, opts)).toEqual({
      ok: false,
      error: 'A VALID BREACH DATE IS REQUIRED',
    })
    expect(normaliseBreachInput({ ...base, occurredOn: '10/11/2026' }, opts)).toEqual({
      ok: false,
      error: 'A VALID BREACH DATE IS REQUIRED',
    })
  })

  it('accepts today but rejects a future date', () => {
    expect(normaliseBreachInput({ ...base, occurredOn: '2026-11-29' }, opts).ok).toBe(true)
    expect(normaliseBreachInput({ ...base, occurredOn: '2026-11-30' }, opts)).toEqual({
      ok: false,
      error: 'THE BREACH DATE CANNOT BE IN THE FUTURE',
    })
  })

  it('requires a summary and caps it', () => {
    expect(normaliseBreachInput({ ...base, summary: '   ' }, opts)).toEqual({
      ok: false,
      error: 'ADD A SHORT SUMMARY OF THE BREACH',
    })
    expect(
      normaliseBreachInput({ ...base, summary: 'x'.repeat(STAFF_BREACH_SUMMARY_MAX + 1) }, opts),
    ).toEqual({ ok: false, error: `THE SUMMARY MUST BE ${STAFF_BREACH_SUMMARY_MAX} CHARACTERS OR LESS` })
  })

  it('keeps detail free-text (not uppercased) and caps it', () => {
    const result = normaliseBreachInput({ ...base, detail: 'Told twice, then again.' }, opts)
    expect(result).toMatchObject({ ok: true, value: { detail: 'Told twice, then again.' } })
    expect(
      normaliseBreachInput({ ...base, detail: 'x'.repeat(STAFF_BREACH_DETAIL_MAX + 1) }, opts),
    ).toEqual({ ok: false, error: `THE DETAIL MUST BE ${STAFF_BREACH_DETAIL_MAX} CHARACTERS OR LESS` })
  })

  it('carries an optional linked correction guide', () => {
    const result = normaliseBreachInput({ ...base, linkedGuideId: ' g1 ' }, opts)
    expect(result).toMatchObject({ ok: true, value: { linkedGuideId: 'g1' } })
  })

  it('ignores server-stamped fields in the body', () => {
    const result = normaliseBreachInput(
      { ...base, source: 'ADMIN', reportedById: 'someone', status: 'RESOLVED' } as never,
      opts,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(Object.keys(result.value).sort()).toEqual([
        'detail',
        'kind',
        'linkedGuideId',
        'occurredOn',
        'severity',
        'staffId',
        'summary',
      ])
    }
  })
})

describe('transitions', () => {
  it('resolves only an OPEN breach', () => {
    expect(canTransitionBreach('OPEN', 'RESOLVE')).toBe(true)
    expect(canTransitionBreach('RESOLVED', 'RESOLVE')).toBe(false)
  })

  it('reopens only a RESOLVED breach', () => {
    expect(canTransitionBreach('RESOLVED', 'REOPEN')).toBe(true)
    expect(canTransitionBreach('OPEN', 'REOPEN')).toBe(false)
  })

  it('explains a refused transition (409 message)', () => {
    expect(breachTransitionError('RESOLVED', 'RESOLVE')).toBe('THIS BREACH IS ALREADY RESOLVED')
    expect(breachTransitionError('OPEN', 'REOPEN')).toBe('THIS BREACH IS ALREADY OPEN')
    expect(breachTransitionError('OPEN', 'RESOLVE')).toBeNull()
    expect(breachTransitionError('RESOLVED', 'REOPEN')).toBeNull()
  })
})

describe('parseBreachFilters', () => {
  const source = (values: Record<string, string>) => ({
    get: (key: string) => values[key] ?? null,
  })

  it('keeps known values', () => {
    expect(
      parseBreachFilters(
        source({ status: 'open', kind: 'safety', severity: 'critical', staffId: 's1', from: '2026-11-01', to: '2026-11-30' }),
      ),
    ).toEqual({
      status: 'OPEN',
      kind: 'SAFETY',
      severity: 'CRITICAL',
      staffId: 's1',
      from: '2026-11-01',
      to: '2026-11-30',
    })
  })

  it('drops unknown values instead of throwing', () => {
    expect(parseBreachFilters(source({ status: 'ARCHIVED', kind: 'PARKING', severity: 'HIGH', from: 'nope' }))).toEqual({})
  })

  it('swaps a reversed date range', () => {
    expect(parseBreachFilters(source({ from: '2026-11-30', to: '2026-11-01' }))).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    })
  })

  it('works with URLSearchParams', () => {
    const params = new URLSearchParams('status=RESOLVED&kind=OTHER')
    expect(parseBreachFilters(params)).toEqual({ status: 'RESOLVED', kind: 'OTHER' })
  })
})

describe('sortBreaches', () => {
  const rows = [
    { id: 'a', status: 'RESOLVED', occurredOn: '2026-11-20', createdAt: '2026-11-20T10:00:00Z' },
    { id: 'b', status: 'OPEN', occurredOn: '2026-11-01', createdAt: '2026-11-02T10:00:00Z' },
    { id: 'c', status: 'OPEN', occurredOn: '2026-11-25', createdAt: '2026-11-25T09:00:00Z' },
    { id: 'd', status: 'OPEN', occurredOn: '2026-11-25', createdAt: '2026-11-25T12:00:00Z' },
  ]

  it('puts OPEN first, newest occurrence first, then newest record', () => {
    expect(sortBreaches(rows).map((row) => row.id)).toEqual(['d', 'c', 'b', 'a'])
  })

  it('does not mutate the input', () => {
    const input = [...rows]
    sortBreaches(input)
    expect(input.map((row) => row.id)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('labels', () => {
  it('exposes kind + severity registries', () => {
    expect(STAFF_BREACH_KINDS.map((k) => k.key)).toContain('ATTENDANCE')
    expect(STAFF_BREACH_SEVERITIES.map((s) => s.key)).toEqual(['MINOR', 'SERIOUS', 'CRITICAL'])
  })

  it('falls back to a safe label for an unknown stored value', () => {
    expect(staffBreachKindLabel('GONE')).toBe('OTHER')
    expect(staffBreachSeverityLabel('GONE')).toBe('MINOR')
    expect(staffBreachKindLabel('FOOD_SAFETY')).toBe('FOOD SAFETY')
  })

  it('renders a day-first date from a string or a Date', () => {
    expect(describeBreachDate('2026-11-12')).toBe('12-11-2026')
    expect(describeBreachDate(new Date('2026-11-12T00:00:00.000Z'))).toBe('12-11-2026')
  })

  it('reports the acknowledgement state', () => {
    expect(staffBreachAckLabel({ acknowledgedAt: null })).toBe('NOT ACKED')
    expect(staffBreachAckLabel({ acknowledgedAt: '2026-11-12T01:00:00Z' })).toBe('ACKED')
  })

  it('builds the one-line summary', () => {
    expect(
      breachSummary({
        kind: 'SAFETY',
        severity: 'SERIOUS',
        occurredOn: '2026-11-12',
        status: 'OPEN',
        acknowledgedAt: null,
      }),
    ).toBe('SAFETY · SERIOUS · 12-11-2026 · OPEN · NOT ACKED')
  })

  it('validates day keys', () => {
    expect(isDayKey('2026-11-12')).toBe(true)
    expect(isDayKey('2026-11-12T00:00:00Z')).toBe(false)
    expect(isDayKey('2026-13-01')).toBe(false)
  })
})

describe('venue-local instants', () => {
  // 09:30 on 13-11-2026 in Pacific/Auckland (NZDT, UTC+13) is still
  // 20:30 on 12-11-2026 in UTC.
  const instant = '2026-11-12T20:30:00.000Z'

  it('renders an ACK / RESOLVE instant in the venue day, not the UTC day', () => {
    expect(dayKeyInTimeZone(instant, 'Pacific/Auckland')).toBe('2026-11-13')
    expect(describeBreachInstant(instant, 'Pacific/Auckland')).toBe('13-11-2026')
    expect(describeBreachInstant(instant, 'UTC')).toBe('12-11-2026')
  })

  it('falls back to UTC for a missing or invalid zone', () => {
    expect(describeBreachInstant(instant, '')).toBe('12-11-2026')
    expect(describeBreachInstant(instant, null)).toBe('12-11-2026')
    expect(describeBreachInstant(instant, 'Not/AZone')).toBe('12-11-2026')
  })

  it('accepts a Date and survives an unparseable value', () => {
    expect(describeBreachInstant(new Date(instant), 'Pacific/Auckland')).toBe('13-11-2026')
    expect(dayKeyInTimeZone('nonsense', 'Pacific/Auckland')).toBe('')
    expect(describeBreachInstant('nonsense', 'Pacific/Auckland')).toBe('')
  })
})
