import { describe, expect, it } from 'vitest'
import {
  clampForecastDays,
  compassToDegrees,
  degreesToCompass,
  describeRule,
  directionMatches,
  evaluateDay,
  evaluateRule,
  formatUpdatedAgo,
  leadTimeSatisfied,
  localDateKey,
  normaliseDegrees,
  oppositeCompass,
  validateWeatherRule,
  verdictLabel,
  weatherCondition,
  weatherModuleVisible,
  windArrowGlyph,
  windArrowRotation,
  zonedTimeToUtc,
  type DayForecast,
  type WeatherRuleLike,
} from './weather'

function day(overrides: Partial<DayForecast> = {}): DayForecast {
  return {
    date: '2026-12-05',
    weatherCode: 0,
    conditionLabel: 'CLEAR',
    icon: '☀',
    tempMinC: 12,
    tempMaxC: 21,
    precipitationMm: 0,
    precipitationProbability: 10,
    windSpeedMaxKph: 25,
    windGustKph: 35,
    windDirectionDeg: 225,
    windDirection: 'SW',
    windDirections: ['SW'],
    windSectorMaxKph: { SW: 25 },
    windArrowRotation: 45,
    windArrowGlyph: '↗',
    ...overrides,
  }
}

function rule(overrides: Partial<WeatherRuleLike> = {}): WeatherRuleLike {
  return {
    id: 'r1',
    name: 'DECK BAD SW',
    metric: 'WIND_DIRECTION',
    verdict: 'BAD',
    directions: ['SW'],
    minSpeedKph: null,
    maxSpeedKph: null,
    minLeadHours: 0,
    isActive: true,
    ...overrides,
  }
}

describe('compass conversion', () => {
  it('normalises degrees into [0, 360)', () => {
    expect(normaliseDegrees(-10)).toBe(350)
    expect(normaliseDegrees(360)).toBe(0)
    expect(normaliseDegrees(725)).toBe(5)
  })

  it('maps the 348.75 / 11.25 boundaries to N and NNE', () => {
    expect(degreesToCompass(348.75)).toBe('N')
    expect(degreesToCompass(348.74)).toBe('NNW')
    expect(degreesToCompass(11.25)).toBe('NNE')
    expect(degreesToCompass(11.24)).toBe('N')
    expect(degreesToCompass(0)).toBe('N')
    expect(degreesToCompass(360)).toBe('N')
  })

  it('maps the cardinal + intercardinal centres', () => {
    expect(degreesToCompass(22.5)).toBe('NNE')
    expect(degreesToCompass(45)).toBe('NE')
    expect(degreesToCompass(90)).toBe('E')
    expect(degreesToCompass(180)).toBe('S')
    expect(degreesToCompass(270)).toBe('W')
    expect(degreesToCompass(315)).toBe('NW')
  })

  it('returns a centre degrees value for each 16-point sector', () => {
    expect(compassToDegrees('N')).toBe(0)
    expect(compassToDegrees('E')).toBe(90)
    expect(compassToDegrees('SSW')).toBe(202.5)
  })

  it('returns null for a missing direction', () => {
    expect(degreesToCompass(null)).toBeNull()
    expect(degreesToCompass(undefined)).toBeNull()
  })
})

describe('wind arrow (points where the wind blows TO)', () => {
  it('rotates a "from" direction 180°', () => {
    expect(windArrowRotation(0)).toBe(180)
    expect(windArrowRotation(90)).toBe(270)
    expect(windArrowRotation(350)).toBe(170)
  })

  it('draws the arrow toward the destination, not the source', () => {
    expect(windArrowGlyph(0)).toBe('↓') // from north → blows south
    expect(windArrowGlyph(180)).toBe('↑') // from south → blows north
    expect(windArrowGlyph(90)).toBe('←') // from east → blows west
    expect(windArrowGlyph(270)).toBe('→') // from west → blows east
  })

  it('names the opposite sector', () => {
    expect(oppositeCompass('N')).toBe('S')
    expect(oppositeCompass('NE')).toBe('SW')
    expect(oppositeCompass('SSW')).toBe('NNE')
  })
})

