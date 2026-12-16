import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WeatherSettingsClient } from './WeatherSettingsClient'
import type { DayForecast } from '@/lib/weather'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const RULE = {
  id: 'r1',
  name: 'DECK BAD SW',
  areaId: null,
  areaName: null,
  metric: 'WIND_DIRECTION' as const,
  verdict: 'BAD' as const,
  directions: ['SW'],
  minSpeedKph: 30,
  maxSpeedKph: null,
  minLeadHours: 0,
  isActive: true,
  sortOrder: 0,
}

const DAY: DayForecast = {
  date: '2026-12-05',
  weatherCode: 3,
  conditionLabel: 'CLOUDY',
  icon: '☁',
  tempMinC: 12,
  tempMaxC: 21,
  precipitationMm: 0,
  precipitationProbability: 20,
  windSpeedMaxKph: 38,
  windGustKph: 52,
  windDirectionDeg: 225,
  windDirection: 'SW',
  windDirections: ['SW'],
  windSectorMaxKph: { SW: 38 },
  windArrowRotation: 45,
  windArrowGlyph: '↗',
}

function install(overrides: {
  rules?: unknown[]
  areas?: Array<{ id: string; name: string }>
  configured?: boolean
  canEdit?: boolean
  save?: { status: number; body: unknown }
  test?: { status: number; body: unknown }
} = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/admin/weather/rules/test')) {
      return jsonResponse(
        overrides.test?.body ?? { configured: true, stale: false, error: null, fetchedAt: '2026-12-05T00:00:00.000Z', days: [] },
        overrides.test?.status ?? 200,
      )
    }
    if (u.startsWith('/api/admin/weather/rules')) {
      if (init?.method === 'PUT') {
        return jsonResponse(
          overrides.save?.body ?? { rules: [RULE], areas: overrides.areas ?? [] },
          overrides.save?.status ?? 200,
        )
      }
      return jsonResponse({
        rules: overrides.rules ?? [RULE],
        areas: overrides.areas ?? [{ id: 'a1', name: 'DECK' }],
        canEdit: overrides.canEdit ?? true,
      })
    }
    if (u.startsWith('/api/admin/weather')) {
      return jsonResponse({
        configured: overrides.configured ?? true,
        stale: false,
        error: null,
        fetchedAt: '2026-12-05T00:00:00.000Z',
      })
    }
    return jsonResponse({})
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WeatherSettingsClient (rule editor)', () => {
  it('loads the saved rule and shows its plain-English summary', async () => {
    install()
    render(<WeatherSettingsClient venueId="v1" />)
    expect(await screen.findByDisplayValue('DECK BAD SW')).toBeInTheDocument()
    expect(screen.getByText(/DECK BAD SW · WIND FROM SW · ≥ 30 KM\/H/)).toBeInTheDocument()
  })

  it('adds a compass direction and saves the whole set', async () => {
    install()
    render(<WeatherSettingsClient venueId="v1" />)
    await screen.findByDisplayValue('DECK BAD SW')

    fireEvent.click(screen.getByRole('button', { name: 'NE' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE RULES' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url).startsWith('/api/admin/weather/rules') && (init as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.rules).toHaveLength(1)
      expect(body.rules[0]).toMatchObject({
        id: 'r1',
        name: 'DECK BAD SW',
        directions: ['SW', 'NE'],
        minSpeedKph: 30,
        verdict: 'BAD',
      })
    })
  })

  it('blocks the save when a direction rule has no directions selected', async () => {
    install({ rules: [{ ...RULE, directions: [], minSpeedKph: null }] })
    render(<WeatherSettingsClient venueId="v1" />)
    await screen.findByDisplayValue('DECK BAD SW')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE RULES' }))

    expect((await screen.findAllByText(/SELECT AT LEAST ONE WIND DIRECTION/)).length).toBeGreaterThan(0)
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).startsWith('/api/admin/weather/rules') && (init as RequestInit)?.method === 'PUT',
      ),
    ).toBe(false)
  })

  it('can save an empty rule set (removes every rule)', async () => {
    install({ rules: [] })
    render(<WeatherSettingsClient venueId="v1" />)
    await screen.findByText(/NO RULES/)

    fireEvent.click(screen.getByRole('button', { name: 'SAVE RULES' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url).startsWith('/api/admin/weather/rules') && (init as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put![1] as RequestInit).body)).rules).toEqual([])
    })
  })

  it('shows a location-not-set banner when the module is off', async () => {
    install({ configured: false })
    render(<WeatherSettingsClient venueId="v1" />)
    expect(await screen.findByText(/LOCATION NOT SET/)).toBeInTheDocument()
  })

  it('renders the read-only all-staff audience', async () => {
    install()
    render(<WeatherSettingsClient venueId="v1" />)
    expect(await screen.findByText(/ALL STAFF — ONE PINNED IMPORTANT IN-APP NOTICE/)).toBeInTheDocument()
  })
})

describe('WeatherSettingsClient (test against forecast)', () => {
  it('renders each day with its verdict and matched rule reason', async () => {
    install({
      test: {
        status: 200,
        body: {
          configured: true,
          stale: false,
          error: null,
          fetchedAt: '2026-12-05T00:00:00.000Z',
          days: [
            {
              day: DAY,
              verdict: 'BAD',
              rules: [{ rule: RULE, reason: 'WIND FROM SW · 30–38 KM/H' }],
            },
          ],
        },
      },
    })
    render(<WeatherSettingsClient venueId="v1" />)
    await screen.findByDisplayValue('DECK BAD SW')

    fireEvent.click(screen.getByRole('button', { name: 'TEST AGAINST FORECAST' }))

    expect(await screen.findByText('DECK BAD')).toBeInTheDocument()
    expect(screen.getByText(/DECK BAD SW: WIND FROM SW/)).toBeInTheDocument()
    expect(screen.getByText(/CLOUDY/)).toBeInTheDocument()
  })
})
