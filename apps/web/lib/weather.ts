// ── Weather + deck outlook (#234) — pure brain ─────────────────────────
//
// Prisma-free and client-safe. The server (`weather.server.ts`), the admin
// calendar/roster strips, the worker calendar and the future public endpoint
// all read the same verdict from here — a second implementation is not allowed.
//
// Conventions (also shown in the UI so an arrow is never misread):
//  - Wind directions are METEOROLOGICAL "FROM" directions, 16-point compass.
//  - The UI arrow points where the wind blows TO (from + 180°).
//  - Speeds are km/h, temperatures °C, precipitation mm.
//  - Day keys are `YYYY-MM-DD` in the VENUE's timezone, never UTC's day.
//  - A rule's `minLeadHours` gates ALERTS only; it never hides a verdict.
//  - When GOOD and BAD both match, BAD wins and every matched rule is listed.

export type CompassPoint =
  | 'N'
  | 'NNE'
  | 'NE'
  | 'ENE'
  | 'E'
  | 'ESE'
  | 'SE'
  | 'SSE'
  | 'S'
  | 'SSW'
  | 'SW'
  | 'WSW'
  | 'W'
  | 'WNW'
  | 'NW'
  | 'NNW'

export const COMPASS_POINTS: CompassPoint[] = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
]

export const COMPASS_LABELS: Record<CompassPoint, string> = {
  N: 'NORTH',
  NNE: 'NORTH-NORTH-EAST',
  NE: 'NORTH-EAST',
  ENE: 'EAST-NORTH-EAST',
  E: 'EAST',
  ESE: 'EAST-SOUTH-EAST',
  SE: 'SOUTH-EAST',
  SSE: 'SOUTH-SOUTH-EAST',
  S: 'SOUTH',
  SSW: 'SOUTH-SOUTH-WEST',
  SW: 'SOUTH-WEST',
  WSW: 'WEST-SOUTH-WEST',
  W: 'WEST',
  WNW: 'WEST-NORTH-WEST',
  NW: 'NORTH-WEST',
  NNW: 'NORTH-NORTH-WEST',
}

export const WEATHER_CACHE_MINUTES = 30
export const MAX_FORECAST_DAYS = 16
export const DEFAULT_FORECAST_DAYS = 10

export type WeatherMetric = 'WIND_DIRECTION' | 'WIND_SPEED' | 'PRECIPITATION'
export type WeatherVerdict = 'GOOD' | 'BAD'

export const WEATHER_METRICS: WeatherMetric[] = [
  'WIND_DIRECTION',
  'WIND_SPEED',
  'PRECIPITATION',
]

export const WEATHER_METRIC_LABELS: Record<WeatherMetric, string> = {
  WIND_DIRECTION: 'WIND DIRECTION',
  WIND_SPEED: 'WIND SPEED',
  PRECIPITATION: 'RAIN',
}

// ── Compass + arrow ────────────────────────────────────────────────────

/** Normalise any number of degrees to [0, 360). */
export function normaliseDegrees(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0
  return ((degrees % 360) + 360) % 360
}

/**
 * 16-point compass for a "from" direction. Sector boundaries are inclusive on
 * the lower edge: 348.75° → N, 11.25° → NNE, 0° → N.
 */
export function degreesToCompass(degrees: number | null | undefined): CompassPoint | null {
  if (degrees === null || degrees === undefined || !Number.isFinite(degrees)) return null
  const index = Math.floor((normaliseDegrees(degrees) + 11.25) / 22.5) % 16
  return COMPASS_POINTS[index]
}

/** Centre degrees of a compass point (N = 0°, NNE = 22.5°, …). */
export function compassToDegrees(point: CompassPoint): number {
  return COMPASS_POINTS.indexOf(point) * 22.5
}

/** The compass point opposite a "from" sector — where the wind blows TO. */
export function oppositeCompass(point: CompassPoint): CompassPoint {
  const index = COMPASS_POINTS.indexOf(point)
  return COMPASS_POINTS[(index + 8) % 16]
}

/**
 * The rotation (clockwise from north) of the arrow that points where the wind
 * blows TO. A 0° "from north" wind blows to the south, so the arrow is 180°.
 */
export function windArrowRotation(fromDegrees: number): number {
  return normaliseDegrees(fromDegrees + 180)
}

const ARROW_GLYPHS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖']

