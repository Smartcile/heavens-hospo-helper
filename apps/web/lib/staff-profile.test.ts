import { describe, expect, it } from 'vitest'
import {
  describeWorkProfile,
  isAdminOnlyWorkProfile,
  isOperationalWorkProfile,
  normaliseWorkProfile,
  operationalStaffWhere,
  validateStaffProfileChange,
  workProfileBadgeLabel,
} from './staff-profile'

describe('staff-profile', () => {
  it('operationalStaffWhere returns the structural Operational filter', () => {
    expect(operationalStaffWhere()).toEqual({ workProfile: 'OPERATIONAL' })
  })

  it('normalises missing / unknown values to OPERATIONAL', () => {
    expect(normaliseWorkProfile(undefined)).toBe('OPERATIONAL')
    expect(normaliseWorkProfile(null)).toBe('OPERATIONAL')
    expect(normaliseWorkProfile('SOMETHING')).toBe('OPERATIONAL')
    expect(normaliseWorkProfile('ADMIN_ONLY')).toBe('ADMIN_ONLY')
    expect(normaliseWorkProfile('OPERATIONAL')).toBe('OPERATIONAL')
  })

  it('classifies operational vs admin-only profiles', () => {
    expect(isOperationalWorkProfile(undefined)).toBe(true)
    expect(isOperationalWorkProfile('OPERATIONAL')).toBe(true)
    expect(isOperationalWorkProfile('ADMIN_ONLY')).toBe(false)
    expect(isAdminOnlyWorkProfile('ADMIN_ONLY')).toBe(true)
    expect(isAdminOnlyWorkProfile('OPERATIONAL')).toBe(false)
    expect(isAdminOnlyWorkProfile(undefined)).toBe(false)
  })

  it('exposes long and short labels', () => {
    expect(describeWorkProfile('OPERATIONAL')).toBe('OPERATIONAL')
    expect(describeWorkProfile('ADMIN_ONLY')).toBe('ADMIN ACCESS ONLY — NOT ROSTERED')
    expect(describeWorkProfile(undefined)).toBe('OPERATIONAL')
    expect(workProfileBadgeLabel('ADMIN_ONLY')).toBe('ADMIN ACCESS')
    expect(workProfileBadgeLabel('OPERATIONAL')).toBe('OPERATIONAL')
  })

  it('rejects ADMIN_ONLY for floor STAFF but allows MANAGER and ADMIN', () => {
    expect(validateStaffProfileChange({ role: 'STAFF', workProfile: 'ADMIN_ONLY' }).ok).toBe(false)
    expect(validateStaffProfileChange({ role: 'MANAGER', workProfile: 'ADMIN_ONLY' })).toEqual({
      ok: true,
      workProfile: 'ADMIN_ONLY',
    })
    expect(validateStaffProfileChange({ role: 'ADMIN', workProfile: 'ADMIN_ONLY' })).toEqual({
      ok: true,
      workProfile: 'ADMIN_ONLY',
    })
    // Missing role (role omitted) is not enough for ADMIN_ONLY.
    expect(validateStaffProfileChange({ workProfile: 'ADMIN_ONLY' }).ok).toBe(false)
  })

  it('allows OPERATIONAL for every role and defaults to OPERATIONAL', () => {
    for (const role of ['STAFF', 'MANAGER', 'ADMIN']) {
      expect(validateStaffProfileChange({ role, workProfile: 'OPERATIONAL' })).toEqual({
        ok: true,
        workProfile: 'OPERATIONAL',
      })
      expect(validateStaffProfileChange({ role })).toEqual({ ok: true, workProfile: 'OPERATIONAL' })
    }
  })

  it('rejects an unknown explicit work profile value', () => {
    const res = validateStaffProfileChange({ role: 'ADMIN', workProfile: 'ROBOT' })
    expect(res.ok).toBe(false)
  })
})
