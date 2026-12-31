'use client'

// Settings → SWIFT POS → PROMOTIONS (#671).
//
// Read-only definitions imported from SwiftDOSnet `GET /api/promotions`
// (contract §5.13): promotions, happy hours, discounts, mix-and-match rules,
// combos and price levels. Nothing is written back to SwiftPOS. The panel reads
// local rows from `GET /api/admin/swiftpos/promotions` (no vendor call) and
// triggers a sync with POST; a 404 on an older SwiftDOSnet build reports the
// honest NOT_AVAILABLE state instead of an empty table. Under ALL VENUES the
// panel is read-only (no venue selected, no requests).

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import {
  SWIFTPOS_PROMOTIONS_NOT_CONNECTED_MESSAGE,
  SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
  SWIFTPOS_PROMOTION_SECTIONS,
  SWIFTPOS_PROMOTION_SECTION_LABELS,
  formatPromotionTimestamp,
  promotionItemSummary,
  promotionLocationsSummary,
  promotionRuleSummary,
  promotionWindowSummary,
  type SwiftPosPromotionDefinition,
  type SwiftPosPromotionLifecycle,
  type SwiftPosPromotionSection,
} from '@/lib/swiftpos-promotions'

type RawRecord = Record<string, unknown>

function isRecord(value: unknown): value is RawRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function nullableText(value: unknown): string | null {
  const trimmed = text(value)
  return trimmed ? trimmed : null
}

function emptySectionCounts(): Record<SwiftPosPromotionSection, number> {
  const out = {} as Record<SwiftPosPromotionSection, number>
  for (const section of SWIFTPOS_PROMOTION_SECTIONS) out[section] = 0
  return out
}

function isSection(value: string): value is SwiftPosPromotionSection {
  return (SWIFTPOS_PROMOTION_SECTIONS as readonly string[]).includes(value)
}

interface PromotionRow extends SwiftPosPromotionDefinition {
  id: string
  lastSyncedAt: string
  lifecycle: SwiftPosPromotionLifecycle
}

interface PromotionSyncStateView {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastStatus: string | null
  lastError: string | null
  lastTrigger: string | null
  definitionCount: number
  sectionCounts: Record<SwiftPosPromotionSection, number> | null
  running: boolean
}

interface PromotionsData {
  venueName: string
  canEdit: boolean
  connected: boolean
  sourceError: string | null
  definitions: PromotionRow[]
  counts: Record<SwiftPosPromotionSection, number>
  syncState: PromotionSyncStateView | null
}

function parseLifecycle(value: unknown): SwiftPosPromotionLifecycle {
  const upper = text(value).toUpperCase()
  if (upper === 'UPCOMING' || upper === 'ENDED') return upper
  return 'ACTIVE'
}

function parseDefinition(raw: unknown): PromotionRow | null {
  if (!isRecord(raw)) return null
  const sectionText = text(raw.section).toUpperCase()
  if (!isSection(sectionText)) return null
  const externalId = text(raw.externalId)
  if (!externalId) return null
  const section = sectionText
  const id = text(raw.id) || `${section}:${externalId}`
  return {
    id,
    section,
    externalId,
    name: text(raw.name) || `#${externalId}`,
    kind: nullableText(raw.kind),
    active: typeof raw.active === 'boolean' ? raw.active : null,
    startsOn: nullableText(raw.startsOn),
    endsOn: nullableText(raw.endsOn),
    daysOfWeek: typeof raw.daysOfWeek === 'number' ? raw.daysOfWeek : null,
    startTime: nullableText(raw.startTime),
    endTime: nullableText(raw.endTime),
    locations: nullableText(raw.locations),
    priceLevels: nullableText(raw.priceLevels),
    familyId: nullableText(raw.familyId),
    detail: isRecord(raw.detail) ? raw.detail : {},
    raw: isRecord(raw.raw) ? raw.raw : {},
    lastSyncedAt: text(raw.lastSyncedAt),
    lifecycle: parseLifecycle(raw.lifecycle),
  }
}

function parseSyncState(raw: unknown): PromotionSyncStateView | null {
  if (!isRecord(raw)) return null
  return {
    lastAttemptAt: nullableText(raw.lastAttemptAt),
    lastSuccessAt: nullableText(raw.lastSuccessAt),
    lastStatus: nullableText(raw.lastStatus),
    lastError: nullableText(raw.lastError),
    lastTrigger: nullableText(raw.lastTrigger),
    definitionCount: typeof raw.definitionCount === 'number' ? raw.definitionCount : 0,
    sectionCounts: null,
    running: raw.running === true,
  }
}

function parseData(raw: unknown): PromotionsData | null {
  if (!isRecord(raw)) return null
  const definitions = Array.isArray(raw.definitions)
    ? raw.definitions
        .map(parseDefinition)
        .filter((row): row is PromotionRow => row !== null)
    : []
  const counts = emptySectionCounts()
  if (isRecord(raw.counts)) {
    for (const section of SWIFTPOS_PROMOTION_SECTIONS) {
      const value = Number(raw.counts[section])
      counts[section] = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
    }
  } else {
    for (const definition of definitions) counts[definition.section] += 1
  }
  return {
    venueName: text(raw.venueName),
    canEdit: raw.canEdit === true,
    connected: raw.connected !== false,
    sourceError: nullableText(raw.sourceError),
    definitions,
    counts,
    syncState: parseSyncState(raw.syncState),
  }
}

