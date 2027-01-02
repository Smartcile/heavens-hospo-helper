'use client'

import { useState } from 'react'
import { formatBudgetMoney } from '@/lib/budget-math'
import type { BudgetMathResultWithBreakdowns, DailyBudgetWithBreakdowns } from '@/lib/budget-math'
import { describeBudgetEventCounts, type BudgetEventsSummary } from '@/lib/budget-events'
import {
  describeClosedDay,
  describeDeselectedAreas,
  type ClosedDayRecord,
} from '@/lib/closed-days'

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

interface AllocationEntry {
  categoryId: string
  budgetDayId: string
  amount: number
  note: string
}

interface BreakdownCategory {
  id: string
  name: string
  departmentId: string
  percentage: number
}

/** Day meta — the single source of truth owned by BudgetPageClient (#295). */
export interface BudgetDayState {
  id: string
  date: string
  isWorkingDay: boolean
  label: string | null
  pinnedAmount: number | null
}

interface Props {
  result: BudgetMathResultWithBreakdowns
  allocations: AllocationEntry[]
  revenueCategoryId: string
  breakdownCategories: BreakdownCategory[]
  days: BudgetDayState[]
  totalBudget: number
  events: BudgetEventsSummary | null
  /** Venue closures for the month (#706) — opt-out notes + CLOSED button title. */
  closedDays?: ClosedDayRecord[]
  onToggleClosed: (dayId: string) => void
  onLabelChange: (dayId: string, label: string) => void
  onPinChange: (dayId: string, value: string) => void
  onEditClosure?: (dayId: string) => void
}

function getISOWeek(d: Date): number {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  date.setUTCDate(date.getUTCDate() + 3 - (date.getUTCDay() || 7))
  const firstThu = new Date(Date.UTC(date.getUTCFullYear(), 0, 4))
  firstThu.setUTCDate(firstThu.getUTCDate() + 3 - (firstThu.getUTCDay() || 7))
  return Math.round((date.getTime() - firstThu.getTime()) / 86400000 / 7) + 1
}

interface WeekGroup {
  weekNumber: number
  label: string
  days: DailyBudgetWithBreakdowns[]
}