/** Arrow glyph for where the wind blows TO (8 directions, north-up map). */
export function windArrowGlyph(fromDegrees: number | null | undefined): string | null {
  if (fromDegrees === null || fromDegrees === undefined || !Number.isFinite(fromDegrees)) {
    return null
  }
  const index = Math.round(windArrowRotation(fromDegrees) / 45) % 8
  return ARROW_GLYPHS[index]
}

/**
 * Does a rule's selected sector list match a day? `ALL` / `*` means any
 * direction. An empty list never matches (validation rejects it for a
 * direction rule, but the pure evaluator stays safe).
 */
export function directionMatches(
  directions: readonly string[],
  dayDirections: readonly CompassPoint[],
): boolean {
  if (directions.length === 0 || dayDirections.length === 0) return false
  if (directions.includes('ALL') || directions.includes('*')) return true
  const selected = new Set(directions.map((d) => d.trim().toUpperCase()))
  return dayDirections.some((d) => selected.has(d))
}

// ── Conditions ─────────────────────────────────────────────────────────

export type ConditionTone = 'sun' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog'

export interface WeatherCondition {
  code: number
  label: string
  icon: string
  tone: ConditionTone
}

/** WMO weather-code group → a DOS-friendly label + glyph. */
export function weatherCondition(code: number | null | undefined): WeatherCondition {
  const c = typeof code === 'number' && Number.isFinite(code) ? code : -1
  if (c === 0) return { code: c, label: 'CLEAR', icon: '☀', tone: 'sun' }
  if (c === 1) return { code: c, label: 'MAINLY CLEAR', icon: '☀', tone: 'sun' }
  if (c === 2) return { code: c, label: 'PARTLY CLOUDY', icon: '⛅', tone: 'cloud' }
  if (c === 3) return { code: c, label: 'CLOUDY', icon: '☁', tone: 'cloud' }
  if (c === 45 || c === 48) return { code: c, label: 'FOG', icon: '≡', tone: 'fog' }
  if (c >= 51 && c <= 57) return { code: c, label: 'DRIZZLE', icon: '☂', tone: 'rain' }
  if (c >= 61 && c <= 67) return { code: c, label: 'RAIN', icon: '☂', tone: 'rain' }
  if (c >= 71 && c <= 77) return { code: c, label: 'SNOW', icon: '❄', tone: 'snow' }
  if (c >= 80 && c <= 82) return { code: c, label: 'SHOWERS', icon: '☂', tone: 'rain' }
  if (c === 85 || c === 86) return { code: c, label: 'SNOW SHOWERS', icon: '❄', tone: 'snow' }
  if (c >= 95) return { code: c, label: 'THUNDERSTORM', icon: '⚡', tone: 'storm' }
  return { code: c, label: 'UNKNOWN', icon: '·', tone: 'cloud' }
}

export interface CurrentConditions {
  tempC: number | null
  weatherCode: number | null
  conditionLabel: string
  icon: string
  windSpeedKph: number | null
  windDirectionDeg: number | null
  windDirection: CompassPoint | null
  windArrowGlyph: string | null
  precipitationMm: number | null
}

export interface DayForecast {
  /** Venue-local calendar day, `YYYY-MM-DD`. */
  date: string
  weatherCode: number
  conditionLabel: string
  icon: string
  tempMinC: number | null
  tempMaxC: number | null
  precipitationMm: number | null
  precipitationProbability: number | null
  windSpeedMaxKph: number | null
  windGustKph: number | null
  /** Daily dominant "from" direction. */
  windDirectionDeg: number | null
  windDirection: CompassPoint | null
  /** Every distinct hourly "from" sector in the local day. */
  windDirections: CompassPoint[]
  /**
   * Peak hourly wind speed per "from" sector (calm hours ignored). Direction
   * rules compare the selected sector against ITS OWN peak — never the daily
   * max from a different sector.
   */
  windSectorMaxKph: Partial<Record<CompassPoint, number>>
  windArrowRotation: number | null
  windArrowGlyph: string | null
}

// ── Rules ──────────────────────────────────────────────────────────────

export interface WeatherRuleLike {
  id: string
  name: string
  areaId?: string | null
  areaName?: string | null
  metric: WeatherMetric
  verdict: WeatherVerdict
  directions: string[]
  minSpeedKph: number | null
  maxSpeedKph: number | null
  minLeadHours: number
  isActive?: boolean
  sortOrder?: number
}

