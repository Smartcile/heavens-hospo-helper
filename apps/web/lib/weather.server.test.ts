import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

vi.mock('@hospo-ops/db', () => {
  const prisma = {
    venue: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    weatherCache: { findUnique: vi.fn(), upsert: vi.fn() },
    weatherRule: { findMany: vi.fn() },
    weatherAlert: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    notice: { create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
  return { prisma }
})

import { prisma } from '@hospo-ops/db'
import {
  fetchForecast,
  geocodeLocation,
  getVenueWeather,
  mapForecastPayload,
  mapGeocodeResults,
  runWeatherSync,
  syncVenueWeather,
  WeatherError,
} from './weather.server'

const db = prisma as unknown as {
  venue: { findUnique: Mock; findMany: Mock; update: Mock }
  weatherCache: { findUnique: Mock; upsert: Mock }
  weatherRule: { findMany: Mock }
  weatherAlert: { findUnique: Mock; update: Mock; create: Mock }
  notice: { create: Mock; update: Mock }
  $transaction: Mock
}

const NOW = new Date('2026-12-05T00:00:00Z') // 2026-12-05 13:00 NZDT

const VENUE = {
  id: 'v1',
  name: 'THE DECK',
  timezone: 'Pacific/Auckland',
  locationLabel: 'DEVONPORT',
  latitude: -36.827,
  longitude: 174.795,
  weatherEnabled: true,
  weatherLastFetchedAt: null,
  weatherLastError: null,
}

const RAW_FORECAST = {
  timezone: 'Pacific/Auckland',
  current: {
    temperature_2m: 18.4,
    weather_code: 1,
    wind_speed_10m: 22,
    wind_direction_10m: 225,
    precipitation: 0,
  },
  daily: {
    time: ['2026-12-05'],
    weather_code: [3],
    temperature_2m_max: [21.2],
    temperature_2m_min: [12.1],
    precipitation_sum: [0],
    precipitation_probability_max: [10],
    wind_speed_10m_max: [38],
    wind_gusts_10m_max: [52],
    wind_direction_10m_dominant: [225],
  },
  hourly: {
    time: ['2026-12-05T09:00', '2026-12-05T15:00', '2026-12-06T09:00'],
    wind_speed_10m: [20, 35, 5],
    wind_direction_10m: [225, 230, 20],
  },
}

function payload() {
  return mapForecastPayload(RAW_FORECAST, 'Pacific/Auckland', NOW)
}

function fetchJson(body: unknown, ok = true) {
  return vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 502,
    json: async () => body,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  db.venue.findUnique.mockResolvedValue(VENUE)
  db.venue.findMany.mockResolvedValue([{ id: 'v1' }])
  db.venue.update.mockResolvedValue(VENUE)
  db.weatherCache.findUnique.mockResolvedValue(null)
  db.weatherCache.upsert.mockResolvedValue({})
  db.weatherRule.findMany.mockResolvedValue([])
  db.weatherAlert.findUnique.mockReset()
  db.weatherAlert.findUnique.mockResolvedValue(null)
  db.weatherAlert.update.mockResolvedValue({})
  db.weatherAlert.create.mockResolvedValue({})
  db.notice.create.mockResolvedValue({ id: 'n1' })
  db.notice.update.mockResolvedValue({})
})

describe('mapGeocodeResults / geocodeLocation', () => {
  it('maps Open-Meteo geocoding rows into labelled results', () => {
    const results = mapGeocodeResults({
      results: [
        {
          id: 2192362,
          name: 'Devonport',
          admin1: 'Auckland',
          country: 'New Zealand',
          latitude: -36.8276,
          longitude: 174.7953,
          timezone: 'Pacific/Auckland',
        },
        { name: 'Broken row' }, // no coordinates â†’ dropped
      ],
    })
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      name: 'DEVONPORT',
      region: 'AUCKLAND',
      country: 'NEW ZEALAND',
      label: 'DEVONPORT \u00b7 AUCKLAND \u00b7 NEW ZEALAND',
      timezone: 'Pacific/Auckland',
    })
  })

  it('calls the geocoding endpoint and tolerates an empty payload', async () => {
    const fetchImpl = fetchJson({})
    expect(await geocodeLocation('Devonport', { fetchImpl })).toEqual([])
    expect(String(fetchImpl.mock.calls[0][0])).toContain('geocoding-api.open-meteo.com')
    expect(String(fetchImpl.mock.calls[0][0])).toContain('name=Devonport')
  })
})

