'use client'

// SETTINGS → WEATHER (#234). The deck rule editor + a "test against forecast"
// panel. Reads are `dashboard.overview.view`; writes `dashboard.overview.edit`.
// Alerts always go to ALL STAFF as one pinned IMPORTANT in-app notice per rule
// per day — that audience is shown read-only (no email in phase 1).

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import {
  COMPASS_POINTS,
  WEATHER_METRICS,
  WEATHER_METRIC_LABELS,
  clampForecastDays,
  describeRule,
  formatUpdatedAgo,
  validateWeatherRule,
  verdictLabel,
  verdictTone,
  type CompassPoint,
  type DayForecast,
  type WeatherMetric,
  type WeatherRuleLike,
  type WeatherVerdict,
} from '@/lib/weather'
import type { WeatherStripDay } from '@/components/admin/WeatherStrip'

interface AreaOption {
  id: string
  name: string
}

interface RuleDraft {
  id?: string
  name: string
  areaId: string
  metric: WeatherMetric
  verdict: WeatherVerdict
  directions: string[]
  minSpeedKph: string
  maxSpeedKph: string
  minLeadHours: string
  isActive: boolean
  sortOrder: number
}

interface TestDay extends WeatherStripDay {
  day: DayForecast
  verdict: WeatherVerdict | null
  rules: Array<{ rule: WeatherRuleLike; reason: string }>
}

interface TestResult {
  configured: boolean
  stale: boolean
  error: string | null
  fetchedAt: string | null
  days: TestDay[]
}

const EMPTY_DRAFT: RuleDraft = {
  name: '',
  areaId: '',
  metric: 'WIND_DIRECTION',
  verdict: 'BAD',
  directions: [],
  minSpeedKph: '',
  maxSpeedKph: '',
  minLeadHours: '0',
  isActive: true,
  sortOrder: 0,
}

function toDraft(rule: WeatherRuleLike): RuleDraft {
  return {
    id: rule.id,
    name: rule.name,
    areaId: rule.areaId ?? '',
    metric: rule.metric,
    verdict: rule.verdict,
    directions: rule.directions ?? [],
    minSpeedKph: rule.minSpeedKph === null ? '' : String(rule.minSpeedKph),
    maxSpeedKph: rule.maxSpeedKph === null ? '' : String(rule.maxSpeedKph),
    minLeadHours: String(rule.minLeadHours ?? 0),
    isActive: rule.isActive !== false,
    sortOrder: rule.sortOrder ?? 0,
  }
}

function draftRule(draft: RuleDraft): WeatherRuleLike {
  return {
    id: draft.id ?? 'draft',
    name: draft.name.toUpperCase().trim() || 'UNTITLED',
    areaId: draft.areaId || null,
    areaName: null,
    metric: draft.metric,
    verdict: draft.verdict,
    directions: draft.directions,
    minSpeedKph: draft.minSpeedKph === '' ? null : Number(draft.minSpeedKph),
    maxSpeedKph: draft.maxSpeedKph === '' ? null : Number(draft.maxSpeedKph),
    minLeadHours: Number(draft.minLeadHours) || 0,
    isActive: draft.isActive,
    sortOrder: draft.sortOrder,
  }
}

