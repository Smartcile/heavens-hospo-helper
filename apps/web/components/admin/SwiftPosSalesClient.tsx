'use client'

// SwiftPOS sales + stock drawdown, pulled from SwiftDOSnet.
//
// Configures the venue's SwiftDOSnet base URL, then runs the sales pull for a
// date range: what the POS sold (matched to products), the mapping gaps, and how
// that would draw down stock through each product's serves. Read-only — nothing
// is deducted. See MENUS.md §8.

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { DateInput } from '@/components/ui/DateInput'
import { pushToast } from '@/components/ui/Toast'
import { getActiveVenueId } from '@/lib/active-venue'
import {
  describeLookupCounts,
  describeSwiftPosAge,
  swiftPosHealthTone,
  type SwiftPosHealthSnapshot,
} from '@/lib/swiftpos-connection'
import { SwiftPosStaffSync } from '@/components/admin/SwiftPosStaffSync'
import { SwiftPosMenuLinks } from '@/components/admin/SwiftPosMenuLinks'
import { SwiftPosMembersPanel } from '@/components/admin/SwiftPosMembersPanel'

interface VenueRow { id: string; name: string; swiftPosBaseUrl: string | null }

interface HealthResponse {
  venueId?: string
  venueName?: string
  baseUrl?: string
  lastCheckAt?: string | null
  lastCheckOk?: boolean | null
  snapshot?: SwiftPosHealthSnapshot | null
  error?: string
}

/**
 * The health GET is auth-only on top of the venue scope. A missing grant (401 /
 * 403) or an unconfigured venue (400) is **not** a SwiftDOSnet outage, so it
 * must not render the red strip.
 */
type HealthAccess = 'OK' | 'DENIED' | 'NOT_CONFIGURED'

function healthFromResponse(
  status: number,
  body: HealthResponse | null,
): { access: HealthAccess; health: HealthResponse | null } {
  if (status === 401 || status === 403) return { access: 'DENIED', health: null }
  if (status === 400) return { access: 'NOT_CONFIGURED', health: null }
  return { access: 'OK', health: body }
}

interface SaleRow {
  inventoryCode: string
  label: string
  qty: number
  gross: number
  net: number
  itemId?: string | null
  itemName?: string | null
  serveSummary?: string | null
}

interface DrawdownRow {
  inventoryItemId: string
  name: string
  qty: number
  unit: 'G' | 'KG' | 'BASE'
  currentQty: number
  variance: number | null
}

