// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  DEFAULT_WORKER_DASHBOARD_LAYOUT,
  WORKER_DASHBOARD_LAYOUT_KEY,
  parseWorkerDashboardLayout,
  readWorkerDashboardLayout,
  toggleWorkerDashboardLayout,
  writeWorkerDashboardLayout,
} from '@/lib/worker-dashboard-layout'

describe('worker dashboard layout preference', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('defaults to cards and accepts only the compact value', () => {
    expect(DEFAULT_WORKER_DASHBOARD_LAYOUT).toBe('cards')
    expect(parseWorkerDashboardLayout(null)).toBe('cards')
    expect(parseWorkerDashboardLayout(undefined)).toBe('cards')
    expect(parseWorkerDashboardLayout('')).toBe('cards')
    expect(parseWorkerDashboardLayout('grid')).toBe('cards')
    expect(parseWorkerDashboardLayout('cards')).toBe('cards')
    expect(parseWorkerDashboardLayout('compact')).toBe('compact')
  })

  it('toggles between the two layouts', () => {
    expect(toggleWorkerDashboardLayout('cards')).toBe('compact')
    expect(toggleWorkerDashboardLayout('compact')).toBe('cards')
  })

  it('reads and writes the localStorage key', () => {
    expect(readWorkerDashboardLayout()).toBe('cards')
    writeWorkerDashboardLayout('compact')
    expect(localStorage.getItem(WORKER_DASHBOARD_LAYOUT_KEY)).toBe('compact')
    expect(readWorkerDashboardLayout()).toBe('compact')
  })

  it('falls back to cards when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readWorkerDashboardLayout()).toBe('cards')
    expect(() => writeWorkerDashboardLayout('compact')).not.toThrow()
    expect(setItem).toHaveBeenCalled()
  })
})
