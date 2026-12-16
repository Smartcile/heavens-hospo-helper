'use client'

// Shared weather surfaces (#234). The module is invisible unless the API says
// `configured` (coordinates saved + WEATHER enabled), and a failed fetch simply
// renders nothing — weather never blocks a calendar/roster.

import { useEffect, useState } from 'react'
import {
  COMPASS_LABELS,
  formatUpdatedAgo,
  verdictLabel,
  verdictTone,
  type CompassPoint,
  type DayForecast,
  type WeatherVerdict,
} from '@/lib/weather'

export interface WeatherStripRule {
  rule: { id: string; name: string; verdict: WeatherVerdict; areaName?: string | null }
  reason: string
}

export interface WeatherStripDay {
  day: DayForecast
  verdict: WeatherVerdict | null
  rules?: WeatherStripRule[]
}

export interface WeatherStripData {
  configured: boolean
  /** Venue-local today, when the API supplies it (worker strip). */
  today?: string
  venue: { name: string; timezone: string; locationLabel?: string | null }
  fetchedAt: string | null
  stale: boolean
  error: string | null
  current: {
    tempC: number | null
    conditionLabel: string
    icon: string
    windSpeedKph: number | null
    windDirection: CompassPoint | null
    windArrowGlyph: string | null
  } | null
  days: WeatherStripDay[]
}

/** Fetch the forecast once for a page. Returns null until loaded / on failure. */
export function useWeatherForecast(
  url: string,
  params: { venueId?: string | null; days?: number },
): { weather: WeatherStripData | null; loading: boolean } {
  const [weather, setWeather] = useState<WeatherStripData | null>(null)
  const [loading, setLoading] = useState(false)
  const venueId = params.venueId ?? ''
  const days = params.days ?? 10

  useEffect(() => {
    let cancelled = false
    if (!url) return () => { cancelled = true }
    setLoading(true)
    const query = new URLSearchParams()
    if (venueId) query.set('venueId', venueId)
    query.set('days', String(days))
    fetch(`${url}?${query.toString()}`)
      .then(async (res) => {
        if (!res.ok) return null
        return (await res.json()) as WeatherStripData
      })
      .then((data) => {
        if (cancelled) return
        setWeather(data && data.configured ? data : null)
        setLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setWeather(null)
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [url, venueId, days])

  return { weather, loading }
}

function windTitle(day: DayForecast): string {
  if (!day.windDirection) return 'WIND DIRECTION UNKNOWN'
  return `WIND FROM ${COMPASS_LABELS[day.windDirection]} — ARROW POINTS WHERE IT BLOWS TO`
}

function tempRange(day: DayForecast): string {
  const min = day.tempMinC === null ? '—' : `${Math.round(day.tempMinC)}°`
  const max = day.tempMaxC === null ? '—' : `${Math.round(day.tempMaxC)}°`
  return `${min}/${max}C`
}

function shortDay(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00.000Z`)
  return d.toLocaleDateString('en-NZ', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).toUpperCase()
}

/**
 * Compact selected-day strip: condition, min/max, rain chance, wind arrow +
 * compass + km/h and the deck chip. Renders nothing when unconfigured or when
 * the chosen day has no forecast.
 */
export function WeatherStrip({
  weather,
  day,
  label,
  className = '',
}: {
  weather: WeatherStripData | null
  day: string
  label?: string
  className?: string
}) {
  if (!weather || !weather.configured) return null
  const summary = weather.days.find((d) => d.day.date === day)
  if (!summary) return null
  const fc = summary.day
  return (
    <div
      className={`border border-grey-mid bg-grey-dark/40 px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 ${className}`}
    >
      <span className="font-mono text-xs uppercase tracking-wider text-grey-light">
        {label ?? shortDay(fc.date)}
      </span>
      <span className="font-mono text-sm text-white" title={fc.conditionLabel}>
        <span aria-hidden="true">{fc.icon}</span>{' '}
        <span className="text-xs uppercase">{fc.conditionLabel}</span>
      </span>
      <span className="font-mono text-xs text-white">{tempRange(fc)}</span>
      {weather.days[0]?.day.date === fc.date && weather.current?.tempC !== null && weather.current?.tempC !== undefined && (
        <span className="font-mono text-xs text-success">
          NOW {Math.round(weather.current.tempC)}°C
        </span>
      )}
      <span className="font-mono text-xs text-grey-light">
        RAIN {fc.precipitationProbability ?? 0}%
      </span>
      <span className="font-mono text-xs text-grey-light" title={windTitle(fc)}>
        <span className="text-white" aria-hidden="true">{fc.windArrowGlyph ?? '·'}</span>{' '}
        {fc.windDirection ?? '—'} {fc.windSpeedMaxKph === null ? '—' : Math.round(fc.windSpeedMaxKph)} KM/H
      </span>
      {summary.verdict && (
        <span
          className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${verdictTone(summary.verdict)}`}
          title={summary.rules?.map((r) => `${r.rule.name}: ${r.reason}`).join('\n')}
        >
          {verdictLabel(summary.verdict)}
        </span>
      )}
      <span className="font-mono text-2xs uppercase text-grey-light ml-auto">
        {weather.stale ? `CACHED — ${formatUpdatedAgo(weather.fetchedAt)}` : `WIND FROM COMPASS · ARROW POINTS WHERE IT BLOWS`}
      </span>
    </div>
  )
}