describe('fetchForecast', () => {
  it('maps daily + hourly data, including hourly sectors and current conditions', async () => {
    const fetchImpl = fetchJson(RAW_FORECAST)
    const result = await fetchForecast(-36.827, 174.795, 'Pacific/Auckland', 7, {
      fetchImpl,
      now: NOW,
    })

    const url = String(fetchImpl.mock.calls[0][0])
    expect(url).toContain('api.open-meteo.com')
    expect(url).toContain('latitude=-36.827')
    expect(url).toContain('forecast_days=7')
    expect(url).toContain('timezone=Pacific%2FAuckland')

    expect(result.days).toHaveLength(1)
    expect(result.days[0]).toMatchObject({
      date: '2026-12-05',
      tempMinC: 12.1,
      tempMaxC: 21.2,
      windSpeedMaxKph: 38,
      windDirection: 'SW',
      conditionLabel: 'CLOUDY',
    })
    expect(result.days[0].windDirections).toEqual(['SW'])
    expect(result.days[0].windSectorMaxKph).toEqual({ SW: 35 })
    expect(result.current).toMatchObject({ tempC: 18.4, windDirection: 'SW' })
  })

  it('raises a typed error when the provider returns no days', async () => {
    const fetchImpl = fetchJson({ daily: { time: [] } })
    await expect(
      fetchForecast(-36.8, 174.7, 'Pacific/Auckland', 7, { fetchImpl }),
    ).rejects.toMatchObject({ code: 'BAD_PROVIDER_RESPONSE' })
  })

  it('raises a typed error on an HTTP failure', async () => {
    const fetchImpl = fetchJson({}, false)
    await expect(fetchForecast(-36.8, 174.7, 'Pacific/Auckland', 7, { fetchImpl })).rejects.toBeInstanceOf(
      WeatherError,
    )
  })
})

