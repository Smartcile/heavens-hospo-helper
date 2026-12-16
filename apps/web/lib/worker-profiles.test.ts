import { describe, expect, it } from 'vitest'
import {
  describeWorkerProfile,
  normaliseWorkerProfileDescription,
  normaliseWorkerProfileName,
  parseWorkerProfileByVenue,
  sanitiseWorkerProfileKeys,
  shapeWorkerProfile,
  validateWorkerProfileInput,
  workerPermissionGroups,
} from './worker-profiles'
import { WORKER_PERMISSION_TREE, workerKey } from './worker-permissions/registry'

describe('worker profile normalisation', () => {
  it('normalises names to ALL CAPS and collapses whitespace', () => {
    expect(normaliseWorkerProfileName('  floor   staff ')).toBe('FLOOR STAFF')
    expect(normaliseWorkerProfileName(null)).toBe('')
  })

  it('normalises descriptions and blanks them to null', () => {
    expect(normaliseWorkerProfileDescription('  kitchen   crew ')).toBe('kitchen crew')
    expect(normaliseWorkerProfileDescription('   ')).toBeNull()
    expect(normaliseWorkerProfileDescription(42)).toBeNull()
  })

  it('drops unknown keys and adds implied area views', () => {
    expect(sanitiseWorkerProfileKeys(['worker.kitchen.status', 'nope', 42])).toEqual([
      'worker.kitchen.view',
      'worker.kitchen.status',
    ])
    expect(sanitiseWorkerProfileKeys('bad')).toEqual([])
  })

  it('validates a create/update payload', () => {
    expect(validateWorkerProfileInput({ name: '  ' }).error).toBe('PROFILE NAME IS REQUIRED')
    const ok = validateWorkerProfileInput({
      name: 'tasks only',
      description: ' floor ',
      permissionKeys: ['worker.tasks.author', 'unknown'],
    })
    expect(ok.error).toBeNull()
    expect(ok.value).toEqual({
      name: 'TASKS ONLY',
      description: 'floor',
      permissionKeys: ['worker.tasks.view', 'worker.tasks.author'],
    })
    // An empty allow-list is valid (denies everything).
    expect(validateWorkerProfileInput({ name: 'NONE', permissionKeys: [] }).error).toBeNull()
  })

  it('describes and shapes a profile', () => {
    expect(describeWorkerProfile(['worker.tasks.view', 'worker.kitchen.view'])).toBe(
      '2 PERMISSIONS: TASKS + KITCHEN',
    )
    expect(
      shapeWorkerProfile({
        id: 'p1',
        venueId: 'v1',
        venue: { id: 'v1', name: 'THE TESTURANT' },
        name: 'TASKS ONLY',
        description: null,
        isActive: true,
        sortOrder: 0,
        permissions: [{ permissionKey: 'worker.tasks.view' }],
        _count: { assignments: 3 },
      }),
    ).toEqual({
      id: 'p1',
      venueId: 'v1',
      venueName: 'THE TESTURANT',
      name: 'TASKS ONLY',
      description: null,
      isActive: true,
      sortOrder: 0,
      permissionKeys: ['worker.tasks.view'],
      holderCount: 3,
    })
  })

  it('groups the worker registry by area for the UI', () => {
    const groups = workerPermissionGroups()
    expect(groups.length).toBe(WORKER_PERMISSION_TREE.length)
    for (const area of WORKER_PERMISSION_TREE) {
      const group = groups.find((g) => g.key === area.key)!
      expect(group.functions.map((f) => f.key)).toContain(workerKey(area.key, 'view'))
    }
  })
})

describe('parseWorkerProfileByVenue', () => {
  it('accepts a null/blank profileId as clear and validates entries', () => {
    expect(parseWorkerProfileByVenue('nope').error).toBe('INVALID PROFILE ASSIGNMENTS')
    expect(parseWorkerProfileByVenue([{ profileId: 'p1' }]).error).toBe(
      'PROFILE ASSIGNMENT NEEDS A VENUE',
    )
    expect(
      parseWorkerProfileByVenue([
        { venueId: 'v1', profileId: null },
        { venueId: 'v1', profileId: 'p1' },
      ]).error,
    ).toBe('DUPLICATE VENUE IN PROFILE ASSIGNMENTS')
    expect(parseWorkerProfileByVenue([{ venueId: 'v1', profileId: 42 }]).error).toBe(
      'INVALID PROFILE ASSIGNMENTS',
    )
    expect(
      parseWorkerProfileByVenue([
        { venueId: 'v1', profileId: ' p1 ' },
        { venueId: 'v2', profileId: null },
        { venueId: 'v3' },
      ]),
    ).toEqual({
      error: null,
      entries: [
        { venueId: 'v1', profileId: 'p1' },
        { venueId: 'v2', profileId: null },
        { venueId: 'v3', profileId: null },
      ],
    })
  })
})
