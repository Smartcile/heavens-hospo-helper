'use client'

// SwiftPOS guest-covers report (Settings → SWIFT POS → COVERS, #310).
//
// Proxies SwiftDOSnet's GET /api/analytics/covers through
// /api/admin/swiftpos/covers. Covers are a receipt-header fact: counter and
// takeaway receipts carry none, so the report never invents a head-count.
// Ratios can be null at zero denominators and render as an em dash — never 0.
// Read-only; nothing is written to SwiftDOSnet or SwiftPOS. See MENUS.md §8
// and SOP-SWIFTPOS.md §6.

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { DateInput } from '@/components/ui/DateInput'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  EMPTY_LOOKUP_OPTIONS,
  type SwiftPosLookupOptions,
} from '@/lib/swiftpos-connection'
import {
  SWIFTPOS_COVERS_GROUPS,
  SWIFTPOS_COVERS_GROUP_LABELS,
  SWIFTPOS_COVERS_INT_MAX,
  SWIFTPOS_COVERS_LOCATION_MAX,
  mergeCoversComparison,
  type CoversComparison,
  type CoversRow,
  type CoversRowDelta,
  type SwiftPosCoversGroupBy,
} from '@/lib/swiftpos-covers'

interface CoversResponse {
  venueId: string
  venueName?: string
  from: string
  to: string
  groupBy: SwiftPosCoversGroupBy
  filter: {
    location: number | null
    terminal: number | null
    clerk: number | null
    table: number | null
  }
  compare: { from: string; to: string } | null
  rows: CoversRow[]
  totals: CoversRow
  comparison: CoversComparison | null
  truncated: boolean
  durationMs?: number
  fetchedAt?: string
  cached?: boolean
}

function fmtInt(n: number): string {
  return String(Math.round(n))
}

function fmtRatio(n: number | null): string {
  return n === null ? '—' : n.toFixed(2)
}

function fmtMoney(n: number | null): string {
  return n === null ? '—' : `$${n.toFixed(2)}`
}