export function SwiftPosPromotions({ venueId }: { venueId: string }) {
  // Remount per venue so a previous venue's data can never render beside the
  // next venue's state.
  return <SwiftPosPromotionsForVenue key={venueId || 'ALL'} venueId={venueId} />
}

function SwiftPosPromotionsForVenue({ venueId }: { venueId: string }) {
  if (!venueId) return <AllVenuesReadOnlyNotice />
  return <SwiftPosPromotionsPanel venueId={venueId} />
}

function AllVenuesReadOnlyNotice() {
  return (
    <div className="border border-grey-mid p-3 space-y-1">
      <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
        SWIFT POS PROMOTIONS &amp; DISCOUNTS
      </h3>
      <p className="font-mono text-2xs uppercase text-warning">
        SELECT A VENUE IN THE LEFT PANEL TO SYNC SWIFT POS PROMOTIONS — ALL VENUES IS READ-ONLY.
      </p>
      <p className="font-mono text-2xs uppercase text-grey-light">
        PROMOTION, HAPPY-HOUR, DISCOUNT, MIX-AND-MATCH, COMBO AND PRICE-LEVEL DEFINITIONS ARE
        IMPORTED READ-ONLY FROM SWIFT POS. NOTHING IS WRITTEN BACK.
      </p>
    </div>
  )
}

const STATUS_BADGE: Record<SwiftPosPromotionLifecycle, string> = {
  ACTIVE: 'border-success/50 text-success',
  UPCOMING: 'border-warning/50 text-warning',
  ENDED: 'border-grey-mid text-grey-light',
}

