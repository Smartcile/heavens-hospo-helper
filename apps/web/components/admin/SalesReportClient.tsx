'use client'

// /admin/sales — SwiftPOS date-range sales reports area (#541).
//
// Read-only front end for GET /api/admin/swiftpos/sales/report: venue-aware
// date presets + custom range, groupBy whitelist, location filter, summary
// cards (+ additive header adjustments from SwiftDOSnet #84), share-% table,
// inline-SVG chart, completeness/fetch caption, warnings, the RECONCILE view
// (totals by day / location / media from the same endpoint) and the static
// HOW THESE NUMBERS WORK explainer. Nothing is written to SwiftPOS.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { DateNav } from '@/components/admin/DateNav'
import { SalesReportChart } from '@/components/admin/SalesReportChart'
import { SalesReportExplainer } from '@/components/admin/SalesReportExplainer'
import { localDayKey } from '@/lib/date-nav'
import { isSalesDateKey } from '@/lib/swiftpos'
import { describeLocationFilter } from '@/lib/swiftpos-location-filter'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'
import {
  masterGroupAttributionCaption,
  masterGroupAttributionWarning,
  normaliseMasterGroupAttributionStatus,
  type MasterGroupAttributionStatus,
} from '@/lib/swiftpos-master-groups'
import {
  SALES_DATE_PRESETS,
  SWIFTPOS_SALES_REPORT_GROUPS,
  SWIFTPOS_SALES_REPORT_GROUP_LABELS,
  formatSalesReportCount,
  formatSalesReportFetchedAt,
  formatSalesReportMoney,
  formatSalesReportShare,
  formatSalesReportSignedMoney,
  normaliseSalesReportDiscounts,
  normaliseSalesReportLocationScope,
  normaliseSalesReportOutsideRange,
  normaliseSalesReportPromotionPricing,
  reconciledHeaderGross,
  salesDatePresetRange,
  salesReportAverage,
  salesReportDiscountKindLabel,
  salesReportGroupLabel,
  salesReportRowLabel,
  salesReportScopeLocationIds,
  salesReportStatus,
  sortSalesReportRows,
  type SalesDatePreset,
  type SalesDatePresetKey,
  type SalesReportLocationOption,
  type SalesReportView,
  type SwiftPosSalesReportGroupBy,
} from '@/lib/swiftpos-sales-report'
import {
  SALES_REPORT_BUDGET_NO_ACCESS_COPY,
  SALES_REPORT_BUDGET_VENUE_WIDE_CAVEAT,
  buildSalesReportBudgetGrid,
  compareSalesReportBudget,
  formatSalesReportBudgetPercent,
  normaliseSalesReportBudget,
  salesReportBudgetDaysByDate,
  salesReportBudgetMissingCaveat,
  salesReportBudgetStateNote,
  salesReportBudgetSummary,
  salesReportBudgetUsable,
} from '@/lib/swiftpos-sales-report-budget'

interface ReportDefaults {
  today?: string
  timezone?: string
  from?: string
  to?: string
}

type ReportResult =
  | { kind: 'ok'; view: SalesReportView }
  | { kind: 'select-venue'; message: string; meta?: ReportDefaults }
  | { kind: 'not-configured'; message: string; meta?: ReportDefaults }
  | { kind: 'auth-failed'; message: string; meta?: ReportDefaults }
  | { kind: 'no-access'; message: string; meta?: ReportDefaults }
  | { kind: 'error'; message: string; meta?: ReportDefaults }

type NonOkReportResult = Exclude<ReportResult, { kind: 'ok' }>

type ReconcileKey = 'day' | 'location' | 'media'
type ReconcileResults = Record<ReconcileKey, ReportResult | null>
type ViewMode = 'report' | 'reconcile' | 'budget'

