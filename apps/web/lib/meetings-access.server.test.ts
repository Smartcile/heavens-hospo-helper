import { describe, it, expect, vi, beforeEach } from 'vitest'

const { effectiveGrants } = vi.hoisted(() => ({ effectiveGrants: vi.fn() }))

vi.mock('@/lib/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permissions')>()
  return { ...actual, effectiveGrants }
})

import { meetingAccessFor } from '@/lib/meetings-access.server'

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', id = 'staff-1') {
  return { user: { id, role } }
}

beforeEach(() => {
  vi.clearAllMocks()
  effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
})

describe('meetingAccessFor', () => {
  it('gives ADMIN every flag without a DB lookup', async () => {
    const access = await meetingAccessFor(session('ADMIN'), 'v1')
    expect(access).toMatchObject({
      canView: true,
      canManage: true,
      canCreateTask: true,
    })
    expect(access.can('anything.at.all')).toBe(true)
    expect(effectiveGrants).not.toHaveBeenCalled()
  })

  it('gives an unrestricted MANAGER every flag', async () => {
    effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access).toMatchObject({
      canView: true,
      canManage: true,
      canCreateTask: true,
    })
    expect(access.can('team.meetings.manage')).toBe(true)
    expect(effectiveGrants).toHaveBeenCalledWith('staff-1', 'v1')
  })

  it('limits a restricted MANAGER (or custom-role holder) to their effective venue grants', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['team.meetings.view', 'team.meetings.manage'],
    })
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access.canView).toBe(true)
    expect(access.canManage).toBe(true)
    expect(access.canCreateTask).toBe(false)
    expect(access.can('team.meetings.manage')).toBe(true)
    expect(access.can('execution.tasks.create')).toBe(false)
  })

  it('grants the task-create flag only when that key is present', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['team.meetings.view', 'execution.tasks.create'],
    })
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access.canView).toBe(true)
    expect(access.canManage).toBe(false)
    expect(access.canCreateTask).toBe(true)
  })

  it('denies a restricted MANAGER with no meeting grants', async () => {
    effectiveGrants.mockResolvedValue({ restricted: true, grants: ['team.roster.view'] })
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access).toMatchObject({
      canView: false,
      canManage: false,
      canCreateTask: false,
    })
  })

  it('denies floor STAFF and a manager with no venue without querying grants', async () => {
    expect(await meetingAccessFor(session('STAFF'), 'v1')).toMatchObject({
      canView: false,
      canManage: false,
      canCreateTask: false,
    })
    expect(await meetingAccessFor(session('MANAGER'), null)).toMatchObject({
      canView: false,
      canManage: false,
      canCreateTask: false,
    })
    expect(effectiveGrants).not.toHaveBeenCalled()
  })

  it('denies a null session', async () => {
    expect(await meetingAccessFor(null, 'v1')).toMatchObject({
      canView: false,
      canManage: false,
      canCreateTask: false,
    })
  })
})