export function BudgetDailyGrid({
  result,
  allocations,
  revenueCategoryId,
  breakdownCategories,
  days,
  totalBudget,
  events,
  closedDays,
  onToggleClosed,
  onLabelChange,
  onPinChange,
  onEditClosure,
}: Props) {
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set())
  // A per-day draft string lets a decimal pin be typed keystroke by keystroke
  // without the controlled number input swallowing the "." (#295 review).
  const [pinDrafts, setPinDrafts] = useState<Record<string, string>>({})

  function handlePinInput(dayId: string, raw: string) {
    setPinDrafts((prev) => ({ ...prev, [dayId]: raw }))
    onPinChange(dayId, raw)
  }

  function commitPinDraft(dayId: string) {
    const raw = pinDrafts[dayId]
    if (raw === undefined) return
    onPinChange(dayId, raw)
    setPinDrafts((prev) => {
      const next = { ...prev }
      delete next[dayId]
      return next
    })
  }

  function toggleExpanded(dayId: string) {
    setExpandedDays((prev) => {
      const next = new Set(prev)
      if (next.has(dayId)) next.delete(dayId)
      else next.add(dayId)
      return next
    })
  }

  function getAllocAmount(dayId: string, categoryId: string): number {
    return allocations.find((a) => a.budgetDayId === dayId && a.categoryId === categoryId)?.amount ?? 0
  }

  const dayMetaById = new Map(days.map((d) => [d.id, d]))
  const hasAnyAllocations = allocations.length > 0
  const hasGeneratedResult = result.allocations.length > 0

  if (!hasGeneratedResult) {
    return (
      <p className="font-mono text-xs text-grey-light py-8">
        SET UP CATEGORIES AND DAILY WEIGHTS, THEN CLICK GENERATE GRID.
      </p>
    )
  }

  // Visible warnings: never silently overspend or leave money unplaced.
  const pinsTotal = days
    .filter((d) => d.isWorkingDay && d.pinnedAmount != null)
    .reduce((sum, d) => sum + (d.pinnedAmount ?? 0), 0)
  const overspend = Math.round((pinsTotal - totalBudget) * 100) / 100
  const unallocated = Math.round((totalBudget - pinsTotal) * 100) / 100
  const openUnpinned = days.filter((d) => d.isWorkingDay && d.pinnedAmount == null)

  const weeks: WeekGroup[] = []
  for (const day of result.allocations) {
    const dateObj = new Date(day.date)
    const weekNo = getISOWeek(dateObj)
    const last = weeks[weeks.length - 1]
    if (last && last.weekNumber === weekNo) {
      last.days.push(day)
    } else {
      weeks.push({ weekNumber: weekNo, label: '', days: [day] })
    }
  }

  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

  for (const week of weeks) {
    const first = new Date(week.days[0].date)
    const last = new Date(week.days[week.days.length - 1].date)
    week.label = `WEEK ${weeks.indexOf(week) + 1} — ${DOW[first.getUTCDay()]} ${first.getUTCDate()} ${MONTHS[first.getUTCMonth()]} TO ${DOW[last.getUTCDay()]} ${last.getUTCDate()} ${MONTHS[last.getUTCMonth()]}`
  }

  function buildBreakdownText(revenue: number): string {
    if (breakdownCategories.length === 0 || revenue <= 0) return ''
    const parts: string[] = []
    let total = 0
    for (const cat of breakdownCategories) {
      if (cat.percentage <= 0) continue
      const amt = Math.round(revenue * (cat.percentage / 100))
      parts.push(`${cat.name}: ${formatBudgetMoney(amt)}`)
      total += amt
    }
    const rem = revenue - total
    if (rem > 0 || breakdownCategories.some((c) => c.percentage <= 0)) {
      parts.push(`REMAINDER: ${formatBudgetMoney(Math.max(0, rem))}`)
    }
    return parts.join(' | ')
  }

  return (
    <div className="space-y-3">
      {overspend > 0 && (
        <div className="border border-danger bg-danger/10 px-3 py-2">
          <p className="font-mono text-xs text-danger">
            PINS EXCEED THE TOTAL BUDGET BY {formatBudgetMoney(overspend)} — OPEN UNPINNED DAYS WILL BE $0.
          </p>
        </div>
      )}
      {overspend <= 0 && openUnpinned.length === 0 && unallocated > 0 && (
        <div className="border border-warning bg-warning/10 px-3 py-2">
          <p className="font-mono text-xs text-warning">
            NO OPEN UNPINNED DAY LEFT — {formatBudgetMoney(unallocated)} OF BUDGET IS UNALLOCATED.
          </p>
        </div>
      )}

      <div className="border border-grey-mid px-3 py-2 flex items-center gap-3 flex-wrap">
        <span className="font-mono text-xs uppercase text-grey-light tracking-wider">MONTH EVENTS</span>
        {!events || events.total === 0 ? (
          <span className="font-mono text-xs text-grey-light">NO EVENTS THIS MONTH</span>
        ) : (
          <>
            <span className="font-mono text-xs text-white">{events.total}</span>
            {events.monthByArea.map((area) => (
              <span
                key={area.areaId ?? 'other'}
                className="font-mono text-xs px-1.5 py-0.5 border border-grey-mid"
                style={area.colour ? { color: area.colour, borderColor: area.colour } : undefined}
              >
                {area.count}× {area.areaName}
              </span>
            ))}
          </>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {weeks.map((week) => (
          <div key={week.weekNumber} className="border border-grey-mid">
            <div className="px-3 py-1.5 bg-grey-dark/30 border-b border-grey-mid flex items-center justify-between">
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">{week.label}</span>
              <span className="font-mono text-xs text-white">
                {formatBudgetMoney(week.days.reduce((sum, day) => sum + (day.isWorkingDay ? (hasAnyAllocations ? getAllocAmount(day.dayId, revenueCategoryId) : day.revenue) : 0), 0))}
              </span>
            </div>
            <div className="divide-y divide-grey-mid">
              {week.days.map((day) => {
                const meta = dayMetaById.get(day.dayId)
                const closed = meta ? !meta.isWorkingDay : !day.isWorkingDay
                const weekend = day.dayOfWeek === 0 || day.dayOfWeek === 6
                const dateObj = new Date(day.date)
                const dayNum = dateObj.getUTCDate()
                const generatedRevenue = hasAnyAllocations ? getAllocAmount(day.dayId, revenueCategoryId) : day.revenue
                const revenue = closed ? 0 : generatedRevenue
                const breakdownText = buildBreakdownText(revenue)
                const dateKey = dateObj.toISOString().slice(0, 10)
                const eventDay = events?.byDay[dateKey]
                const expanded = expandedDays.has(day.dayId)
                const closure = closedDays?.find((record) => record.date === dateKey) ?? null
                const optOutNote = closed && closure ? describeDeselectedAreas(closure.areas) : ''

                return (
                  <div key={day.dayId} className={`${closed ? 'bg-grey-dark/20' : ''} ${weekend ? 'bg-black/20' : ''}`}>
                    <div className="px-3 py-2 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs text-white w-6 text-right">{dayNum}</span>
                        <span className="font-mono text-xs text-grey-light w-8">{DOW[day.dayOfWeek]}</span>
                        <button
                          type="button"
                          aria-label={`CLOSED DAY ${dayNum}`}
                          aria-pressed={closed}
                          title={closure ? describeClosedDay(closure) : undefined}
                          onClick={() => onToggleClosed(day.dayId)}
                          className={`font-mono text-xs px-2 py-1 border transition-colors ${
                            closed
                              ? 'border-danger text-danger bg-danger/10'
                              : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                          }`}
                        >
                          CLOSED
                        </button>
                        <input
                          value={meta?.label ?? ''}
                          onChange={(e) => onLabelChange(day.dayId, e.target.value)}
                          aria-label={`LABEL DAY ${dayNum}`}
                          placeholder="LABEL"
                          maxLength={80}
                          className="bg-black border border-grey-mid text-white font-mono text-xs uppercase px-2 py-1 w-40 outline-none focus:border-white placeholder:text-grey-light"
                        />
                        {closed ? (
                          <span className="font-mono text-xs text-grey-light">$0</span>
                        ) : (
                          <>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={
                                pinDrafts[day.dayId] ??
                                (meta?.pinnedAmount != null ? String(meta.pinnedAmount) : '')
                              }
                              onChange={(e) => handlePinInput(day.dayId, e.target.value)}
                              onBlur={() => commitPinDraft(day.dayId)}
                              aria-label={`PIN DAY ${dayNum}`}
                              placeholder="AUTO"
                              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1 w-28 outline-none focus:border-white placeholder:text-grey-light"
                            />
                            <span className="font-mono text-xs text-white">{formatBudgetMoney(revenue)}</span>
                          </>
                        )}
                      </div>
                      {!closed && breakdownText && (
                        <div className="pl-14">
                          <span className="font-mono text-xs text-grey-light break-all">{breakdownText}</span>
                        </div>
                      )}
                      {optOutNote && (
                        <div className="pl-14 flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-2xs uppercase text-grey-light">{optOutNote}</span>
                          {onEditClosure && (
                            <button
                              type="button"
                              aria-label={`EDIT CLOSED DAY ${dayNum}`}
                              onClick={() => onEditClosure(day.dayId)}
                              className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors"
                            >
                              EDIT AREAS
                            </button>
                          )}
                        </div>
                      )}
                      {eventDay && eventDay.total > 0 && (
                        <div className="pl-14">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => toggleExpanded(day.dayId)}
                            className="font-mono text-xs text-grey-light underline decoration-dotted hover:text-white text-left"
                          >
                            {describeBudgetEventCounts(eventDay.byArea)} ▸
                          </button>
                          {expanded && (
                            <ul className="mt-1 space-y-0.5">
                              {eventDay.events.map((ev) => (
                                <li key={ev.id} className="font-mono text-xs text-grey-light">
                                  {ev.title} · {ev.allDay ? 'ALL DAY' : ev.endTime ? `${ev.startTime}–${ev.endTime}` : ev.startTime}
                                  {ev.pax != null ? ` · ${ev.pax} PAX` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
