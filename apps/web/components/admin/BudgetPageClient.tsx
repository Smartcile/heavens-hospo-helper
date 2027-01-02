'use client'

import { useEffect, useState, useCallback } from 'react'
import { BudgetMonthSelector } from '@/components/admin/BudgetMonthSelector'
import { BudgetSetupPanel } from '@/components/admin/BudgetSetupPanel'
import { BudgetDailyGrid } from '@/components/admin/BudgetDailyGrid'
import type { BudgetDayState } from '@/components/admin/BudgetDailyGrid'
import { BudgetSyncModal } from '@/components/admin/BudgetSyncModal'
import { ClosedDayModal, type ClosedDayModalMode } from '@/components/admin/ClosedDayModal'
import { getActiveVenueId } from '@/lib/active-venue'
import { formatDateKey } from '@/lib/scheduling'
import {
  DEFAULT_CLOSED_AREAS,
  closedRecordForDate,
  mergeClosureRecords,
  type ClosedDayAreas,
  type ClosedDayRecord,
} from '@/lib/closed-days'
import { generateDailyBudgetsNormalized, computeBreakdowns, formatBudgetMoney } from '@/lib/budget-math'
import type {
  DayWeight,
  BudgetMathResultWithBreakdowns,
  BreakdownInput,
} from '@/lib/budget-math'
import type { BudgetEventsSummary } from '@/lib/budget-events'
import { findLegacyAmountDifferences } from '@/lib/budget-legacy'
import type { LegacyAmountDifference } from '@/lib/budget-legacy'

interface Venue { id: string; name: string }
interface Department { id: string; name: string; venueId: string }

interface ApiDay {
  id: string; date: string; isWorkingDay: boolean
  label: string | null; pinnedAmount: number | null
}

interface ApiCategory {
  id: string; name: string; departmentId: string | null; percentage: number
}

interface ApiAllocation {
  budgetDayId: string; budgetCategoryId: string; amount: number; note: string | null
}

interface ApiPeriod {
  id: string; year: number; month: number; totalBudget: number
  dailyWeights: Record<string, number> | null
  categories: ApiCategory[]; days: ApiDay[]; allocations: ApiAllocation[]
}

interface AllocationEntry {
  categoryId: string; budgetDayId: string; amount: number; note: string
}

interface CategoryRow {
  id: string; name: string; departmentId: string; percentage: number
}

const DEFAULT_WEIGHTS: DayWeight = { mon: 5, tue: 5, wed: 10, thu: 15, fri: 25, sat: 25, sun: 15 }

interface Generated {
  result: BudgetMathResultWithBreakdowns
  allocations: AllocationEntry[]
}

