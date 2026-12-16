// ── Weather + deck outlook (#234) — server half ────────────────────────
//
// Open-Meteo is free and needs no API key. This file is the only place that
// talks to it. All rule evaluation stays in the Prisma-free `weather.ts`.
//
// Cache policy: one `WeatherCache` row per venue, valid for 30 minutes. A
// failed fetch NEVER empties the UI — the last cached payload is returned and
// flagged `stale`, and the venue's `weatherLastError` records why.

import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import {
  LOCATION_SOURCE_NESTED_SELECT,
  resolveVenueLocationSource,
  type LocationSourceVenueRow,
  type VenueLocationSourceContext,
} from '@/lib/location-source.server'
import {
  MAX_FORECAST_DAYS,
  WEATHER_CACHE_MINUTES,
  clampForecastDays,
  degreesToCompass,
  evaluateDay,
  localDateKey,
  weatherCondition,
  weatherModuleVisible,
  windArrowGlyph,
  windArrowRotation,
  zonedTimeToUtc,
  type CompassPoint,
  type CurrentConditions,
  type DayForecast,
  type DaySummary,
  type RuleEvaluation,
  type WeatherRuleLike,
} from '@/lib/weather'

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
const REQUEST_TIMEOUT_MS = 10_000

export type WeatherErrorCode = 'VENUE_NOT_FOUND' | 'PROVIDER_UNAVAILABLE' | 'BAD_PROVIDER_RESPONSE'

export class WeatherError extends Error {
  code: WeatherErrorCode
  constructor(code: WeatherErrorCode, message: string) {
    super(message)
    this.name = 'WeatherError'
    this.code = code
  }
}

export interface WeatherProviderDeps {
  fetchImpl?: typeof fetch
  now?: Date
  timeoutMs?: number
}

function fetchImplOf(deps?: WeatherProviderDeps): typeof fetch {
  return deps?.fetchImpl ?? fetch
}

async function getJson(url: string, deps?: WeatherProviderDeps): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps?.timeoutMs ?? REQUEST_TIMEOUT_MS)
  try {
    const res = await fetchImplOf(deps)(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) {
      throw new WeatherError('PROVIDER_UNAVAILABLE', `PROVIDER HTTP ${res.status}`)
    }
    return await res.json()
  } catch (error) {
    if (error instanceof WeatherError) throw error
    const message = error instanceof Error ? error.message : 'NETWORK ERROR'
    throw new WeatherError('PROVIDER_UNAVAILABLE', message.toUpperCase())
  } finally {
    clearTimeout(timer)
  }
}

// ── Geocoding ──────────────────────────────────────────────────────────

export interface GeocodeResult {
  id: number | null
  name: string
  region: string | null
  country: string | null
  latitude: number
  longitude: number
  timezone: string | null
  /** Display label, e.g. "AUCKLAND · AUCKLAND · NEW ZEALAND". */
  label: string
}

interface OpenMeteoGeocodeRow {
  id?: number
  name?: string
  admin1?: string
  country?: string
  latitude?: number
  longitude?: number
  timezone?: string
}

/** Map the Open-Meteo geocoding payload (tolerant of missing optional fields). */
export function mapGeocodeResults(payload: unknown): GeocodeResult[] {
  const rows =
    payload && typeof payload === 'object' && Array.isArray((payload as { results?: unknown }).results)
      ? ((payload as { results: unknown[] }).results as OpenMeteoGeocodeRow[])
      : []
  const out: GeocodeResult[] = []
  for (const row of rows) {
    if (
      typeof row.latitude !== 'number' ||
      typeof row.longitude !== 'number' ||
      !Number.isFinite(row.latitude) ||
      !Number.isFinite(row.longitude)
    ) {
      continue
    }
    const name = String(row.name ?? '').trim().toUpperCase()
    if (!name) continue
    const region = row.admin1 ? String(row.admin1).trim().toUpperCase() : null
    const country = row.country ? String(row.country).trim().toUpperCase() : null
    out.push({
      id: typeof row.id === 'number' ? row.id : null,
      name,
      region,
      country,
      latitude: row.latitude,
      longitude: row.longitude,
      timezone: row.timezone ?? null,
      label: [name, region, country].filter(Boolean).join(' · '),
    })
  }
  return out
}

export async function geocodeLocation(
  query: string,
  deps?: WeatherProviderDeps,
): Promise<GeocodeResult[]> {
  const q = query.trim()
  if (!q) return []
  const url = `${GEOCODE_URL}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`
  return mapGeocodeResults(await getJson(url, deps))
}