export interface WeatherRuleInput {
  name?: unknown
  areaId?: unknown
  metric?: unknown
  verdict?: unknown
  directions?: unknown
  minSpeedKph?: unknown
  maxSpeedKph?: unknown
  minLeadHours?: unknown
  isActive?: unknown
  sortOrder?: unknown
}

/**
 * Validation errors for one rule (empty = valid). Shared by the PUT route so
 * the UI and the database cannot disagree:
 *  - name is required (stored UPPERCASE)
 *  - metric + verdict must be known enum values
 *  - a WIND_DIRECTION rule needs at least one 16-point sector
 *  - min must not exceed max
 *  - lead hours is a non-negative integer
 */
export function validateWeatherRule(input: WeatherRuleInput): string[] {
  const errors: string[] = []
  if (typeof input.name !== 'string' || !input.name.trim()) errors.push('NAME IS REQUIRED')
  if (!WEATHER_METRICS.includes(input.metric as WeatherMetric)) errors.push('UNKNOWN METRIC')
  if (input.verdict !== 'GOOD' && input.verdict !== 'BAD') errors.push('VERDICT MUST BE GOOD OR BAD')

  if (Array.isArray(input.directions)) {
    const unknown = input.directions
      .map((d) => String(d).trim().toUpperCase())
      .filter((d) => d !== 'ALL' && d !== '*' && !COMPASS_POINTS.includes(d as CompassPoint))
    if (unknown.length > 0) errors.push(`UNKNOWN DIRECTION: ${unknown.join(', ')}`)
    if (input.metric === 'WIND_DIRECTION' && input.directions.length === 0) {
      errors.push('SELECT AT LEAST ONE WIND DIRECTION')
    }
  } else if (input.metric === 'WIND_DIRECTION') {
    errors.push('SELECT AT LEAST ONE WIND DIRECTION')
  }

  const min = optionalNumber(input.minSpeedKph)
  const max = optionalNumber(input.maxSpeedKph)
  if (min !== null && max !== null && min > max) errors.push('MINIMUM MUST NOT EXCEED MAXIMUM')
  if (min !== null && min < 0) errors.push('MINIMUM MUST NOT BE NEGATIVE')
  if (max !== null && max < 0) errors.push('MAXIMUM MUST NOT BE NEGATIVE')
  if (input.metric === 'WIND_SPEED' && min === null && max === null) {
    errors.push('WIND SPEED RULES NEED A MINIMUM OR MAXIMUM')
  }
  if (input.metric === 'PRECIPITATION' && min === null && max === null) {
    errors.push('RAIN RULES NEED A MINIMUM OR MAXIMUM')
  }

  const lead = optionalNumber(input.minLeadHours)
  if (lead !== null && (lead < 0 || !Number.isInteger(lead))) {
    errors.push('LEAD TIME MUST BE A WHOLE NUMBER OF HOURS')
  }
  return errors
}

function optionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function inRange(value: number | null | undefined, min: number | null, max: number | null): boolean {
  if (min === null && max === null) return true
  if (value === null || value === undefined || !Number.isFinite(value)) return false
  if (min !== null && value < min) return false
  if (max !== null && value > max) return false
  return true
}

interface SectorSpeed {
  point: CompassPoint
  speed: number
}

/**
 * The selected sectors that actually occurred in the day, each with its own
 * peak hourly speed. A wildcard (`ALL` / `*`) covers every observed sector.
 * A legacy cached payload without `windSectorMaxKph` falls back to the daily
 * max for the matching sector (never for a sector that did not occur).
 */
function sectorsForRule(day: DayForecast, directions: readonly string[]): SectorSpeed[] {
  const wildcard = directions.includes('ALL') || directions.includes('*')
  const selected = wildcard
    ? day.windDirections
    : directions
        .map((d) => d.trim().toUpperCase())
        .filter((d): d is CompassPoint => COMPASS_POINTS.includes(d as CompassPoint))
  const seen = new Set<CompassPoint>()
  const out: SectorSpeed[] = []
  for (const point of selected) {
    if (seen.has(point) || !day.windDirections.includes(point)) continue
    seen.add(point)
    const peak = day.windSectorMaxKph?.[point]
    out.push({
      point,
      speed: typeof peak === 'number' && Number.isFinite(peak) ? peak : (day.windSpeedMaxKph ?? 0),
    })
  }
  return out
}

export interface RuleEvaluation {
  rule: WeatherRuleLike
  matched: boolean
  /** Plain-English why (shown in the day detail + the notice body). */
  reason: string
  value: number | null
  unit: 'KM/H' | 'MM' | null
  /** True when the day is at least `minLeadHours` away. Alerts only. */
  leadSatisfied: boolean
}