describe('getVenueWeather', () => {
  it('returns configured:false without fetching when the module is off', async () => {
    db.venue.findUnique.mockResolvedValue({ ...VENUE, weatherEnabled: false })
    const fetchImpl = vi.fn()
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl })
    expect(result.configured).toBe(false)
    expect(result.days).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(db.weatherCache.findUnique).not.toHaveBeenCalled()
  })

  it('serves a valid cache without calling the provider', async () => {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T23:40:00Z'),
      expiresAt: new Date('2026-12-05T00:10:00Z'),
      payload: payload(),
      deletedAt: null,
    })
    const fetchImpl = vi.fn()
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl, days: 1 })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.stale).toBe(false)
    expect(result.days).toHaveLength(1)
    expect(result.fetchedAt).toBe('2026-12-04T23:40:00.000Z')
  })

  it('fetches and writes the cache when the cache is missing or expired', async () => {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-05T00:00:00Z'),
      expiresAt: new Date('2026-12-04T23:00:00Z'), // expired
      payload: payload(),
      deletedAt: null,
    })
    const fetchImpl = fetchJson(RAW_FORECAST)
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl, days: 7 })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(db.weatherCache.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1' },
        update: expect.objectContaining({
          expiresAt: new Date('2026-12-05T00:30:00.000Z'),
        }),
      }),
    )
    expect(db.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ weatherLastError: null }) }),
    )
    expect(result.days).toHaveLength(1)
    expect(result.stale).toBe(false)
  })

  it('force ignores a valid cache', async () => {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T23:59:00Z'),
      expiresAt: new Date('2026-12-05T00:29:00Z'),
      payload: payload(),
      deletedAt: null,
    })
    const fetchImpl = fetchJson(RAW_FORECAST)
    await getVenueWeather('v1', { now: NOW, fetchImpl, force: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('never uses a soft-deleted cache — fresh or stale', async () => {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T20:00:00Z'),
      expiresAt: new Date('2026-12-04T20:30:00Z'),
      payload: payload(),
      deletedAt: new Date('2026-12-04T21:00:00Z'),
    })
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))

    await expect(getVenueWeather('v1', { now: NOW, fetchImpl })).rejects.toBeInstanceOf(WeatherError)
    await expect(syncVenueWeather('v1', { now: NOW, fetchImpl })).rejects.toBeInstanceOf(WeatherError)
    expect(db.notice.create).not.toHaveBeenCalled()
  })

  it('falls back to the stale cache when the provider fails', async () => {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T20:00:00Z'),
      expiresAt: new Date('2026-12-04T20:30:00Z'),
      payload: payload(),
      deletedAt: null,
    })
    const fetchImpl = vi.fn().mockRejectedValue(new Error('socket hang up'))
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl })

    expect(result.stale).toBe(true)
    expect(result.error).toContain('SOCKET HANG UP')
    expect(result.days).toHaveLength(1)
    expect(db.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ weatherLastError: 'SOCKET HANG UP' }) }),
    )
  })

  it('throws when there is no cache to fall back to', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(getVenueWeather('v1', { now: NOW, fetchImpl })).rejects.toBeInstanceOf(WeatherError)
  })
})