describe('sector matching', () => {
  it('matches a selected sector against any hourly sector in the day', () => {
    expect(directionMatches(['SW'], ['SW'])).toBe(true)
    expect(directionMatches(['SW', 'S'], ['SSW'])).toBe(false)
    expect(directionMatches(['SW'], ['W', 'SW'])).toBe(true)
    expect(directionMatches([], ['SW'])).toBe(false)
    expect(directionMatches(['SW'], [])).toBe(false)
  })

  it('supports ALL / * wildcards', () => {
    expect(directionMatches(['ALL'], ['N'])).toBe(true)
    expect(directionMatches(['*'], ['E'])).toBe(true)
  })

  it('is case-insensitive on stored rule values', () => {
    expect(directionMatches(['sw'], ['SW'])).toBe(true)
  })
})

describe('rule evaluation', () => {
  it('matches a direction rule with an optional speed floor (BAD for SW above 30)', () => {
    const r = rule({ minSpeedKph: 30 })
    expect(evaluateRule(r, day({ windSectorMaxKph: { SW: 30 } })).matched).toBe(true)
    expect(evaluateRule(r, day({ windSectorMaxKph: { SW: 29 } })).matched).toBe(false)
    expect(evaluateRule(r, day({ windDirections: ['N'], windDirection: 'N' })).matched).toBe(false)
  })

  it('couples a direction threshold to the same sector’s hourly peak, not the day max', () => {
    // A calm-SW / gusty-NW day must not satisfy "SW ≥ 30" from the NW gust.
    const r = rule({ minSpeedKph: 30 })
    const gustyNw = day({
      windSpeedMaxKph: 45,
      windDirection: 'NW',
      windDirections: ['SW', 'NW'],
      windSectorMaxKph: { SW: 20, NW: 45 },
    })
    const ev = evaluateRule(r, gustyNw)
    expect(ev.matched).toBe(false)
    expect(ev.reason).toContain('SW PEAK 20 KM/H')

    const gustySw = day({
      ...gustyNw,
      windSectorMaxKph: { SW: 35, NW: 45 },
    })
    expect(evaluateRule(r, gustySw).matched).toBe(true)
    expect(evaluateRule(r, gustySw).reason).toContain('SW PEAK 35 KM/H')
  })

  it('uses the sector peak for a direction-filtered wind-speed rule too', () => {
    const r = rule({ metric: 'WIND_SPEED', directions: ['SW'], minSpeedKph: 30 })
    const gustyNw = day({
      windSpeedMaxKph: 45,
      windDirections: ['SW', 'NW'],
      windSectorMaxKph: { SW: 18, NW: 45 },
    })
    expect(evaluateRule(r, gustyNw).matched).toBe(false)
    expect(evaluateRule(r, { ...gustyNw, windSectorMaxKph: { SW: 32, NW: 45 } }).matched).toBe(true)
  })

  it('applies inclusive min/max wind speed bounds', () => {
    const r = rule({ metric: 'WIND_SPEED', directions: [], minSpeedKph: 20, maxSpeedKph: 30 })
    expect(evaluateRule(r, day({ windSpeedMaxKph: 20 })).matched).toBe(true)
    expect(evaluateRule(r, day({ windSpeedMaxKph: 30 })).matched).toBe(true)
    expect(evaluateRule(r, day({ windSpeedMaxKph: 19 })).matched).toBe(false)
    expect(evaluateRule(r, day({ windSpeedMaxKph: 31 })).matched).toBe(false)
  })

  it('optionally narrows a speed rule by direction', () => {
    const r = rule({ metric: 'WIND_SPEED', directions: ['SW'], minSpeedKph: 20 })
    expect(evaluateRule(r, day({ windSpeedMaxKph: 25 })).matched).toBe(true)
    expect(evaluateRule(r, day({ windSpeedMaxKph: 25, windDirections: ['NE'], windDirection: 'NE' })).matched).toBe(false)
  })

  it('evaluates rain thresholds in millimetres', () => {
    const r = rule({ metric: 'PRECIPITATION', directions: [], minSpeedKph: 1, maxSpeedKph: 5 })
    expect(evaluateRule(r, day({ precipitationMm: 0 })).matched).toBe(false)
    expect(evaluateRule(r, day({ precipitationMm: 1 })).matched).toBe(true)
    expect(evaluateRule(r, day({ precipitationMm: 5 })).matched).toBe(true)
    expect(evaluateRule(r, day({ precipitationMm: 6 })).matched).toBe(false)
  })

  it('explains a match in plain English', () => {
    const e = evaluateRule(rule({ minSpeedKph: 30 }), day({ windSectorMaxKph: { SW: 35 } }))
    expect(e.reason).toContain('SW PEAK 35 KM/H')
    expect(e.leadSatisfied).toBe(true)
  })
})