export function BudgetPageClient({
  role,
  sessionVenueId,
  defaultVenueId,
  year,
  month,
}: {
  role: string; sessionVenueId: string; defaultVenueId?: string; year: number; month: number
}) {
  const [period, setPeriod] = useState<ApiPeriod | null>(null)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncModalOpen, setSyncModalOpen] = useState(false)
  const [message, setMessage] = useState('')
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [departments, setDepartments] = useState<Department[]>([])
  const [revenueCategoryId, setRevenueCategoryId] = useState(crypto.randomUUID())

  const [totalBudget, setTotalBudget] = useState(0)
  const [dailyWeights, setDailyWeights] = useState<DayWeight>(DEFAULT_WEIGHTS)
  const [breakdownCategories, setBreakdownCategories] = useState<CategoryRow[]>([])
  const [allocations, setAllocations] = useState<AllocationEntry[]>([])
  const [generatedResult, setGeneratedResult] = useState<BudgetMathResultWithBreakdowns | null>(null)
  // Single source of truth for day meta (working flag, label, pin). Loaded from
  // the GET and never derived from a mutation response (#295).
  const [dayState, setDayState] = useState<BudgetDayState[]>([])
  const [events, setEvents] = useState<BudgetEventsSummary | null>(null)
  // Venue closures for the month (#706) + closures staged by the modal and
  // persisted with the next SAVE/GENERATE PUT (`closures` payload).
  const [closedDays, setClosedDays] = useState<ClosedDayRecord[]>([])
  const [stagedClosures, setStagedClosures] = useState<
    Record<string, { label: string | null; areas: ClosedDayAreas }>
  >({})
  const [closureModal, setClosureModal] = useState<{
    mode: ClosedDayModalMode
    dayId: string
    date: string
  } | null>(null)
  // Legacy saved REVENUE amounts that differ from the weights (#295). Shows a
  // KEEP AS PINS / REGENERATE prompt so regenerating never silently rewrites them.
  // `legacyStored` is the load-time snapshot the prompt compares against.
  const [legacyDiffs, setLegacyDiffs] = useState<LegacyAmountDifference[]>([])
  const [legacyStored, setLegacyStored] = useState<Map<string, number>>(new Map())

  const buildGenerated = useCallback((
    nextDays: BudgetDayState[],
    revId: string,
    budget: number,
    weights: DayWeight,
    breakdowns: CategoryRow[],
    noteSource: AllocationEntry[],
  ): Generated => {
    const pins = new Map<string, number>()
    for (const d of nextDays) {
      if (d.isWorkingDay && d.pinnedAmount != null && Number.isFinite(d.pinnedAmount)) {
        pins.set(d.id, d.pinnedAmount)
      }
    }
    const revenueResult = generateDailyBudgetsNormalized(
      budget,
      [{ id: revId, name: 'REVENUE', percentage: 100 }],
      weights,
      nextDays.map((d) => ({
        id: d.id,
        date: new Date(d.date),
        dayOfWeek: new Date(d.date).getUTCDay(),
        isWorkingDay: d.isWorkingDay,
      })),
      undefined,
      pins,
    )
    const breakdownInputs: BreakdownInput[] = breakdowns.map((c) => ({
      id: c.id, name: c.name, departmentId: c.departmentId || null, percentage: c.percentage,
    }))
    const result = computeBreakdowns(revenueResult, breakdownInputs)
    const notes = new Map(
      noteSource.filter((a) => a.categoryId === revId).map((a) => [a.budgetDayId, a.note])
    )
    // Rebuild REVENUE for every day: closed days are 0, never stale money.
    const nextAllocations: AllocationEntry[] = result.allocations.map((day) => ({
      budgetDayId: day.dayId,
      categoryId: revId,
      amount: day.isWorkingDay ? day.revenue : 0,
      note: notes.get(day.dayId) ?? '',
    }))
    return { result, allocations: nextAllocations }
  }, [])

  const load = useCallback(async () => {
    setLoading(true); setMessage('')
    const params = new URLSearchParams({ year: String(year), month: String(month) })
    const vid = venueId
    if (vid) params.set('venueId', vid)

    if (!vid) {
      setPeriod(null); setTotalBudget(0); setBreakdownCategories([])
      setDailyWeights(DEFAULT_WEIGHTS); setAllocations([])
      setGeneratedResult(null); setRevenueCategoryId(crypto.randomUUID())
      setDayState([]); setEvents(null); setLegacyDiffs([]); setLegacyStored(new Map())
      setClosedDays([]); setStagedClosures({}); setClosureModal(null)
      setLoading(false); return
    }

    const r = await fetch(`/api/admin/budget?${params}`)
    const data = await r.json()
    setPeriod(data.period)
    setEvents((data.events as BudgetEventsSummary | undefined) ?? null)
    setClosedDays((data.closedDays as ClosedDayRecord[] | undefined) ?? [])
    setStagedClosures({})
    setClosureModal(null)

    if (data.period) {
      const p = data.period as ApiPeriod
      setTotalBudget(p.totalBudget)
      const savedCategories = p.categories.map((c: ApiCategory) => ({
        id: c.id, name: c.name, departmentId: c.departmentId || '', percentage: c.percentage,
      }))
      const revenueCat = savedCategories.find((c) => c.name === 'REVENUE')
      // Read the id directly (not via the async state) so first-load pins and
      // notes are keyed to the right REVENUE category.
      const revId = revenueCat?.id ?? crypto.randomUUID()
      setRevenueCategoryId(revId)
      const cats = savedCategories.filter((c) => c.name !== 'REVENUE')
      setBreakdownCategories(cats)
      const weights = p.dailyWeights && Object.values(p.dailyWeights).some((v: number) => v > 0)
        ? (p.dailyWeights as unknown as DayWeight) : DEFAULT_WEIGHTS
      setDailyWeights(weights)
      const loadedAllocations = p.allocations.map((a: ApiAllocation) => ({
        categoryId: a.budgetCategoryId, budgetDayId: a.budgetDayId, amount: a.amount, note: a.note || '',
      }))
      setAllocations(loadedAllocations)
      const nextDays: BudgetDayState[] = p.days.map((d: ApiDay) => ({
        id: d.id,
        date: d.date,
        isWorkingDay: d.isWorkingDay,
        label: d.label ?? null,
        pinnedAmount: d.pinnedAmount ?? null,
      }))
      setDayState(nextDays)

      if (nextDays.length > 0) {
        const built = buildGenerated(nextDays, revId, p.totalBudget, weights, cats, loadedAllocations)
        setAllocations(built.allocations)
        setGeneratedResult(built.result)
        const storedRevenue = new Map(
          p.allocations
            .filter((a: ApiAllocation) => a.budgetCategoryId === revId)
            .map((a: ApiAllocation) => [a.budgetDayId, a.amount])
        )
        const generatedRevenue = new Map(
          built.result.allocations.map((day) => [day.dayId, day.revenue])
        )
        setLegacyStored(storedRevenue)
        setLegacyDiffs(findLegacyAmountDifferences(nextDays, storedRevenue, generatedRevenue))
      } else {
        setGeneratedResult(null)
        setLegacyDiffs([])
        setLegacyStored(new Map())
      }
    } else {
      setTotalBudget(0)
      if (data.defaults?.categories) {
        setBreakdownCategories(data.defaults.categories.map((c: ApiCategory) => ({
          id: crypto.randomUUID(), name: c.name, departmentId: c.departmentId || '', percentage: c.percentage,
        })))
      } else { setBreakdownCategories([]) }
      setDailyWeights(DEFAULT_WEIGHTS); setAllocations([]); setGeneratedResult(null)
      setDayState([]); setLegacyDiffs([]); setLegacyStored(new Map())
    }
    setLoading(false)
  }, [year, month, venueId, buildGenerated])

  useEffect(() => { load() }, [load])

  function handleDepartmentsLoad(deps: Department[]) { setDepartments(deps) }
  async function handlePeriodCreated(id: string) { await load() }

  function buildCatPayload() {
    return [
      { id: revenueCategoryId, name: 'REVENUE', departmentId: null, percentage: 100 },
      ...breakdownCategories.map((c) => ({
        id: c.id, name: c.name, departmentId: c.departmentId || null, percentage: c.percentage,
      })),
    ]
  }

  function buildDayPayload(days: BudgetDayState[]) {
    return days.map((d) => ({
      id: d.id,
      isWorkingDay: d.isWorkingDay,
      label: d.label,
      pinnedAmount: d.isWorkingDay ? d.pinnedAmount : null,
    }))
  }

  function buildClosuresPayload() {
    return Object.entries(stagedClosures).map(([date, closure]) => ({
      date,
      label: closure.label,
      areas: closure.areas,
    }))
  }

  function closurePayloadField() {
    const closures = buildClosuresPayload()
    return closures.length > 0 ? { closures } : {}
  }

  function dayDateKey(dayId: string): string {
    const day = dayState.find((d) => d.id === dayId)
    return day ? formatDateKey(new Date(day.date)) : ''
  }

  function applyGenerated(
    nextDays: BudgetDayState[],
    revId: string,
    budget: number,
    weights: DayWeight,
    cats: CategoryRow[],
    noteSource: AllocationEntry[],
  ) {
    const built = buildGenerated(nextDays, revId, budget, weights, cats, noteSource)
    setAllocations(built.allocations)
    setGeneratedResult(built.result)
    return built
  }

  /**
   * While the legacy prompt is showing, recompute it against the load-time
   * stored snapshot after a manual pin/closed change. Once the user has resolved
   * every difference the prompt stays closed for the rest of the session.
   */
  function recomputeLegacyPrompt(
    nextDays: BudgetDayState[],
    result: BudgetMathResultWithBreakdowns,
  ) {
    if (legacyStored.size === 0) return
    setLegacyDiffs((prev) => {
      if (prev.length === 0) return prev
      const generatedRevenue = new Map(
        result.allocations.map((day) => [day.dayId, day.revenue])
      )
      return findLegacyAmountDifferences(nextDays, legacyStored, generatedRevenue)
    })
  }

  async function handleGenerate() {
    if (!period) return
    if (legacyDiffs.length > 0) {
      setMessage('CHOOSE KEEP AS PINS OR REGENERATE FIRST')
      return
    }
    setGenerating(true); setMessage('')

    // Generate the grid first, then persist days AND the regenerated REVENUE
    // allocations together, so a reload cannot see stale money and re-prompt.
    const built = buildGenerated(
      dayState, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations
    )
    const allocPayload = built.allocations.map((a) => ({
      budgetDayId: a.budgetDayId, budgetCategoryId: a.categoryId, amount: a.amount, note: a.note || null,
    }))

    const saveR = await fetch(`/api/admin/budget/${period.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        totalBudget, dailyWeights, categories: buildCatPayload(),
        days: buildDayPayload(dayState), allocations: allocPayload,
        ...closurePayloadField(),
      }),
    })
    if (!saveR.ok) { setGenerating(false); setMessage('SAVE FAILED'); return }

    const saveD = await saveR.json()
    const savedPeriod = saveD.period as ApiPeriod
    setPeriod(savedPeriod)
    const savedCategories = savedPeriod.categories.map((c: ApiCategory) => ({
      id: c.id, name: c.name, departmentId: c.departmentId || '', percentage: c.percentage,
    }))
    const rev = savedCategories.find((c) => c.name === 'REVENUE')
    const revId = rev?.id ?? revenueCategoryId
    if (rev) setRevenueCategoryId(rev.id)
    const cats = savedCategories.filter((c) => c.name !== 'REVENUE')
    setBreakdownCategories(cats)

    // Regenerate from LOCAL dayState — a mutation response must never clobber
    // unsaved closed/label/pin edits.
    const nextDays = dayState.length > 0
      ? dayState
      : savedPeriod.days.map((d: ApiDay) => ({
          id: d.id, date: d.date, isWorkingDay: d.isWorkingDay,
          label: d.label ?? null, pinnedAmount: d.pinnedAmount ?? null,
        }))
    if (dayState.length === 0) setDayState(nextDays)
    const applied = revId === revenueCategoryId
      ? built
      : buildGenerated(nextDays, revId, totalBudget, dailyWeights, cats, allocations)
    setAllocations(applied.allocations)
    setGeneratedResult(applied.result)
    // The month now stores exactly this grid, so nothing is legacy any more.
    setLegacyStored(new Map(applied.result.allocations.map((day) => [day.dayId, day.revenue])))
    setLegacyDiffs([])
    setStagedClosures({})
    setGenerating(false); setMessage('GENERATED')
  }

  /**
   * The one PUT used by SAVE and the legacy-amount choices (KEEP AS PINS /
   * REGENERATE). Takes explicit day/allocation payloads because those choices
   * compute the new state before it reaches `useState`.
   */
  async function persistMonth(
    nextDays: BudgetDayState[],
    nextAllocations: AllocationEntry[],
  ): Promise<boolean> {
    if (!period) return false
    setSaving(true); setMessage('')
    const allocPayload = nextAllocations.map((a) => ({
      budgetDayId: a.budgetDayId, budgetCategoryId: a.categoryId, amount: a.amount, note: a.note || null,
    }))
    const r = await fetch(`/api/admin/budget/${period.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        totalBudget, dailyWeights, categories: buildCatPayload(),
        days: buildDayPayload(nextDays), allocations: allocPayload,
        ...closurePayloadField(),
      }),
    })
    setSaving(false)
    return r.ok
  }

  async function handleSave() {
    if (!period) return
    if (legacyDiffs.length > 0) {
      setMessage('CHOOSE KEEP AS PINS OR REGENERATE FIRST')
      return
    }
    const ok = await persistMonth(dayState, allocations)
    if (ok) { await load(); setMessage('SAVED') } else { setMessage('SAVE FAILED') }
  }

  /** Keep the stored legacy REVENUE amounts by turning each differing day into an exact pin, then persist. */
  async function handleLegacyKeepAsPins() {
    if (!period || legacyDiffs.length === 0) return
    const pinByDay = new Map(legacyDiffs.map((diff) => [diff.dayId, diff.storedAmount]))
    const nextDays = dayState.map((d) =>
      pinByDay.has(d.id) ? { ...d, pinnedAmount: pinByDay.get(d.id)! } : d
    )
    const built = applyGenerated(nextDays, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations)
    setDayState(nextDays)
    const ok = await persistMonth(nextDays, built.allocations)
    if (ok) { await load(); setMessage('SAVED LEGACY AMOUNTS AS PINS') } else { setMessage('SAVE FAILED') }
  }

  /** Overwrite the stored legacy amounts with the weight/pin-derived grid, then persist. */
  async function handleLegacyRegenerate() {
    if (!period || legacyDiffs.length === 0) return
    const diffIds = new Set(legacyDiffs.map((diff) => diff.dayId))
    const nextDays = dayState.map((d) => (diffIds.has(d.id) ? { ...d, pinnedAmount: null } : d))
    const built = applyGenerated(nextDays, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations)
    setDayState(nextDays)
    const ok = await persistMonth(nextDays, built.allocations)
    if (ok) { await load(); setMessage('REGENERATED FROM WEIGHTS') } else { setMessage('SAVE FAILED') }
  }

  function handleOpenSyncModal() {
    const vid = venueId
    if (!vid || breakdownCategories.length === 0) return
    setSyncModalOpen(true)
  }

  function handleSyncComplete(msg: string) {
    setMessage(msg)
    load()
  }

  async function handleDelete() {
    if (!period) return
    if (!confirm(`Delete budget for ${MONTH_NAMES[month - 1]} ${year}?`)) return
    const r = await fetch(`/api/admin/budget/${period.id}`, { method: 'DELETE' })
    if (r.ok) {
      setPeriod(null); setTotalBudget(0); setBreakdownCategories([])
      setDailyWeights(DEFAULT_WEIGHTS); setAllocations([]); setGeneratedResult(null)
      setRevenueCategoryId(crypto.randomUUID()); setMessage('DELETED')
      setDayState([]); setEvents(null); setLegacyDiffs([]); setLegacyStored(new Map())
    } else { setMessage('DELETE FAILED') }
  }

  function handleToggleClosed(dayId: string) {
    const day = dayState.find((d) => d.id === dayId)
    if (!day) return
    const date = formatDateKey(new Date(day.date))
    setClosureModal({ mode: day.isWorkingDay ? 'CLOSE' : 'REOPEN', dayId, date })
  }

  function handleEditClosure(dayId: string) {
    const date = dayDateKey(dayId)
    if (!date) return
    setClosureModal({ mode: 'EDIT', dayId, date })
  }

  function stageClosure(date: string, label: string | null, areas: ClosedDayAreas) {
    setStagedClosures((prev) => ({ ...prev, [date]: { label, areas } }))
    setClosedDays((prev) => {
      const existing = closedRecordForDate(prev, date)
      return mergeClosureRecords(prev, [{
        id: existing?.id ?? `staged-${date}`,
        venueId: venueId ?? '',
        date,
        label,
        areas,
      }])
    })
  }

  function handleClosureConfirm(values: { label: string | null; areas: ClosedDayAreas }) {
    if (!closureModal) return
    const { mode, dayId, date } = closureModal
    if (mode === 'CLOSE') {
      const nextDays = dayState.map((d) =>
        d.id === dayId
          ? { ...d, isWorkingDay: false, pinnedAmount: null, label: values.label }
          : d
      )
      setDayState(nextDays)
      const built = applyGenerated(nextDays, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations)
      recomputeLegacyPrompt(nextDays, built.result)
      stageClosure(date, values.label, values.areas)
    } else if (mode === 'EDIT') {
      setDayState((prev) => prev.map((d) => (d.id === dayId ? { ...d, label: values.label } : d)))
      stageClosure(date, values.label, values.areas)
    } else {
      const nextDays = dayState.map((d) =>
        d.id === dayId ? { ...d, isWorkingDay: true, pinnedAmount: null } : d
      )
      setDayState(nextDays)
      const built = applyGenerated(nextDays, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations)
      recomputeLegacyPrompt(nextDays, built.result)
      setStagedClosures((prev) => {
        const next = { ...prev }
        delete next[date]
        return next
      })
      setClosedDays((prev) => prev.filter((record) => record.date !== date))
    }
    setClosureModal(null)
  }

  function handleLabelChange(dayId: string, label: string) {
    setDayState((prev) => prev.map((d) => (d.id === dayId ? { ...d, label } : d)))
    const date = dayDateKey(dayId)
    if (!date) return
    const day = dayState.find((d) => d.id === dayId)
    const existing = closedRecordForDate(closedDays, date)
    // Keep a staged/existing closure label in step with the grid label field.
    if (day && (!day.isWorkingDay || stagedClosures[date])) {
      const areas = stagedClosures[date]?.areas ?? existing?.areas ?? { ...DEFAULT_CLOSED_AREAS }
      setStagedClosures((prev) => ({
        ...prev,
        [date]: { label: label.trim() ? label.trim().toUpperCase().slice(0, 80) : null, areas },
      }))
    }
  }

  function handlePinChange(dayId: string, value: string) {
    const trimmed = value.trim()
    let pinnedAmount: number | null = null
    if (trimmed !== '') {
      const amount = Number(trimmed)
      if (!Number.isFinite(amount) || amount < 0) return
      pinnedAmount = amount
    }
    const nextDays = dayState.map((d) => (d.id === dayId ? { ...d, pinnedAmount } : d))
    setDayState(nextDays)
    const built = applyGenerated(nextDays, revenueCategoryId, totalBudget, dailyWeights, breakdownCategories, allocations)
    recomputeLegacyPrompt(nextDays, built.result)
  }

  const revenueAllocations = allocations.filter((a) => a.categoryId === revenueCategoryId)
  const allocatedTotal = revenueAllocations.reduce((sum, a) => sum + Number(a.amount || 0), 0)
  const budgetStats: { targetTotal: number; allocatedTotal: number; variance: number } | null = generatedResult
    ? { targetTotal: totalBudget, allocatedTotal, variance: Math.round((allocatedTotal - totalBudget) * 100) / 100 }
    : null

  return (
    <div className="p-6 space-y-6">
      <BudgetMonthSelector year={year} month={month} />
      {!venueId ? (
        <div className="border border-warning px-3 py-2 space-y-1">
          <p className="font-mono text-xs uppercase text-warning">
            SELECT A VENUE IN THE LEFT PANEL
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            THE BUDGET IS VENUE-SCOPED. ALL VENUES IS A READ-ONLY AGGREGATE.
          </p>
        </div>
      ) : loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <>
          <BudgetSetupPanel role={role} selectedVenueId={venueId} periodId={period?.id || null} totalBudget={totalBudget} dailyWeights={dailyWeights} savedBreakdowns={breakdownCategories} onDepartmentsLoad={handleDepartmentsLoad} onPeriodCreated={handlePeriodCreated} onUpdateTotal={setTotalBudget} onUpdateWeights={setDailyWeights} onUpdateCategories={setBreakdownCategories} onGenerate={handleGenerate}
            onOpenSyncModal={handleOpenSyncModal}
            onSave={handleSave} onDelete={handleDelete}
            budgetStats={budgetStats}
            generating={generating}
            saving={saving}
            legacyBlocked={legacyDiffs.length > 0}
            message={message} year={year} month={month} />
          {generatedResult && legacyDiffs.length > 0 && (
            <div className="border border-warning bg-warning/10 px-3 py-2 space-y-2">
              <p className="font-mono text-xs text-warning">
                SAVED REVENUE DIFFERS FROM THE DAILY WEIGHTS ON {legacyDiffs.length} DAY{legacyDiffs.length === 1 ? '' : 'S'}
                {' '}(EG {formatBudgetMoney(legacyDiffs[0].storedAmount)} SAVED, {formatBudgetMoney(legacyDiffs[0].generatedAmount)} FROM THE WEIGHTS).
              </p>
              <p className="font-mono text-xs text-grey-light">
                KEEP THE SAVED AMOUNTS AS PINS, OR REGENERATE FROM THE WEIGHTS.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleLegacyKeepAsPins}
                  disabled={saving}
                  className="font-mono text-xs uppercase border border-warning text-warning px-3 py-1.5 hover:bg-warning hover:text-black transition-colors disabled:opacity-40"
                >
                  KEEP AS PINS
                </button>
                <button
                  type="button"
                  onClick={handleLegacyRegenerate}
                  disabled={saving}
                  className="font-mono text-xs uppercase border border-grey-mid text-white px-3 py-1.5 hover:border-white transition-colors disabled:opacity-40"
                >
                  REGENERATE
                </button>
              </div>
            </div>
          )}
          {generatedResult && (
            <BudgetDailyGrid
              result={generatedResult}
              allocations={allocations}
              revenueCategoryId={revenueCategoryId}
              breakdownCategories={breakdownCategories}
              days={dayState}
              totalBudget={totalBudget}
              events={events}
              closedDays={closedDays}
              onToggleClosed={handleToggleClosed}
              onEditClosure={handleEditClosure}
              onLabelChange={handleLabelChange}
              onPinChange={handlePinChange}
            />
          )}

          <BudgetSyncModal
            isOpen={syncModalOpen}
            onClose={() => setSyncModalOpen(false)}
            venueId={venueId}
            year={year}
            breakdownCategories={breakdownCategories.map((c) => ({
              name: c.name, departmentId: c.departmentId, percentage: c.percentage,
            }))}
            onSynced={handleSyncComplete}
          />
          {closureModal && (() => {
            const day = dayState.find((d) => d.id === closureModal.dayId)
            const existing = closedRecordForDate(closedDays, closureModal.date)
            const initialLabel = closureModal.mode === 'CLOSE'
              ? (day?.label ?? existing?.label ?? '')
              : (existing?.label ?? day?.label ?? '')
            return (
              <ClosedDayModal
                key={`${closureModal.mode}-${closureModal.date}`}
                isOpen
                mode={closureModal.mode}
                venueId={venueId}
                date={closureModal.date}
                initialLabel={initialLabel}
                initialAreas={existing?.areas ?? { ...DEFAULT_CLOSED_AREAS }}
                lockBudget={closureModal.mode !== 'REOPEN'}
                onClose={() => setClosureModal(null)}
                onConfirm={handleClosureConfirm}
              />
            )
          })()}
        </>
      )}
    </div>
  )
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