function SwiftPosPromotionsPanel({ venueId }: { venueId: string }) {
  const [data, setData] = useState<PromotionsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; message: string } | null>(null)
  const [activeSection, setActiveSection] = useState<SwiftPosPromotionSection>('PROMOTION')

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      setError('')
      try {
        const res = await fetch(
          `/api/admin/swiftpos/promotions?venueId=${encodeURIComponent(venueId)}`,
        )
        const body = await res.json().catch(() => null)
        if (!res.ok) {
          const message =
            res.status === 401 || res.status === 403
              ? 'NO ACCESS TO SWIFT POS PROMOTIONS.'
              : text(isRecord(body) ? body.error : '') ||
                `COULD NOT LOAD SWIFT POS PROMOTIONS (${res.status})`
          setError(message.toUpperCase())
          setData(null)
          return
        }
        const parsed = parseData(body)
        if (!parsed) {
          setError('COULD NOT LOAD SWIFT POS PROMOTIONS')
          setData(null)
          return
        }
        setData(parsed)
      } catch {
        setError('COULD NOT REACH THE SERVER')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [venueId],
  )

  useEffect(() => {
    void load(false)
  }, [load])

  const refresh = useCallback(async () => {
    setSyncing(true)
    setNotice(null)
    try {
      const res = await fetch('/api/admin/swiftpos/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId }),
      })
      const body = await res.json().catch(() => null)
      const state = text(isRecord(body) ? body.state : '').toUpperCase()
      if (state === 'OK') {
        const counts = isRecord(body) && isRecord(body.counts) ? body.counts : null
        const count = (key: string) => {
          const value = counts ? Number(counts[key]) : 0
          return Number.isFinite(value) ? Math.floor(value) : 0
        }
        setNotice({
          tone: 'ok',
          message: `SYNCED — ${count('create')} NEW · ${count('update')} UPDATED · ${count('unchanged')} UNCHANGED · ${count('deactivate')} ENDED`,
        })
      } else if (state === 'NOT_AVAILABLE') {
        setNotice({
          tone: 'error',
          message:
            text(isRecord(body) ? body.error : '') || SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
        })
      } else if (state === 'AUTH_FAILED') {
        setNotice({ tone: 'error', message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN' })
      } else if (state === 'BUSY') {
        setNotice({ tone: 'error', message: 'SWIFT POS PROMOTIONS SYNC IS ALREADY RUNNING' })
      } else {
        setNotice({
          tone: 'error',
          message:
            (text(isRecord(body) ? body.error : '') || 'SWIFT POS PROMOTIONS SYNC FAILED').toUpperCase(),
        })
      }
      await load(true)
    } catch {
      setNotice({ tone: 'error', message: 'COULD NOT REACH THE SERVER' })
    } finally {
      setSyncing(false)
    }
  }, [venueId, load])

  const sectionRows = useMemo(() => {
    if (!data) return []
    return data.definitions.filter((row) => row.section === activeSection)
  }, [data, activeSection])

  const lifecycleCounts = useMemo(() => {
    const counts: Record<SwiftPosPromotionLifecycle, number> = {
      ACTIVE: 0,
      UPCOMING: 0,
      ENDED: 0,
    }
    for (const row of sectionRows) counts[row.lifecycle] += 1
    return counts
  }, [sectionRows])

  if (loading && !data) {
    return (
      <div className="border border-grey-mid p-3">
        <p className="font-mono text-xs uppercase text-grey-light">LOADING SWIFT POS PROMOTIONS…</p>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="border border-grey-mid p-3 space-y-2">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          SWIFT POS PROMOTIONS &amp; DISCOUNTS
        </h3>
        <p role="status" className="font-mono text-xs uppercase text-warning">
          {error}
        </p>
        <Button size="sm" variant="ghost" onClick={() => void load(false)}>
          RETRY
        </Button>
      </div>
    )
  }

  const syncState = data?.syncState ?? null
  const connected = data?.connected !== false
  const canEdit = data?.canEdit === true
  const sectionLabel = SWIFTPOS_PROMOTION_SECTION_LABELS[activeSection]
  const counts = data?.counts ?? emptySectionCounts()

  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              SWIFT POS PROMOTIONS &amp; DISCOUNTS
            </h3>
            <p className="font-mono text-2xs uppercase text-grey-light">
              READ-ONLY DEFINITIONS FROM SWIFTDOSNET /API/PROMOTIONS (CONTRACT §5.13). NOTHING IS
              WRITTEN BACK TO SWIFT POS. DISCOUNT ROWS NEVER DRAW STOCK.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => void refresh()}
            loading={syncing}
            disabled={!canEdit || !connected || syncing}
          >
            REFRESH
          </Button>
        </div>

        <p className="font-mono text-2xs uppercase text-grey-light">
          LAST SYNC:{' '}
          <span className="text-white">
            {formatPromotionTimestamp(syncState?.lastSuccessAt ?? null)}
          </span>
          {syncState?.lastSuccessAt ? ` · ${data?.definitions.length ?? 0} DEFINITIONS` : ' · NEVER SYNCED'}
          {syncState?.running ? ' · SYNC RUNNING' : ''}
        </p>

        {syncState?.lastStatus && syncState.lastStatus !== 'OK' && syncState.lastError && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            LAST SYNC ERROR ({syncState.lastStatus.toUpperCase()}): {syncState.lastError}
          </p>
        )}

        {!connected && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            {data?.sourceError || SWIFTPOS_PROMOTIONS_NOT_CONNECTED_MESSAGE}
          </p>
        )}

        {!canEdit && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            READ-ONLY — YOU DO NOT HAVE PERMISSION TO SYNC SWIFT POS PROMOTIONS.
          </p>
        )}

        {notice && (
          <p
            role="status"
            className={`font-mono text-2xs uppercase ${
              notice.tone === 'ok' ? 'text-success' : 'text-warning'
            }`}
          >
            {notice.message}
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {SWIFTPOS_PROMOTION_SECTIONS.map((section) => (
          <Button
            key={section}
            size="sm"
            variant={activeSection === section ? 'primary' : 'ghost'}
            onClick={() => setActiveSection(section)}
          >
            {SWIFTPOS_PROMOTION_SECTION_LABELS[section]} ({counts[section]})
          </Button>
        ))}
      </div>

      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            {sectionLabel} ({sectionRows.length})
          </h4>
          <span className="font-mono text-2xs uppercase text-grey-light">
            ACTIVE {lifecycleCounts.ACTIVE} · UPCOMING {lifecycleCounts.UPCOMING} · ENDED{' '}
            {lifecycleCounts.ENDED}
          </span>
        </div>

        {sectionRows.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {syncState?.lastSuccessAt
              ? `NO ${sectionLabel} DEFINITIONS IN SWIFT POS.`
              : `NO ${sectionLabel} SYNCED YET — PRESS REFRESH TO IMPORT FROM SWIFT POS.`}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-2xs uppercase">
              <thead className="text-grey-light">
                <tr className="border-b border-grey-mid">
                  <th className="py-1 pr-2">NAME</th>
                  <th className="py-1 pr-2">KIND / RULE</th>
                  <th className="py-1 pr-2">ITEMS / GROUPS</th>
                  <th className="py-1 pr-2">WINDOW</th>
                  <th className="py-1 pr-2">LOCATIONS</th>
                  <th className="py-1">STATUS</th>
                </tr>
              </thead>
              <tbody>
                {sectionRows.map((row) => (
                  <tr key={row.id} className="border-b border-grey-mid/40 align-top">
                    <td className="py-1 pr-2 text-white">
                      {row.name}
                      <span className="text-grey-light"> #{row.externalId}</span>
                      {row.active === false && (
                        <span className="text-warning"> · DISABLED</span>
                      )}
                    </td>
                    <td className="py-1 pr-2 text-grey-light">{promotionRuleSummary(row)}</td>
                    <td className="py-1 pr-2 text-grey-light">{promotionItemSummary(row)}</td>
                    <td className="py-1 pr-2 text-grey-light">{promotionWindowSummary(row)}</td>
                    <td className="py-1 pr-2 text-grey-light">{promotionLocationsSummary(row)}</td>
                    <td className="py-1">
                      <span
                        className={`border px-1.5 py-0.5 ${STATUS_BADGE[row.lifecycle]}`}
                      >
                        {row.lifecycle}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