describe('day summarisation', () => {
  it('returns no verdict when no rules are configured', () => {
    const summary = evaluateDay(day(), [])
    expect(summary.verdict).toBeNull()
    expect(summary.rules).toEqual([])
    expect(summary.hasRules).toBe(false)
  })

  it('returns no verdict when configured rules do not match', () => {
    const summary = evaluateDay(day({ windDirections: ['N'], windDirection: 'N' }), [rule()])
    expect(summary.verdict).toBeNull()
    expect(summary.hasRules).toBe(true)
  })

  it('BAD wins when GOOD and BAD both match, and both are listed', () => {
    const good = rule({ id: 'g1', name: 'CALM', verdict: 'GOOD', minSpeedKph: null })
    const bad = rule({ id: 'b1', name: 'WINDY', verdict: 'BAD', minSpeedKph: 20 })
    const summary = evaluateDay(day({ windSpeedMaxKph: 30 }), [good, bad])
    expect(summary.verdict).toBe('BAD')
    expect(summary.rules.map((r) => r.rule.id).sort()).toEqual(['b1', 'g1'])
  })

  it('uses area rules first and falls back to the venue-wide set only when none match', () => {
    const venueWide = rule({ id: 'v1', name: 'VENUE', verdict: 'BAD', directions: ['SW'] })
    const areaBad = rule({ id: 'a1', name: 'DECK', areaId: 'area1', areaName: 'DECK', verdict: 'BAD', directions: ['SW'] })
    const areaGood = rule({ id: 'a2', name: 'DECK CALM', areaId: 'area1', areaName: 'DECK', verdict: 'GOOD', directions: ['N'] })

    const own = evaluateDay(day({ windSpeedMaxKph: 30 }), [venueWide, areaBad, areaGood])
    expect(own.verdict).toBe('BAD')
    expect(own.rules.map((r) => r.rule.id)).toEqual(['a1'])
    expect(own.areas[0].usedFallback).toBe(false)

    const fallback = evaluateDay(
      day({ windDirections: ['SW'], windDirection: 'SW' }),
      [venueWide, areaGood],
    )
    expect(fallback.verdict).toBe('BAD')
    expect(fallback.rules.map((r) => r.rule.id)).toEqual(['v1'])
    expect(fallback.areas[0].usedFallback).toBe(true)
  })

  it('evaluates the venue-wide set directly when no area has rules', () => {
    const summary = evaluateDay(day(), [rule({ id: 'v1', name: 'VENUE' })])
    expect(summary.verdict).toBe('BAD')
    expect(summary.areas).toHaveLength(1)
    expect(summary.areas[0].areaId).toBeNull()
    expect(summary.areas[0].usedFallback).toBe(false)
  })

  it('ignores inactive rules', () => {
    const summary = evaluateDay(day(), [rule({ isActive: false })])
    expect(summary.verdict).toBeNull()
    expect(summary.hasRules).toBe(false)
  })

  it('lead time gates the ALERT but never removes the verdict', () => {
    const r = rule({ minLeadHours: 24 })
    const dayStart = zonedTimeToUtc('2026-12-05', '00:00', 'Pacific/Auckland')
    const twelveHoursBefore = new Date(dayStart.getTime() - 12 * 60 * 60 * 1000)
    const summary = evaluateDay(day(), [r], {
      now: twelveHoursBefore,
      timezone: 'Pacific/Auckland',
    })
    expect(summary.verdict).toBe('BAD')
    expect(summary.rules[0].leadSatisfied).toBe(false)
    expect(leadTimeSatisfied(r, day(), new Date(dayStart.getTime() - 48 * 3600_000), 'Pacific/Auckland')).toBe(true)
  })
})

