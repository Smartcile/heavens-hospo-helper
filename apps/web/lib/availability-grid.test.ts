import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GRID_VIEW,
  DEFAULT_ZOOM,
  FIT_MIN_DAY_COL,
  FIT_NAME_COL,
  GRID_VIEW_KEY,
  MIN_DAY_COL,
  NAME_COL,
  ZOOM_LEVELS,
  defaultFitForRange,
  gridMetrics,
  parseGridView,
  stepZoom,
  zoomLabel,
} from '@/lib/availability-grid'

describe('availability grid metrics', () => {
  it('keeps the fixed 100% geometry for short ranges', () => {
    const metrics = gridMetrics({ dayCount: 7, fit: false, zoom: 100 })
    expect(metrics.nameCol).toBe(NAME_COL)
    expect(metrics.dayMin).toBe(MIN_DAY_COL)
    expect(metrics.template).toBe('200px repeat(7, minmax(96px, 1fr))')
    expect(metrics.minWidth).toBe(200 + 7 * 96)
    expect(metrics.compact).toBe(false)
    expect(metrics.showNotes).toBe(true)
  })

  it('scales the fixed day column with the zoom level', () => {
    expect(gridMetrics({ dayCount: 28, fit: false, zoom: 50 })).toMatchObject({
      dayMin: 48,
      minWidth: 200 + 28 * 48,
      compact: true,
      showNotes: false,
    })
    expect(gridMetrics({ dayCount: 28, fit: false, zoom: 75 })).toMatchObject({
      dayMin: 72,
      template: '200px repeat(28, minmax(72px, 1fr))',
      minWidth: 200 + 28 * 72,
      compact: true,
      showNotes: false,
    })
    expect(gridMetrics({ dayCount: 28, fit: false, zoom: 125 })).toMatchObject({
      dayMin: 120,
      minWidth: 200 + 28 * 120,
      compact: false,
      showNotes: true,
    })
    expect(gridMetrics({ dayCount: 28, fit: false, zoom: 150 })).toMatchObject({
      dayMin: 144,
      minWidth: 200 + 28 * 144,
      compact: false,
      showNotes: true,
    })
  })

  it('fits a month with the narrower TEAM column and day floor', () => {
    const metrics = gridMetrics({ dayCount: 31, fit: true, zoom: 100 })
    expect(metrics.nameCol).toBe(FIT_NAME_COL)
    expect(metrics.dayMin).toBe(FIT_MIN_DAY_COL)
    expect(metrics.template).toBe('160px repeat(31, minmax(18px, 1fr))')
    expect(metrics.minWidth).toBe(160 + 31 * 18)
    expect(metrics.compact).toBe(true)
    expect(metrics.showNotes).toBe(false)
  })

  it('ignores the manual zoom while fit is active, but stays compact', () => {
    const metrics = gridMetrics({ dayCount: 28, fit: true, zoom: 150 })
    expect(metrics.dayMin).toBe(FIT_MIN_DAY_COL)
    expect(metrics.template).toBe('160px repeat(28, minmax(18px, 1fr))')
    expect(metrics.compact).toBe(true)
    expect(metrics.showNotes).toBe(false)
  })

  it('handles an empty range without an invalid repeat()', () => {
    const metrics = gridMetrics({ dayCount: 0, fit: false, zoom: 100 })
    expect(metrics.template).toBe('200px')
    expect(metrics.minWidth).toBe(200)
  })
})

describe('availability grid zoom', () => {
  it('steps through the allowed zoom levels and clamps at the ends', () => {
    expect(ZOOM_LEVELS).toEqual([50, 75, 100, 125, 150])
    expect(DEFAULT_ZOOM).toBe(100)
    expect(stepZoom(100, 1)).toBe(125)
    expect(stepZoom(100, -1)).toBe(75)
    expect(stepZoom(50, -1)).toBe(50)
    expect(stepZoom(150, 1)).toBe(150)
    expect(stepZoom(75, 1)).toBe(100)
    expect(stepZoom(75, -1)).toBe(50)
  })

  it('labels the readout FIT when fitted or as a percentage otherwise', () => {
    expect(zoomLabel(true, 75)).toBe('FIT')
    expect(zoomLabel(false, 75)).toBe('75%')
    expect(zoomLabel(false, 100)).toBe('100%')
  })
})

describe('availability grid view preference', () => {
  it('parses a stored preference', () => {
    expect(GRID_VIEW_KEY).toBe('hospo-availability-grid-view:v1')
    expect(parseGridView('{"fit":true,"zoom":75}')).toEqual({ fit: true, zoom: 75 })
    expect(parseGridView('{"zoom":150}')).toEqual({ fit: false, zoom: 150 })
    expect(parseGridView('{"fit":true}')).toEqual({ fit: true, zoom: 100 })
  })

  it('falls back to defaults for empty, bad or wrong-typed storage', () => {
    for (const raw of [null, undefined, '', 'not json', '[]', 'null', '"hello"']) {
      expect(parseGridView(raw)).toEqual(DEFAULT_GRID_VIEW)
    }
    expect(parseGridView('{"fit":"yes","zoom":"75"}')).toEqual(DEFAULT_GRID_VIEW)
    expect(parseGridView('{"fit":true,"zoom":33}')).toEqual({ fit: true, zoom: 100 })
    expect(parseGridView('{"fit":true,"zoom":175}')).toEqual({ fit: true, zoom: 100 })
  })

  it('defaults long month-ish ranges to fit and short ranges to fixed', () => {
    expect(defaultFitForRange(7)).toBe(false)
    expect(defaultFitForRange(14)).toBe(false)
    expect(defaultFitForRange(15)).toBe(true)
    expect(defaultFitForRange(28)).toBe(true)
    expect(defaultFitForRange(31)).toBe(true)
  })
})
