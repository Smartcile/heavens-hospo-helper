// Worker-app permission registry — the single source of truth for the worker
// screens/tiles and key actions (#450). Pure and Prisma-free: profiles store
// registry keys verbatim (`WorkerProfilePermission.permissionKey`) and the UI,
// page gates, worker routes and dashboard tiles all read this file.
//
// Keys are `worker.<area>.<function>`. Every area's FIRST function is `view`
// and granting any other function implies its area's `view` (enforced by
// `normaliseWorkerPermissionKeys`, mirroring the admin registry).
//
// #631: worker profiles are the sole worker-app authority. A profile GRANTS
// exactly the screens/action keys it lists; no live profile (or a dead profile)
// denies every key. `Staff.workProfile` is only the roster-visibility flag.

export interface WorkerPermissionFunction {
  key: string
  label: string
}

export interface WorkerPermissionArea {
  key: string
  label: string
  functions: WorkerPermissionFunction[]
}

export function workerKey(area: string, fn: string): string {
  return `worker.${area}.${fn}`
}

export const WORKER_PERMISSION_TREE: WorkerPermissionArea[] = [
  {
    key: 'tasks',
    label: 'TASKS',
    functions: [
      { key: 'view', label: 'VIEW & COMPLETE TASKS, CHECKLISTS & QUICK TASKS' },
      { key: 'author', label: 'CREATE / EDIT TASKS & LISTS' },
    ],
  },
  {
    key: 'notices',
    label: 'NOTICES',
    functions: [
      { key: 'view', label: 'READ & ACKNOWLEDGE NOTICES + STAFF EVENTS' },
      { key: 'manage', label: 'MANAGE NOTICES & STAFF EVENTS' },
    ],
  },
  {
    key: 'guides',
    label: 'GUIDES & TRAINING',
    functions: [
      { key: 'view', label: 'READ GUIDES & PATHWAY' },
      { key: 'author', label: 'CREATE / EDIT GUIDES & RETRAINING' },
    ],
  },
  {
    key: 'calendar',
    label: 'MY SCHEDULE',
    functions: [{ key: 'view', label: 'VIEW MY SHIFTS, MEETINGS & CALENDAR' }],
  },
  {
    key: 'availability',
    label: 'MY AVAILABILITY',
    functions: [{ key: 'view', label: 'SET AVAILABILITY & TIME OFF' }],
  },
  {
    key: 'shifts',
    label: 'AVAILABLE SHIFTS',
    functions: [{ key: 'view', label: 'CLAIM OPEN SHIFTS' }],
  },
  {
    key: 'timeclock',
    label: 'TIME CLOCK',
    functions: [
      { key: 'view', label: 'VIEW TIME CLOCK & HISTORY' },
      { key: 'punch', label: 'CLOCK IN / OUT & TAKE BREAKS' },
    ],
  },
  {
    key: 'floorplan',
    label: 'FLOOR PLAN',
    functions: [
      { key: 'view', label: 'VIEW THE FLOOR PLAN' },
      { key: 'manage', label: 'EDIT ROOM SETUPS FROM THE FLOOR PLAN' },
    ],
  },
  {
    key: 'stocktake',
    label: 'STOCKTAKE',
    functions: [
      { key: 'view', label: 'VIEW STOCKTAKES' },
      { key: 'count', label: 'COUNT & SUBMIT STOCKTAKES' },
    ],
  },
  {
    key: 'inventory',
    label: 'INVENTORY',
    functions: [
      { key: 'view', label: 'VIEW INVENTORY ITEMS & BARCODES' },
      { key: 'edit', label: 'ADD PRODUCTS, ADD / REMOVE BARCODES & LINK SCANNED CODES' },
    ],
  },
  {
    key: 'deliveries',
    label: 'DELIVERIES',
    functions: [
      { key: 'view', label: 'VIEW DELIVERIES' },
      { key: 'record', label: 'RECORD DELIVERIES & QUICK LOGS' },
      { key: 'contacts', label: 'VIEW SUPPLIER CONTACT & REP DETAILS' },
    ],
  },
  {
    key: 'kitchen',
    label: 'KITCHEN',
    functions: [
      { key: 'view', label: 'VIEW THE KITCHEN PASS' },
      { key: 'status', label: 'UPDATE KITCHEN LINE STATUS' },
    ],
  },
  {
    key: 'food-safety',
    label: 'FOOD SAFETY',
    functions: [
      { key: 'view', label: 'VIEW RECENT FOOD SAFETY RECORDS' },
      { key: 'record', label: 'LOG DAILY FOOD SAFETY CHECKS' },
    ],
  },
  {
    key: 'events',
    label: 'EVENTS / BEO',
    functions: [
      { key: 'view', label: 'VIEW EVENTS' },
      { key: 'manage', label: 'BUILD & EDIT EVENTS' },
    ],
  },
  {
    key: 'giftcards',
    label: 'GIFT CARDS',
    functions: [
      { key: 'view', label: 'VIEW GIFT CARDS' },
      { key: 'issue', label: 'ISSUE / REDEEM GIFT CARDS' },
    ],
  },
  {
    key: 'parking',
    label: 'PARKING',
    functions: [{ key: 'view', label: 'GUEST PARKING & STAFF PLATES' }],
  },
  {
    key: 'breach-notices',
    label: 'BREACH NOTICES',
    functions: [
      { key: 'view', label: 'SUBMIT & VIEW BREACH NOTICES' },
      { key: 'review', label: 'REVIEW BREACH NOTICES' },
    ],
  },
  {
    key: 'breaches',
    label: 'STAFF BREACHES',
    functions: [
      { key: 'view', label: 'VIEW THE STAFF BREACH RECORD' },
      { key: 'create', label: 'RECORD A STAFF BREACH' },
      { key: 'resolve', label: 'RESOLVE / REOPEN A BREACH' },
    ],
  },
  {
    key: 'training-status',
    label: 'TRAINING STATUS',
    functions: [{ key: 'view', label: 'VIEW THE TRAINING BOARD (MANAGERS)' }],
  },
  {
    key: 'team',
    label: 'STAFF DIRECTORY',
    functions: [
      { key: 'view', label: 'VIEW THE STAFF DIRECTORY & PERSON SUMMARIES' },
      {
        key: 'contacts',
        label: 'VIEW STAFF CONTACT DETAILS, EMERGENCY CONTACTS & CALL HISTORY',
      },
      { key: 'call', label: 'LOG STAFF CALLS' },
    ],
  },
  {
    key: 'tips',
    label: 'TIPS',
    functions: [
      { key: 'view', label: 'VIEW TIPS' },
      { key: 'approve', label: 'APPROVE TIPS SHARES' },
      { key: 'issue', label: 'ISSUE TIPS PAYOUTS' },
    ],
  },
  {
    key: 'help',
    label: 'HEAVENLY HELP',
    functions: [{ key: 'view', label: 'READ HELP ARTICLES' }],
  },
]