// ── Forecast ───────────────────────────────────────────────────────────

export interface WeatherPayload {
  provider: 'OPEN_METEO'
  timezone: string
  fetchedAt: string
  current: CurrentConditions | null
  days: DayForecast[]
}

interface OpenMeteoForecast {
  timezone?: string
  daily?: {
    time?: string[]
    weather_code?: (number | null)[]
    temperature_2m_max?: (number | null)[]
    temperature_2m_min?: (number | null)[]
    precipitation_sum?: (number | null)[]
    precipitation_probability_max?: (number | null)[]
    wind_speed_10m_max?: (number | null)[]
    wind_gusts_10m_max?: (number | null)[]
    wind_direction_10m_dominant?: (number | null)[]
  }
  hourly?: {
    time?: string[]
    wind_speed_10m?: (number | null)[]
    wind_direction_10m?: (number | null)[]
  }
  current?: {
    temperature_2m?: number | null
    weather_code?: number | null
    wind_speed_10m?: number | null
    wind_direction_10m?: number | null
    precipitation?: number | null
  }
}

function num(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function daySummaryFrom(
  date: string,
  index: number,
  data: OpenMeteoForecast,
  hourlyByDate: Map<string, { directions: CompassPoint[]; maxBySector: Partial<Record<CompassPoint, number>> }>,
): DayForecast {
  const daily = data.daily ?? {}
  const code = num(daily.weather_code?.[index])
  const condition = weatherCondition(code)
  const dominant = num(daily.wind_direction_10m_dominant?.[index])
  const direction = degreesToCompass(dominant)
  const hourly = hourlyByDate.get(date)
  const windDirections = hourly?.directions ?? (direction ? [direction] : [])
  return {
    date,
    weatherCode: code ?? -1,
    conditionLabel: condition.label,
    icon: condition.icon,
    tempMinC: num(daily.temperature_2m_min?.[index]),
    tempMaxC: num(daily.temperature_2m_max?.[index]),
    precipitationMm: num(daily.precipitation_sum?.[index]),
    precipitationProbability: num(daily.precipitation_probability_max?.[index]),
    windSpeedMaxKph: num(daily.wind_speed_10m_max?.[index]),
    windGustKph: num(daily.wind_gusts_10m_max?.[index]),
    windDirectionDeg: dominant,
    windDirection: direction,
    windDirections,
    windSectorMaxKph: hourly?.maxBySector ?? (direction ? { [direction]: num(daily.wind_speed_10m_max?.[index]) ?? 0 } : {}),
    windArrowRotation: dominant === null ? null : windArrowRotation(dominant),
    windArrowGlyph: windArrowGlyph(dominant),
  }
}

/** Map the Open-Meteo forecast (daily + hourly) into the app's payload shape. */
export function mapForecastPayload(
  payload: unknown,
  fallbackTimezone: string,
  fetchedAt: Date = new Date(),
): WeatherPayload {
  const data = (payload && typeof payload === 'object' ? payload : {}) as OpenMeteoForecast
  const timezone = data.timezone || fallbackTimezone
  const dailyTimes = data.daily?.time ?? []

  // Per-day distinct hourly "from" sectors. Hourly timestamps are already in
  // the requested timezone, so slicing the local date is correct (DST-safe).
  const hourlyByDate = new Map<
    string,
    { directions: CompassPoint[]; maxBySector: Partial<Record<CompassPoint, number>> }
  >()
  const hourlyTimes = data.hourly?.time ?? []
  const hourlySpeeds = data.hourly?.wind_speed_10m ?? []
  const hourlyDirections = data.hourly?.wind_direction_10m ?? []
  for (let i = 0; i < hourlyTimes.length; i += 1) {
    const time = hourlyTimes[i]
    if (typeof time !== 'string' || time.length < 10) continue
    const dayKey = time.slice(0, 10)
    const speed = num(hourlySpeeds[i])
    if (speed === null || speed < 2) continue // calm hours carry no useful sector
    const point = degreesToCompass(num(hourlyDirections[i]))
    if (!point) continue
    const bucket = hourlyByDate.get(dayKey) ?? { directions: [], maxBySector: {} }
    if (!bucket.directions.includes(point)) bucket.directions.push(point)
    bucket.maxBySector[point] = Math.max(bucket.maxBySector[point] ?? 0, speed)
    hourlyByDate.set(dayKey, bucket)
  }

  const days: DayForecast[] = dailyTimes
    .map((date, index) => (typeof date === 'string' ? daySummaryFrom(date, index, data, hourlyByDate) : null))
    .filter((d): d is DayForecast => d !== null)

  const currentCode = num(data.current?.weather_code)
  const currentCondition = weatherCondition(currentCode)
  const currentDirection = num(data.current?.wind_direction_10m)
  const current: CurrentConditions | null = data.current
    ? {
        tempC: num(data.current.temperature_2m),
        weatherCode: currentCode,
        conditionLabel: currentCondition.label,
        icon: currentCondition.icon,
        windSpeedKph: num(data.current.wind_speed_10m),
        windDirectionDeg: currentDirection,
        windDirection: degreesToCompass(currentDirection),
        windArrowGlyph: windArrowGlyph(currentDirection),
        precipitationMm: num(data.current.precipitation),
      }
    : null

  return {
    provider: 'OPEN_METEO',
    timezone,
    fetchedAt: fetchedAt.toISOString(),
    current,
    days,
  }
}

export async function fetchForecast(
  latitude: number,
  longitude: number,
  timezone: string,
  days: number,
  deps?: WeatherProviderDeps,
): Promise<WeatherPayload> {
  const forecastDays = clampForecastDays(days)
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant',
    hourly: 'wind_speed_10m,wind_direction_10m',
    current: 'temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,precipitation',
    timezone,
    forecast_days: String(forecastDays),
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
  })
  const payload = await getJson(`${FORECAST_URL}?${params.toString()}`, deps)
  const mapped = mapForecastPayload(payload, timezone, deps?.now ?? new Date())
  if (mapped.days.length === 0) {
    throw new WeatherError('BAD_PROVIDER_RESPONSE', 'FORECAST RETURNED NO DAYS')
  }
  return mapped
}