const RECONCILE_GROUPS: ReadonlyArray<{ key: ReconcileKey; label: string }> = [
  { key: 'day', label: 'BY DAY' },
  { key: 'location', label: 'BY LOCATION' },
  { key: 'media', label: 'BY TENDER / MEDIA' },
]

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readDefaults(body: Record<string, unknown> | null): ReportDefaults | undefined {
  if (!body) return undefined
  const today = text(body.today)
  const timezone = text(body.timezone)
  const from = text(body.from)
  const to = text(body.to)
  if (!today && !timezone && !from && !to) return undefined
  return {
    ...(today ? { today } : {}),
    ...(timezone ? { timezone } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }
}

function normaliseView(raw: Record<string, unknown>): SalesReportView {
  const view = raw as unknown as SalesReportView
  const locationScope = normaliseSalesReportLocationScope(raw.locationScope)
  const masterGroupAttribution = normaliseMasterGroupAttributionStatus(raw.masterGroupAttribution)
  const outsideRange = normaliseSalesReportOutsideRange(raw.outsideRange)
  const budget = normaliseSalesReportBudget(raw.budget)
  const next: SalesReportView = {
    ...view,
    rows: Array.isArray(view.rows) ? view.rows : [],
    locationOptions: Array.isArray(view.locationOptions) ? view.locationOptions : [],
    appliedLocations: Array.isArray(view.appliedLocations) ? view.appliedLocations : [],
    warnings: Array.isArray(view.warnings) ? view.warnings.filter((w) => typeof w === 'string') : [],
    adjustments: isRecord(view.adjustments)
      ? {
          gross: Number(view.adjustments.gross) || 0,
          net: Number(view.adjustments.net) || 0,
          gst: Number(view.adjustments.gst) || 0,
        }
      : null,
    discounts: normaliseSalesReportDiscounts(raw.discounts),
    promotionPricing: normaliseSalesReportPromotionPricing(raw.promotionPricing),
  }
  if (locationScope) next.locationScope = locationScope
  else delete next.locationScope
  if (masterGroupAttribution) next.masterGroupAttribution = masterGroupAttribution
  else delete next.masterGroupAttribution
  if (outsideRange && outsideRange.count > 0) next.outsideRange = outsideRange
  else delete next.outsideRange
  if (budget) next.budget = budget
  else delete next.budget
  return next
}

async function requestReport(params: {
  venueId: string
  from: string
  to: string
  groupBy: string
  locations: readonly string[]
  refresh?: boolean
}): Promise<ReportResult> {
  if (!params.venueId) {
    return { kind: 'select-venue', message: 'SELECT A VENUE IN THE LEFT PANEL' }
  }
  const query = new URLSearchParams()
  query.set('venueId', params.venueId)
  if (params.from) query.set('from', params.from)
  if (params.to) query.set('to', params.to)
  query.set('groupBy', params.groupBy)
  for (const location of params.locations) query.append('location', location)
  if (params.refresh) query.set('refresh', '1')

  let res: Response
  try {
    res = await fetch(`/api/admin/swiftpos/sales/report?${query.toString()}`)
  } catch {
    return { kind: 'error', message: 'COULD NOT REACH THE SERVER' }
  }
  const parsed = (await res.json().catch(() => null)) as unknown
  const body = isRecord(parsed) ? parsed : null
  const state = body ? text(body.state).toUpperCase() : ''
  const message = body ? text(body.error) || text(body.message) : ''
  const meta = readDefaults(body)

  if (res.status === 401 || res.status === 403) {
    return { kind: 'no-access', message: 'NO ACCESS TO SWIFT POS SALES.', meta }
  }
  if (state === 'SELECT_VENUE' || body?.needsVenue === true || body?.code === 'VENUE_REQUIRED') {
    return {
      kind: 'select-venue',
      message: message || 'SELECT A VENUE IN THE LEFT PANEL',
      meta,
    }
  }
  if (state === 'NOT_CONFIGURED') {
    return {
      kind: 'not-configured',
      message:
        message ||
        'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
      meta,
    }
  }
  if (state === 'AUTH_FAILED') {
    return {
      kind: 'auth-failed',
      message: message || 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      meta,
    }
  }
  if (state === 'ERROR') {
    return {
      kind: 'error',
      message: message || 'COULD NOT LOAD SWIFT POS SALES REPORT',
      meta,
    }
  }
  if (!res.ok) {
    return {
      kind: 'error',
      message: message || `SALES REPORT FAILED (HTTP ${res.status})`,
      meta,
    }
  }
  if (state !== 'OK' || !body || !Array.isArray(body.rows) || !isRecord(body.totals)) {
    return {
      kind: 'error',
      message: message || 'SALES REPORT RESPONSE WAS INCOMPLETE',
      meta,
    }
  }
  return { kind: 'ok', view: normaliseView(body) }
}

function SettingsLink() {
  return (
    <Link
      href={SETTINGS_HREF}
      className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
    >
      SETTINGS → SWIFT POS
    </Link>
  )
}

function Notice({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  tone?: 'neutral' | 'warning' | 'danger'
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-danger'
      : tone === 'warning'
        ? 'border-warning'
        : 'border-grey-mid'
  return (
    <div className={`border ${toneClass} p-3 space-y-2`}>
      {children}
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

function statusBadgeClass(status: 'COMPLETE' | 'PARTIAL' | 'TRUNCATED'): string {
  if (status === 'COMPLETE') return 'border-success text-success'
  if (status === 'PARTIAL') return 'border-warning text-warning'
  return 'border-danger text-danger'
}

function NonOkNotice({ result }: { result: NonOkReportResult }) {
  if (result.kind === 'select-venue') {
    return (
      <Notice tone="warning">
        <p className="font-mono text-xs uppercase text-warning">{result.message}</p>
      </Notice>
    )
  }
  if (result.kind === 'not-configured') {
    return (
      <Notice>
        <p className="font-mono text-xs uppercase text-grey-light">{result.message}</p>
        <SettingsLink />
      </Notice>
    )
  }
  if (result.kind === 'auth-failed') {
    return (
      <Notice tone="warning">
        <p className="font-mono text-xs uppercase text-warning">{result.message}</p>
        <SettingsLink />
      </Notice>
    )
  }
  if (result.kind === 'no-access') {
    return (
      <Notice>
        <p className="font-mono text-xs uppercase text-grey-light">
          {result.message || 'NO ACCESS TO SWIFT POS SALES.'}
        </p>
      </Notice>
    )
  }
  return (
    <Notice tone="danger">
      <p className="font-mono text-xs uppercase text-danger">{result.message}</p>
    </Notice>
  )
}

function BudgetNotes({ view }: { view: SalesReportView }) {
  const block = view.budget
  if (!block || view.groupBy.trim().toLowerCase() !== 'day') return null
  const stateNote = salesReportBudgetStateNote(block)
  const missingNote = salesReportBudgetMissingCaveat(block)
  const venueWide =
    block.access &&
    block.state !== 'NO_ACCESS' &&
    salesReportScopeLocationIds(view).length > 0
  if (!stateNote && !missingNote && !venueWide) return null
  return (
    <div className="space-y-1 px-3 py-2 border-b border-grey-mid">
      {stateNote && (
        <p role="status" className="font-mono text-2xs uppercase text-grey-light">
          {stateNote}
        </p>
      )}
      {missingNote && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {missingNote}
        </p>
      )}
      {venueWide && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {SALES_REPORT_BUDGET_VENUE_WIDE_CAVEAT}
        </p>
      )}
    </div>
  )
}

function RowsTable({ view }: { view: SalesReportView }) {
  const groupLabel = salesReportGroupLabel(view.groupBy)
  const rows = sortSalesReportRows(view.rows, view.groupBy)
  const isDay = view.groupBy.trim().toLowerCase() === 'day'
  const budgetColumns = isDay && salesReportBudgetUsable(view.budget)
  const budgetDays = budgetColumns ? salesReportBudgetDaysByDate(view.budget) : {}
  const budgetTotal = budgetColumns && view.budget ? (view.budget.total ?? null) : null
  const totalComparison = budgetColumns
    ? compareSalesReportBudget(view.totals.gross, budgetTotal)
    : null
  const heads = budgetColumns
    ? ['LABEL', 'GROSS', 'BUDGET', 'VARIANCE', 'ACHIEVED %', 'SHARE', 'NET', 'GST', 'RECEIPTS', 'AVG', 'QTY']
    : ['LABEL', 'GROSS', 'SHARE', 'NET', 'GST', 'RECEIPTS', 'AVG', 'QTY']
  return (
    <div className="border border-grey-mid">
      <div className="px-3 py-2 border-b border-grey-mid">
        <div className="font-mono text-xs uppercase tracking-wider text-white">
          SALES BY {groupLabel} ({rows.length})
        </div>
        <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">
          SHARE % = ROW GROSS ÷ TOTAL GROSS. VENDOR TOTALS WIN — A CAPPED 1,000-ROW PAGE IS
          NEVER SUMMED INTO A COMPLETE TOTAL.
        </div>
      </div>
      {view.outsideRange && view.outsideRange.count > 0 && (
        <p className="font-mono text-2xs uppercase text-warning px-3 py-2 border-b border-grey-mid">
          OUTSIDE RANGE HIDDEN: {view.outsideRange.count}{' '}
          {view.outsideRange.count === 1 ? 'DAY ROW' : 'DAY ROWS'} ·{' '}
          {formatSalesReportMoney(view.outsideRange.gross)} GROSS — TOTALS INCLUDE THEM
          (RECEIPT-TIME RANGE).
        </p>
      )}
      <BudgetNotes view={view} />
      {rows.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light px-3 py-2">
          NO SALES FOR THIS RANGE.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse font-mono text-xs">
            <thead>
              <tr className="bg-grey-dark/40">
                {heads.map((head) => (
                  <th
                    key={head}
                    scope="col"
                    className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
                  >
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const budgetDay = budgetColumns ? budgetDays[row.key] : undefined
                const rowBudget = budgetDay ? budgetDay.amount : null
                const comparison = budgetColumns
                  ? compareSalesReportBudget(row.gross, rowBudget)
                  : null
                return (
                  <tr key={row.key} className="border-b border-grey-mid text-white">
                    <td className="px-3 py-1.5 align-top">
                      {salesReportRowLabel(row, view.locationOptions)}
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportMoney(row.gross)}
                    </td>
                    {budgetColumns && (
                      <>
                        <td className="px-3 py-1.5 align-top">
                          {formatSalesReportMoney(rowBudget)}
                        </td>
                        <td className="px-3 py-1.5 align-top">
                          {formatSalesReportSignedMoney(comparison?.variance)}
                        </td>
                        <td className="px-3 py-1.5 align-top">
                          {formatSalesReportBudgetPercent(comparison?.achievedPercent)}
                        </td>
                      </>
                    )}
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportShare(row.gross, view.totals.gross)}
                    </td>
                    <td className="px-3 py-1.5 align-top">{formatSalesReportMoney(row.net)}</td>
                    <td className="px-3 py-1.5 align-top">{formatSalesReportMoney(row.gst)}</td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportCount(row.receipts)}
                    </td>
                    <td className="px-3 py-1.5 align-top">{formatSalesReportMoney(row.avg)}</td>
                    <td className="px-3 py-1.5 align-top">{formatSalesReportCount(row.qty)}</td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="text-white">
                <td className="px-3 py-1.5 uppercase">TOTAL</td>
                <td className="px-3 py-1.5">{formatSalesReportMoney(view.totals.gross)}</td>
                {budgetColumns && (
                  <>
                    <td className="px-3 py-1.5">{formatSalesReportMoney(budgetTotal)}</td>
                    <td className="px-3 py-1.5">
                      {formatSalesReportSignedMoney(totalComparison?.variance)}
                    </td>
                    <td className="px-3 py-1.5">
                      {formatSalesReportBudgetPercent(totalComparison?.achievedPercent)}
                    </td>
                  </>
                )}
                <td className="px-3 py-1.5">
                  {formatSalesReportShare(view.totals.gross, view.totals.gross)}
                </td>
                <td className="px-3 py-1.5">{formatSalesReportMoney(view.totals.net)}</td>
                <td className="px-3 py-1.5">{formatSalesReportMoney(view.totals.gst)}</td>
                <td className="px-3 py-1.5">
                  {formatSalesReportCount(view.totals.receipts)}
                </td>
                <td className="px-3 py-1.5">
                  {formatSalesReportMoney(salesReportAverage(view.totals))}
                </td>
                <td className="px-3 py-1.5">{formatSalesReportCount(view.totals.qty)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

function AttributionNotes({ status }: { status?: MasterGroupAttributionStatus }) {
  const caption = masterGroupAttributionCaption(status)
  const warning = masterGroupAttributionWarning(status)
  return (
    <>
      {caption && (
        <p className="font-mono text-2xs uppercase text-grey-light">{caption}</p>
      )}
      {warning && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {warning}
        </p>
      )}
    </>
  )
}

function AdjustmentsBlock({ view }: { view: SalesReportView }) {
  if (!view.adjustments) {
    if (view.masterGroupAttribution?.applied) {
      return (
        <p className="font-mono text-2xs uppercase text-warning">
          HEADER ADJUSTMENTS CANNOT BE RECONCILED WHILE SALES ARE ATTRIBUTED BY MASTER GROUP —
          TOTALS ARE COUNTED REVENUE LINES ONLY.
        </p>
      )
    }
    if (view.totalsSource === 'ROWS') {
      return (
        <p className="font-mono text-2xs uppercase text-warning">
          HEADER ADJUSTMENTS NOT REPORTED — TOTALS ARE SUMMED FROM A RESTRICTED LOCATION SUBSET
          OR VISIBLE ROWS; HEADER RESIDUAL CANNOT BE RECONCILED AGAINST ROW-SUMMED TOTALS.
        </p>
      )
    }
    return (
      <p className="font-mono text-2xs uppercase text-warning">
        HEADER ADJUSTMENTS NOT REPORTED — THIS SWIFTDOSNET BUILD CANNOT RECONCILE TIPS / HEADER
        RESIDUAL; TOTALS ARE COUNTED REVENUE LINES ONLY.
      </p>
    )
  }
  const reconciled = reconciledHeaderGross(
    view.totals.gross,
    view.adjustments,
    view.totalsSource,
  )
  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
        HEADER ADJUSTMENTS — TIPS / ROUNDING
      </h3>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat
          label="ADJUSTMENTS GROSS"
          value={formatSalesReportSignedMoney(view.adjustments.gross)}
        />
        <Stat
          label="ADJUSTMENTS NET"
          value={formatSalesReportSignedMoney(view.adjustments.net)}
        />
        <Stat
          label="ADJUSTMENTS GST"
          value={formatSalesReportSignedMoney(view.adjustments.gst)}
        />
        {reconciled !== null && (
          <Stat label="GROSS + ADJUSTMENTS" value={formatSalesReportMoney(reconciled)} />
        )}
      </div>
      {reconciled === null ? (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          HEADER ADJUSTMENTS CANNOT BE ADDED TO ROW-SUMMED OR RESTRICTED TOTALS — THE RECEIPT /
          TENDER TOTAL CANNOT BE RECONCILED FROM THIS RESPONSE.
        </p>
      ) : (
        <>
          <p className="font-mono text-2xs uppercase text-grey-light">
            HEADER RESIDUAL = RECEIPT HEADER SALE_TOTAL MINUS COUNTED REVENUE LINES (SWIFTDOSNET
            #84). TOTALS.GROSS + ADJUSTMENTS.GROSS = RECEIPT / TENDER TOTAL.
          </p>
          {view.partial && (
            <p role="status" className="font-mono text-2xs uppercase text-warning">
              PARTIAL — GROSS + ADJUSTMENTS COVERS THE SUCCESSFUL LOCATION CALLS ONLY.
            </p>
          )}
        </>
      )}
    </div>
  )
}

function DiscountsBlock({ view }: { view: SalesReportView }) {
  const discounts = view.discounts ?? null
  const pricing = view.promotionPricing ?? null
  if (discounts === null && pricing === null) {
    return (
      <div className="border border-grey-mid p-3 space-y-1">
        <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          DISCOUNTS &amp; PROMOTION PRICING
        </h3>
        <p className="font-mono text-2xs uppercase text-warning">
          DISCOUNTS / PROMOTION PRICING NOT REPORTED — THIS SWIFTDOSNET BUILD DOES NOT RETURN THE
          ADDITIVE DISCOUNT BLOCKS (OR A RESTRICTED LOCATION SUBSET CANNOT ATTRIBUTE THEM). TOTALS
          ARE UNCHANGED; DISCOUNT LINES ARE ALREADY INSIDE GROSS.
        </p>
      </div>
    )
  }
  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
        DISCOUNTS &amp; PROMOTION PRICING
      </h3>
      {pricing && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label="PROMO LINES" value={formatSalesReportCount(pricing.lines)} />
            <Stat label="PROMO ACTUAL GROSS" value={formatSalesReportMoney(pricing.actualGross)} />
            <Stat
              label="PROMO STANDARD GROSS"
              value={formatSalesReportMoney(pricing.standardGross)}
            />
            <Stat
              label="PROMOTION DISCOUNT (EST.)"
              value={formatSalesReportMoney(pricing.discount)}
            />
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ACTUAL-VS-STANDARD ESTIMATE FOR PROMOTED LINES ONLY (GST-INCLUSIVE). TOTALS ALREADY
            REPORT THE ACTUAL RUNG AMOUNTS — THIS IS NOT SUBTRACTED AGAIN. STOCK CONSUMPTION IS
            UNCHANGED: DISCOUNT ROWS DO NOT DRAW STOCK.
          </p>
        </>
      )}
      {discounts === null ? (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          APPLIED-DISCOUNT BREAKDOWN NOT REPORTED — OLDER SWIFTDOSNET BUILD OR RESTRICTED LOCATION
          SUBSET.
        </p>
      ) : discounts.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO APPLIED DISCOUNTS / MIX-AND-MATCH LINES IN THIS RANGE.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-2xs uppercase">
            <thead className="text-grey-light">
              <tr className="border-b border-grey-mid">
                <th className="py-1 pr-2">KIND / ID</th>
                <th className="py-1 pr-2">LINES</th>
                <th className="py-1 pr-2">RECEIPTS</th>
                <th className="py-1">AMOUNT</th>
              </tr>
            </thead>
            <tbody>
              {discounts.map((entry) => (
                <tr key={`${entry.kind}:${entry.id}`} className="border-b border-grey-mid/40">
                  <td className="py-1 pr-2 text-white">
                    {salesReportDiscountKindLabel(entry.kind)} #{entry.id}
                  </td>
                  <td className="py-1 pr-2 text-grey-light">
                    {formatSalesReportCount(entry.lines)}
                  </td>
                  <td className="py-1 pr-2 text-grey-light">
                    {formatSalesReportCount(entry.receipts)}
                  </td>
                  <td className="py-1 text-grey-light">
                    {formatSalesReportSignedMoney(entry.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="font-mono text-2xs uppercase text-grey-light">
        DISCOUNTS ARE ALREADY INSIDE GROSS AS NEGATIVE CHILD LINES — NOT SUBTRACTED AGAIN. STOCK
        STILL MOVES BY ITEMS SOLD; DISCOUNT ROWS DO NOT DRAW STOCK. NAMES: JOIN KIND + ID TO
        SETTINGS → SWIFT POS → PROMOTIONS.
      </p>
    </div>
  )
}

function Warnings({ view }: { view: SalesReportView }) {
  const status = salesReportStatus(view)
  return (
    <div className="space-y-1">
      {view.warnings.map((warning) => (
        <p key={warning} role="status" className="font-mono text-2xs uppercase text-warning">
          {warning}
        </p>
      ))}
      {status === 'TRUNCATED' && (
        <p className="font-mono text-2xs uppercase text-warning">
          {view.totalsSource === 'ROWS'
            ? 'TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT FOR THIS GROUPING AND TOTALS ARE SUMMED FROM THE VISIBLE ROWS ONLY; THIS REPORT IS INCOMPLETE.'
            : view.partial
              ? 'TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT AND ONE OR MORE LOCATION CALLS FAILED OR TOTALS ARE INCOMPLETE; THIS REPORT IS NOT COMPLETE.'
              : 'TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT FOR THIS GROUPING; ROWS MAY BE INCOMPLETE. TOTALS ARE THE POS FULL-SET TOTALS WHEN PROVIDED.'}
        </p>
      )}
      {(status === 'PARTIAL' || view.partial) && (
        <p className="font-mono text-2xs uppercase text-warning">
          PARTIAL — ONE OR MORE LOCATION CALLS FAILED OR THE POS DID NOT RETURN FULL TOTALS;
          TOTALS MAY BE INCOMPLETE.
        </p>
      )}
    </div>
  )
}

function ReportViewPanel({ view }: { view: SalesReportView }) {
  const status = salesReportStatus(view)
  const groupLabel = salesReportGroupLabel(view.groupBy)
  const scopeLabel = describeLocationFilter(
    salesReportScopeLocationIds(view),
    view.locationOptions,
  )
  const chartRows: SwiftPosGroupedSalesRow[] = sortSalesReportRows(
    view.rows,
    view.groupBy,
  ).map((row) => ({
    ...row,
    label: salesReportRowLabel(row, view.locationOptions),
  }))

  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-mono text-sm uppercase tracking-wider text-white">
              SALES REPORT — {groupLabel}
            </h2>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {view.venueName || view.venueId}
              {view.sharedFrom ? ` · SHARED FROM ${view.sharedFrom}` : ''}
            </p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              FETCHED {formatSalesReportFetchedAt(view.fetchedAt, view.timezone)}
              {view.cached ? ' · CACHED' : ''}
            </p>
          </div>
          <span
            className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusBadgeClass(status)}`}
          >
            {status}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 font-mono text-2xs uppercase text-grey-light">
          <span>
            RANGE {view.from} → {view.to}
          </span>
          <span>GROUP BY {groupLabel}</span>
          <span>SCOPE {scopeLabel}</span>
          <span>
            {view.tradingDay.label}
            {view.tradingDay.defaulted ? ' · DEFAULTED' : ''}
          </span>
        </div>
        <AttributionNotes status={view.masterGroupAttribution} />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Stat label="GROSS (GST INCL)" value={formatSalesReportMoney(view.totals.gross)} />
          <Stat label="NET" value={formatSalesReportMoney(view.totals.net)} />
          <Stat label="GST" value={formatSalesReportMoney(view.totals.gst)} />
          <Stat label="RECEIPTS" value={formatSalesReportCount(view.totals.receipts)} />
          <Stat label="AVG" value={formatSalesReportMoney(salesReportAverage(view.totals))} />
          <Stat label="QTY" value={formatSalesReportCount(view.totals.qty)} />
        </div>
        <Warnings view={view} />
      </div>

      <AdjustmentsBlock view={view} />

      <DiscountsBlock view={view} />

      {chartRows.length > 0 && (
        <div className="border border-grey-mid p-3 space-y-2">
          <h3 className="font-mono text-xs uppercase tracking-wider text-white">
            GROSS BY {groupLabel} — CHART
          </h3>
          <SalesReportChart
            rows={chartRows}
            groupBy={view.groupBy}
            venueName={view.venueName || view.venueId}
            sharedFrom={view.sharedFrom}
            budget={view.groupBy.trim().toLowerCase() === 'day' ? view.budget : null}
          />
          {view.groupBy.trim().toLowerCase() !== 'day' && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              BUDGET COMPARISON IS DAY-BY-DAY — USE THE BUDGET VIEW FOR DAILY ACTUAL VS BUDGET.
            </p>
          )}
        </div>
      )}

      <RowsTable view={view} />
    </div>
  )
}

function ReconcileSection({
  label,
  result,
}: {
  label: string
  result: ReportResult | null
}) {
  if (!result) {
    return (
      <div className="border border-grey-mid p-3">
        <h3 className="font-mono text-xs uppercase tracking-wider text-white">
          RECONCILE — {label}
        </h3>
        <p role="status" className="font-mono text-xs uppercase text-grey-light mt-2">
          PULLING…
        </p>
      </div>
    )
  }
  if (result.kind !== 'ok') {
    return (
      <div className="border border-grey-mid p-3 space-y-2">
        <h3 className="font-mono text-xs uppercase tracking-wider text-white">
          RECONCILE — {label}
        </h3>
        <NonOkNotice result={result} />
      </div>
    )
  }
  const view = result.view
  const status = salesReportStatus(view)
  const reconciled = reconciledHeaderGross(
    view.totals.gross,
    view.adjustments,
    view.totalsSource,
  )
  return (
    <div className="border border-grey-mid p-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-mono text-xs uppercase tracking-wider text-white">
            RECONCILE — {label}
          </h3>
          <p className="font-mono text-2xs uppercase text-grey-light">
            FETCHED {formatSalesReportFetchedAt(view.fetchedAt, view.timezone)}
            {view.cached ? ' · CACHED' : ''}
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            RANGE {view.from} → {view.to}
          </p>
        </div>
        <span
          className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusBadgeClass(status)}`}
        >
          {status}
        </span>
      </div>
      <AttributionNotes status={view.masterGroupAttribution} />
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Stat label="GROSS (GST INCL)" value={formatSalesReportMoney(view.totals.gross)} />
        <Stat
          label="ADJUSTMENTS GROSS"
          value={
            view.adjustments
              ? formatSalesReportSignedMoney(view.adjustments.gross)
              : '—'
          }
        />
        {reconciled !== null && (
          <Stat label="GROSS + ADJUSTMENTS" value={formatSalesReportMoney(reconciled)} />
        )}
        <Stat label="NET" value={formatSalesReportMoney(view.totals.net)} />
        <Stat label="GST" value={formatSalesReportMoney(view.totals.gst)} />
        <Stat label="RECEIPTS" value={formatSalesReportCount(view.totals.receipts)} />
      </div>
      {view.adjustments ? (
        <>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ADJUSTMENTS NET {formatSalesReportSignedMoney(view.adjustments.net)} · GST{' '}
            {formatSalesReportSignedMoney(view.adjustments.gst)} · ENVELOPE-LEVEL HEADER RESIDUAL
            (TIPS / ROUNDING).
          </p>
          {reconciled === null && (
            <p role="status" className="font-mono text-2xs uppercase text-warning">
              HEADER ADJUSTMENTS CANNOT BE ADDED TO ROW-SUMMED OR RESTRICTED TOTALS — THE RECEIPT
              / TENDER TOTAL CANNOT BE RECONCILED FROM THIS RESPONSE.
            </p>
          )}
          {reconciled !== null && view.partial && (
            <p role="status" className="font-mono text-2xs uppercase text-warning">
              PARTIAL — GROSS + ADJUSTMENTS COVERS THE SUCCESSFUL LOCATION CALLS ONLY.
            </p>
          )}
        </>
      ) : (
        <p className="font-mono text-2xs uppercase text-warning">
          {view.masterGroupAttribution?.applied
            ? 'ADJUSTMENTS NOT REPORTED — SALES ARE ATTRIBUTED BY MASTER GROUP; HEADER RESIDUAL CANNOT BE SPLIT BY MASTER GROUP.'
            : 'ADJUSTMENTS NOT REPORTED — OLDER SWIFTDOSNET BUILD OR A RESTRICTED LOCATION SUBSET; HEADER RESIDUAL CANNOT BE RECONCILED ON THIS BREAKDOWN.'}
        </p>
      )}
      <Warnings view={view} />
      <RowsTable view={view} />
    </div>
  )
}

function ReconcilePanel({ results }: { results: ReconcileResults | null }) {
  if (!results) {
    return (
      <div className="border border-grey-mid p-3">
        <p className="font-mono text-xs uppercase text-grey-light">
          RUN RECONCILE TO LOAD TOTALS BY DAY, LOCATION AND TENDER / MEDIA FOR THE SELECTED
          RANGE.
        </p>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-1">
        <h2 className="font-mono text-xs uppercase tracking-wider text-white">
          RECONCILE — TOTALS BY DAY, LOCATION AND TENDER / MEDIA
        </h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          THESE ARE THE SAME SWIFTDOSNET TOTALS USED BY THE REPORT AND DASHBOARD; HHH DOES NOT
          READ OR RECONSTRUCT THE SWIFTPOS GUI REPORT. COMPARE THE DAY ROWS TO SWIFTPOS FOR THE
          SAME RECEIPT RANGE. HEADER ADJUSTMENTS ARE ENVELOPE-LEVEL AND DO NOT CHANGE BY
          GROUPBY.
        </p>
      </div>
      {RECONCILE_GROUPS.map((entry) => (
        <ReconcileSection
          key={entry.key}
          label={entry.label}
          result={results[entry.key]}
        />
      ))}
    </div>
  )
}

function BudgetPanel({ result }: { result: ReportResult | null }) {
  if (!result) {
    return (
      <div className="border border-grey-mid p-3">
        <p className="font-mono text-xs uppercase text-grey-light">
          RUN BUDGET TO LOAD ACTUAL VS BUDGET BY DAY FOR THE SELECTED RANGE.
        </p>
      </div>
    )
  }
  if (result.kind !== 'ok') {
    return (
      <div className="border border-grey-mid p-3 space-y-2">
        <h2 className="font-mono text-xs uppercase tracking-wider text-white">
          BUDGET — ACTUAL VS BUDGET BY DAY
        </h2>
        <NonOkNotice result={result} />
      </div>
    )
  }
  const view = result.view
  const status = salesReportStatus(view)
  const block = view.budget
  const header = (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="font-mono text-xs uppercase tracking-wider text-white">
          BUDGET — ACTUAL VS BUDGET BY DAY
        </h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          {view.venueName || view.venueId}
          {view.sharedFrom ? ` · SHARED FROM ${view.sharedFrom}` : ''}
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light">
          RANGE {view.from} → {view.to} · FETCHED{' '}
          {formatSalesReportFetchedAt(view.fetchedAt, view.timezone)}
          {view.cached ? ' · CACHED' : ''}
        </p>
      </div>
      <span
        className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusBadgeClass(status)}`}
      >
        {status}
      </span>
    </div>
  )
  if (!block || !block.access || block.state === 'NO_ACCESS') {
    return (
      <div className="border border-grey-mid p-3 space-y-2">
        {header}
        <p role="status" className="font-mono text-2xs uppercase text-grey-light">
          {block && !block.access
            ? SALES_REPORT_BUDGET_NO_ACCESS_COPY
            : 'BUDGET DATA IS NOT AVAILABLE ON THIS RESPONSE.'}
        </p>
      </div>
    )
  }
  const summary = salesReportBudgetSummary(view.totals.gross, block)
  const grid = buildSalesReportBudgetGrid({
    from: view.from,
    to: view.to,
    rows: view.rows,
    budget: block,
  })
  const rowByDate = new Map(view.rows.map((row) => [row.key, row]))
  const gridChartRows: SwiftPosGroupedSalesRow[] = grid.map((row) => {
    const source = rowByDate.get(row.date)
    return {
      key: row.date,
      label: row.date,
      gross: row.actual,
      net: source?.net ?? 0,
      gst: source?.gst ?? 0,
      receipts: source?.receipts ?? 0,
      qty: source?.qty ?? 0,
      avg: source?.avg ?? null,
    }
  })
  const venueWide = salesReportScopeLocationIds(view).length > 0
  const stateNote = salesReportBudgetStateNote(block)
  const missingNote = salesReportBudgetMissingCaveat(block)
  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-3">
        {header}
        {stateNote && (
          <p role="status" className="font-mono text-2xs uppercase text-grey-light">
            {stateNote}
          </p>
        )}
        {missingNote && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            {missingNote}
          </p>
        )}
        {venueWide && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            {SALES_REPORT_BUDGET_VENUE_WIDE_CAVEAT}
          </p>
        )}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label="BUDGET" value={formatSalesReportMoney(summary.budget)} />
            <Stat label="ACTUAL (GST INCL)" value={formatSalesReportMoney(summary.actual)} />
            <Stat label="VARIANCE" value={formatSalesReportSignedMoney(summary.variance)} />
            <Stat
              label="ACHIEVED %"
              value={formatSalesReportBudgetPercent(summary.achievedPercent)}
            />
          </div>
        )}
        <p className="font-mono text-2xs uppercase text-grey-light">
          ACTUAL = COUNTED REVENUE GROSS (GST INCL, EXCLUDES HEADER ADJUSTMENTS). RANGE ACTUAL IS
          THE VENDOR RECEIPT-TIME TOTAL; GRID ACTUALS ARE DAY-ROW GROSS (SOLD TIME).
        </p>
        <Warnings view={view} />
      </div>

      {grid.length > 0 && (
        <div className="border border-grey-mid">
          <div className="px-3 py-2 border-b border-grey-mid">
            <h3 className="font-mono text-xs uppercase tracking-wider text-white">
              ACTUAL VS BUDGET — DAY BY DAY ({grid.length})
            </h3>
            <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
              NO-SALES DAYS SHOW $0.00 ACTUAL · MISSING BUDGET DAYS SHOW — AND ARE EXCLUDED FROM
              THE BUDGET TOTAL · CLOSED DAYS SHOW $0.00 BUDGET.
            </p>
            {view.outsideRange && view.outsideRange.count > 0 && (
              <p className="font-mono text-2xs uppercase text-warning mt-1">
                OUTSIDE RANGE HIDDEN: {view.outsideRange.count}{' '}
                {view.outsideRange.count === 1 ? 'DAY ROW' : 'DAY ROWS'} ·{' '}
                {formatSalesReportMoney(view.outsideRange.gross)} GROSS — RANGE TOTALS INCLUDE
                THEM; DAY VARIANCES MAY NOT SUM TO THE RANGE VARIANCE.
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="bg-grey-dark/40">
                  {['DATE', 'ACTUAL', 'BUDGET', 'VARIANCE', 'ACHIEVED %'].map((head) => (
                    <th
                      key={head}
                      scope="col"
                      className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
                    >
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.map((row) => (
                  <tr
                    key={row.date}
                    data-date={row.date}
                    className="border-b border-grey-mid text-white"
                  >
                    <td className="px-3 py-1.5 align-top">
                      {row.date}
                      {row.closed ? ' · CLOSED' : ''}
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportMoney(row.actual)}
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportMoney(row.budget)}
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportSignedMoney(row.variance)}
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      {formatSalesReportBudgetPercent(row.achievedPercent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {gridChartRows.length > 0 && (
        <div className="border border-grey-mid p-3 space-y-2">
          <h3 className="font-mono text-xs uppercase tracking-wider text-white">
            ACTUAL VS BUDGET BY DAY — CHART
          </h3>
          <SalesReportChart
            rows={gridChartRows}
            groupBy="day"
            venueName={view.venueName || view.venueId}
            sharedFrom={view.sharedFrom}
            budget={block}
          />
        </div>
      )}
    </div>
  )
}

export function SalesReportClient({ venueId }: { venueId: string }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preset, setPreset] = useState<SalesDatePreset>('today')
  const [groupBy, setGroupBy] = useState<SwiftPosSalesReportGroupBy>('day')
  const [locations, setLocations] = useState<string[]>([])
  const [today, setToday] = useState('')
  const [locationOptions, setLocationOptions] = useState<SalesReportLocationOption[]>([])
  const [viewMode, setViewMode] = useState<ViewMode>('report')
  const [result, setResult] = useState<ReportResult | null>(null)
  const [reconcile, setReconcile] = useState<ReconcileResults | null>(null)
  const [budgetResult, setBudgetResult] = useState<ReportResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [appliedQuery, setAppliedQuery] = useState<{
    from: string
    to: string
    groupBy: string
    locations: string[]
    viewMode: ViewMode
  } | null>(null)

  const applyDefaults = useCallback((next: ReportResult) => {
    const meta =
      next.kind === 'ok'
        ? { today: next.view.today, timezone: next.view.timezone }
        : next.meta
    if (meta?.today) setToday(meta.today)
    if (next.kind === 'ok') {
      setLocationOptions(next.view.locationOptions)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setReconcile(null)
    setBudgetResult(null)
    setAppliedQuery(null)
    if (!venueId) {
      setLoading(false)
      setResult({ kind: 'select-venue', message: 'SELECT A VENUE IN THE LEFT PANEL' })
      return
    }
    setLoading(true)
    void requestReport({ venueId, from: '', to: '', groupBy: 'day', locations: [] }).then(
      (next) => {
        if (cancelled) return
        setLoading(false)
        applyDefaults(next)
        if (next.kind === 'ok') {
          setFrom(next.view.from)
          setTo(next.view.to)
          setPreset('today')
          setGroupBy('day')
          setLocationOptions(next.view.locationOptions)
          setAppliedQuery({
            from: next.view.from,
            to: next.view.to,
            groupBy: next.view.groupBy,
            locations: [],
            viewMode: 'report',
          })
        } else if (next.meta?.from && next.meta?.to) {
          setFrom(next.meta.from)
          setTo(next.meta.to)
          setPreset('today')
        }
        setResult(next)
      },
    )
    return () => {
      cancelled = true
    }
  }, [venueId, applyDefaults])

  function selectionKey(q: {
    from: string
    to: string
    groupBy: string
    locations: readonly string[]
    viewMode: ViewMode
  }): string {
    return JSON.stringify({
      from: q.from,
      to: q.to,
      groupBy: q.viewMode === 'report' ? q.groupBy : '',
      locations: [...q.locations].sort(),
      viewMode: q.viewMode,
    })
  }

  async function runWith(selection: {
    from: string
    to: string
    groupBy: SwiftPosSalesReportGroupBy
    locations: string[]
    viewMode: ViewMode
    force?: boolean
  }) {
    if (!venueId) {
      setResult({ kind: 'select-venue', message: 'SELECT A VENUE IN THE LEFT PANEL' })
      return
    }
    const force = selection.force === true
    setLoading(true)
    try {
      if (selection.viewMode === 'reconcile') {
        const results = await Promise.all(
          RECONCILE_GROUPS.map((entry) =>
            requestReport({
              venueId,
              from: selection.from,
              to: selection.to,
              groupBy: entry.key,
              locations: selection.locations,
              refresh: force,
            }),
          ),
        )
        setReconcile({ day: results[0], location: results[1], media: results[2] })
        for (const next of results) applyDefaults(next)
      } else if (selection.viewMode === 'budget') {
        const next = await requestReport({
          venueId,
          from: selection.from,
          to: selection.to,
          groupBy: 'day',
          locations: selection.locations,
          refresh: force,
        })
        applyDefaults(next)
        setBudgetResult(next)
      } else {
        const next = await requestReport({
          venueId,
          from: selection.from,
          to: selection.to,
          groupBy: selection.groupBy,
          locations: selection.locations,
          refresh: force,
        })
        applyDefaults(next)
        setResult(next)
      }
      setAppliedQuery({
        from: selection.from,
        to: selection.to,
        groupBy: selection.viewMode === 'report' ? selection.groupBy : '',
        locations: [...selection.locations],
        viewMode: selection.viewMode,
      })
    } finally {
      setLoading(false)
    }
  }

  async function run(force = false) {
    await runWith({ from, to, groupBy, locations, viewMode, force })
  }

  function choosePreset(key: SalesDatePresetKey) {
    setPreset(key)
    const range = salesDatePresetRange(key, today)
    if (range.from && range.to) {
      setFrom(range.from)
      setTo(range.to)
      // Owner-approved (#578): a preset click re-runs the report immediately.
      void runWith({
        from: range.from,
        to: range.to,
        groupBy,
        locations,
        viewMode,
      })
    }
  }

  function toggleLocation(id: string) {
    setLocations((prev) =>
      prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id],
    )
  }

  const anchorDay = isSalesDateKey(from)
    ? from
    : isSalesDateKey(today)
      ? today
      : localDayKey()
  const validRange =
    isSalesDateKey(from) && isSalesDateKey(to) ? { start: from, end: to } : undefined
  const validToday = isSalesDateKey(today) ? today : undefined
  const staleSelection =
    !loading &&
    appliedQuery !== null &&
    selectionKey(appliedQuery) !== selectionKey({ from, to, groupBy, locations, viewMode })

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="font-mono text-xl uppercase tracking-widest text-white">SALES REPORTS</h1>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SWIFT POS DATE-RANGE SALES — READ-ONLY. EVERY NUMBER COMES FROM THE SWIFT POS
            CONNECTION; NOTHING IS WRITTEN BACK.
          </p>
        </div>
        <div className="text-right">
          <DateNav
            date={anchorDay}
            range={validRange}
            today={validToday}
            onChange={(_, r) => {
              setFrom(r.start)
              setTo(r.end)
              setPreset('custom')
              // Owner-approved (#578): a date-picker change re-runs the report.
              void runWith({ from: r.start, to: r.end, groupBy, locations, viewMode })
            }}
          />
        </div>
      </header>

      <div className="border border-grey-mid p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1" role="group" aria-label="REPORT VIEW">
            <button
              type="button"
              aria-pressed={viewMode === 'report'}
              onClick={() => setViewMode('report')}
              className={`font-mono text-2xs uppercase border px-2 py-1 transition-colors ${
                viewMode === 'report'
                  ? 'border-white text-white'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              REPORT
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'budget'}
              onClick={() => setViewMode('budget')}
              className={`font-mono text-2xs uppercase border px-2 py-1 transition-colors ${
                viewMode === 'budget'
                  ? 'border-white text-white'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              BUDGET
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'reconcile'}
              onClick={() => setViewMode('reconcile')}
              className={`font-mono text-2xs uppercase border px-2 py-1 transition-colors ${
                viewMode === 'reconcile'
                  ? 'border-white text-white'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              RECONCILE
            </button>
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="DATE PRESETS">
            {SALES_DATE_PRESETS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                aria-pressed={preset === entry.key}
                disabled={!today}
                onClick={() => choosePreset(entry.key)}
                className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors disabled:opacity-40 ${
                  preset === entry.key
                    ? 'border-white text-white'
                    : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <Select
            label="GROUP BY"
            aria-label="GROUP BY"
            value={groupBy}
            onChange={(event) =>
              setGroupBy(event.target.value as SwiftPosSalesReportGroupBy)
            }
            options={SWIFTPOS_SALES_REPORT_GROUPS.map((group) => ({
              value: group,
              label: SWIFTPOS_SALES_REPORT_GROUP_LABELS[group],
            }))}
            className="w-48"
          />
          <Button
            size="sm"
            onClick={() => void run(false)}
            loading={loading}
            disabled={!venueId}
          >
            {viewMode === 'reconcile'
              ? '↻ RUN RECONCILE'
              : viewMode === 'budget'
                ? '↻ RUN BUDGET'
                : '↻ RUN REPORT'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(true)}
            loading={loading}
            disabled={!venueId}
          >
            ↻ REFRESH
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            BLANK DATES = VENUE TRADING DAY{today ? ` (${today})` : ''} · MAX 366 DAYS
          </span>
        </div>

        {locationOptions.length > 0 && (
          <div className="space-y-2" role="group" aria-label="LOCATION FILTER">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                LOCATION FILTER
              </h2>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {locations.length === 0
                  ? 'ALL LOCATIONS'
                  : `${locations.length} SELECTED — APPLIES TO THE REPORT`}
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                aria-pressed={locations.length === 0}
                onClick={() => setLocations([])}
                className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
                  locations.length === 0
                    ? 'border-white text-white'
                    : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                }`}
              >
                ALL
              </button>
              {locationOptions.map((option) => {
                const active = locations.includes(option.id)
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleLocation(option.id)}
                    className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
                      active
                        ? 'border-white text-white'
                        : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                    }`}
                  >
                    {option.name || `LOCATION ${option.id}`}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          DAY / WEEK / MONTH / HOUR BUCKETS USE THE LINE SOLD TIME WHILE THE RANGE FILTER USES
          RECEIPT TIME; TENDER / MEDIA ATTRIBUTES A RECEIPT TO ITS LARGEST TENDER. SEE HOW
          THESE NUMBERS WORK BELOW.
        </p>
        {staleSelection && appliedQuery && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            SELECTION CHANGED SINCE THIS REPORT (SHOWING {appliedQuery.from} →{' '}
            {appliedQuery.to}) — PRESS{' '}
            {viewMode === 'reconcile'
              ? 'RUN RECONCILE'
              : viewMode === 'budget'
                ? 'RUN BUDGET'
                : 'RUN REPORT'}{' '}
            TO REFRESH.
          </p>
        )}
      </div>

      {viewMode === 'report' ? (
        result === null ? (
          <p
            role="status"
            className="font-mono text-xs uppercase text-grey-light loading-cursor"
          >
            LOADING SALES REPORT…
          </p>
        ) : result.kind === 'ok' ? (
          <ReportViewPanel view={result.view} />
        ) : (
          <NonOkNotice result={result} />
        )
      ) : viewMode === 'budget' ? (
        <BudgetPanel result={budgetResult} />
      ) : (
        <ReconcilePanel results={reconcile} />
      )}

      <SalesReportExplainer />
    </div>
  )
}
