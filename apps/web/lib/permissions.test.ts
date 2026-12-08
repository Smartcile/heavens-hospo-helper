import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from 'next-auth'

const { staffFindUnique } = vi.hoisted(() => ({ staffFindUnique: vi.fn() }))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
  },
}))

import { canManageFtp, guardFtpManage } from './permissions'

function session(user: Record<string, unknown> | null): Session | null {
  return user ? ({ user } as unknown as Session) : null
}

const ADMIN = session({ id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] })
const MANAGER = session({ id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] })
const STAFF = session({ id: 's1', role: 'STAFF', venueId: 'v1', availableVenueIds: ['v1'] })

beforeEach(() => {
  vi.clearAllMocks()
  staffFindUnique.mockResolvedValue({ restricted: false })
})

describe('canManageFtp', () => {
  it('allows an admin without a staff lookup', async () => {
    await expect(canManageFtp(ADMIN)).resolves.toBe(true)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('allows an unrestricted manager', async () => {
    staffFindUnique.mockResolvedValue({ restricted: false })
    await expect(canManageFtp(MANAGER)).resolves.toBe(true)
    expect(staffFindUnique).toHaveBeenCalledWith({
      where: { id: 'm1' },
      select: { restricted: true },
    })
  })

  it('refuses a restricted manager even with other grants', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses a manager whose staff row cannot be resolved', async () => {
    staffFindUnique.mockResolvedValue(null)
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses floor staff without a staff lookup', async () => {
    await expect(canManageFtp(STAFF)).resolves.toBe(false)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('refuses a missing session', async () => {
    await expect(canManageFtp(null)).resolves.toBe(false)
  })
})

describe('guardFtpManage', () => {
  it('lets an admin through', async () => {
    await expect(guardFtpManage(ADMIN)).resolves.toBeNull()
  })

  it('returns a 403 for a restricted manager', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    const res = await guardFtpManage(MANAGER)
    expect(res?.status).toBe(403)
    expect(await res?.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns a 403 without a session', async () => {
    expect((await guardFtpManage(null))?.status).toBe(403)
  })
})