// ── Venue weather (cache + rules) ──────────────────────────────────────

export interface VenueWeatherVenue {
  id: string
  name: string
  timezone: string
  locationLabel: string | null
  latitude: number | null
  longitude: number | null
  weatherEnabled: boolean
  /** #423: coordinates/label inherited from a shared source venue. */
  sharedLocation?: boolean
  sharedLocationVenueId?: string | null
  sharedLocationVenueName?: string | null
}

export interface VenueWeatherResult {
  configured: boolean
  venue: VenueWeatherVenue
  fetchedAt: string | null
  expiresAt: string | null
  stale: boolean
  error: string | null
  current: CurrentConditions | null
  days: DaySummary[]
  /** Active rules, so the editor/test panel need one round trip. */
  rules: WeatherRuleLike[]
}

const VENUE_SELECT = {
  id: true,
  name: true,
  timezone: true,
  locationLabel: true,
  latitude: true,
  longitude: true,
  weatherEnabled: true,
  weatherLastFetchedAt: true,
  weatherLastError: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedLocationVenueId: true,
  sharedLocationVenue: { select: LOCATION_SOURCE_NESTED_SELECT },
} as const

function venueWeatherVenue(
  venue: {
    id: string
    name: string
    timezone: string
    locationLabel: string | null
    latitude: number | null
    longitude: number | null
    weatherEnabled: boolean
  },
  location?: VenueLocationSourceContext,
): VenueWeatherVenue {
  const shared = location?.shared === true
  return {
    id: venue.id,
    name: venue.name,
    timezone: venue.timezone,
    // #423: shared location = source latitude/longitude/locationLabel only;
    // timezone stays the consumer venue's and weatherEnabled stays local.
    locationLabel: location ? (shared ? location.locationLabel : venue.locationLabel) : venue.locationLabel,
    latitude: location ? (shared ? location.latitude : venue.latitude) : venue.latitude,
    longitude: location ? (shared ? location.longitude : venue.longitude) : venue.longitude,
    weatherEnabled: venue.weatherEnabled,
    ...(shared && location
      ? {
          sharedLocation: true,
          sharedLocationVenueId: location.sourceVenueId,
          sharedLocationVenueName: location.sourceVenueName,
        }
      : {}),
  }
}

