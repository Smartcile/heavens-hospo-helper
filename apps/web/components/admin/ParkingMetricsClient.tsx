'use client'

import { useCallback, useEffect, useState } from 'react'
import { formatDateDMY } from '@/lib/date-nav'
import { credentialLabel } from '@/lib/ftp-parking'
import {
  filterLiveBoardTypes,
  formatLiveClock,
  formatLiveMoment,
  liveUsagePercent,
  type ParkingLiveBoard,
  type ParkingLiveCar,
  type ParkingLiveType,
} from '@/lib/parking-live'
import type { ParkingMetricTotals, ParkingMetrics } from '@/lib/parking-metrics'
import { useLiveRefresh } from '@/lib/use-live-refresh'

interface MetricsResponse {
  metrics: ParkingMetrics
  range: { from: string | null; to: string; timezone: string }
}

type Tab = 'REPORT' | 'LIVE'

const RANGES = [
  { key: '24h', label: '24 HOURS' },
  { key: '7d', label: '7 DAYS' },
  { key: '30d', label: '30 DAYS' },
  { key: 'all', label: 'ALL TIME' },
]

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="border border-grey-mid p-3">
      <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">{label}</p>
      <p className={`mt-1 font-mono text-2xl font-bold ${tone ?? 'text-white'}`}>{value}</p>
    </div>
  )
}

function TotalsRow({ label, totals }: { label: string; totals: ParkingMetricTotals }) {
  return (
    <tr className="border-b border-grey-mid/60">
      <td className="py-2 pr-3 font-mono text-xs uppercase text-grey-light">{label}</td>
      <td className="py-2 pr-3 text-right font-mono text-xs text-white">{totals.attempts}</td>
      <td className="py-2 pr-3 text-right font-mono text-xs text-success">{totals.confirmed}</td>
      <td className="py-2 pr-3 text-right font-mono text-xs text-warning">{totals.already}</td>
      <td className="py-2 pr-3 text-right font-mono text-xs text-danger">{totals.failed}</td>
      <td className="py-2 text-right font-mono text-xs text-white">{pct(totals.successRate)}</td>
    </tr>
  )
}

function Chip({ label, tone }: { label: string; tone?: 'warning' | 'danger' }) {
  const classes =
    tone === 'danger'
      ? 'border-danger/40 text-danger'
      : tone === 'warning'
        ? 'border-warning/40 text-warning'
        : 'border-grey-mid text-grey-light'
  return (
    <span className={`border px-1.5 py-0.5 font-mono text-2xs uppercase tracking-wider ${classes}`}>
      {label}
    </span>
  )
}

function LiveCarRow({ car, timezone }: { car: ParkingLiveCar; timezone: string }) {
  return (
    <tr className="border-b border-grey-mid/60">
      <td className="py-2 pr-3 font-mono text-xs text-white">
        {car.plate ?? 'PLATE NOT LOGGED'}
        {car.starting ? (
          <span className="ml-2 border border-warning/40 px-1 py-0.5 font-mono text-2xs uppercase text-warning">
            STARTING
          </span>
        ) : null}
        {car.validUntil ? (
          <span className="mt-0.5 block font-mono text-2xs uppercase text-grey-light">
            VENDOR · {car.validUntil}
          </span>
        ) : null}
      </td>
      <td className="py-2 pr-3 font-mono text-2xs uppercase text-grey-light">
        {credentialLabel(car.credentialKind)}
      </td>
      <td className="py-2 pr-3 font-mono text-xs text-grey-light">
        {formatLiveMoment(car.claimedAt, timezone)}
      </td>
      <td className="py-2 font-mono text-xs text-grey-light">
        {formatLiveClock(car.expiresAt, timezone)}
      </td>
    </tr>
  )
}