describe('syncVenueWeather', () => {
  const BAD_RULE = {
    id: 'r1',
    name: 'DECK BAD SW',
    areaId: null,
    area: null,
    metric: 'WIND_DIRECTION',
    verdict: 'BAD',
    directions: ['SW'],
    minSpeedKph: 30,
    maxSpeedKph: null,
    minLeadHours: 0,
    isActive: true,
    sortOrder: 0,
  }

  function cached() {
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T23:40:00Z'),
      expiresAt: new Date('2026-12-05T00:10:00Z'),
      payload: payload(),
      deletedAt: null,
    })
  }

  it('raises exactly one pinned IMPORTANT notice for a matching rule', async () => {
    cached()
    db.weatherRule.findMany.mockResolvedValue([BAD_RULE])
    const result = await syncVenueWeather('v1', { now: NOW, fetchImpl: fetchJson(RAW_FORECAST) })

    expect(result.alertsCreated).toBe(1)
    expect(result.noticesCreated).toBe(1)
    expect(db.notice.create).toHaveBeenCalledTimes(1)
    const notice = db.notice.create.mock.calls[0][0].data
    expect(notice).toMatchObject({
      venueId: 'v1',
      priority: 'IMPORTANT',
      pinned: true,
      requiresAck: false,
      departmentId: null,
    })
    expect(notice.title).toContain('DECK BAD')
    expect(notice.body).toContain('DECK BAD SW')
    expect(notice.body).toContain('2026-12-05')
    // Pinned only for the day it describes (venue-local midnight window end).
    expect(notice.endsAt).toEqual(new Date('2026-12-05T11:00:00.000Z'))
    expect(db.weatherAlert.create).toHaveBeenCalledTimes(1)
  })

  it('only raises notices for today and tomorrow', async () => {
    const threeDays = {
      ...RAW_FORECAST,
      daily: {
        ...RAW_FORECAST.daily,
        time: ['2026-12-05', '2026-12-06', '2026-12-07'],
        weather_code: [3, 3, 3],
        temperature_2m_max: [21.2, 21, 20],
        temperature_2m_min: [12.1, 12, 11],
        precipitation_sum: [0, 0, 0],
        precipitation_probability_max: [10, 10, 10],
        wind_speed_10m_max: [38, 38, 38],
        wind_gusts_10m_max: [52, 52, 52],
        wind_direction_10m_dominant: [225, 225, 225],
      },
      hourly: {
        ...RAW_FORECAST.hourly,
        wind_speed_10m: [20, 35, 1], // 06 Dec's NNE hour is calm
      },
    }
    db.weatherCache.findUnique.mockResolvedValue({
      fetchedAt: new Date('2026-12-04T23:40:00Z'),
      expiresAt: new Date('2026-12-05T00:10:00Z'),
      payload: mapForecastPayload(threeDays, 'Pacific/Auckland', NOW),
      deletedAt: null,
    })
    db.weatherRule.findMany.mockResolvedValue([BAD_RULE])
    const result = await syncVenueWeather('v1', { now: NOW, fetchImpl: fetchJson(threeDays) })

    // 2026-12-07 is outside the today/tomorrow window.
    expect(result.daysEvaluated).toBe(3)
    expect(result.alertsCreated).toBe(2)
    expect(db.notice.create).toHaveBeenCalledTimes(2)
  })

  it('flips the linked notice when an existing alert changes verdict', async () => {
    cached()
    db.weatherRule.findMany.mockResolvedValue([BAD_RULE])
    db.weatherAlert.findUnique.mockResolvedValue({
      id: 'a1',
      deletedAt: null,
      noticeId: 'n1',
      verdict: 'GOOD',
      payload: { reason: 'WIND FROM SW' },
    })

    const result = await syncVenueWeather('v1', { now: NOW, fetchImpl: fetchJson(RAW_FORECAST) })

    expect(result.noticesCreated).toBe(0)
    expect(db.notice.create).not.toHaveBeenCalled()
    expect(db.notice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n1' },
        data: expect.objectContaining({ title: expect.stringContaining('DECK BAD') }),
      }),
    )
    expect(db.weatherAlert.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'a1' },
        data: expect.objectContaining({ verdict: 'BAD' }),
      }),
    )
  })

  it('does not post a second notice when the (ruleId, date) alert already exists', async () => {
    cached()
    db.weatherRule.findMany.mockResolvedValue([BAD_RULE])
    db.weatherAlert.findUnique.mockResolvedValue({ id: 'a1', deletedAt: null, noticeId: 'n1' })

    const result = await syncVenueWeather('v1', { now: NOW, fetchImpl: fetchJson(RAW_FORECAST) })

    expect(result.alertsCreated).toBe(0)
    expect(result.alertsSkipped).toBe(1)
    expect(db.notice.create).not.toHaveBeenCalled()
    expect(db.weatherAlert.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'a1' } }),
    )
  })

  it('skips matching rules whose lead time is not satisfied', async () => {
    cached()
    db.weatherRule.findMany.mockResolvedValue([{ ...BAD_RULE, minLeadHours: 48 }])
    const result = await syncVenueWeather('v1', { now: NOW, fetchImpl: fetchJson(RAW_FORECAST) })
    expect(result.alertsCreated).toBe(0)
    expect(db.notice.create).not.toHaveBeenCalled()
  })
})

describe('runWeatherSync', () => {
  it('checks only enabled venues with coordinates and never throws per venue', async () => {
    db.weatherRule.findMany.mockResolvedValue([])
    db.weatherCache.findUnique.mockResolvedValue(null)
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    const results = await runWeatherSync({ now: NOW, fetchImpl })

    expect(db.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          weatherEnabled: true,
          OR: expect.arrayContaining([
            expect.objectContaining({ latitude: { not: null } }),
            expect.objectContaining({ sharedLocationVenueId: { not: null } }),
          ]),
        }),
      }),
    )
    expect(results).toHaveLength(1)
    expect(results[0].error).toContain('OFFLINE')
  })
})

