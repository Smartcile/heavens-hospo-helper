import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PRINT_PROFILE,
  PAPER_MM,
  parsePrintProfileCreate,
  parsePrintProfileDraft,
  parsePrintProfileUpdate,
  sheetGeometry,
} from './print-profiles'

describe('print profile validation', () => {
  it('fills defaults for a create payload with only a name', () => {
    const parsed = parsePrintProfileCreate({ name: '  A5 VOUCHER  ' })
    expect(parsed).toEqual({
      ok: true,
      value: { ...DEFAULT_PRINT_PROFILE, name: 'A5 VOUCHER' },
    })
  })

  it('requires a name on create and validates every enum/range', () => {
    expect(parsePrintProfileCreate({}).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: '' }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'x'.repeat(81) }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', paper: 'A3' }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', orientation: 'SIDEWAYS' }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', stubSide: 'TOP' }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', remainderKind: 'NONE' }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', marginMm: 1 }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', marginMm: 21 }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', stubRatio: 0.1 }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', stubRatio: 0.6 }).ok).toBe(false)
    expect(parsePrintProfileCreate({ name: 'A', marginMm: '8' }).ok).toBe(false)
  })

  it('propagates block validation errors (unknown block type/key -> 422)', () => {
    const badType = parsePrintProfileCreate({ name: 'A', blocks: [{ type: 'VIDEO' }] })
    expect(badType.ok).toBe(false)
    if (!badType.ok) expect(badType.error).toContain('UNKNOWN BLOCK TYPE')

    const badKey = parsePrintProfileCreate({ name: 'A', blocks: [{ type: 'FIELD', key: 'nope' }] })
    expect(badKey.ok).toBe(false)

    const good = parsePrintProfileCreate({
      name: 'A',
      blocks: [{ type: 'TEXT', text: 'Hi {{card.number}}' }],
    })
    expect(good.ok).toBe(true)
  })

  it('update accepts a partial payload and validates only supplied fields', () => {
    expect(parsePrintProfileUpdate({ isDefault: true })).toEqual({
      ok: true,
      value: { isDefault: true },
    })
    expect(parsePrintProfileUpdate({ stubSide: 'RIGHT', remainderKind: 'MESSAGE' })).toEqual({
      ok: true,
      value: { stubSide: 'RIGHT', remainderKind: 'MESSAGE' },
    })
    expect(parsePrintProfileUpdate({ stubSide: 'MIDDLE' }).ok).toBe(false)
    expect(parsePrintProfileUpdate(null).ok).toBe(false)
  })

  it('draft preview validation allows a missing name', () => {
    const parsed = parsePrintProfileDraft({ paper: 'A5', remainderKind: 'MESSAGE' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.name).toBe(DEFAULT_PRINT_PROFILE.name)
      expect(parsed.value.remainderKind).toBe('MESSAGE')
    }
  })
})

describe('sheetGeometry', () => {
  const base = {
    paper: 'A5' as const,
    orientation: 'LANDSCAPE' as const,
    marginMm: 8,
    stubRatio: 0.3,
    stubSide: 'LEFT' as const,
  }

  it('is A5 landscape 210 x 148 mm and places a left stub at 30%', () => {
    const geo = sheetGeometry(base)
    expect(geo.pageW).toBe(210)
    expect(geo.pageH).toBe(148)
    expect(geo.stubW).toBe(63)
    expect(geo.stubX).toBe(0)
    expect(geo.cutX).toBe(63)
    expect(geo.remainderX).toBe(63)
    expect(geo.remainderW).toBe(147)
    expect(geo.stubInner).toEqual({ x: 8, y: 8, w: 47, h: 132 })
    expect(geo.remainderInner).toEqual({ x: 71, y: 8, w: 131, h: 132 })
  })

  it('places a right stub on the other short edge', () => {
    const geo = sheetGeometry({ ...base, stubSide: 'RIGHT' })
    expect(geo.stubW).toBe(63)
    expect(geo.stubX).toBe(147)
    expect(geo.cutX).toBe(147)
    expect(geo.remainderX).toBe(0)
    expect(geo.remainderW).toBe(147)
    expect(geo.remainderInner.x).toBe(8)
    expect(geo.stubInner.x).toBe(155)
  })

  it('supports A4 (both orientations) and A5 portrait', () => {
    const a4l = sheetGeometry({ ...base, paper: 'A4' })
    expect([a4l.pageW, a4l.pageH]).toEqual([297, 210])
    const a4p = sheetGeometry({ ...base, paper: 'A4', orientation: 'PORTRAIT', stubRatio: 0.25 })
    expect([a4p.pageW, a4p.pageH]).toEqual([210, 297])
    expect(a4p.stubW).toBe(52.5)
    const a5p = sheetGeometry({ ...base, orientation: 'PORTRAIT' })
    expect([a5p.pageW, a5p.pageH]).toEqual([148, 210])
    expect(Object.values(PAPER_MM)).toHaveLength(2)
  })

  it('clamps out-of-range inputs so panels never go negative', () => {
    const geo = sheetGeometry({ ...base, marginMm: 500, stubRatio: 99 })
    expect(geo.margin).toBe(20)
    expect(geo.stubW).toBeCloseTo(105, 3) // 50% cap
    expect(geo.stubInner.w).toBeGreaterThan(0)
    expect(geo.remainderInner.w).toBeGreaterThan(0)
    expect(geo.remainderInner.h).toBeGreaterThan(0)

    const tiny = sheetGeometry({ ...base, marginMm: -5, stubRatio: -1 })
    expect(tiny.margin).toBe(2)
    expect(tiny.stubW).toBeCloseTo(31.5, 3) // 15% floor
    expect(tiny.cutX).toBeGreaterThan(0)
  })
})
