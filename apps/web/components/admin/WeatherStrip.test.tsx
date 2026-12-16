import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import {
  WeatherDayIcon,
  WeatherStrip,
  WeatherWeekStrip,
  useWeatherForecast,
  type WeatherStripData,
  type WeatherStripDay,
} from './WeatherStrip'
import type { DayForecast } from '@/lib/weather'

function forecast(overrides: Partial<DayForecast> = {}): DayForecast {
  return {
    date: '2026-12-05',
    weatherCode: 3,
    conditionLabel: 'CLOUDY',
    icon: '☁',
    tempMinC: 12,
    tempMaxC: 21,
    precipitationMm: 0,
    precipitationProbability: 25,
    windSpeedMaxKph: 38,
    windGustKph: 52,
    windDirectionDeg: 225,
    windDirection: 'SW',
    windDirections: ['SW'],
    windSectorMaxKph: { SW: 38 },
    windArrowRotation: 45,
    windArrowGlyph: '↗',
    ...overrides,
  }
}

function stripDay(overrides: Partial<WeatherStripDay> = {}): WeatherStripDay {
  return { day: forecast(), verdict: 'BAD', rules: [], ...overrides }
}

function data(days: WeatherStripDay[] = [stripDay()]): WeatherStripData {
  return {
    configured: true,
    venue: { name: 'THE DECK', timezone: 'Pacific/Auckland', locationLabel: 'DEVONPORT' },
    fetchedAt: '2026-12-05T00:00:00.000Z',
    stale: false,
    error: null,
    current: null,
    days,
  }
}

describe('WeatherStrip (calendar + worker)', () => {
  it('renders nothing with no weather data', () => {
    const { container } = render(<WeatherStrip weather={null} day="2026-12-05" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders the condition, min/max, rain, wind and deck verdict', () => {
    render(<WeatherStrip weather={data()} day="2026-12-05" />)
    expect(screen.getByText('CLOUDY')).toBeInTheDocument()
    expect(screen.getByText('12°/21°C')).toBeInTheDocument()
    expect(screen.getByText('RAIN 25%')).toBeInTheDocument()
    expect(screen.getByText(/SW 38 KM\/H/)).toBeInTheDocument()
    expect(screen.getByText('DECK BAD')).toHaveClass('text-danger')
  })

  it('hides when the selected day has no forecast', () => {
    const { container } = render(<WeatherStrip weather={data()} day="2026-12-06" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('never shows a verdict chip when there are no rules', () => {
    render(<WeatherStrip weather={data([stripDay({ verdict: null })])} day="2026-12-05" />)
    expect(screen.queryByText('DECK BAD')).not.toBeInTheDocument()
    expect(screen.queryByText('DECK GOOD')).not.toBeInTheDocument()
  })
})

describe('WeatherDayIcon', () => {
  it('shows the condition glyph and a deck marker', () => {
    render(<WeatherDayIcon summary={stripDay()} />)
    expect(screen.getByLabelText('CLOUDY, DECK BAD')).toHaveTextContent('☁')
  })

  it('renders nothing without a forecast day', () => {
    const { container } = render(<WeatherDayIcon summary={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})

function HookHarness({ url, venueId, days }: { url: string; venueId?: string; days?: number }) {
  const { weather, loading } = useWeatherForecast(url, { venueId, days })
  return (
    <div data-testid="hook-state">
      {loading ? 'LOADING' : weather ? `OK ${weather.days.length}` : 'HIDDEN'}
    </div>
  )
}

describe('useWeatherForecast', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('requests the venue + days and exposes a configured payload', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => data(),
    } as Response)
    render(<HookHarness url="/api/admin/weather" venueId="v1" days={16} />)

    await waitFor(() => expect(screen.getByTestId('hook-state')).toHaveTextContent('OK 1'))
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('/api/admin/weather?')
    expect(url).toContain('venueId=v1')
    expect(url).toContain('days=16')
  })

  it('hides the module when the API says unconfigured', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ...data(), configured: false }) } as Response)
    render(<HookHarness url="/api/admin/weather" venueId="v1" />)
    await waitFor(() => expect(screen.getByTestId('hook-state')).toHaveTextContent('HIDDEN'))
  })

  it('fails closed on a network/HTTP error', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: 'offline' }) } as Response)
    render(<HookHarness url="/api/worker/weather" />)
    await waitFor(() => expect(screen.getByTestId('hook-state')).toHaveTextContent('HIDDEN'))
  })
})

describe('WeatherWeekStrip (roster)', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03']

  it('renders one column per displayed day with wind + deck badges', () => {
    const weather = data([
      stripDay({ day: forecast({ date: '2026-12-01' }), verdict: 'BAD' }),
      stripDay({ day: forecast({ date: '2026-12-02' }), verdict: null }),
      stripDay({ day: forecast({ date: '2026-12-03' }), verdict: 'GOOD' }),
    ])
    render(<WeatherWeekStrip weather={weather} days={days} todayKey="2026-12-02" />)
    expect(screen.getByText('DECK BAD')).toBeInTheDocument()
    expect(screen.getByText('DECK GOOD')).toBeInTheDocument()
    expect(screen.getAllByText(/SW 38 KM\/H/)).toHaveLength(3)
    expect(screen.getByText('WEATHER · DEVONPORT')).toBeInTheDocument()
  })

  it('renders nothing when unconfigured', () => {
    const { container } = render(
      <WeatherWeekStrip weather={{ ...data(), configured: false }} days={days} />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('WeatherWeekStrip aligned mode', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03']

  it('renders a gutter cell and one cell per day using the host grid template', () => {
    const weather = data([
      stripDay({ day: forecast({ date: '2026-12-01', tempMinC: 10, tempMaxC: 20 }), verdict: 'BAD' }),
      stripDay({ day: forecast({ date: '2026-12-02', tempMinC: 11, tempMaxC: 21 }), verdict: null }),
    ])
    const { container } = render(
      <WeatherWeekStrip
        weather={weather}
        days={days}
        todayKey="2026-12-02"
        nameColumnWidth={220}
        minDayColumnWidth={140}
      />,
    )

    const root = container.firstElementChild as HTMLElement
    expect(root.style.gridColumn).toBe('1 / -1')
    // Non-sticky first grid row so the sticky day headers keep top-0 (#446).
    expect(root.className).not.toContain('sticky')

    const grid = root.firstElementChild as HTMLElement
    expect(grid.className).toContain('grid')
    expect(grid.style.gridTemplateColumns).toBe('220px repeat(3, minmax(140px, 1fr))')
    expect(grid.style.minWidth).toBe('640px')

    const cells = Array.from(grid.children) as HTMLElement[]
    expect(cells).toHaveLength(4)
    expect(cells[0].textContent).toContain('WEATHER · DEVONPORT')
    // One cell per displayed day in order; out-of-forecast days show —.
    expect(cells[1].textContent).toContain('10°/20°C')
    expect(cells[2].textContent).toContain('11°/21°C')
    expect(cells[3].textContent).toContain('—')
  })

  it('hides when unconfigured or when there is no forecast data', () => {
    const { container, rerender } = render(
      <WeatherWeekStrip
        weather={{ ...data(), configured: false }}
        days={days}
        nameColumnWidth={220}
        minDayColumnWidth={140}
      />,
    )
    expect(container).toBeEmptyDOMElement()
    rerender(
      <WeatherWeekStrip
        weather={data([])}
        days={days}
        nameColumnWidth={220}
        minDayColumnWidth={140}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})
