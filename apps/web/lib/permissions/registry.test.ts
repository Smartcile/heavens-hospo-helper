import { describe, expect, it } from 'vitest'
import {
  PERMISSION_PRESETS,
  allPermissionKeys,
  areaKeyOfPermissionKey,
  completeGrantSet,
  isViewKey,
  keyFor,
  keysForArea,
  registryErrors,
} from './registry'
import { resolveAccess } from '@/lib/permissions'

describe('permissions registry', () => {
  it('is healthy — no duplicate keys, every sub-area starts with view, presets valid', () => {
    expect(registryErrors()).toEqual([])
  })

  it('builds dotted keys', () => {
    expect(keyFor('bookings', 'bookings', 'create')).toBe('bookings.bookings.create')
  })

  it('allPermissionKeys returns unique keys in order', () => {
    const keys = allPermissionKeys()
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toContain('bookings.bookings.view')
    expect(keys).toContain('team.payroll.close')
  })

  it('isViewKey only matches view functions', () => {
    expect(isViewKey('bookings.bookings.view')).toBe(true)
    expect(isViewKey('bookings.bookings.create')).toBe(false)
  })

  it('areaKeyOfPermissionKey resolves the owning area', () => {
    expect(areaKeyOfPermissionKey('ops.inventory.edit')).toBe('ops')
    expect(areaKeyOfPermissionKey('compliance.alerts.resolve')).toBe('compliance')
    expect(areaKeyOfPermissionKey('nonsense.key')).toBeNull()
  })

  it('keysForArea returns only that area\'s keys', () => {
    const keys = keysForArea('floorplans')
    expect(keys).toContain('floorplans.plans.view')
    expect(keys).toContain('floorplans.plans.edit')
    expect(keys.every((k) => k.startsWith('floorplans.'))).toBe(true)
  })

  it('completeGrantSet keeps granted keys and adds implied views', () => {
    const set = completeGrantSet(['ops.inventory.edit', 'team.payroll.close'])
    expect(set).toContain('ops.inventory.edit')
    expect(set).toContain('ops.inventory.view')
    expect(set).toContain('team.payroll.close')
    expect(set).toContain('team.payroll.view')
  })

  it('completeGrantSet drops unknown keys and stays a clean set', () => {
    const set = completeGrantSet(['ops.inventory.view', 'not.a.real.key', 'bookings.bookings.view'])
    expect(set).toEqual(['ops.inventory.view', 'bookings.bookings.view'])
  })

  it('completeGrantSet of empty input is empty', () => {
    expect(completeGrantSet([])).toEqual([])
  })

  it('every preset key is known and every preset is non-empty', () => {
    const known = new Set(allPermissionKeys())
    for (const preset of PERMISSION_PRESETS) {
      expect(preset.keys.length).toBeGreaterThan(0)
      for (const key of preset.keys) expect(known.has(key)).toBe(true)
    }
  })

  it('presets complete to themselves (presets already carry implied views)', () => {
    for (const preset of PERMISSION_PRESETS) {
      expect(completeGrantSet(preset.keys).sort()).toEqual(preset.keys.sort())
    }
  })
})

describe('review request permissions (#537)', () => {
  it('adds feedback.requests.view + .manage under the feedback area', () => {
    const keys = allPermissionKeys()
    expect(keys).toContain('feedback.requests.view')
    expect(keys).toContain('feedback.requests.manage')
    expect(areaKeyOfPermissionKey('feedback.requests.manage')).toBe('feedback')
    const owner = PERMISSION_PRESETS.find((preset) => preset.key === 'owner')
    expect(owner?.keys).toEqual(expect.arrayContaining(['feedback.requests.view', 'feedback.requests.manage']))
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys).not.toContain('feedback.requests.view')
      expect(preset.keys).not.toContain('feedback.requests.manage')
    }
    expect(completeGrantSet(['feedback.requests.manage'])).toEqual(
      expect.arrayContaining(['feedback.requests.view', 'feedback.requests.manage']),
    )
    expect(registryErrors()).toEqual([])
  })
})

describe('staff contacts permission (#665)', () => {
  it('adds team.staff.contacts for OWNER only and implies team.staff.view', () => {
    expect(allPermissionKeys()).toContain('team.staff.contacts')
    expect(areaKeyOfPermissionKey('team.staff.contacts')).toBe('team')
    expect(completeGrantSet(['team.staff.contacts'])).toEqual(
      expect.arrayContaining(['team.staff.view', 'team.staff.contacts']),
    )
    // Viewing staff alone must never grant the contact key.
    expect(completeGrantSet(['team.staff.view'])).not.toContain('team.staff.contacts')

    const owner = PERMISSION_PRESETS.find((preset) => preset.key === 'owner')
    expect(owner?.keys).toContain('team.staff.contacts')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys).not.toContain('team.staff.contacts')
    }
    expect(registryErrors()).toEqual([])
  })
})