/** Month-cell condition icon; quiet and small so it never crowds shifts. */
export function WeatherDayIcon({ summary }: { summary: WeatherStripDay | undefined }) {
  if (!summary) return null
  return (
    <span
      className="font-mono text-2xs text-grey-light"
      title={`${summary.day.conditionLabel} · ${tempRange(summary.day)}${summary.verdict ? ` · ${verdictLabel(summary.verdict)}` : ''}`}
      aria-label={`${summary.day.conditionLabel}${summary.verdict ? `, ${verdictLabel(summary.verdict)}` : ''}`}
    >
      {summary.day.icon}
      {summary.verdict && (
        <span className={summary.verdict === 'BAD' ? 'text-danger' : 'text-success'}>
          {summary.verdict === 'BAD' ? '!' : '✓'}
        </span>
      )}
    </span>
  )
}

/**
 * Roster week strip: one mini column per displayed day, with the wind badge and
 * deck chip. This is the "same strip in the week header" view.
 */
export function WeatherWeekStrip({
  weather,
  days,
  todayKey,
  nameColumnWidth,
  minDayColumnWidth,
}: {
  weather: WeatherStripData | null
  days: string[]
  todayKey?: string
  /**
   * Aligned mode (#446): width (px) of the leading staff-name/team gutter cell.
   * When both column widths are supplied the strip renders as a full-width row
   * using the host grid's exact column template so each cell sits above its day.
   */
  nameColumnWidth?: number
  /** Aligned mode: minimum width (px) of each day column. */
  minDayColumnWidth?: number
}) {
  if (!weather || !weather.configured || weather.days.length === 0) return null

  const label = (
    <span className="font-mono text-xs uppercase tracking-wider text-grey-light">
      WEATHER{weather.venue.locationLabel ? ` · ${weather.venue.locationLabel}` : ''}
    </span>
  )
  const hint = (
    <span className="font-mono text-2xs uppercase text-grey-light">
      {weather.stale ? `CACHED — ${formatUpdatedAgo(weather.fetchedAt)}` : 'ARROW POINTS WHERE THE WIND BLOWS TO'}
    </span>
  )

  const renderDay = (key: string, aligned: boolean) => {
    const summary = weather.days.find((d) => d.day.date === key)
    const fc = summary?.day
    return (
      <div
        key={key}
        className={`px-2 py-1.5 border-r ${aligned ? 'border-b' : 'last:border-r-0'} border-grey-mid ${key === todayKey ? 'border-l-2 border-l-accent' : ''}`}
      >
        <div className="font-mono text-2xs uppercase text-grey-light">{shortDay(key)}</div>
        {fc ? (
          <>
            <div className="font-mono text-xs text-white">
              <span aria-hidden="true">{fc.icon}</span> {tempRange(fc)}
            </div>
            <div className="font-mono text-2xs text-grey-light" title={windTitle(fc)}>
              <span className="text-white" aria-hidden="true">{fc.windArrowGlyph ?? '·'}</span>{' '}
              {fc.windDirection ?? '—'} {fc.windSpeedMaxKph === null ? '—' : Math.round(fc.windSpeedMaxKph)} KM/H
            </div>
            <div className="font-mono text-2xs text-grey-light">RAIN {fc.precipitationProbability ?? 0}%</div>
            {summary?.verdict && (
              <div className={`font-mono text-2xs uppercase ${summary.verdict === 'BAD' ? 'text-danger' : 'text-success'}`}>
                {verdictLabel(summary.verdict)}
              </div>
            )}
          </>
        ) : (
          <div className="font-mono text-2xs text-grey-light">—</div>
        )}
      </div>
    )
  }

  if (nameColumnWidth !== undefined && minDayColumnWidth !== undefined) {
    return (
      <div className="bg-grey-dark/30" style={{ gridColumn: '1 / -1' }}>
        <div
          className="grid"
          style={{
            gridTemplateColumns: `${nameColumnWidth}px repeat(${days.length}, minmax(${minDayColumnWidth}px, 1fr))`,
            minWidth: nameColumnWidth + days.length * minDayColumnWidth,
          }}
        >
          <div className="px-2 py-1.5 border-r border-b border-grey-mid min-w-0">
            <div className="truncate">{label}</div>
            <div className="truncate">{hint}</div>
          </div>
          {days.map((key) => renderDay(key, true))}
        </div>
      </div>
    )
  }

  return (
    <div className="border border-grey-mid bg-grey-dark/30">
      <div className="px-3 py-1.5 border-b border-grey-mid flex items-center justify-between">
        {label}
        {hint}
      </div>
      <div className={days.length === 1 ? 'grid grid-cols-1' : 'grid grid-cols-7'}>
        {days.map((key) => renderDay(key, false))}
      </div>
    </div>
  )
}
