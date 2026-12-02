import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import {
  WeatherDayIcon,
  WeatherStrip,
  WeatherWeekStrip,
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