describe('supplier ordering credentials (#679)', () => {
  it('adds ops.inventory.credentials for OWNER only and implies inventory view', () => {
    expect(allPermissionKeys()).toContain('ops.inventory.credentials')
    expect(areaKeyOfPermissionKey('ops.inventory.credentials')).toBe('ops')
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('ops.inventory.credentials')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys).not.toContain('ops.inventory.credentials')
    }
    expect(completeGrantSet(['ops.inventory.credentials'])).toEqual(
      expect.arrayContaining(['ops.inventory.view', 'ops.inventory.credentials']),
    )
    expect(registryErrors()).toEqual([])
  })
})

describe('hidden pay (#453)', () => {
  it('adds team.payroll.viewhidden and keeps it out of the automatic presets', () => {
    expect(allPermissionKeys()).toContain('team.payroll.viewhidden')
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('team.payroll.viewhidden')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys).not.toContain('team.payroll.viewhidden')
    }
    expect(completeGrantSet(['team.payroll.viewhidden'])).toEqual(
      expect.arrayContaining(['team.payroll.view', 'team.payroll.viewhidden']),
    )
    expect(registryErrors()).toEqual([])
  })
})

describe('resolveAccess', () => {
  it('is key-set membership only (no role bypass)', () => {
    expect(resolveAccess(['team.payroll.close'], 'team.payroll.close')).toBe(true)
    expect(resolveAccess(['team.payroll.close'], 'team.payroll.view')).toBe(false)
    expect(resolveAccess([], 'anything')).toBe(false)
  })
})

describe('tips approvals', () => {
  it('has a tips approve key and grants it in the FOH preset', () => {
    expect(allPermissionKeys()).toContain('performance.tips.approve')
    const foh = PERMISSION_PRESETS.find((p) => p.key === 'foh')
    expect(foh?.keys).toContain('performance.tips.approve')
  })

  it('has a separate issue grant for marking payouts paid', () => {
    expect(allPermissionKeys()).toContain('performance.tips.issue')
    const foh = PERMISSION_PRESETS.find((p) => p.key === 'foh')
    expect(foh?.keys).toContain('performance.tips.issue')
    // OWNER inherits every leaf key, including the new grant.
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('performance.tips.issue')
  })

  it('implies view when approve or issue is granted', () => {
    expect(completeGrantSet(['performance.tips.issue'])).toContain('performance.tips.view')
    expect(completeGrantSet(['performance.tips.approve'])).toContain('performance.tips.view')
    expect(registryErrors()).toEqual([])
  })
})

describe('automation grants', () => {
  it('adds the ops.automation sub-area with view/create/run/approve', () => {
    for (const key of [
      'ops.automation.view',
      'ops.automation.create',
      'ops.automation.run',
      'ops.automation.approve',
    ]) {
      expect(allPermissionKeys()).toContain(key)
    }
    // OWNER inherits every leaf key; no other preset silently gains automation.
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('ops.automation.approve')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys.some((key) => key.startsWith('ops.automation.'))).toBe(false)
    }
  })

  it('implies view when create/run/approve is granted', () => {
    expect(completeGrantSet(['ops.automation.create'])).toContain('ops.automation.view')
    expect(completeGrantSet(['ops.automation.run'])).toContain('ops.automation.view')
    expect(completeGrantSet(['ops.automation.approve'])).toContain('ops.automation.view')
    expect(registryErrors()).toEqual([])
  })
})

describe('staff breaches', () => {
  it('is separate from the breach-notice queue and granted to the FOH/BAR/KITCHEN presets', () => {
    // Choosing a breach-notice reviewer must never silently grant the conduct
    // register as well (and vice versa) — different data, different grants.
    expect(allPermissionKeys()).toContain('team.staffbreaches.view')
    expect(allPermissionKeys()).toContain('team.staffbreaches.create')
    expect(allPermissionKeys()).toContain('team.staffbreaches.resolve')
    expect(allPermissionKeys()).not.toContain('team.staffbreaches.review')

    for (const key of ['bar', 'kitchen', 'foh']) {
      const preset = PERMISSION_PRESETS.find((p) => p.key === key)
      expect(preset?.keys).toContain('team.staffbreaches.view')
      expect(preset?.keys).toContain('team.staffbreaches.create')
    }
  })

  it('implies view when create or resolve is granted', () => {
    expect(completeGrantSet(['team.staffbreaches.create'])).toContain('team.staffbreaches.view')
    expect(completeGrantSet(['team.staffbreaches.resolve'])).toContain('team.staffbreaches.view')
  })
})