describe('venue-local day handling (DST)', () => {
  it('uses NZST (+12) for a winter local midnight', () => {
    expect(zonedTimeToUtc('2026-07-16', '00:00', 'Pacific/Auckland').toISOString()).toBe(
      '2026-07-15T12:00:00.000Z',
    )
  })

  it('uses NZDT (+13) for a summer local midnight', () => {
    expect(zonedTimeToUtc('2026-01-15', '00:00', 'Pacific/Auckland').toISOString()).toBe(
      '2026-01-14T11:00:00.000Z',
    )
  })

  it('handles both sides of the autumn DST boundary', () => {
    // 2026-04-05 03:00 NZDT → 02:00 NZST, so the day starts at +13 and the
    // next day starts at +12 (a 25-hour local day).
    expect(zonedTimeToUtc('2026-04-05', '00:00', 'Pacific/Auckland').toISOString()).toBe(
      '2026-04-04T11:00:00.000Z',
    )
    expect(zonedTimeToUtc('2026-04-06', '00:00', 'Pacific/Auckland').toISOString()).toBe(
      '2026-04-05T12:00:00.000Z',
    )
  })

  it('keys an instant to the venue-local day, not the UTC day', () => {
    expect(localDateKey(new Date('2026-04-04T11:30:00Z'), 'Pacific/Auckland')).toBe('2026-04-05')
    expect(localDateKey(new Date('2026-04-04T10:30:00Z'), 'Pacific/Auckland')).toBe('2026-04-04')
  })

  it('clamps requested forecast days to the provider window', () => {
    expect(clampForecastDays(0)).toBe(10)
    expect(clampForecastDays(-5)).toBe(10)
    expect(clampForecastDays(3)).toBe(3)
    expect(clampForecastDays(99)).toBe(16)
  })
})

describe('labels, gating and validation', () => {
  it('maps WMO codes to readable conditions and icons', () => {
    expect(weatherCondition(0)).toMatchObject({ label: 'CLEAR', tone: 'sun' })
    expect(weatherCondition(3).label).toBe('CLOUDY')
    expect(weatherCondition(63).label).toBe('RAIN')
    expect(weatherCondition(95).tone).toBe('storm')
    expect(weatherCondition(null).label).toBe('UNKNOWN')
  })

  it('hides the module until coordinates + the toggle are present', () => {
    expect(weatherModuleVisible({ weatherEnabled: true, latitude: -36.8, longitude: 174.7 })).toBe(true)
    expect(weatherModuleVisible({ weatherEnabled: false, latitude: -36.8, longitude: 174.7 })).toBe(false)
    expect(weatherModuleVisible({ weatherEnabled: true, latitude: null, longitude: 174.7 })).toBe(false)
  })

  it('validates the rule editor payload', () => {
    expect(
      validateWeatherRule({
        name: 'DECK',
        metric: 'WIND_DIRECTION',
        verdict: 'BAD',
        directions: ['SW'],
      }),
    ).toEqual([])
    expect(
      validateWeatherRule({ name: 'DECK', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: [] }),
    ).toContain('SELECT AT LEAST ONE WIND DIRECTION')
    expect(
      validateWeatherRule({
        name: 'DECK',
        metric: 'WIND_SPEED',
        verdict: 'BAD',
        directions: [],
        minSpeedKph: 40,
        maxSpeedKph: 20,
      }),
    ).toContain('MINIMUM MUST NOT EXCEED MAXIMUM')
    expect(
      validateWeatherRule({ name: '', metric: 'NOPE', verdict: 'MAYBE' }).length,
    ).toBeGreaterThan(0)
  })

  it('renders rule + verdict labels', () => {
    expect(verdictLabel('BAD')).toBe('DECK BAD')
    expect(verdictLabel(null)).toBe('NO VERDICT')
    expect(describeRule(rule({ minSpeedKph: 30, minLeadHours: 12 }))).toContain('12H LEAD')
    expect(formatUpdatedAgo(new Date(Date.now() - 5 * 60_000))).toBe('UPDATED 5 MIN AGO')
    expect(formatUpdatedAgo(null)).toBe('NEVER UPDATED')
  })
})