function shortDay(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00.000Z`)
  return d.toLocaleDateString('en-NZ', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).toUpperCase()
}

export function WeatherSettingsClient({ venueId }: { venueId: string }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [canEdit, setCanEdit] = useState(false)
  const [areas, setAreas] = useState<AreaOption[]>([])
  const [drafts, setDrafts] = useState<RuleDraft[]>([])
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [weatherStatus, setWeatherStatus] = useState<{ stale: boolean; error: string | null; fetchedAt: string | null } | null>(null)
  const [test, setTest] = useState<TestResult | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [rulesRes, weatherRes] = await Promise.all([
        fetch(`/api/admin/weather/rules?venueId=${encodeURIComponent(venueId)}`),
        fetch(`/api/admin/weather?venueId=${encodeURIComponent(venueId)}&days=3`),
      ])
      if (rulesRes.ok) {
        const body = (await rulesRes.json()) as {
          rules: WeatherRuleLike[]
          areas: AreaOption[]
          canEdit: boolean
        }
        setDrafts(body.rules.map(toDraft))
        setAreas(body.areas ?? [])
        setCanEdit(Boolean(body.canEdit))
      } else {
        const body = await rulesRes.json().catch(() => ({}))
        setError((body as { error?: string }).error || 'COULD NOT LOAD WEATHER RULES')
      }
      if (weatherRes.ok) {
        const body = (await weatherRes.json()) as {
          configured: boolean
          stale: boolean
          error: string | null
          fetchedAt: string | null
        }
        setConfigured(body.configured)
        setWeatherStatus({ stale: body.stale, error: body.error, fetchedAt: body.fetchedAt })
      }
    } catch {
      setError('COULD NOT LOAD WEATHER RULES')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  function patch(index: number, next: Partial<RuleDraft>) {
    setDrafts((current) => current.map((d, i) => (i === index ? { ...d, ...next } : d)))
  }

  function toggleDirection(index: number, point: CompassPoint) {
    setDrafts((current) =>
      current.map((d, i) => {
        if (i !== index) return d
        const has = d.directions.includes(point)
        return { ...d, directions: has ? d.directions.filter((p) => p !== point) : [...d.directions, point] }
      }),
    )
  }

  function addRule() {
    setDrafts((current) => [
      ...current,
      { ...EMPTY_DRAFT, sortOrder: current.length, name: `DECK RULE ${current.length + 1}` },
    ])
  }

  function removeRule(index: number) {
    setDrafts((current) => current.filter((_, i) => i !== index).map((d, i) => ({ ...d, sortOrder: i })))
  }

  async function save() {
    setSaving(true)
    setError('')
    setMessage('')
    const problems: string[] = []
    drafts.forEach((draft, index) => {
      for (const problem of validateWeatherRule(draft)) problems.push(`RULE ${index + 1}: ${problem}`)
    })
    if (problems.length > 0) {
      setError(problems.join(' · '))
      setSaving(false)
      return
    }
    try {
      const res = await fetch('/api/admin/weather/rules', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          rules: drafts.map((d, i) => ({
            id: d.id,
            name: d.name,
            areaId: d.areaId || null,
            metric: d.metric,
            verdict: d.verdict,
            directions: d.directions,
            minSpeedKph: d.minSpeedKph === '' ? null : Number(d.minSpeedKph),
            maxSpeedKph: d.maxSpeedKph === '' ? null : Number(d.maxSpeedKph),
            minLeadHours: Number(d.minLeadHours) || 0,
            isActive: d.isActive,
            sortOrder: i,
          })),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        const detail = (body as { problems?: string[] }).problems
        setError(detail?.length ? detail.join(' · ') : ((body as { error?: string }).error || 'SAVE FAILED'))
        return
      }
      const saved = (body as { rules?: WeatherRuleLike[] }).rules ?? []
      setDrafts(saved.map(toDraft))
      setMessage('RULES SAVED — TEST AGAINST THE FORECAST BELOW')
    } catch {
      setError('SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  async function runTest() {
    setTesting(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/admin/weather/rules/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, days: 10 }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((body as { error?: string }).error || 'TEST FAILED')
        return
      }
      const data = body as TestResult
      setTest(data)
      setConfigured(data.configured)
      setWeatherStatus({ stale: data.stale, error: data.error, fetchedAt: data.fetchedAt })
    } catch {
      setError('TEST FAILED')
    } finally {
      setTesting(false)
    }
  }

  async function refresh() {
    setRefreshing(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/admin/weather/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, days: 10 }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((body as { error?: string }).error || 'REFRESH FAILED')
        return
      }
      const data = body as { configured: boolean; stale: boolean; error: string | null; fetchedAt: string | null }
      setConfigured(data.configured)
      setWeatherStatus({ stale: data.stale, error: data.error, fetchedAt: data.fetchedAt })
      setMessage('FORECAST REFRESHED')
      if (test) await runTest()
    } catch {
      setError('REFRESH FAILED')
    } finally {
      setRefreshing(false)
    }
  }

  const dayCount = clampForecastDays(10)

  return (
    <div className="max-w-4xl space-y-4">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">WEATHER</h1>
        <p className="font-mono text-xs uppercase text-grey-light mt-1">
          DECK RULES · WIND FROM A COMPASS SECTOR · BAD WINS WHEN GOOD AND BAD BOTH MATCH · NO RULES MEANS NO VERDICT
        </p>
      </div>

      {configured === false && (
        <div className="border border-warning/40 bg-warning/5 p-3">
          <p className="font-mono text-xs uppercase text-warning">
            LOCATION NOT SET — ADD COORDINATES AND ENABLE WEATHER IN SETTINGS → VENUE SETUP → LOCATION.
          </p>
        </div>
      )}

      {weatherStatus && (
        <div className="flex flex-wrap items-center gap-3 font-mono text-2xs uppercase text-grey-light">
          <span>{weatherStatus.fetchedAt ? formatUpdatedAgo(weatherStatus.fetchedAt) : 'NOT FETCHED YET'}</span>
          {weatherStatus.stale && <span className="text-warning">SHOWING CACHED FORECAST</span>}
          {weatherStatus.error && <span className="text-danger">LAST FETCH: {weatherStatus.error}</span>}
          <Button size="sm" variant="ghost" onClick={() => void refresh()} loading={refreshing} disabled={!canEdit || configured === false}>
            REFRESH FORECAST
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void runTest()} loading={testing} disabled={configured === false}>
            TEST AGAINST FORECAST
          </Button>
        </div>
      )}

      <div className="border border-grey-mid p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">DECK RULES</h3>
            <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
              REPLACES THE WHOLE SET ON SAVE. AREA RULES OVERRIDE THE VENUE-WIDE SET FOR THAT ROOM.
            </p>
          </div>
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={addRule}>+ ADD RULE</Button>
          )}
        </div>

        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : drafts.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">
            NO RULES — THE CALENDAR SHOWS RAW CONDITIONS ONLY, NEVER A GOOD/BAD VERDICT.
          </p>
        ) : (
          <div className="space-y-3">
            {drafts.map((draft, index) => {
              const preview = draftRule(draft)
              const problems = validateWeatherRule(draft)
              return (
                <div key={draft.id ?? `new-${index}`} className="border border-grey-mid p-3 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                    <Input
                      label="Rule name"
                      value={draft.name}
                      onChange={(e) => patch(index, { name: e.target.value.toUpperCase() })}
                      disabled={!canEdit}
                    />
                    <Select
                      label="Scope"
                      value={draft.areaId}
                      onChange={(e) => patch(index, { areaId: e.target.value })}
                      disabled={!canEdit}
                      options={[{ value: '', label: 'VENUE-WIDE (FALLBACK)' }, ...areas.map((a) => ({ value: a.id, label: a.name }))]}
                    />
                    <Select
                      label="Metric"
                      value={draft.metric}
                      onChange={(e) => patch(index, { metric: e.target.value as WeatherMetric })}
                      disabled={!canEdit}
                      options={WEATHER_METRICS.map((m) => ({ value: m, label: WEATHER_METRIC_LABELS[m] }))}
                    />
                    <Select
                      label="Verdict"
                      value={draft.verdict}
                      onChange={(e) => patch(index, { verdict: e.target.value as WeatherVerdict })}
                      disabled={!canEdit}
                      options={[
                        { value: 'GOOD', label: 'GOOD FOR THE DECK' },
                        { value: 'BAD', label: 'BAD FOR THE DECK' },
                      ]}
                    />
                  </div>

                  {draft.metric !== 'PRECIPITATION' && (
                    <div>
                      <div className="label mb-1">
                        WIND FROM {draft.metric === 'WIND_SPEED' ? '(OPTIONAL NARROWING)' : ''}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {COMPASS_POINTS.map((point) => {
                          const active = draft.directions.includes(point)
                          return (
                            <button
                              key={point}
                              type="button"
                              disabled={!canEdit}
                              aria-pressed={active}
                              onClick={() => toggleDirection(index, point)}
                              className={`font-mono text-2xs uppercase border px-1.5 py-0.5 transition-colors ${
                                active ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
                              } disabled:opacity-40`}
                            >
                              {point}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                    <Input
                      label={draft.metric === 'PRECIPITATION' ? 'MIN RAIN (MM)' : 'MIN WIND (KM/H)'}
                      type="number"
                      min="0"
                      value={draft.minSpeedKph}
                      onChange={(e) => patch(index, { minSpeedKph: e.target.value })}
                      disabled={!canEdit}
                      placeholder="OPTIONAL"
                    />
                    <Input
                      label={draft.metric === 'PRECIPITATION' ? 'MAX RAIN (MM)' : 'MAX WIND (KM/H)'}
                      type="number"
                      min="0"
                      value={draft.maxSpeedKph}
                      onChange={(e) => patch(index, { maxSpeedKph: e.target.value })}
                      disabled={!canEdit}
                      placeholder="OPTIONAL"
                    />
                    <Input
                      label="Lead time (hours)"
                      type="number"
                      min="0"
                      value={draft.minLeadHours}
                      onChange={(e) => patch(index, { minLeadHours: e.target.value })}
                      disabled={!canEdit}
                    />
                    <label className="flex items-center gap-2 pt-5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.isActive}
                        onChange={(e) => patch(index, { isActive: e.target.checked })}
                        disabled={!canEdit}
                        className="w-4 h-4 accent-white"
                      />
                      <span className="font-mono text-xs uppercase text-white">ACTIVE</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {preview.name} · {describeRule(preview)}
                    </p>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => removeRule(index)}
                        className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors"
                      >
                        REMOVE
                      </button>
                    )}
                  </div>
                  {problems.length > 0 && (
                    <p className="font-mono text-2xs uppercase text-danger">{problems.join(' · ')}</p>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {canEdit && (
          <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void save()} loading={saving}>SAVE RULES</Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {drafts.length === 0
                ? 'SAVING AN EMPTY SET REMOVES EVERY RULE — NO VERDICTS WILL BE SHOWN.'
                : 'LEAD TIME ONLY GATES THE NOTICE — THE VERDICT STILL SHOWS ON THE DAY.'}
            </span>
          </div>
        )}

        {message && <p className="font-mono text-xs text-success">{message}</p>}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
      </div>

      <div className="border border-grey-mid p-3">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">ALERT AUDIENCE</h3>
        <p className="font-mono text-xs text-white mt-1">ALL STAFF — ONE PINNED IMPORTANT IN-APP NOTICE PER RULE PER DAY.</p>
        <p className="font-mono text-2xs uppercase text-grey-light mt-1">
          READ-ONLY. NO EMAIL IN PHASE 1. A FORECAST REFRESH NEVER POSTS A SECOND NOTICE FOR THE SAME RULE AND DAY.
        </p>
      </div>

      {test && (
        <div className="border border-grey-mid">
          <div className="px-3 py-2 border-b border-grey-mid flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              TEST AGAINST THE CURRENT FORECAST · NEXT {dayCount} DAYS
            </h3>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {test.stale ? `CACHED — ${formatUpdatedAgo(test.fetchedAt)}` : formatUpdatedAgo(test.fetchedAt)}
            </span>
          </div>
          {!test.configured ? (
            <p className="px-3 py-3 font-mono text-xs uppercase text-warning">LOCATION + WEATHER ARE NOT ENABLED.</p>
          ) : test.days.length === 0 ? (
            <p className="px-3 py-3 font-mono text-xs text-grey-light">NO FORECAST DAYS RETURNED.</p>
          ) : (
            <div className="divide-y divide-grey-mid">
              {test.days.map((entry) => (
                <div key={entry.day.date} className="px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-mono text-xs uppercase text-white w-24">{shortDay(entry.day.date)}</span>
                  <span className="font-mono text-xs text-white">
                    <span aria-hidden="true">{entry.day.icon}</span> {entry.day.conditionLabel}
                  </span>
                  <span className="font-mono text-xs text-grey-light">
                    {entry.day.tempMinC === null ? '—' : Math.round(entry.day.tempMinC)}°/
                    {entry.day.tempMaxC === null ? '—' : Math.round(entry.day.tempMaxC)}°C
                  </span>
                  <span className="font-mono text-xs text-grey-light">
                    {entry.day.windArrowGlyph ?? '·'} {entry.day.windDirection ?? '—'}{' '}
                    {entry.day.windSpeedMaxKph === null ? '—' : Math.round(entry.day.windSpeedMaxKph)} KM/H
                  </span>
                  <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${verdictTone(entry.verdict)}`}>
                    {verdictLabel(entry.verdict)}
                  </span>
                  <span className="font-mono text-2xs uppercase text-grey-light w-full">
                    {entry.rules.length === 0
                      ? 'NO RULE MATCHES'
                      : entry.rules.map((r) => `${r.rule.name}${r.rule.areaName ? ` [${r.rule.areaName}]` : ''}: ${r.reason}`).join(' · ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