function LiveTypeCard({ type, timezone }: { type: ParkingLiveType; timezone: string }) {
  const percent = liveUsagePercent(type.used, type.slotLimit)

  return (
    <section className="border border-grey-mid p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-mono text-sm uppercase tracking-widest text-white">{type.name}</h3>
          <div className="mt-1 flex flex-wrap gap-1">
            <Chip label={type.credentialMode === 'PIN' ? 'EVENT PIN' : 'MEMBER'} />
            <Chip label={type.windowState} />
            {!type.isActive ? <Chip label="INACTIVE" tone="danger" /> : null}
            {!type.showOnKiosk ? <Chip label="HIDDEN FROM KIOSK" tone="warning" /> : null}
            {!type.logPlates ? <Chip label="COUNTS ONLY" tone="warning" /> : null}
          </div>
        </div>
        <div className="text-right">
          <p className="font-mono text-2xl font-bold text-white">
            {type.slotLimit == null ? type.used : `${type.used}/${type.slotLimit}`}
          </p>
          <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
            CARS PARKED
          </p>
        </div>
      </div>

      {percent != null ? (
        <div className="space-y-1">
          <div className="flex-1 h-2 bg-grey-dark border border-grey-mid">
            <div
              className={`h-full ${type.full ? 'bg-danger' : 'bg-success'}`}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">
            {type.full
              ? `FULL · NEXT SLOT ${type.nextFreeAt ? formatLiveClock(type.nextFreeAt, timezone) : '—'}`
              : `${type.remaining ?? 0} SLOTS LEFT`}
          </p>
        </div>
      ) : (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO APP SLOT LIMIT — VPERMIT IS THE HARD AUTHORITY.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <div className="border border-grey-mid p-2">
          <p className="font-mono text-2xs uppercase text-grey-light">NEXT SLOT FREE</p>
          <p className="font-mono text-xs text-white">
            {type.full && type.nextFreeAt ? formatLiveClock(type.nextFreeAt, timezone) : '—'}
          </p>
        </div>
        <div className="border border-grey-mid p-2">
          <p className="font-mono text-2xs uppercase text-grey-light">SLOT LIMIT HITS</p>
          <p
            className={`font-mono text-xs ${type.softHitsToday > 0 ? 'text-warning' : 'text-white'}`}
          >
            {type.softHitsToday}
          </p>
        </div>
        <div className="border border-grey-mid p-2">
          <p className="font-mono text-2xs uppercase text-grey-light">VPERMIT FULL</p>
          <p
            className={`font-mono text-xs ${type.hardHitsToday > 0 ? 'text-danger' : 'text-white'}`}
          >
            {type.hardHitsToday}
          </p>
        </div>
        <div className="border border-grey-mid p-2">
          <p className="font-mono text-2xs uppercase text-grey-light">LAST CLAIM</p>
          <p className="font-mono text-xs text-white">
            {type.lastClaimAt ? formatLiveMoment(type.lastClaimAt, timezone) : '—'}
          </p>
        </div>
      </div>

      {type.lastHardLimitMessage ? (
        <p className="border border-danger/40 bg-danger/10 px-2 py-1 font-mono text-2xs uppercase text-danger">
          VPERMIT SAID: {type.lastHardLimitMessage}
        </p>
      ) : null}

      {type.active.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">NO CARS PARKED RIGHT NOW.</p>
      ) : (
        <table className="w-full">
          <thead>
            <tr className="border-b border-grey-mid text-left">
              {['PLATE', 'KIND', 'CLAIMED', 'EXPIRES'].map((head) => (
                <th
                  key={head}
                  className="pb-1 pr-3 font-mono text-2xs uppercase tracking-wider text-grey-light"
                >
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {type.active.map((car) => (
              <LiveCarRow key={car.claimId} car={car} timezone={timezone} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

export function ParkingMetricsClient() {
  const [tab, setTab] = useState<Tab>('REPORT')
  const [range, setRange] = useState('30d')
  const [data, setData] = useState<MetricsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [live, setLive] = useState<ParkingLiveBoard | null>(null)
  const [liveLoading, setLiveLoading] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [plateQuery, setPlateQuery] = useState('')
  const [liveTypeId, setLiveTypeId] = useState<string | null>(null)
  const [shared, setShared] = useState(false)
  const [canEdit, setCanEdit] = useState(true)
  const [sharedFrom, setSharedFrom] = useState<{ venueId: string; venueName: string } | null>(null)

  const applyFlags = useCallback(
    (body: {
      shared?: boolean
      canEdit?: boolean
      sharedFrom?: { venueId: string; venueName: string } | null
    }) => {
      if (typeof body.shared === 'boolean') setShared(body.shared)
      if (typeof body.canEdit === 'boolean') setCanEdit(body.canEdit)
      if (body.sharedFrom !== undefined) setSharedFrom(body.sharedFrom)
    },
    [],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/parking/metrics?range=${range}`, {
        cache: 'no-store',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT LOAD PARKING METRICS')
        return
      }
      applyFlags(body)
      setData(body as MetricsResponse)
    } catch {
      setError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [range, applyFlags])

  useEffect(() => {
    void load()
  }, [load])

  const loadLive = useCallback(async () => {
    setLiveLoading(true)
    try {
      const res = await fetch('/api/admin/parking/live', { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setLiveError(body.error || 'COULD NOT LOAD THE LIVE PARKING BOARD')
        return
      }
      applyFlags(body)
      setLive(body as ParkingLiveBoard)
      setLiveError('')
    } catch {
      setLiveError('COULD NOT CONNECT — TRY AGAIN')
    } finally {
      setLiveLoading(false)
    }
  }, [applyFlags])

  useEffect(() => {
    if (tab === 'LIVE') void loadLive()
  }, [tab, loadLive])

  // A retired type can drop off the board between polls; never leave a chip
  // selected that no longer exists.
  useEffect(() => {
    if (live && liveTypeId && !live.types.some((type) => type.id === liveTypeId)) {
      setLiveTypeId(null)
    }
  }, [live, liveTypeId])

  // 30 s poll while visible, no SSE. The report tab is a one-shot read.
  useLiveRefresh(loadLive, { enabled: tab === 'LIVE' })

  const metrics = data?.metrics
  const liveTypes = live
    ? filterLiveBoardTypes(live.types, { query: plateQuery, typeId: liveTypeId })
    : []
  const searching = plateQuery.trim() !== ''
  const readOnly = shared || canEdit === false
  const sharedBanner =
    readOnly && sharedFrom?.venueName
      ? `SHARED FROM ${sharedFrom.venueName} - MANAGE FREE THE PARKING IN ${sharedFrom.venueName}`
      : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">
            PARKING METRICS
          </h1>
          <p className="mt-1 font-mono text-xs text-grey-light">
            LIVE SLOT USE, CUSTOMER KIOSK, 4 HOUR CLAIMS AND STAFF PLATES.
          </p>
        </div>
        <a
          href="/admin/settings?tab=ftp"
          className="border border-grey-mid px-3 py-2 font-mono text-xs uppercase tracking-wider text-white hover:border-white"
        >
          FTP SETTINGS →
        </a>
      </div>

      {sharedBanner && (
        <div
          data-testid="parking-metrics-shared-banner"
          className="border border-warning/50 bg-warning/10 px-3 py-2 font-mono text-xs uppercase text-warning"
        >
          {sharedBanner}
        </div>
      )}

      <div className="flex border border-grey-mid">
        {(
          [
            ['REPORT', 'REPORT'],
            ['LIVE', 'LIVE'],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 border-r border-grey-mid px-3 py-2 font-mono text-xs font-bold uppercase tracking-wider last:border-r-0 ${
              tab === id ? 'bg-white text-black' : 'text-grey-light'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'LIVE' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={plateQuery}
              onChange={(event) => setPlateQuery(event.target.value)}
              placeholder="SEARCH PLATE"
              className="w-40 bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
            <button
              type="button"
              onClick={() => void loadLive()}
              className="border border-grey-mid px-3 py-2 font-mono text-xs uppercase tracking-wider text-white"
            >
              ↻ REFRESH
            </button>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {live
                ? `GENERATED ${formatLiveMoment(live.generatedAt, live.timezone)} · ${live.timezone} · 30 S POLL WHILE VISIBLE`
                : '30 S POLL WHILE VISIBLE'}
            </p>
          </div>

          {liveError && !live ? (
            <p className="border border-danger/50 bg-danger/10 p-3 font-mono text-xs uppercase text-danger">
              {liveError}
            </p>
          ) : liveLoading && !live ? (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          ) : live ? (
            <>
              {liveError ? (
                <p className="border border-danger/50 bg-danger/10 p-2 font-mono text-2xs uppercase text-danger">
                  {liveError} — SHOWING THE LAST BOARD.
                </p>
              ) : null}

              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <Stat
                  label="Cars parked"
                  value={
                    live.totals.capacity == null
                      ? live.totals.parked
                      : `${live.totals.parked}/${live.totals.capacity}`
                  }
                />
                <Stat
                  label="Starting"
                  value={live.totals.starting}
                  tone={live.totals.starting > 0 ? 'text-warning' : undefined}
                />
                <Stat
                  label="Full types"
                  value={live.totals.fullTypes}
                  tone={live.totals.fullTypes > 0 ? 'text-danger' : undefined}
                />
                <Stat
                  label="Slot limit hits"
                  value={live.totals.softHitsToday}
                  tone={live.totals.softHitsToday > 0 ? 'text-warning' : undefined}
                />
                <Stat
                  label="vPermit full"
                  value={live.totals.hardHitsToday}
                  tone={live.totals.hardHitsToday > 0 ? 'text-danger' : undefined}
                />
              </div>

              {live.types.length === 0 ? (
                <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-grey-light">
                  NO 4 HOUR PARKING TYPES CONFIGURED — ADD ONE IN FTP SETTINGS.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={liveTypeId === null}
                    onClick={() => setLiveTypeId(null)}
                    className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${
                      liveTypeId === null
                        ? 'border-white bg-white text-black'
                        : 'border-grey-mid text-grey-light'
                    }`}
                  >
                    ALL TYPES ({live.types.length})
                  </button>
                  {live.types.map((type) => (
                    <button
                      key={type.id}
                      type="button"
                      aria-pressed={liveTypeId === type.id}
                      onClick={() => setLiveTypeId(liveTypeId === type.id ? null : type.id)}
                      className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${
                        liveTypeId === type.id
                          ? 'border-white bg-white text-black'
                          : 'border-grey-mid text-grey-light'
                      }`}
                    >
                      {type.name} ·{' '}
                      {type.slotLimit == null ? type.used : `${type.used}/${type.slotLimit}`}
                    </button>
                  ))}
                </div>
              )}

              {liveTypes.length === 0 ? (
                <p className="font-mono text-xs uppercase text-grey-light">
                  {searching ? 'NO PLATES MATCH THAT SEARCH.' : 'NO PARKING TYPES TO SHOW.'}
                </p>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {liveTypes.map((type) => (
                    <LiveTypeCard key={type.id} type={type} timezone={live.timezone} />
                  ))}
                </div>
              )}

              <p className="font-mono text-2xs uppercase text-grey-light">
                90 MINUTE SCAN2PAY SESSIONS ARE NOT SHOWN — THEY HAVE NO PARKING TYPE OR PLATE
                ROW. A TYPE WITH LOG PLATES OFF SHOWS COUNTS ONLY.
              </p>
            </>
          ) : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {RANGES.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setRange(item.key)}
                className={`border px-3 py-2 font-mono text-xs font-bold uppercase tracking-wider ${
                  range === item.key
                    ? 'border-white bg-white text-black'
                    : 'border-grey-mid text-grey-light'
                }`}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void load()}
              className="border border-grey-mid px-3 py-2 font-mono text-xs uppercase tracking-wider text-white"
            >
              ↻ REFRESH
            </button>
          </div>

          {loading && !data ? (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          ) : error ? (
            <p className="border border-danger/50 bg-danger/10 p-3 font-mono text-xs uppercase text-danger">
              {error}
            </p>
          ) : metrics ? (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <Stat label="Plate entries" value={metrics.plateEntries} />
                <Stat label="Success" value={metrics.totals.confirmed} tone="text-success" />
                <Stat label="Already registered" value={metrics.totals.already} tone="text-warning" />
                <Stat label="Failed" value={metrics.totals.failed} tone="text-danger" />
                <Stat label="Success rate" value={pct(metrics.totals.successRate)} />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <section className="border border-grey-mid p-4">
                  <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                    90 MINUTE — SCAN2PAY
                  </h2>
                  <table className="mt-2 w-full">
                    <thead>
                      <tr className="border-b border-grey-mid text-left">
                        {['SOURCE', 'TRIES', 'OK', 'ALREADY', 'FAILED', 'RATE'].map((head) => (
                          <th
                            key={head}
                            className="pb-1 pr-3 font-mono text-2xs uppercase tracking-wider text-grey-light"
                          >
                            {head}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <TotalsRow label="KIOSK" totals={metrics.scan2pay90.kiosk} />
                      <TotalsRow label="WORKER" totals={metrics.scan2pay90.worker} />
                      <TotalsRow label="TOTAL" totals={metrics.scan2pay90.total} />
                    </tbody>
                  </table>
                </section>

                <section className="border border-grey-mid p-4">
                  <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                    4 HOUR — VPERMIT
                  </h2>
                  <table className="mt-2 w-full">
                    <thead>
                      <tr className="border-b border-grey-mid text-left">
                        {['TYPE', 'TRIES', 'OK', 'ALREADY', 'FAILED', 'RATE'].map((head) => (
                          <th
                            key={head}
                            className="pb-1 pr-3 font-mono text-2xs uppercase tracking-wider text-grey-light"
                          >
                            {head}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.vpermit4h.byType.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-2 font-mono text-xs uppercase text-grey-light">
                            NO CLAIMS IN THIS RANGE.
                          </td>
                        </tr>
                      ) : (
                        metrics.vpermit4h.byType.map((row) => (
                          <TotalsRow key={row.typeId} label={row.typeName} totals={row.totals} />
                        ))
                      )}
                      <TotalsRow label="TOTAL" totals={metrics.vpermit4h.totals} />
                    </tbody>
                  </table>
                </section>
              </div>

              <div className="grid gap-4 lg:grid-cols-3">
                <section className="border border-grey-mid p-4">
                  <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                    STAFF CARPARK
                  </h2>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Stat label="Active plates" value={metrics.staff.activePlates} />
                    <Stat label="Entered" value={metrics.staff.entered} tone="text-success" />
                    <Stat label="Awaiting entry" value={metrics.staff.awaitingEntry} tone="text-warning" />
                    <Stat label="Pending requests" value={metrics.staff.pending} tone="text-warning" />
                  </div>
                </section>

                <section className="border border-grey-mid p-4">
                  <h2 className="font-mono text-sm uppercase tracking-widest text-white">MEMBERS</h2>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Stat label="Active members" value={metrics.members.members} />
                    <Stat label="Saved plates" value={metrics.members.plates} />
                  </div>
                  <p className="mt-3 font-mono text-2xs uppercase text-grey-light">
                    SAVED PLATES ARE NOT INCLUDED IN THE PLATE-ENTRY TOTAL.
                  </p>
                </section>

                <section className="border border-grey-mid p-4">
                  <h2 className="font-mono text-sm uppercase tracking-widest text-white">HEALTH</h2>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Stat label="Checks OK" value={metrics.health.ok} tone="text-success" />
                    <Stat label="Checks failed" value={metrics.health.failed} tone="text-danger" />
                  </div>
                  <p className="mt-3 font-mono text-2xs uppercase text-grey-light">
                    {metrics.health.lastCheckAt
                      ? `LAST CHECK ${new Date(metrics.health.lastCheckAt).toISOString().slice(0, 16).replace('T', ' ')} UTC — ${metrics.health.lastCheckOk ? 'OK' : 'FAILED'}`
                      : 'NO HEALTH CHECK HAS RUN YET.'}
                  </p>
                </section>
              </div>

              <section className="border border-grey-mid p-4">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                  FAILURE REASONS
                </h2>
                {metrics.vpermit4h.topFailures.length === 0 ? (
                  <p className="mt-2 font-mono text-xs uppercase text-grey-light">
                    NO FAILURES IN THIS RANGE.
                  </p>
                ) : (
                  <div className="mt-2 divide-y divide-grey-mid/60">
                    {metrics.vpermit4h.topFailures.map((row) => (
                      <div key={row.message} className="flex items-center justify-between gap-3 py-2">
                        <span className="font-mono text-xs uppercase text-grey-light">
                          {row.message}
                        </span>
                        <span className="font-mono text-xs text-danger">{row.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="border border-grey-mid p-4">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">BY DAY</h2>
                {metrics.byDay.length === 0 ? (
                  <p className="mt-2 font-mono text-xs uppercase text-grey-light">
                    NO PARKING ACTIVITY IN THIS RANGE.
                  </p>
                ) : (
                  <table className="mt-2 w-full">
                    <thead>
                      <tr className="border-b border-grey-mid text-left">
                        {['DATE', 'OK', 'ALREADY', 'FAILED'].map((head) => (
                          <th
                            key={head}
                            className="pb-1 pr-3 font-mono text-2xs uppercase tracking-wider text-grey-light"
                          >
                            {head}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.byDay.map((row) => (
                        <tr key={row.date} className="border-b border-grey-mid/60">
                          <td className="py-2 pr-3 font-mono text-xs text-white">
                            {formatDateDMY(row.date)}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs text-success">
                            {row.confirmed}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs text-warning">{row.already}</td>
                          <td className="py-2 font-mono text-xs text-danger">{row.failed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <p className="font-mono text-2xs uppercase text-grey-light">
                RANGE {range.toUpperCase()} · TIMEZONE {data?.range.timezone ?? '—'} · 90 MINUTE
                KIOSK ATTEMPTS STORE NO PLATE OR PLATE HASH.
              </p>
            </>
          ) : null}
        </>
      )}
    </div>
  )
}