interface Report {
  from: string
  to: string
  products: number
  mapped: number
  totalQty: number
  matchedQty: number
  matched: SaleRow[]
  unmatched: SaleRow[]
  consumption?: {
    matchedQty: number
    totalQty: number
    drawdown: DrawdownRow[]
    errors: string[]
  }
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

export function SwiftPosSalesClient({
  role,
  sessionVenueId,
  defaultVenueId,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [baseUrl, setBaseUrl] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [section, setSection] = useState<'sales' | 'staff' | 'menu' | 'members'>('sales')
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthAccess, setHealthAccess] = useState<HealthAccess>('OK')
  const [checking, setChecking] = useState(false)
  const [healthNote, setHealthNote] = useState('')

  const healthUrl = `/api/admin/swiftpos/health${venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''}`

  useEffect(() => {
    fetch('/api/admin/venues')
      .then((r) => (r.ok ? r.json() : []))
      .then((venues: VenueRow[]) => {
        setBaseUrl(venues.find((v) => v.id === venueId)?.swiftPosBaseUrl ?? '')
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [venueId])

  // Cached health only — the GET never calls the POS. 401/403 (no grant) and
  // 400 (no URL) are neutral states, never a red "not connected" strip.
  useEffect(() => {
    let alive = true
    fetch(healthUrl)
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as HealthResponse | null
        const next = healthFromResponse(r.status, body)
        if (!alive) return
        setHealthAccess(next.access)
        setHealth(next.health)
      })
      .catch(() => {
        if (!alive) return
        setHealthAccess('OK')
        setHealth(null)
      })
    return () => { alive = false }
  }, [healthUrl])

  async function saveUrl() {
    if (!venueId) return
    setSaving(true)
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swiftPosBaseUrl: baseUrl }),
    })
    setSaving(false)
    pushToast(r.ok ? 'SWIFT POS URL SAVED' : 'SAVE FAILED', r.ok ? 'success' : 'error')
    if (!r.ok) return
    // The cached snapshot belongs to the old URL — refresh the strip.
    fetch(healthUrl)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as HealthResponse | null
        const next = healthFromResponse(res.status, body)
        setHealthAccess(next.access)
        setHealth(next.health)
      })
      .catch(() => { /* the strip is best-effort */ })
  }

  async function testConnection() {
    if (!venueId) return
    setChecking(true)
    setHealthNote('')
    try {
      const r = await fetch(healthUrl, { method: 'POST' })
      const body = (await r.json().catch(() => null)) as HealthResponse | null
      const next = healthFromResponse(r.status, body)
      setHealthAccess(next.access)
      if (next.access !== 'OK') {
        setHealth(null)
        return
      }
      if (body) setHealth(body)
      if (!r.ok) {
        setHealthNote(String(body?.error ?? `CHECK FAILED (${r.status})`))
      }
    } catch {
      setHealthNote('COULD NOT REACH THE SERVER')
    } finally {
      setChecking(false)
    }
  }

  async function run() {
    setRunning(true)
    setError('')
    setReport(null)
    const params = new URLSearchParams({ drawdown: '1' })
    if (venueId) params.set('venueId', venueId)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    try {
      const r = await fetch(`/api/admin/swiftpos/sales?${params.toString()}`)
      const d = await r.json()
      if (!r.ok) {
        setError(String(d.error ?? 'PULL FAILED'))
        return
      }
      setReport(d as Report)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setRunning(false)
    }
  }

  if (!loaded) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  const consumption = report?.consumption

  const snapshot = health?.snapshot ?? null
  const identity = snapshot?.identity ?? null
  const identityStatus = identity?.status ?? null
  const baseTone = swiftPosHealthTone(snapshot)
  const tone = baseTone === 'IDLE' && health?.error ? 'DANGER' : baseTone
  const toneText = {
    OK: 'text-success',
    WARN: 'text-warning',
    DANGER: 'text-danger',
    IDLE: 'text-grey-light',
  }[tone]
  const toneBorder = tone === 'DANGER' ? 'border-danger' : 'border-grey-mid'
  const verdict =
    tone === 'OK'
      ? 'CONNECTED'
      : tone === 'WARN'
        ? 'IDENTITY UNVERIFIED'
        : tone === 'DANGER'
          ? 'NOT CONNECTED'
          : 'NOT CHECKED YET'
  const lastChecked = describeSwiftPosAge(
    snapshot?.checkedAt ?? health?.lastCheckAt ?? null,
    new Date(),
  )
  const identityLine = identityStatus
    ? [
        identityStatus,
        identity?.apiVersion ? `API ${identity.apiVersion}` : null,
        identity?.authMode ? `AUTH ${identity.authMode.toUpperCase()}` : null,
      ]
        .filter(Boolean)
        .join(' — ')
    : 'UNKNOWN'
  const lookupsLine = snapshot
    ? snapshot.ok
      ? describeLookupCounts(snapshot.counts)
      : identity?.canProceed === false
        ? 'NOT CHECKED — IDENTITY BLOCKED'
        : 'FAILED'
    : 'NOT CHECKED'
  const healthLine = snapshot?.health?.message ?? 'HEALTH: NOT AVAILABLE'
  const effectiveUrl = snapshot?.baseUrl ?? health?.baseUrl ?? (baseUrl.trim() || null)
  const lastMessage = snapshot?.message ?? health?.error ?? '—'

  return (
    <div className="max-w-5xl space-y-4">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">SWIFT POS</h1>
        <p className="font-mono text-xs text-grey-light mt-1 uppercase">
          PULL SALES AND CLERKS FROM SWIFTDOSNET. SALES ARE READ-ONLY — NOTHING IS DEDUCTED.
        </p>
      </div>

      {/* Connection status strip — cached health (GET) + TEST CONNECTION (POST) */}
      {healthAccess === 'DENIED' ? (
        <div className="border border-grey-mid p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
            ● NO ACCESS TO SWIFT POS HEALTH
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            YOUR ACCOUNT NEEDS THE OPS → INVENTORY VIEW GRANT.
          </p>
        </div>
      ) : healthAccess === 'NOT_CONFIGURED' ? (
        <div className="border border-grey-mid p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
            ● NOT CONFIGURED
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SAVE THE SWIFTDOSNET URL BELOW, THEN TEST CONNECTION.
          </p>
        </div>
      ) : (
        <div className={`border ${toneBorder} p-3 space-y-1.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`font-mono text-xs uppercase tracking-wider ${toneText}`}>
              ● {verdict}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-2xs uppercase text-grey-light">SAVE THE URL FIRST</span>
              <Button size="sm" variant="ghost" onClick={testConnection} loading={checking}>
                TEST CONNECTION
              </Button>
            </div>
          </div>
          <p className={`font-mono text-2xs uppercase ${toneText}`}>LAST MESSAGE: {lastMessage}</p>
          <div className="grid gap-x-6 gap-y-1 font-mono text-2xs uppercase text-grey-light sm:grid-cols-2">
            <span>
              IDENTITY: <span className="text-white">{identityLine}</span>
            </span>
            <span>
              LOOKUPS: <span className="text-white">{lookupsLine}</span>
            </span>
            <span className="sm:col-span-2">
              {healthLine}
            </span>
            <span>
              LAST CHECKED: <span className="text-white">{lastChecked ?? 'NEVER'}</span>
            </span>
            <span className="truncate">
              EFFECTIVE URL: <span className="text-white">{effectiveUrl ?? 'NOT SET'}</span>
            </span>
          </div>
          {healthNote && <p className="font-mono text-xs text-danger">{healthNote}</p>}
        </div>
      )}

      {/* Connection */}
      <div className="border border-grey-mid p-3 space-y-2">
        <label className="font-mono text-xs uppercase text-grey-light tracking-wider">SwiftDOSnet base URL</label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:5080"
            className="flex-1 min-w-[16rem]"
          />
          <Button size="sm" onClick={saveUrl} loading={saving}>SAVE URL</Button>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          THE SWIFTDOSNET WEB SERVICE (NO TRAILING SLASH). SALES COME FROM ITS
          <span className="text-white"> /API/ANALYTICS/SALES </span> ENDPOINT. A POS SALE LINE MATCHES A PRODUCT VIA ITS
          <span className="text-white"> SWIFTPOS ID </span> (SET ON EACH PRODUCT&apos;S MENU-ITEM).
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={section === 'sales' ? 'primary' : 'ghost'} onClick={() => setSection('sales')}>SALES</Button>
        <Button size="sm" variant={section === 'staff' ? 'primary' : 'ghost'} onClick={() => setSection('staff')}>STAFF SYNC</Button>
        <Button size="sm" variant={section === 'menu' ? 'primary' : 'ghost'} onClick={() => setSection('menu')}>MENU LINKS</Button>
        <Button size="sm" variant={section === 'members' ? 'primary' : 'ghost'} onClick={() => setSection('members')}>MEMBERS</Button>
      </div>

      {section === 'sales' && (
        <>
      {/* Range + run */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">From</label>
            <DateInput value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">To</label>
            <DateInput value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button size="sm" onClick={run} loading={running}>↻ RUN — PULL + DRAWDOWN</Button>
          <span className="font-mono text-2xs uppercase text-grey-light">BLANK DATES = TODAY (VENUE TIME)</span>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}

      {report && (
        <>
          {/* Summary */}
          <div className="border border-grey-mid p-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="RANGE" value={`${report.from} → ${report.to}`} />
              <Stat label="PRODUCTS MAPPED" value={`${report.mapped} / ${report.products}`} />
              <Stat label="UNITS SOLD" value={fmt(report.totalQty)} />
              <Stat label="UNITS MATCHED" value={fmt(report.matchedQty)} />
            </div>
          </div>

          {/* Unmatched — the mapping gaps */}
          <Section
            title={`UNMATCHED SALES (${report.unmatched.length})`}
            hint="POS products with no product carrying that SwiftPOS ID — set it to map them."
          >
            {report.unmatched.length === 0 ? (
              <p className="font-mono text-xs text-success px-3 py-2">EVERY SOLD PRODUCT IS MAPPED.</p>
            ) : (
              <Table
                head={['CODE', 'DESCRIPTION', 'QTY']}
                rows={report.unmatched.map((s) => [s.inventoryCode, s.label || '—', fmt(s.qty)])}
              />
            )}
          </Section>

          {/* Sold + how it maps */}
          <Section title={`SOLD — MATCHED (${report.matched.length})`} hint="Each sale and the product + serves it maps to.">
            {report.matched.length === 0 ? (
              <p className="font-mono text-xs text-grey-light px-3 py-2">NOTHING MATCHED FOR THIS RANGE.</p>
            ) : (
              <Table
                head={['CODE', 'PRODUCT', 'QTY', 'DRAWS']}
                rows={report.matched.map((s) => [s.inventoryCode, s.itemName ?? '—', fmt(s.qty), s.serveSummary ?? '—'])}
              />
            )}
          </Section>

          {/* Drawdown */}
          <Section
            title={`STOCK DRAWDOWN (${consumption?.drawdown.length ?? 0})`}
            hint="What selling this range would consume, vs on-hand. Grams where the item has a density."
          >
            {!consumption || consumption.drawdown.length === 0 ? (
              <p className="font-mono text-xs text-grey-light px-3 py-2">NO DRAWDOWN — NO MATCHED PRODUCTS WITH SERVES.</p>
            ) : (
              <Table
                head={['STOCK ITEM', 'REQUIRED', 'ON HAND', 'VARIANCE']}
                rows={consumption.drawdown.map((d) => [
                  d.name,
                  `${fmt(d.qty)} ${d.unit === 'BASE' ? '' : d.unit}`.trim(),
                  d.unit === 'BASE' ? fmt(d.currentQty) : '—',
                  d.variance == null ? '—' : fmt(d.variance),
                ])}
                danger={consumption.drawdown.map((d) => d.variance != null && d.variance < 0)}
              />
            )}
          </Section>

          {consumption && consumption.errors.length > 0 && (
            <Section title={`PROBLEMS (${consumption.errors.length})`} hint="Products that could not be expanded.">
              <div className="p-3 space-y-1">
                {consumption.errors.map((e, i) => (
                  <p key={i} className="font-mono text-xs text-warning">{e}</p>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
        </>
      )}

      {section === 'staff' && <SwiftPosStaffSync venueId={venueId} />}
      {section === 'menu' && <SwiftPosMenuLinks venueId={venueId} />}
      {section === 'members' && <SwiftPosMembersPanel venueId={venueId} />}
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

function Table({ head, rows, danger }: { head: string[]; rows: string[][]; danger?: boolean[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse font-mono text-xs">
        <thead>
          <tr className="bg-grey-dark/40">
            {head.map((h) => (
              <th key={h} className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`border-b border-grey-mid last:border-b-0 ${danger?.[i] ? 'text-danger' : 'text-white'}`}>
              {r.map((c, j) => (
                <td key={j} className="px-3 py-1.5 align-top">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
