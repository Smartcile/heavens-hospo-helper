import { describe, expect, it } from 'vitest'
import { SALES_PACE_ON_TRACK_BAND_PCT } from './sales-pace'
import { WIDGET_HELP, getWidgetHelp, type WidgetHelpId } from './widget-help'

const EXPECTED_IDS: WidgetHelpId[] = [
  'SALES_PACE.GROSS',
  'SALES_PACE.NET',
  'SALES_PACE.RECEIPTS',
  'SALES_PACE.AVG',
  'SALES_PACE.BUDGET',
  'SALES_PACE.EXPECTED_TO_DATE',
  'SALES_PACE.VARIANCE',
  'SALES_PACE.BUDGET_ACHIEVED',
  'SALES_PACE.BAND',
  'SALES_PACE.LINEAR_PACE',
  'SALES_PACE.TODAY_ACHIEVEMENT',
  'SALES_PACE.TODAY_BUDGET',
  'SALES_PACE.ACTUAL_SALES',
  'SALES_PACE.ACHIEVED',
  'SALES_PACE.MONTH_TO_DATE',
  'SALES_PACE.BUDGET_TO_DATE',
  'SALES_PACE.MONTH_TARGET',
  'SALES_PACE.MONTH_ALLOCATED',
  'SALES_PACE.MONTH_ACHIEVED',
  'SALES_PACE.MONTH_REMAINING',
  'SALES_PACE.NO_BUDGET',
  'SALES_PACE.ZERO_BUDGET',
  'SALES_PACE.LOCATION_NOTE',
  'COVERS.BOOKED_PAX',
  'COVERS.POS_COVERS',
  'COVERS.WALK_INS',
  'COVERS.RECEIPTS',
  'COVERS.SPEND_PER_COVER',
  'LIVE_STAFF.SPLH',
  'LIVE_STAFF.LABOUR_PCT',
  'LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED',
  'LIVE_STAFF.ATTRIBUTED',
  'LIVE_STAFF.ROSTERED',
  'LIVE_STAFF.ACTUAL',
  'LIVE_STAFF.VARIANCE',
  'LIVE_STAFF.SALES',
]

describe('WIDGET_HELP', () => {
  it('has unique, matching ids for every dashboard widget metric', () => {
    const ids = Object.keys(WIDGET_HELP)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.sort()).toEqual([...EXPECTED_IDS].sort())
    for (const [key, entry] of Object.entries(WIDGET_HELP)) {
      expect(entry.id).toBe(key)
      expect(getWidgetHelp(key as WidgetHelpId)).toBe(entry)
    }
  })

  it('every entry has a non-empty uppercase term and a sentence-case body', () => {
    for (const entry of Object.values(WIDGET_HELP)) {
      expect(entry.term.trim().length).toBeGreaterThan(0)
      expect(entry.term).toBe(entry.term.toUpperCase())
      expect(entry.body.trim().length).toBeGreaterThan(0)
      expect(entry.body).toMatch(/^[A-Z]/)
    }
  })

  it('derives the ± band wording from the sales-pace engine constant', () => {
    const band = WIDGET_HELP['SALES_PACE.BAND']
    expect(band.body).toContain(String(SALES_PACE_ON_TRACK_BAND_PCT))
    expect(band.body).toContain(`±${SALES_PACE_ON_TRACK_BAND_PCT}%`)
  })

  it('never hard-codes a 24-hour / 06:00 pace window or a future-hours claim', () => {
    for (const entry of Object.values(WIDGET_HELP)) {
      if (!entry.id.startsWith('SALES_PACE.')) continue
      expect(entry.body).not.toMatch(/24[- ]?hour|24h|06:00|future/i)
    }
  })
})