export async function loadWeatherRules(venueId: string): Promise<WeatherRuleLike[]> {
  const rows = await prisma.weatherRule.findMany({
    where: { venueId, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    include: { area: { select: { name: true } } },
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    areaId: row.areaId,
    areaName: row.area?.name ?? null,
    metric: row.metric,
    verdict: row.verdict,
    directions: row.directions,
    minSpeedKph: row.minSpeedKph,
    maxSpeedKph: row.maxSpeedKph,
    minLeadHours: row.minLeadHours,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
  }))
}

function evaluatePayload(
  payload: WeatherPayload,
  rules: WeatherRuleLike[],
  days: number,
  now: Date,
): DaySummary[] {
  return payload.days
    .slice(0, clampForecastDays(days))
    .map((day) => evaluateDay(day, rules, { now, timezone: payload.timezone }))
}

/**
 * Read the venue's forecast, fetching from Open-Meteo when the cache is missing
 * or older than 30 minutes. A provider failure falls back to the cached
 * payload (flagged stale) rather than throwing, unless there is no cache.
 */
export async function getVenueWeather(
  venueId: string,
  options: { force?: boolean; days?: number } & WeatherProviderDeps = {},
): Promise<VenueWeatherResult> {
  const now = options.now ?? new Date()
  const days = clampForecastDays(options.days)
  const venue = await prisma.venue.findUnique({ where: { id: venueId }, select: VENUE_SELECT })
  if (!venue) {
    throw new WeatherError('VENUE_NOT_FOUND', 'VENUE NOT FOUND')
  }

  // Resolve the effective location (#423): own coordinates or a live shared
  // source. A broken share fails closed — configured:false with the reason,
  // never the receiver's stale own coordinates or cached forecast.
  const resolvedLocation = await resolveVenueLocationSource(venueId, {
    venue: venue as unknown as LocationSourceVenueRow,
  })
  if (!resolvedLocation.ok) {
    return {
      configured: false,
      venue: venueWeatherVenue({ ...venue, latitude: null, longitude: null, locationLabel: null }),
      fetchedAt: null,
      expiresAt: null,
      stale: false,
      error: resolvedLocation.error,
      current: null,
      days: [],
      rules: [],
    }
  }
  const location = resolvedLocation.context
  const effectiveLat = location.shared ? location.latitude : venue.latitude
  const effectiveLon = location.shared ? location.longitude : venue.longitude
  const info = venueWeatherVenue(venue, location)
  if (
    !weatherModuleVisible({
      weatherEnabled: venue.weatherEnabled,
      latitude: effectiveLat,
      longitude: effectiveLon,
    })
  ) {
    return {
      configured: false,
      venue: info,
      fetchedAt: null,
      expiresAt: null,
      stale: false,
      error: null,
      current: null,
      days: [],
      rules: [],
    }
  }

  const rules = await loadWeatherRules(venueId)
  const cache = await prisma.weatherCache.findUnique({ where: { venueId } })
  // A soft-deleted cache belongs to a previous location — never use it as a
  // fresh or a fallback forecast.
  const cachedPayload = cache && !cache.deletedAt ? parseCachedPayload(cache.payload) : null
  const cacheValid =
    cache &&
    cachedPayload !== null &&
    cache.expiresAt.getTime() > now.getTime() &&
    // A short old payload must not starve a later month-cell request.
    cachedPayload.days.length >= Math.min(days, MAX_FORECAST_DAYS)

  if (!options.force && cacheValid && cachedPayload) {
    return {
      configured: true,
      venue: info,
      fetchedAt: cache!.fetchedAt.toISOString(),
      expiresAt: cache!.expiresAt.toISOString(),
      stale: false,
      error: null,
      current: cachedPayload.current,
      days: evaluatePayload(cachedPayload, rules, days, now),
      rules,
    }
  }

  try {
    const payload = await fetchForecast(effectiveLat!, effectiveLon!, venue.timezone, MAX_FORECAST_DAYS, {
      fetchImpl: options.fetchImpl,
      now,
      timeoutMs: options.timeoutMs,
    })
    const fetchedAt = now
    const expiresAt = new Date(now.getTime() + WEATHER_CACHE_MINUTES * 60 * 1000)
    await prisma.weatherCache.upsert({
      where: { venueId },
      create: {
        venueId,
        fetchedAt,
        expiresAt,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
      update: {
        fetchedAt,
        expiresAt,
        payload: payload as unknown as Prisma.InputJsonValue,
        deletedAt: null,
      },
    })
    await prisma.venue.update({
      where: { id: venueId },
      data: { weatherLastFetchedAt: fetchedAt, weatherLastError: null },
    })
    return {
      configured: true,
      venue: info,
      fetchedAt: fetchedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      stale: false,
      error: null,
      current: payload.current,
      days: evaluatePayload(payload, rules, days, now),
      rules,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PROVIDER UNAVAILABLE'
    await prisma.venue
      .update({ where: { id: venueId }, data: { weatherLastError: message } })
      .catch(() => undefined)
    if (cachedPayload) {
      return {
        configured: true,
        venue: info,
        fetchedAt: cache!.fetchedAt.toISOString(),
        expiresAt: cache!.expiresAt.toISOString(),
        stale: true,
        error: message,
        current: cachedPayload.current,
        days: evaluatePayload(cachedPayload, rules, days, now),
        rules,
      }
    }
    if (error instanceof WeatherError) throw error
    throw new WeatherError('PROVIDER_UNAVAILABLE', message)
  }
}

function parseCachedPayload(value: unknown): WeatherPayload | null {
  if (!value || typeof value !== 'object') return null
  const payload = value as Partial<WeatherPayload>
  if (payload.provider !== 'OPEN_METEO' || !Array.isArray(payload.days) || payload.days.length === 0) {
    return null
  }
  return payload as WeatherPayload
}

// ── Alerting (one notice per rule per venue-local day) ─────────────────

export interface WeatherSyncResult {
  venueId: string
  configured: boolean
  stale: boolean
  error: string | null
  daysEvaluated: number
  alertsCreated: number
  alertsSkipped: number
  noticesCreated: number
}

function alertDate(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00.000Z`)
}

function alertReason(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const reason = (payload as { reason?: unknown }).reason
  return typeof reason === 'string' ? reason : null
}

function noticeBody(summary: DaySummary, evaluation: RuleEvaluation): string {
  const area = evaluation.rule.areaId ? (evaluation.rule.areaName ?? 'AREA') : 'VENUE-WIDE'
  const day = summary.day
  return [
    `RULE: ${evaluation.rule.name}`,
    `SCOPE: ${area}`,
    `DAY: ${day.date} · ${day.conditionLabel}`,
    `WHY: ${evaluation.reason}`,
    `WIND: ${day.windDirection ?? '—'} ${day.windSpeedMaxKph ?? '—'} KM/H${day.windGustKph !== null ? ` · GUST ${day.windGustKph} KM/H` : ''}`,
    `RAIN: ${day.precipitationProbability ?? 0}% · ${day.precipitationMm ?? 0} MM`,
    '',
    'SEE THE CALENDAR OR ROSTER FOR THE FULL FORECAST.',
  ].join('\n')
}

/**
 * Evaluate saved rules for one venue and raise one pinned IMPORTANT notice per
 * matching rule per day. Deduped by `(ruleId, date)` — a forecast refresh
 * updates the alert payload but never posts a second notice.
 */
export async function syncVenueWeather(
  venueId: string,
  options: { now?: Date; force?: boolean } & WeatherProviderDeps = {},
): Promise<WeatherSyncResult> {
  const now = options.now ?? new Date()
  const result = await getVenueWeather(venueId, { ...options, force: true })
  if (!result.configured) {
    return {
      venueId,
      // A fail-closed shared-source error is a failed check, not a quiet
      // "not configured" skip (cron counts configured+error as failed).
      configured: Boolean(result.error),
      stale: false,
      error: result.error,
      daysEvaluated: 0,
      alertsCreated: 0,
      alertsSkipped: 0,
      noticesCreated: 0,
    }
  }

  const todayKey = localDateKey(now, result.venue.timezone)
  const tomorrowDate = new Date(`${todayKey}T00:00:00.000Z`)
  tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1)
  const tomorrowKey = tomorrowDate.toISOString().slice(0, 10)
  let alertsCreated = 0
  let alertsSkipped = 0
  let noticesCreated = 0
  // Volume guard: only today + tomorrow raise alerts (matching the dashboard
  // ATTENTION scope), so a first sync cannot pin ten days of notices per rule.
  for (const summary of result.days) {
    if (summary.day.date !== todayKey && summary.day.date !== tomorrowKey) continue
    for (const evaluation of summary.rules) {
      if (!evaluation.leadSatisfied) continue
      const date = alertDate(summary.day.date)
      const windowStart = zonedTimeToUtc(summary.day.date, '00:00', result.venue.timezone)
      const nextDay = new Date(`${summary.day.date}T00:00:00.000Z`)
      nextDay.setUTCDate(nextDay.getUTCDate() + 1)
      const windowEnd = zonedTimeToUtc(nextDay.toISOString().slice(0, 10), '00:00', result.venue.timezone)
      const payload = {
        reason: evaluation.reason,
        value: evaluation.value,
        unit: evaluation.unit,
        day: summary.day,
      } as unknown as Prisma.InputJsonValue
      const title =
        evaluation.rule.verdict === 'BAD'
          ? `DECK BAD — ${summary.day.date}`
          : `DECK GOOD — ${summary.day.date}`
      const body = noticeBody(summary, evaluation)

      const existing = await prisma.weatherAlert.findUnique({
        where: { ruleId_date: { ruleId: evaluation.rule.id, date } },
        select: { id: true, deletedAt: true, noticeId: true, verdict: true, payload: true },
      })
      if (existing) {
        alertsSkipped += 1
        const unchanged =
          !existing.deletedAt &&
          existing.verdict === evaluation.rule.verdict &&
          alertReason(existing.payload) === evaluation.reason
        if (unchanged) continue

        // Flip the linked notice with the alert: a rule edited GOOD -> BAD must
        // never leave a stale "DECK GOOD" pinned. A missing notice is created;
        // a soft-deleted one is revived.
        let noticeId = existing.noticeId
        await prisma.$transaction(async (tx) => {
          if (noticeId) {
            await tx.notice.update({
              where: { id: noticeId },
              data: {
                title,
                body,
                endsAt: windowEnd,
                isActive: true,
                deletedAt: null,
              },
            })
          } else {
            const notice = await tx.notice.create({
              data: {
                venueId,
                departmentId: null,
                title,
                body,
                priority: 'IMPORTANT',
                pinned: true,
                requiresAck: false,
                isActive: true,
                endsAt: windowEnd,
              },
              select: { id: true },
            })
            noticeId = notice.id
            noticesCreated += 1
          }
          await tx.weatherAlert.update({
            where: { id: existing.id },
            data: {
              verdict: evaluation.rule.verdict,
              windowStart,
              windowEnd,
              payload,
              noticeId,
              status: 'OPEN',
              deletedAt: null,
            },
          })
        })
        continue
      }

      await prisma.$transaction(async (tx) => {
        const notice = await tx.notice.create({
          data: {
            venueId,
            departmentId: null,
            title,
            body,
            priority: 'IMPORTANT',
            pinned: true,
            requiresAck: false,
            isActive: true,
            endsAt: windowEnd,
          },
          select: { id: true },
        })
        await tx.weatherAlert.create({
          data: {
            venueId,
            ruleId: evaluation.rule.id,
            date,
            windowStart,
            windowEnd,
            verdict: evaluation.rule.verdict,
            payload,
            noticeId: notice.id,
            status: 'OPEN',
          },
        })
        return notice.id
      })
      alertsCreated += 1
      noticesCreated += 1
    }
  }

  return {
    venueId,
    configured: true,
    stale: result.stale,
    error: result.error,
    daysEvaluated: result.days.length,
    alertsCreated,
    alertsSkipped,
    noticesCreated,
  }
}

/** Hourly cron entry point — every enabled venue with coordinates. */
export async function runWeatherSync(
  options: { now?: Date; force?: boolean } & WeatherProviderDeps = {},
): Promise<WeatherSyncResult[]> {
  const venues = await prisma.venue.findMany({
    where: {
      deletedAt: null,
      weatherEnabled: true,
      OR: [
        { latitude: { not: null }, longitude: { not: null } },
        // Receivers with a shared LOCATION source are resolved inside
        // getVenueWeather (fail closed); own-coordinate venues stay unchanged.
        { sharedLocationVenueId: { not: null } },
      ],
    },
    select: { id: true },
  })

  const results: WeatherSyncResult[] = []
  for (const venue of venues) {
    try {
      results.push(await syncVenueWeather(venue.id, { ...options, force: true }))
    } catch (error) {
      results.push({
        venueId: venue.id,
        configured: true,
        stale: false,
        error: error instanceof Error ? error.message : 'WEATHER SYNC FAILED',
        daysEvaluated: 0,
        alertsCreated: 0,
        alertsSkipped: 0,
        noticesCreated: 0,
      })
    }
  }
  return results
}

/** YYYY-MM-DD requested or rejected (routes use this before touching the DB). */
export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}
