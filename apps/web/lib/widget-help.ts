// Plain-English explanations for dashboard widget metrics (#497).
//
// Pure and Prisma-free (client-safe): the single copy dictionary behind the
// `?` info tips beside metric labels in the SALES VS BUDGET, SALES TODAY — BY
// LOCATION, COVERS VS BOOKINGS and LIVE STAFF widgets. Bodies are sentence-case
// prose that names the metric in UPPERCASE; numbers that could drift (the
// ±% on-track band) are derived from the engine constants.

import { SALES_PACE_ON_TRACK_BAND_PCT } from './sales-pace'

export interface WidgetHelpEntry {
  id: string
  /** Uppercase metric term used for the label and the button's accessible name. */
  term: string
  /** Plain-English explanation of what the number means and how it is calculated. */
  body: string
}

export const WIDGET_HELP = {
  // SALES VS BUDGET
  'SALES_PACE.GROSS': {
    id: 'SALES_PACE.GROSS',
    term: 'GROSS (GST INCL)',
    body: 'Total sales taken today, including GST.',
  },
  'SALES_PACE.NET': {
    id: 'SALES_PACE.NET',
    term: 'NET',
    body: 'Total sales today excluding GST: GROSS minus the GST component.',
  },
  'SALES_PACE.RECEIPTS': {
    id: 'SALES_PACE.RECEIPTS',
    term: 'RECEIPTS',
    body: "Number of receipts (till transactions) behind today's sales totals.",
  },
  'SALES_PACE.AVG': {
    id: 'SALES_PACE.AVG',
    term: 'AVG',
    body: 'Average spend per receipt: GROSS ÷ RECEIPTS (— when there are no receipts).',
  },
  'SALES_PACE.BUDGET': {
    id: 'SALES_PACE.BUDGET',
    term: 'BUDGET',
    body: "Today's budgeted REVENUE for the trading day, including GST.",
  },
  'SALES_PACE.EXPECTED_TO_DATE': {
    id: 'SALES_PACE.EXPECTED_TO_DATE',
    term: 'EXPECTED TO DATE',
    body: "Where sales should be by now if they came in evenly across the paced day: today's budget × the % of the day elapsed (service opening hours when Services are configured, otherwise the trading day; 50% elapsed = half the budget).",
  },
  'SALES_PACE.VARIANCE': {
    id: 'SALES_PACE.VARIANCE',
    term: 'VARIANCE',
    body: 'Actual sales minus the amount compared against — EXPECTED TO DATE in the pace block, or budget in the achievement blocks. Positive means ahead; negative means behind; the bracketed percentage is VARIANCE ÷ the amount compared against.',
  },
  'SALES_PACE.BUDGET_ACHIEVED': {
    id: 'SALES_PACE.BUDGET_ACHIEVED',
    term: 'BUDGET ACHIEVED',
    body: "Actual gross sales so far ÷ today's full budget: how much of the whole day's budget has been taken, not a pace.",
  },
  'SALES_PACE.BAND': {
    id: 'SALES_PACE.BAND',
    term: 'PACE BAND',
    body: `AHEAD or BEHIND when VARIANCE is more than ±${SALES_PACE_ON_TRACK_BAND_PCT}% from EXPECTED TO DATE; within ±${SALES_PACE_ON_TRACK_BAND_PCT}% counts as ON TRACK.`,
  },
  'SALES_PACE.LINEAR_PACE': {
    id: 'SALES_PACE.LINEAR_PACE',
    term: 'LINEAR PACE',
    body: 'The pace assumption: sales come in evenly across the paced period, so EXPECTED TO DATE rises in a straight line with elapsed time. The paced period is service opening hours when Services are configured, otherwise the trading day.',
  },
  'SALES_PACE.TODAY_ACHIEVEMENT': {
    id: 'SALES_PACE.TODAY_ACHIEVEMENT',
    term: 'TODAY — BUDGET ACHIEVEMENT',
    body: "Today's full budget against actual gross sales so far — not a pace. VARIANCE is actual minus budget; ACHIEVED is actual ÷ budget.",
  },
  'SALES_PACE.TODAY_BUDGET': {
    id: 'SALES_PACE.TODAY_BUDGET',
    term: "TODAY'S BUDGET",
    body: "Today's full-day budgeted REVENUE for the trading day, including GST.",
  },
  'SALES_PACE.ACTUAL_SALES': {
    id: 'SALES_PACE.ACTUAL_SALES',
    term: 'ACTUAL SALES',
    body: 'Actual GST-inclusive gross sales so far for the period this block covers — today or month to date.',
  },
  'SALES_PACE.ACHIEVED': {
    id: 'SALES_PACE.ACHIEVED',
    term: 'ACHIEVED',
    body: 'Actual sales as a percentage of budget: actual ÷ budget. 100% means exactly on budget.',
  },
  'SALES_PACE.MONTH_TO_DATE': {
    id: 'SALES_PACE.MONTH_TO_DATE',
    term: 'MONTH TO DATE',
    body: "This month's budget from live REVENUE allocations through today's trading day compared with actual gross sales over the same range: BUDGET TO DATE, ACTUAL SALES, VARIANCE and ACHIEVED. The WHOLE MONTH section adds the month's target, the sum of its daily allocations when different, % OF MONTH ACHIEVED and $ REMAINING so you can see how close month-to-date sales are to the whole month's budget.",
  },
  'SALES_PACE.BUDGET_TO_DATE': {
    id: 'SALES_PACE.BUDGET_TO_DATE',
    term: 'BUDGET TO DATE',
    body: "This month's budgeted REVENUE from the 1st through today's trading day; closed days count as $0.",
  },
  'SALES_PACE.MONTH_TARGET': {
    id: 'SALES_PACE.MONTH_TARGET',
    term: 'MONTH TARGET',
    body: "The whole month's budget target (BudgetPeriod total) including GST — the full amount the venue aims to take across the calendar month.",
  },
  'SALES_PACE.MONTH_ALLOCATED': {
    id: 'SALES_PACE.MONTH_ALLOCATED',
    term: 'MONTH ALLOCATED',
    body: "The sum of live REVENUE allocations for every trading day in the month; closed days count as $0. It can differ from MONTH TARGET because daily budgets round to the nearest $100 and pinned days are exact.",
  },
  'SALES_PACE.MONTH_ACHIEVED': {
    id: 'SALES_PACE.MONTH_ACHIEVED',
    term: '% OF MONTH ACHIEVED',
    body: "Month-to-date actual gross sales ÷ the whole-month budget target: how much of the whole month's target has been taken so far (not a pace). — at a zero target.",
  },
  'SALES_PACE.MONTH_REMAINING': {
    id: 'SALES_PACE.MONTH_REMAINING',
    term: '$ REMAINING',
    body: 'The whole-month budget target minus month-to-date actual sales: how much more is needed to reach the target. Negative when sales are already above it.',
  },
  'SALES_PACE.NO_BUDGET': {
    id: 'SALES_PACE.NO_BUDGET',
    term: 'NO BUDGET',
    body: 'No budget day exists for today, so there is no budget or pace to compare sales against.',
  },
  'SALES_PACE.ZERO_BUDGET': {
    id: 'SALES_PACE.ZERO_BUDGET',
    term: 'ZERO BUDGET',
    body: 'A budget day exists for today but its amount is $0 (for example a closed day): variance equals actual sales and no percentage is shown.',
  },
  'SALES_PACE.LOCATION_NOTE': {
    id: 'SALES_PACE.LOCATION_NOTE',
    term: 'LOCATION FILTER',
    body: 'When the shared SwiftPOS location filter is active, sales follow the selected locations while the budget stays venue-wide — there is no per-location budget.',
  },

  // COVERS VS BOOKINGS
  'COVERS.BOOKED_PAX': {
    id: 'COVERS.BOOKED_PAX',
    term: 'BOOKED PAX',
    body: 'Guest count from live bookings and confirmed events on the trading-day date; cancelled, no-show and event-pushed duplicate bookings are excluded.',
  },
  'COVERS.POS_COVERS': {
    id: 'COVERS.POS_COVERS',
    term: 'POS COVERS',
    body: 'Guest covers on SwiftPOS table-service receipts (adult + child). Counter and takeaway receipts carry no covers.',
  },
  'COVERS.WALK_INS': {
    id: 'COVERS.WALK_INS',
    term: 'WALK-INS',
    body: 'POS COVERS minus BOOKED PAX, never clamped — negative means POS covers are below booked pax.',
  },
  'COVERS.RECEIPTS': {
    id: 'COVERS.RECEIPTS',
    term: 'RECEIPTS',
    body: 'Number of POS receipts recorded for the trading day; counter and takeaway receipts are counted but carry no covers.',
  },
  'COVERS.SPEND_PER_COVER': {
    id: 'COVERS.SPEND_PER_COVER',
    term: 'SPEND / COVER',
    body: 'Gross sales ÷ POS COVERS (— when there are no covers).',
  },

  // LIVE STAFF
  'LIVE_STAFF.SPLH': {
    id: 'LIVE_STAFF.SPLH',
    term: 'SPLH',
    body: 'Sales per labour hour: attributed clerk sales for the trading day ÷ actual paid hours for the trading day (— when no paid hours are recorded).',
  },
  'LIVE_STAFF.LABOUR_PCT': {
    id: 'LIVE_STAFF.LABOUR_PCT',
    term: 'LABOUR %',
    body: 'LABOUR % — CONFIRMED: estimated actual wage cost for the trading day ÷ total confirmed clerk sales (gross) for the trading day, as a percentage. Shows — when confirmed sales are zero or wages are hidden.',
  },
  'LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED': {
    id: 'LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED',
    term: 'LABOUR % — INCL. UNCONFIRMED',
    body: "LABOUR % — INCL. UNCONFIRMED (predicted): the same estimated actual wage cost ÷ (confirmed clerk sales + today's unconfirmed pending sales on open tables), using the same trading day. Shown only while the pending sales feed is live and available; — when the combined sales are zero.",
  },
  'LIVE_STAFF.ATTRIBUTED': {
    id: 'LIVE_STAFF.ATTRIBUTED',
    term: 'ATTRIBUTED',
    body: 'Clerk sales for the trading day matched to a staff member by SwiftPOS clerk link; SALES includes every clerk, linked or not.',
  },
  'LIVE_STAFF.ROSTERED': {
    id: 'LIVE_STAFF.ROSTERED',
    term: 'ROSTERED',
    body: "The trading day's published roster: planned paid hours and planned wage cost.",
  },
  'LIVE_STAFF.ACTUAL': {
    id: 'LIVE_STAFF.ACTUAL',
    term: 'ACTUAL',
    body: "The trading day's paid hours and estimated wage cost from active and completed clocks (local HOSPO, SwiftPOS committed rows and finished Touch shifts awaiting commit); wage costs are estimates, not payroll.",
  },
  'LIVE_STAFF.VARIANCE': {
    id: 'LIVE_STAFF.VARIANCE',
    term: 'VARIANCE',
    body: 'ACTUAL minus ROSTERED for the trading day, in hours and estimated cost. Positive means more than rostered; negative means less.',
  },
  'LIVE_STAFF.SALES': {
    id: 'LIVE_STAFF.SALES',
    term: 'SALES',
    body: 'Total SwiftPOS clerk sales for the trading day in the selected location scope; ATTRIBUTED is the part matched to staff.',
  },
} as const satisfies Record<string, WidgetHelpEntry>

export type WidgetHelpId = keyof typeof WIDGET_HELP

export function getWidgetHelp(id: WidgetHelpId): WidgetHelpEntry {
  return WIDGET_HELP[id]
}