/** Every leaf key in the tree, in order. */
export function allWorkerPermissionKeys(): string[] {
  const keys: string[] = []
  for (const area of WORKER_PERMISSION_TREE) {
    for (const fn of area.functions) keys.push(workerKey(area.key, fn.key))
  }
  return keys
}

export const WORKER_PERMISSION_KEYS: string[] = allWorkerPermissionKeys()

const KEY_SET = new Set(WORKER_PERMISSION_KEYS)

export function isWorkerPermissionKey(key: string): boolean {
  return KEY_SET.has(key)
}

/** The area key a worker permission key belongs to (e.g. `tasks.author` → `tasks`). */
export function workerAreaKeyOf(key: string): string | null {
  const parts = key.split('.')
  if (parts.length !== 3 || parts[0] !== 'worker') return null
  const area = WORKER_PERMISSION_TREE.find((a) => a.key === parts[1])
  return area && area.functions.some((fn) => fn.key === parts[2]) ? area.key : null
}

/** The function key within its area (e.g. `worker.tasks.author` → `author`). */
export function workerFunctionKeyOf(key: string): string | null {
  const parts = key.split('.')
  if (parts.length !== 3 || parts[0] !== 'worker') return null
  const area = WORKER_PERMISSION_TREE.find((a) => a.key === parts[1])
  return area && area.functions.some((fn) => fn.key === parts[2]) ? parts[2] : null
}

export function workerPermissionLabel(key: string): string {
  const areaKey = workerAreaKeyOf(key)
  if (!areaKey) return key
  const area = WORKER_PERMISSION_TREE.find((a) => a.key === areaKey)!
  const fn = area.functions.find((f) => workerKey(area.key, f.key) === key)!
  return `${area.label} — ${fn.label}`
}