/** Evaluate one rule against one day (lead time is exposed, not applied). */
export function evaluateRule(
  rule: WeatherRuleLike,
  day: DayForecast,
  options: { now?: Date; timezone?: string } = {},
): RuleEvaluation {
  const leadSatisfied = leadTimeSatisfied(rule, day, options.now, options.timezone)
  const directions = rule.directions ?? []
  const label = WEATHER_METRIC_LABELS[rule.metric]

  if (rule.metric === 'WIND_DIRECTION') {
    const sectors = sectorsForRule(day, directions)
    if (sectors.length === 0) {
      return {
        rule,
        matched: false,
        reason: `WIND NOT FROM ${directions.join('/') || '—'}`,
        value: day.windSpeedMaxKph,
        unit: 'KM/H',
        leadSatisfied,
      }
    }
    const bounded = rule.minSpeedKph !== null || rule.maxSpeedKph !== null
    const passing = bounded
      ? sectors.filter((s) => inRange(s.speed, rule.minSpeedKph, rule.maxSpeedKph))
      : sectors
    const matched = passing.length > 0
    const best = (matched ? passing : sectors).reduce((a, b) => (b.speed > a.speed ? b : a))
    const peakText = `${best.point} PEAK ${best.speed ?? '—'} KM/H`
    return {
      rule,
      matched,
      reason: matched
        ? bounded
          ? `${peakText} (${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')})`
          : `WIND FROM ${best.point}`
        : `${peakText} OUTSIDE ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')}`,
      value: best.speed,
      unit: 'KM/H',
      leadSatisfied,
    }
  }

  if (rule.metric === 'WIND_SPEED') {
    // With no sector filter this is the day's maximum. With a sector filter,
    // the speed is that sector's own peak — the same hourly sample the sector
    // came from — so "SW at 30" can never be satisfied by an NW gust.
    if (directions.length === 0) {
      const speedHit = inRange(day.windSpeedMaxKph, rule.minSpeedKph, rule.maxSpeedKph)
      return {
        rule,
        matched: speedHit,
        reason: speedHit
          ? `DAY MAX ${day.windSpeedMaxKph ?? '—'} KM/H (${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')})`
          : `DAY MAX ${day.windSpeedMaxKph ?? '—'} KM/H OUTSIDE ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')}`,
        value: day.windSpeedMaxKph,
        unit: 'KM/H',
        leadSatisfied,
      }
    }
    const sectors = sectorsForRule(day, directions)
    if (sectors.length === 0) {
      return {
        rule,
        matched: false,
        reason: `WIND NOT FROM ${directions.join('/')}`,
        value: day.windSpeedMaxKph,
        unit: 'KM/H',
        leadSatisfied,
      }
    }
    const passing = sectors.filter((s) => inRange(s.speed, rule.minSpeedKph, rule.maxSpeedKph))
    const matched = passing.length > 0
    const best = (matched ? passing : sectors).reduce((a, b) => (b.speed > a.speed ? b : a))
    return {
      rule,
      matched,
      reason: matched
        ? `${best.point} PEAK ${best.speed ?? '—'} KM/H (${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')})`
        : `${best.point} PEAK ${best.speed ?? '—'} KM/H OUTSIDE ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')}`,
      value: best.speed,
      unit: 'KM/H',
      leadSatisfied,
    }
  }

  const mm = day.precipitationMm
  const rainHit = inRange(mm, rule.minSpeedKph, rule.maxSpeedKph)
  return {
    rule,
    matched: rainHit,
    reason: rainHit
      ? `RAIN ${mm ?? 0} MM (${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'MM')})`
      : `RAIN ${mm ?? '—'} MM OUTSIDE ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'MM')}`,
    value: mm,
    unit: 'MM',
    leadSatisfied,
  }
}

function rangeText(min: number | null, max: number | null, unit: string): string {
  if (min !== null && max !== null) return `${min}–${max} ${unit}`
  if (min !== null) return `≥ ${min} ${unit}`
  if (max !== null) return `≤ ${max} ${unit}`
  return `ANY ${unit}`
}

/**
 * Is the day at least `minLeadHours` away? A day start is resolved in the
 * venue timezone (DST-safe). Without `now` the answer is true, so a caller
 * that only renders a verdict is never penalised for not passing a clock.
 */
