import { describe, expect, it } from 'vitest'
import {
  WORKER_PERMISSION_KEYS,
  WORKER_PERMISSION_TREE,
  WORKER_PROFILE_PRESETS,
  allWorkerPermissionKeys,
  describeWorkerProfileKeys,
  isWorkerPermissionKey,
  normaliseWorkerPermissionKeys,
  workerAreaKeyOf,
  workerKey,
  workerPermissionLabel,
  workerRegistryErrors,
} from './registry'

describe('worker permission registry', () => {
  it('is healthy: unique keys, view first, preset keys known, labels present', () => {
    expect(workerRegistryErrors()).toEqual([])
    expect(new Set(WORKER_PERMISSION_KEYS).size).toBe(WORKER_PERMISSION_KEYS.length)
    expect(WORKER_PERMISSION_KEYS).toEqual(allWorkerPermissionKeys())
    expect(WORKER_PERMISSION_KEYS.length).toBeGreaterThan(20)
  })

  it('uses worker.<area>.<fn> keys and maps every area to a view key', () => {
    for (const area of WORKER_PERMISSION_TREE) {
      expect(area.functions[0].key).toBe('view')
      expect(area.functions[0].key).toBeTruthy()
      const view = workerKey(area.key, 'view')
      expect(isWorkerPermissionKey(view)).toBe(true)
      expect(workerAreaKeyOf(view)).toBe(area.key)
      expect(workerPermissionLabel(view)).toContain(area.label)
    }
  })

  it('covers every worker screen/tile area and action key', () => {
    for (const area of [
      'tasks',
      'notices',
      'guides',
      'calendar',
      'availability',
      'shifts',
      'timeclock',
      'floorplan',
      'stocktake',
      'inventory',
      'deliveries',
      'kitchen',
      'food-safety',
      'events',
      'giftcards',
      'parking',
      'breach-notices',
      'breaches',
      'training-status',
      'team',
      'tips',
      'help',
    ]) {
      expect(isWorkerPermissionKey(workerKey(area, 'view'))).toBe(true)
    }
    for (const key of [
      'worker.tasks.author',
      'worker.notices.manage',
      'worker.guides.author',
      'worker.events.manage',
      'worker.deliveries.record',
      'worker.deliveries.contacts',
      'worker.food-safety.record',
      'worker.stocktake.count',
      'worker.timeclock.punch',
      'worker.giftcards.issue',
      'worker.tips.approve',
      'worker.tips.issue',
      'worker.breach-notices.review',
      'worker.kitchen.status',
      'worker.inventory.edit',
    ]) {
      expect(isWorkerPermissionKey(key)).toBe(true)
    }
  })

  it('grants both inventory keys in the floor and kitchen presets (#703)', () => {
    const floor = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'floor-essentials')
    const kitchen = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'kitchen-crew')
    const full = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'full')
    for (const preset of [floor, kitchen, full]) {
      expect(preset?.keys).toContain('worker.inventory.view')
      expect(preset?.keys).toContain('worker.inventory.edit')
    }
    expect(workerPermissionLabel('worker.inventory.view')).toContain('VIEW INVENTORY ITEMS & BARCODES')
    expect(workerPermissionLabel('worker.inventory.edit')).toContain(
      'ADD PRODUCTS, ADD / REMOVE BARCODES & LINK SCANNED CODES',
    )
    // The edit key implies the area view key; view alone does not imply edit.
    expect(normaliseWorkerPermissionKeys(['worker.inventory.edit'])).toEqual([
      'worker.inventory.view',
      'worker.inventory.edit',
    ])
    expect(normaliseWorkerPermissionKeys(['worker.inventory.view'])).toEqual([
      'worker.inventory.view',
    ])
  })

  it('normalises keys: drops unknown, dedupes, adds implied view, keeps registry order', () => {
    expect(normaliseWorkerPermissionKeys(['worker.tasks.author', 'bogus.key', 'worker.tasks.author'])).toEqual([
      'worker.tasks.view',
      'worker.tasks.author',
    ])
    expect(normaliseWorkerPermissionKeys(['worker.tips.issue'])).toEqual([
      'worker.tips.view',
      'worker.tips.issue',
    ])
    expect(normaliseWorkerPermissionKeys(['nope'])).toEqual([])
  })

  it('presets reference known keys and describe profiles use area labels', () => {
    for (const preset of WORKER_PROFILE_PRESETS) {
      for (const key of preset.keys) expect(isWorkerPermissionKey(key)).toBe(true)
    }
    // The front-line preset must NOT expose the venue-wide staff breach register.
    const floor = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'floor-essentials')
    expect(floor?.keys).not.toContain('worker.breaches.view')
    expect(floor?.keys).not.toContain('worker.breaches.create')
    expect(floor?.keys).not.toContain('worker.breaches.resolve')
    // Supplier contact/rep details are permission-gated, not in floor/kitchen presets.
    const kitchen = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'kitchen-crew')
    const full = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'full')
    expect(full?.keys).toContain('worker.deliveries.contacts')
    expect(floor?.keys).not.toContain('worker.deliveries.contacts')
    expect(kitchen?.keys).not.toContain('worker.deliveries.contacts')
    expect(normaliseWorkerPermissionKeys(['worker.deliveries.contacts'])).toEqual([
      'worker.deliveries.view',
      'worker.deliveries.contacts',
    ])
    expect(workerPermissionLabel('worker.deliveries.contacts')).toContain(
      'VIEW SUPPLIER CONTACT & REP DETAILS',
    )
    expect(describeWorkerProfileKeys([])).toBe('NO ACCESS')
    expect(describeWorkerProfileKeys(['worker.tasks.view', 'worker.kitchen.view'])).toBe(
      '2 PERMISSIONS: TASKS + KITCHEN',
    )
  })

  it('adds split staff-directory contacts and call keys (#665)', () => {
    expect(isWorkerPermissionKey('worker.team.contacts')).toBe(true)
    expect(isWorkerPermissionKey('worker.team.call')).toBe(true)
    expect(workerPermissionLabel('worker.team.view')).toContain(
      'VIEW THE STAFF DIRECTORY & PERSON SUMMARIES',
    )
    expect(workerPermissionLabel('worker.team.contacts')).toContain(
      'VIEW STAFF CONTACT DETAILS, EMERGENCY CONTACTS & CALL HISTORY',
    )
    expect(workerPermissionLabel('worker.team.call')).toContain('LOG STAFF CALLS')

    // Each implies the area view, but neither implies the other.
    expect(normaliseWorkerPermissionKeys(['worker.team.contacts'])).toEqual([
      'worker.team.view',
      'worker.team.contacts',
    ])
    expect(normaliseWorkerPermissionKeys(['worker.team.call'])).toEqual([
      'worker.team.view',
      'worker.team.call',
    ])
    expect(normaliseWorkerPermissionKeys(['worker.team.view'])).toEqual(['worker.team.view'])

    const floor = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'floor-essentials')
    const kitchen = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'kitchen-crew')
    const full = WORKER_PROFILE_PRESETS.find((preset) => preset.key === 'full')
    for (const preset of [floor, kitchen]) {
      expect(preset?.keys).not.toContain('worker.team.contacts')
      expect(preset?.keys).not.toContain('worker.team.call')
    }
    expect(full?.keys).toContain('worker.team.contacts')
    expect(full?.keys).toContain('worker.team.call')
    expect(workerRegistryErrors()).toEqual([])
  })
})