describe('food safety records', () => {
  it('has its own compliance sub-area with view/create/edit/delete', () => {
    for (const key of [
      'compliance.records.view',
      'compliance.records.create',
      'compliance.records.edit',
      'compliance.records.delete',
    ]) {
      expect(allPermissionKeys()).toContain(key)
    }
  })

  it('grants owner all, kitchen view+create+edit, H&S all four, FOH/BAR view only', () => {
    const preset = (key: string) => PERMISSION_PRESETS.find((p) => p.key === key)
    const owner = preset('owner')!
    expect(owner.keys).toEqual(expect.arrayContaining([
      'compliance.records.view',
      'compliance.records.create',
      'compliance.records.edit',
      'compliance.records.delete',
    ]))

    const kitchen = preset('kitchen')!
    expect(kitchen.keys).toEqual(expect.arrayContaining([
      'compliance.records.view',
      'compliance.records.create',
      'compliance.records.edit',
    ]))
    expect(kitchen.keys).not.toContain('compliance.records.delete')

    const hs = preset('hs')!
    for (const key of [
      'compliance.records.view',
      'compliance.records.create',
      'compliance.records.edit',
      'compliance.records.delete',
    ]) {
      expect(hs.keys).toContain(key)
    }

    for (const key of ['foh', 'bar']) {
      const p = preset(key)!
      expect(p.keys).toContain('compliance.records.view')
      expect(p.keys).not.toContain('compliance.records.create')
      expect(p.keys).not.toContain('compliance.records.edit')
      expect(p.keys).not.toContain('compliance.records.delete')
    }
  })

  it('implies view when create/edit/delete is granted', () => {
    expect(completeGrantSet(['compliance.records.create'])).toContain('compliance.records.view')
    expect(completeGrantSet(['compliance.records.edit'])).toContain('compliance.records.view')
    expect(completeGrantSet(['compliance.records.delete'])).toContain('compliance.records.view')
    expect(registryErrors()).toEqual([])
  })
})

describe('staff licences', () => {
  it('has its own Team sub-area with view/edit', () => {
    expect(allPermissionKeys()).toContain('team.licences.view')
    expect(allPermissionKeys()).toContain('team.licences.edit')
  })

  it('grants view/edit to FOH and KITCHEN and view to H&S', () => {
    const foh = PERMISSION_PRESETS.find((p) => p.key === 'foh')
    const kitchen = PERMISSION_PRESETS.find((p) => p.key === 'kitchen')
    const hs = PERMISSION_PRESETS.find((p) => p.key === 'hs')

    expect(foh?.keys).toContain('team.licences.view')
    expect(foh?.keys).toContain('team.licences.edit')
    expect(kitchen?.keys).toContain('team.licences.view')
    expect(kitchen?.keys).toContain('team.licences.edit')
    expect(hs?.keys).toContain('team.licences.view')
    expect(hs?.keys).not.toContain('team.licences.edit')
    // OWNER inherits every leaf key, including the new sub-area.
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('team.licences.edit')
  })

  it('implies view when edit is granted', () => {
    expect(completeGrantSet(['team.licences.edit'])).toContain('team.licences.view')
    expect(registryErrors()).toEqual([])
  })
})

describe('clock transfer grant (#542)', () => {
  it('adds team.clocks.transfer under team.clocks; OWNER inherits, other presets unchanged', () => {
    expect(allPermissionKeys()).toContain('team.clocks.transfer')
    expect(completeGrantSet(['team.clocks.transfer'])).toEqual(
      expect.arrayContaining(['team.clocks.view', 'team.clocks.transfer']),
    )
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('team.clocks.transfer')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys).not.toContain('team.clocks.transfer')
    }
    expect(registryErrors()).toEqual([])
  })
})

describe('feedback inbox grants (#536)', () => {
  it('has its own feedback area with view/triage/import/respond', () => {
    for (const key of [
      'feedback.inbox.view',
      'feedback.inbox.triage',
      'feedback.inbox.import',
      'feedback.inbox.respond',
    ]) {
      expect(allPermissionKeys()).toContain(key)
    }
    expect(areaKeyOfPermissionKey('feedback.inbox.view')).toBe('feedback')
    // 4 inbox keys + 2 review-request keys (#537).
    expect(keysForArea('feedback')).toHaveLength(6)
    // OWNER inherits every leaf key; no other preset silently gains feedback.
    const owner = PERMISSION_PRESETS.find((p) => p.key === 'owner')
    expect(owner?.keys).toContain('feedback.inbox.respond')
    for (const preset of PERMISSION_PRESETS.filter((p) => p.key !== 'owner')) {
      expect(preset.keys.some((key) => key.startsWith('feedback.'))).toBe(false)
    }
  })

  it('implies view when any feedback function is granted', () => {
    expect(completeGrantSet(['feedback.inbox.triage'])).toContain('feedback.inbox.view')
    expect(completeGrantSet(['feedback.inbox.import'])).toContain('feedback.inbox.view')
    expect(completeGrantSet(['feedback.inbox.respond'])).toContain('feedback.inbox.view')
    expect(registryErrors()).toEqual([])
  })
})