export function workerAreaLabel(areaKey: string): string {
  return WORKER_PERMISSION_TREE.find((a) => a.key === areaKey)?.label ?? areaKey.toUpperCase()
}

/**
 * Keeps only known keys, drops duplicates, adds the implied area `view` for
 * any granted function and returns the result in registry order.
 */
export function normaliseWorkerPermissionKeys(input: readonly string[]): string[] {
  const wanted = new Set<string>()
  for (const key of input) {
    if (typeof key !== 'string' || !KEY_SET.has(key)) continue
    wanted.add(key)
    const areaKey = workerAreaKeyOf(key)
    if (areaKey) wanted.add(workerKey(areaKey, 'view'))
  }
  return WORKER_PERMISSION_KEYS.filter((key) => wanted.has(key))
}

export interface WorkerProfilePreset {
  key: string
  label: string
  keys: string[]
}

export const WORKER_PROFILE_PRESETS: WorkerProfilePreset[] = [
  {
    key: 'full',
    label: 'ALL WORKER SCREENS',
    keys: WORKER_PERMISSION_KEYS,
  },
  {
    key: 'floor-essentials',
    label: 'FLOOR ESSENTIALS',
    keys: [
      'worker.tasks.view',
      'worker.notices.view',
      'worker.guides.view',
      'worker.calendar.view',
      'worker.availability.view',
      'worker.shifts.view',
      'worker.timeclock.view',
      'worker.timeclock.punch',
      'worker.floorplan.view',
      'worker.stocktake.view',
      'worker.stocktake.count',
      'worker.inventory.view',
      'worker.inventory.edit',
      'worker.deliveries.view',
      'worker.deliveries.record',
      'worker.kitchen.view',
      'worker.kitchen.status',
      'worker.food-safety.view',
      'worker.food-safety.record',
      'worker.breach-notices.view',
      'worker.help.view',
    ],
  },
  {
    key: 'kitchen-crew',
    label: 'KITCHEN CREW',
    keys: [
      'worker.tasks.view',
      'worker.notices.view',
      'worker.guides.view',
      'worker.calendar.view',
      'worker.availability.view',
      'worker.timeclock.view',
      'worker.timeclock.punch',
      'worker.floorplan.view',
      'worker.stocktake.view',
      'worker.stocktake.count',
      'worker.inventory.view',
      'worker.inventory.edit',
      'worker.deliveries.view',
      'worker.deliveries.record',
      'worker.kitchen.view',
      'worker.kitchen.status',
      'worker.food-safety.view',
      'worker.food-safety.record',
      'worker.breach-notices.view',
      'worker.help.view',
    ],
  },
]

/** Human summary of a profile's keys, e.g. "3 SCREENS: TASKS + KITCHEN + HELP". */
export function describeWorkerProfileKeys(permissionKeys: readonly string[]): string {
  const valid = normaliseWorkerPermissionKeys(permissionKeys)
  if (valid.length === 0) return 'NO ACCESS'
  const areaKeys = new Set(
    valid
      .map((key) => workerAreaKeyOf(key))
      .filter((area): area is string => Boolean(area)),
  )
  const labels = WORKER_PERMISSION_TREE.filter((area) => areaKeys.has(area.key)).map(
    (area) => area.label,
  )
  return `${valid.length} PERMISSION${valid.length === 1 ? '' : 'S'}: ${labels.join(' + ')}`
}

/** Returns human-readable problems with the registry (empty = healthy). */
export function workerRegistryErrors(): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const area of WORKER_PERMISSION_TREE) {
    if (area.functions.length === 0) {
      errors.push(`${area.key}: no functions`)
      continue
    }
    if (area.functions[0]?.key !== 'view') {
      errors.push(`${area.key}: first function must be 'view'`)
    }
    for (const fn of area.functions) {
      const key = workerKey(area.key, fn.key)
      if (seen.has(key)) errors.push(`duplicate key: ${key}`)
      seen.add(key)
      if (!fn.label.trim()) errors.push(`${key}: missing label`)
    }
  }
  for (const area of WORKER_PERMISSION_TREE) {
    if (!area.label.trim()) errors.push(`${area.key}: missing area label`)
  }
  for (const preset of WORKER_PROFILE_PRESETS) {
    if (preset.keys.length === 0) errors.push(`preset ${preset.key}: empty`)
    for (const key of preset.keys) {
      if (!seen.has(key)) errors.push(`preset ${preset.key}: unknown key ${key}`)
    }
  }
  return errors
}