describe('shared location source (#423)', () => {
  const SOURCE = {
    id: 'v2',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { location: true },
    sharedLocationVenueId: null,
    latitude: -36.827,
    longitude: 174.795,
    locationLabel: 'DEVONPORT · AUCKLAND',
  }
  const sharedVenue = (overrides: Record<string, unknown> = {}) => ({
    ...VENUE,
    latitude: null,
    longitude: null,
    locationLabel: null,
    sharingEnabled: true,
    sharingScopes: { location: true },
    sharedLocationVenueId: 'v2',
    sharedLocationVenue: SOURCE,
    ...overrides,
  })

  it('fetches the forecast with the source coordinates and uses the source label, keeping the consumer timezone', async () => {
    db.venue.findUnique.mockResolvedValue(sharedVenue())
    const fetchImpl = fetchJson(RAW_FORECAST)
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl, days: 1 })
    expect(result.configured).toBe(true)
    expect(result.venue).toMatchObject({
      id: 'v1',
      locationLabel: 'DEVONPORT · AUCKLAND',
      latitude: -36.827,
      longitude: 174.795,
      timezone: 'Pacific/Auckland',
      sharedLocation: true,
      sharedLocationVenueName: 'SOURCE VENUE',
    })
    const url = String(fetchImpl.mock.calls[0][0])
    expect(url).toContain('latitude=-36.827')
    expect(url).toContain('longitude=174.795')
  })

  it('fails closed when the source is missing, inactive or has not enabled LOCATION (legacy null = OFF)', async () => {
    for (const source of [
      null,
      { ...SOURCE, isActive: false },
      { ...SOURCE, sharingEnabled: false },
      { ...SOURCE, sharingScopes: null },
      { ...SOURCE, sharingScopes: { location: false } },
      { ...SOURCE, sharedLocationVenueId: 'v9' },
    ]) {
      db.venue.findUnique.mockResolvedValue(sharedVenue({ sharedLocationVenue: source }))
      const fetchImpl = vi.fn()
      const result = await getVenueWeather('v1', { now: NOW, fetchImpl })
      expect(result.configured).toBe(false)
      expect(result.error).toBeTruthy()
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(db.weatherCache.findUnique).not.toHaveBeenCalled()
    }
  })

  it('fails closed when the consumer sharing master gate is off', async () => {
    db.venue.findUnique.mockResolvedValue(sharedVenue({ sharingEnabled: false }))
    const fetchImpl = vi.fn()
    const result = await getVenueWeather('v1', { now: NOW, fetchImpl })
    expect(result.configured).toBe(false)
    expect(result.error).toContain('SHARING IS OFF')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('runWeatherSync includes shared-location receivers and reports a broken share as failed', async () => {
    db.venue.findMany.mockResolvedValue([{ id: 'v1' }, { id: 'v2' }])
    db.venue.findUnique.mockResolvedValue(sharedVenue())
    db.weatherRule.findMany.mockResolvedValue([])
    db.weatherCache.findUnique.mockResolvedValue(null)
    const fetchImpl = fetchJson(RAW_FORECAST)
    const results = await runWeatherSync({ now: NOW, fetchImpl })
    expect(results).toHaveLength(2)
    expect(results.every((r) => r.configured)).toBe(true)
    expect(fetchImpl).toHaveBeenCalled()
    expect(db.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            expect.objectContaining({ sharedLocationVenueId: { not: null } }),
          ]),
        }),
      }),
    )

    db.venue.findMany.mockResolvedValue([{ id: 'v1' }])
    db.venue.findUnique.mockResolvedValue(
      sharedVenue({ sharedLocationVenue: { ...SOURCE, sharingScopes: null } }),
    )
    const failed = await runWeatherSync({ now: NOW, fetchImpl: vi.fn() })
    expect(failed).toHaveLength(1)
    expect(failed[0].configured).toBe(true)
    expect(failed[0].error).toContain('NOT SHARING LOCATION')
  })
})

