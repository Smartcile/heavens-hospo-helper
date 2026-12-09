import { describe, it, expect, vi, beforeEach } from 'vitest'

const { db } = vi.hoisted(() => ({
  db: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { meetingAccessFor } from '@/lib/meetings-access.server'

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', id = 'staff-1') {
  return { user: { id, role } }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.staff.findUnique.mockResolvedValue({ restricted: false })
  db.staffPermission.findMany.mockResolvedValue([])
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
    expect(db.staff.findUnique).not.toHaveBeenCalled()
    expect(db.staffPermission.findMany).not.toHaveBeenCalled()
  })

  it('gives an unrestricted MANAGER every flag', async () => {
    db.staff.findUnique.mockResolvedValue({ restricted: false })
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access).toMatchObject({
      canView: true,
      canManage: true,
      canCreateTask: true,
    })
    expect(access.can('team.meetings.manage')).toBe(true)
    expect(db.staffPermission.findMany).not.toHaveBeenCalled()
  })

  it('limits a restricted MANAGER to their venue grants', async () => {
    db.staff.findUnique.mockResolvedValue({ restricted: true })
    db.staffPermission.findMany.mockResolvedValue([
      { permissionKey: 'team.meetings.view' },
      { permissionKey: 'team.meetings.manage' },
    ])
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access.canView).toBe(true)
    expect(access.canManage).toBe(true)
    expect(access.canCreateTask).toBe(false)
    expect(access.can('team.meetings.manage')).toBe(true)
    expect(access.can('execution.tasks.create')).toBe(false)
    expect(db.staffPermission.findMany).toHaveBeenCalledWith({
      where: { staffId: 'staff-1', venueId: 'v1', deletedAt: null },
      select: { permissionKey: true },
    })
  })

  it('grants the task-create flag only when that key is present', async () => {
    db.staff.findUnique.mockResolvedValue({ restricted: true })
    db.staffPermission.findMany.mockResolvedValue([
      { permissionKey: 'team.meetings.view' },
      { permissionKey: 'execution.tasks.create' },
    ])
    const access = await meetingAccessFor(session('MANAGER'), 'v1')
    expect(access.canView).toBe(true)
    expect(access.canManage).toBe(false)
    expect(access.canCreateTask).toBe(true)
  })

  it('denies a restricted MANAGER with no meeting grants', async () => {
    db.staff.findUnique.mockResolvedValue({ restricted: true })
    db.staffPermission.findMany.mockResolvedValue([{ permissionKey: 'team.roster.view' }])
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
    expect(db.staffPermission.findMany).not.toHaveBeenCalled()
  })

  it('denies a null session', async () => {
    expect(await meetingAccessFor(null, 'v1')).toMatchObject({
      canView: false,
      canManage: false,
      canCreateTask: false,
    })
  })
})