export function leadTimeSatisfied(
  rule: Pick<WeatherRuleLike, 'minLeadHours'>,
  day: DayForecast,
  now?: Date,
  timezone?: string,
): boolean {
  const hours = Number(rule.minLeadHours) || 0
  if (hours <= 0) return true
  if (!now) return true
  const start = zonedTimeToUtc(day.date, '00:00', timezone || 'Pacific/Auckland')
  return start.getTime() - now.getTime() >= hours * 60 * 60 * 1000
}

// ── Per-day summarisation (BAD wins, per-Area fallback) ────────────────

export interface AreaVerdict {
  areaId: string | null
  areaName: string | null
  verdict: WeatherVerdict | null
  rules: RuleEvaluation[]
  /** True when this Area had rules of its own but none matched. */
  usedFallback: boolean
}

export interface DaySummary {
  day: DayForecast
  /** Overall deck verdict. Null = no rules configured OR no rule matched. */
  verdict: WeatherVerdict | null
  /** Every matched rule (both GOOD and BAD) for the day detail. */
  rules: RuleEvaluation[]
  areas: AreaVerdict[]
  hasRules: boolean
}

function verdictOf(rules: RuleEvaluation[]): WeatherVerdict | null {
  if (rules.some((r) => r.rule.verdict === 'BAD')) return 'BAD'
  if (rules.some((r) => r.rule.verdict === 'GOOD')) return 'GOOD'
  return null
}

/**
 * Evaluate every active rule for one day.
 *
 * Deck scope: rules may target an Area. For each Area that has rules of its
 * own, only those rules apply; if none match, the venue-wide set (areaId null)
 * is the fallback. With no rules at all the verdict stays null — the UI must
 * show raw conditions only, never a guessed GOOD/BAD.
 */
export function evaluateDay(
  day: DayForecast,
  rules: readonly WeatherRuleLike[],
  options: { now?: Date; timezone?: string } = {},
): DaySummary {
  const active = rules.filter((r) => r.isActive !== false)
  const venueWide = active.filter((r) => !r.areaId)
  const byArea = new Map<string, WeatherRuleLike[]>()
  for (const rule of active) {
    if (!rule.areaId) continue
    const list = byArea.get(rule.areaId) ?? []
    list.push(rule)
    byArea.set(rule.areaId, list)
  }

  const areas: AreaVerdict[] = []
  const matched: RuleEvaluation[] = []

  if (byArea.size === 0) {
    if (venueWide.length > 0) {
      const evals = venueWide
        .map((rule) => evaluateRule(rule, day, options))
        .filter((e) => e.matched)
      matched.push(...evals)
      areas.push({
        areaId: null,
        areaName: null,
        verdict: verdictOf(evals),
        rules: evals,
        usedFallback: false,
      })
    }
  } else {
    for (const [areaId, areaRules] of byArea) {
      const own = areaRules
        .map((rule) => evaluateRule(rule, day, options))
        .filter((e) => e.matched)
      if (own.length > 0) {
        matched.push(...own)
        areas.push({
          areaId,
          areaName: own[0]?.rule.areaName ?? areaRules[0]?.areaName ?? null,
          verdict: verdictOf(own),
          rules: own,
          usedFallback: false,
        })
        continue
      }
      const fallback = venueWide
        .map((rule) => evaluateRule(rule, day, options))
        .filter((e) => e.matched)
      matched.push(...fallback)
      areas.push({
        areaId,
        areaName: areaRules[0]?.areaName ?? null,
        verdict: verdictOf(fallback),
        rules: fallback,
        usedFallback: true,
      })
    }
  }

  // De-duplicate a venue-wide rule that is both a fallback and (in a strange
  // mixed configuration) directly evaluated for more than one Area.
  const seen = new Set<string>()
  const uniqueMatched = matched.filter((e) => {
    if (seen.has(e.rule.id)) return false
    seen.add(e.rule.id)
    return true
  })

  return {
    day,
    verdict: verdictOf(uniqueMatched),
    rules: uniqueMatched,
    areas,
    hasRules: active.length > 0,
  }
}

// ── Labels / tones / gating ────────────────────────────────────────────

export function verdictTone(verdict: WeatherVerdict | null): string {
  if (verdict === 'BAD') return 'border-danger/50 text-danger'
  if (verdict === 'GOOD') return 'border-success/50 text-success'
  return 'border-grey-mid text-grey-light'
}

