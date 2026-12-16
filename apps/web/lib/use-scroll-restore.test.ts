// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureScroll, restoreScroll } from '@/lib/use-scroll-restore'

function scroller(key: string, scrollTop: number, scrollLeft = 0): HTMLElement {
  const el = document.createElement('div')
  el.dataset.scrollKey = key
  el.scrollTop = scrollTop
  el.scrollLeft = scrollLeft
  document.body.appendChild(el)
  return el
}

function setWindowY(value: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value })
}

describe('scroll restoration', () => {
  let scrollTo: ReturnType<typeof vi.fn>

  beforeEach(() => {
    document.body.innerHTML = ''
    scrollTo = vi.fn()
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo })
    setWindowY(0)
  })

  it('captures and restores the window and keyed containers', () => {
    setWindowY(120)
    const grid = scroller('availability-grid', 340)
    const snapshot = captureScroll()

    setWindowY(120)
    grid.scrollTop = 336
    restoreScroll(snapshot)

    expect(scrollTo).toHaveBeenCalledWith(0, 120)
    expect(grid.scrollTop).toBe(340)
  })

  it('does not fight an intentional scroll during the refresh', () => {
    setWindowY(120)
    const grid = scroller('roster-grid', 200)
    const snapshot = captureScroll()

    // The user scrolled deliberately while the refresh was in flight.
    setWindowY(600)
    grid.scrollTop = 600
    restoreScroll(snapshot)

    expect(scrollTo).not.toHaveBeenCalled()
    expect(grid.scrollTop).toBe(600)
  })

  it('leaves a keyed container alone when it drifted past the guard', () => {
    setWindowY(0)
    const grid = scroller('roster-grid', 200)
    const snapshot = captureScroll()

    grid.scrollTop = 400
    restoreScroll(snapshot)

    expect(grid.scrollTop).toBe(400)
  })

  it('does not restore a key that no longer exists', () => {
    setWindowY(0)
    const snapshot = { windowY: 0, elements: { gone: 99 } }
    expect(() => restoreScroll(snapshot)).not.toThrow()
  })

  it('captures and restores horizontal scroll alongside vertical', () => {
    setWindowY(0)
    const grid = scroller('availability-grid', 120, 640)
    const snapshot = captureScroll()
    expect(snapshot.elementsLeft).toEqual({ 'availability-grid': 640 })

    grid.scrollTop = 119
    grid.scrollLeft = 636
    restoreScroll(snapshot)

    expect(grid.scrollTop).toBe(120)
    expect(grid.scrollLeft).toBe(640)
  })

  it('does not fight a deliberate horizontal scroll during the refresh', () => {
    setWindowY(0)
    const grid = scroller('availability-grid', 120, 640)
    const snapshot = captureScroll()

    grid.scrollLeft = 200
    restoreScroll(snapshot)

    expect(grid.scrollLeft).toBe(200)
  })

  it('leaves a keyed container alone when horizontal drift passed the guard', () => {
    setWindowY(0)
    const grid = scroller('roster-grid', 0, 300)
    const snapshot = captureScroll()

    grid.scrollLeft = 400
    restoreScroll(snapshot)

    expect(grid.scrollLeft).toBe(400)
  })

  it('accepts an older snapshot without horizontal offsets', () => {
    setWindowY(0)
    const grid = scroller('availability-grid', 120, 500)
    const snapshot = { windowY: 0, elements: { 'availability-grid': 120 } }

    grid.scrollTop = 118
    restoreScroll(snapshot)

    expect(grid.scrollTop).toBe(120)
    expect(grid.scrollLeft).toBe(500)
  })
})