function fmtSigned(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

function fmtDelta(coversDelta: number | null, coversPct: number | null): string {
  if (coversDelta === null) return '—'
  const base = fmtSigned(coversDelta)
  if (coversPct === null) return base
  return `${base} (${fmtSigned(Number(coversPct.toFixed(1)))}%)`
}

function formatLastUpdated(iso: string | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const day = formatDateDMY(localDayKey(date))
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${day} ${hh}:${mm}`
}

function describeFilter(filter: CoversResponse['filter']): string | null {
  const parts: string[] = []
  if (filter.location !== null) parts.push(`LOCATION ${filter.location}`)
  if (filter.terminal !== null) parts.push(`TERMINAL ${filter.terminal}`)
  if (filter.clerk !== null) parts.push(`CLERK ${filter.clerk}`)
  if (filter.table !== null) {
    parts.push(filter.table === 0 ? 'TABLE 0 (COUNTER)' : `TABLE ${filter.table}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function SwiftPosCoversPanel({
  venueId,
  lookupOptions = EMPTY_LOOKUP_OPTIONS,
}: {
  venueId: string
  lookupOptions?: SwiftPosLookupOptions
}) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [groupBy, setGroupBy] = useState<SwiftPosCoversGroupBy>('day')
  const [location, setLocation] = useState('')
  const [terminal, setTerminal] = useState('')
  const [clerk, setClerk] = useState('')
  const [table, setTable] = useState('')
  const [compareFrom, setCompareFrom] = useState('')
  const [compareTo, setCompareTo] = useState('')
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<CoversResponse | null>(null)
  const [error, setError] = useState('')

  const locationOptions = lookupOptions.locations
    .filter((o) => /^[1-9]\d*$/.test(o.id) && Number(o.id) <= SWIFTPOS_COVERS_LOCATION_MAX)
    .map((o) => ({ value: o.id, label: o.name ? `${o.name} (${o.id})` : o.id }))
  const terminalOptions = lookupOptions.terminals
    .filter((o) => /^[1-9]\d*$/.test(o.id) && Number(o.id) <= SWIFTPOS_COVERS_INT_MAX)
    .map((o) => ({ value: o.id, label: o.name ? `${o.name} (${o.id})` : o.id }))
  const lookupReady = locationOptions.length > 0 || terminalOptions.length > 0

  async function run(force = false) {
    setRunning(true)
    setError('')
    setReport(null)
    const params = new URLSearchParams()
    params.set('venueId', venueId)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    params.set('groupBy', groupBy)
    if (location) params.set('location', location)
    if (terminal) params.set('terminal', terminal)
    if (clerk.trim()) params.set('clerk', clerk.trim())
    if (table.trim()) params.set('table', table.trim())
    if (compareFrom) params.set('compareFrom', compareFrom)
    if (compareTo) params.set('compareTo', compareTo)
    if (force) params.set('refresh', '1')
    try {
      const res = await fetch(`/api/admin/swiftpos/covers?${params.toString()}`)
      const body = (await res.json().catch(() => null)) as (CoversResponse & { error?: string }) | null
      if (!res.ok) {
        setError(String(body?.error ?? `COVERS REPORT FAILED (${res.status})`))
        return
      }
      if (body) setReport(body)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setRunning(false)
    }
  }

  const deltas: CoversRowDelta[] = report
    ? mergeCoversComparison(report.rows, report.comparison?.rows)
    : []
  const comparison = report?.comparison ?? null
  const filterLine = report ? describeFilter(report.filter) : null
  const tableHead = [
    'KEY',
    'ADULT',
    'CHILD',
    'COVERS',
    'RECEIPTS',
    'COVERS/RECEIPT',
    'GROSS',
    'AVG/COVER',
    ...(comparison ? ['PREV COVERS', 'Δ COVERS'] : []),
  ]
  const tableRows = deltas.map((delta) => {
    const row = delta.row
    const base = [
      row.label || row.key || '—',
      fmtInt(row.adultCovers),
      fmtInt(row.childCovers),
      fmtInt(row.covers),
      fmtInt(row.receipts),
      fmtRatio(row.coversPerReceipt),
      fmtMoney(row.gross),
      fmtMoney(row.avgSpendPerCover),
    ]
    if (!comparison) return base
    return [
      ...base,
      delta.previous ? fmtInt(delta.previous.covers) : '—',
      fmtDelta(delta.coversDelta, delta.coversPct),
    ]
  })

  return (
    <div className="space-y-3">
      {/* Filters */}
      <div className="border border-grey-mid p-3 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">From</label>
            <DateInput value={from} onChange={(e) => setFrom(e.target.value)} aria-label="FROM DATE" />
          </div>
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">To</label>
            <DateInput value={to} onChange={(e) => setTo(e.target.value)} aria-label="TO DATE" />
          </div>
          <Select
            label="GROUP BY"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as SwiftPosCoversGroupBy)}
            options={SWIFTPOS_COVERS_GROUPS.map((g) => ({
              value: g,
              label: SWIFTPOS_COVERS_GROUP_LABELS[g],
            }))}
            aria-label="GROUP BY"
            className="w-44"
          />
          <Button size="sm" onClick={() => void run(false)} loading={running} disabled={!venueId}>
            ↻ RUN COVERS
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            BLANK DATES = TODAY (VENUE TIME)
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <Select
            label="LOCATION"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            options={[{ value: '', label: 'ALL LOCATIONS' }, ...locationOptions]}
            aria-label="LOCATION"
            className="w-52"
          />
          <Select
            label="TERMINAL"
            value={terminal}
            onChange={(e) => setTerminal(e.target.value)}
            options={[{ value: '', label: 'ALL TERMINALS' }, ...terminalOptions]}
            aria-label="TERMINAL"
            className="w-48"
          />
          <Input
            label="CLERK"
            type="number"
            min={1}
            max={SWIFTPOS_COVERS_INT_MAX}
            value={clerk}
            onChange={(e) => setClerk(e.target.value)}
            placeholder="ALL"
            aria-label="CLERK"
            className="w-28"
          />
          <Input
            label="TABLE"
            type="number"
            min={0}
            max={SWIFTPOS_COVERS_INT_MAX}
            value={table}
            onChange={(e) => setTable(e.target.value)}
            placeholder="ALL"
            aria-label="TABLE"
            className="w-28"
          />
          <span className="font-mono text-2xs uppercase text-grey-light">
            TABLE 0 = COUNTER / STRAIGHT SALE
          </span>
        </div>

        {!lookupReady && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            LOCATION/TERMINAL LIST NOT LOADED — RUN TEST CONNECTION ABOVE TO LOAD THE SWIFTDOSNET
            LOOKUPS; ONLY ALL IS AVAILABLE UNTIL THEN.
          </p>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">Compare from</label>
            <DateInput
              value={compareFrom}
              onChange={(e) => setCompareFrom(e.target.value)}
              aria-label="COMPARE FROM DATE"
            />
          </div>
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">Compare to</label>
            <DateInput
              value={compareTo}
              onChange={(e) => setCompareTo(e.target.value)}
              aria-label="COMPARE TO DATE"
            />
          </div>
          <span className="font-mono text-2xs uppercase text-grey-light">
            OPTIONAL — PROVIDE BOTH OR NEITHER; MUST NOT OVERLAP THE RANGE
          </span>
        </div>

        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          COVERS ARE A RECEIPT-HEADER FACT — COUNTER AND TAKEAWAY RECEIPTS CARRY NONE.
          DAY / MONTH / DAY-OF-WEEK USE THE 05:00 TRADING WINDOW.
        </p>
      </div>

      {error && (
        <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>
      )}

      {running && (
        <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">PULLING COVERS…</p>
      )}

      {report && (
        <>
          {/* Summary */}
          <div className="border border-grey-mid p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-2xs uppercase text-grey-light">
                LAST UPDATED: <span className="text-white">{formatLastUpdated(report.fetchedAt)}</span>
                {report.cached ? ' · CACHED' : ''}
              </p>
              <Button size="sm" variant="ghost" onClick={() => void run(true)} loading={running}>
                ↻ REFRESH
              </Button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="RANGE" value={`${report.from} → ${report.to}`} />
              <Stat
                label="GROUP BY"
                value={SWIFTPOS_COVERS_GROUP_LABELS[report.groupBy] ?? report.groupBy.toUpperCase()}
              />
              <Stat label="COVERS" value={fmtInt(report.totals.covers)} />
              <Stat
                label="ADULT / CHILD"
                value={`${fmtInt(report.totals.adultCovers)} / ${fmtInt(report.totals.childCovers)}`}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-grey-mid">
              <Stat label="RECEIPTS" value={fmtInt(report.totals.receipts)} />
              <Stat label="COVERS / RECEIPT" value={fmtRatio(report.totals.coversPerReceipt)} />
              <Stat label="GROSS" value={fmtMoney(report.totals.gross)} />
              <Stat label="AVG SPEND / COVER" value={fmtMoney(report.totals.avgSpendPerCover)} />
            </div>
            <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-grey-mid">
              <Stat label="STATUS" value={report.truncated ? 'TRUNCATED' : 'COMPLETE'} />
              {filterLine && <Stat label="FILTER" value={filterLine} />}
            </div>
          </div>

          {report.truncated && (
            <div className="border border-danger p-3">
              <p className="font-mono text-xs uppercase text-danger">
                TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT FOR THIS GROUPING, SO THE ROWS ARE
                NOT COMPLETE. NARROW THE FILTERS.
              </p>
            </div>
          )}

          {/* Comparison */}
          {comparison && (
            <div className="border border-grey-mid p-3 space-y-3">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                COMPARISON — {comparison.from || '—'} → {comparison.to || '—'}
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Stat label="PREVIOUS COVERS" value={fmtInt(comparison.totals.covers)} />
                <Stat
                  label="COVERS CHANGE"
                  value={fmtDelta(
                    report.totals.covers - comparison.totals.covers,
                    comparison.totals.covers > 0
                      ? ((report.totals.covers - comparison.totals.covers) / comparison.totals.covers) * 100
                      : null,
                  )}
                />
                <Stat label="PREVIOUS RECEIPTS" value={fmtInt(comparison.totals.receipts)} />
                <Stat label="PREVIOUS GROSS" value={fmtMoney(comparison.totals.gross)} />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Stat
                  label="PREVIOUS COVERS / RECEIPT"
                  value={fmtRatio(comparison.totals.coversPerReceipt)}
                />
                <Stat
                  label="PREVIOUS AVG / COVER"
                  value={fmtMoney(comparison.totals.avgSpendPerCover)}
                />
              </div>
            </div>
          )}

          {/* Rows */}
          <Section
            title={`COVERS BY ${SWIFTPOS_COVERS_GROUP_LABELS[report.groupBy] ?? report.groupBy.toUpperCase()} (${report.rows.length})`}
            hint="Rows are the vendor's own buckets — totals are over the whole filtered set, independent of the row cap."
          >
            {report.rows.length === 0 ? (
              <p className="font-mono text-xs text-grey-light px-3 py-2">
                NO COVERS FOR THIS RANGE — COUNTER AND TAKEAWAY RECEIPTS CARRY NONE
              </p>
            ) : (
              <Table head={tableHead} rows={tableRows} />
            )}
          </Section>
        </>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className="font-mono text-sm text-white">{value}</div>
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="border border-grey-mid">
      <div className="px-3 py-2 border-b border-grey-mid">
        <div className="font-mono text-xs uppercase tracking-wider text-white">{title}</div>
        {hint && <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse font-mono text-xs">
        <thead>
          <tr className="bg-grey-dark/40">
            {head.map((h) => (
              <th
                key={h}
                className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-grey-mid last:border-b-0 text-white">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-1.5 align-top">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