export function verdictLabel(verdict: WeatherVerdict | null): string {
  if (verdict === 'BAD') return 'DECK BAD'
  if (verdict === 'GOOD') return 'DECK GOOD'
  return 'NO VERDICT'
}

export function ruleScopeLabel(rule: Pick<WeatherRuleLike, 'areaId' | 'areaName'>): string {
  return rule.areaId ? (rule.areaName ?? 'AREA') : 'VENUE-WIDE'
}

/** One rule in plain English (rule editor + day detail). */
export function describeRule(rule: WeatherRuleLike): string {
  const bits: string[] = []
  if (rule.metric === 'WIND_DIRECTION') {
    bits.push(`WIND FROM ${rule.directions.join('/') || '—'}`)
    if (rule.minSpeedKph !== null || rule.maxSpeedKph !== null) {
      bits.push(rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H'))
    }
  } else if (rule.metric === 'WIND_SPEED') {
    bits.push(`WIND ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'KM/H')}`)
    if (rule.directions.length > 0) bits.push(`FROM ${rule.directions.join('/')}`)
  } else {
    bits.push(`RAIN ${rangeText(rule.minSpeedKph, rule.maxSpeedKph, 'MM')}`)
  }
  if (rule.minLeadHours > 0) bits.push(`${rule.minLeadHours}H LEAD`)
  return bits.join(' · ')
}

/** The module is invisible until a venue has coordinates AND weather is on. */
export function weatherModuleVisible(venue: {
  weatherEnabled?: boolean | null
  latitude?: number | null
  longitude?: number | null
}): boolean {
  return Boolean(
    venue.weatherEnabled &&
      typeof venue.latitude === 'number' &&
      typeof venue.longitude === 'number' &&
      Number.isFinite(venue.latitude) &&
      Number.isFinite(venue.longitude),
  )
}

/** "UPDATED 12 MIN AGO" / "UPDATED 2H AGO" for a stale-cache caption. */
export function formatUpdatedAgo(updatedAt: Date | string | null | undefined, now: Date = new Date()): string {
  if (!updatedAt) return 'NEVER UPDATED'
  const then = updatedAt instanceof Date ? updatedAt : new Date(updatedAt)
  if (Number.isNaN(then.getTime())) return 'NEVER UPDATED'
  const minutes = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60000))
  if (minutes < 1) return 'UPDATED JUST NOW'
  if (minutes < 60) return `UPDATED ${minutes} MIN AGO`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `UPDATED ${hours}H AGO`
  return `UPDATED ${Math.round(hours / 24)}D AGO`
}

// ── Venue-local day handling (DST-safe) ────────────────────────────────

/** The venue-local calendar day key for an instant. */
export function localDateKey(instant: Date | number, timezone: string): string {
  const date = instant instanceof Date ? instant : new Date(instant)
  const tz = timezone || 'Pacific/Auckland'
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = fmt.formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '01'
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Venue-local wall-clock parts for an instant (hour is 0–23). */
export function localTimeParts(
  instant: Date | number,
  timezone: string,
): { dateKey: string; hour: number; minute: number } {
  const date = instant instanceof Date ? instant : new Date(instant)
  const tz = timezone || 'Pacific/Auckland'
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10) % 24,
    minute: parseInt(get('minute'), 10),
  }
}

/**
 * Convert a venue-local wall-clock date + "HH:mm" into the UTC instant. The
 * offset is derived from the timezone database via Intl (iterated to settle on
 * the right side of a DST boundary), so this is correct at 02:00–03:00 on a
 * spring-forward/fall-back night.
 */
export function zonedTimeToUtc(dateKey: string, time: string, timezone: string): Date {
  const tz = timezone || 'Pacific/Auckland'
  const [y, m, d] = dateKey.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const target = Date.UTC(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0)
  let guess = target
  for (let i = 0; i < 4; i += 1) {
    const parts = localTimeParts(new Date(guess), tz)
    const [py, pm, pd] = parts.dateKey.split('-').map(Number)
    const asUtc = Date.UTC(py, pm - 1, pd, parts.hour, parts.minute, 0, 0)
    const delta = target - asUtc
    if (delta === 0) break
    guess += delta
  }
  return new Date(guess)
}

/** Days requested by the strip/API, clamped to the provider's 16-day window. */
export function clampForecastDays(days: number | null | undefined): number {
  if (!days || !Number.isFinite(days) || days <= 0) return DEFAULT_FORECAST_DAYS
  return Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.floor(days)))
}
