import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, syncVenueCalendar } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { create: vi.fn() },
    staff: { findMany: vi.fn() },
    tipsPeriod: { create: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  syncVenueCalendar: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, canAccess: vi.fn(async () => true) }))
vi.mock('@/lib/external-sync', () => ({ syncVenueCalendar, syncAllVenues: vi.fn() }))

import { POST as inventoryPOST } from './inventory/route'
import { POST as calendarSyncPOST } from './calendar/sync/route'

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function request(body: unknown = {}, cookie?: string): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (cookie) headers.set('cookie', cookie)
  return new NextRequest('http://localhost/api/admin/thing', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

describe('ALL VENUES write gate (#324)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    syncVenueCalendar.mockResolvedValue({ venues: 1 })
    prisma.inventoryItem.create.mockResolvedValue({ id: 'i1' })
  })

  it('refuses an inventory create under ALL VENUES with no explicit venue', async () => {
    const res = await inventoryPOST(
      request({ name: 'SALT', categoryId: 'c1' }, 'admin-active-venue=all'),
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('uses the explicit venue an ADMIN names while on ALL VENUES', async () => {
    const res = await inventoryPOST(
      request({ name: 'SALT', categoryId: 'c1', venueId: 'v2' }, 'admin-active-venue=all'),
    )

    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('uses the active venue cookie for a write with no explicit venue', async () => {
    const res = await inventoryPOST(
      request({ name: 'SALT', categoryId: 'c1' }, 'admin-active-venue=v2'),
    )

    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses a calendar sync under ALL VENUES instead of syncing every venue', async () => {
    const res = await calendarSyncPOST(request({}, 'admin-active-venue=all'))

    expect(res.status).toBe(400)
    expect(syncVenueCalendar).not.toHaveBeenCalled()
  })

  it('syncs the requested venue', async () => {
    const res = await calendarSyncPOST(
      request({ venueId: 'v2' }, 'admin-active-venue=all'),
    )

    expect(res.status).toBe(200)
    expect(syncVenueCalendar).toHaveBeenCalledWith('v2')
  })
})

/**
 * The full mutating surface is large, so the rest of the highest-risk routes
 * are guarded by a source contract: the write handler must call the shared
 * strict gate. This prevents a future route from reintroducing the
 * `?? session.user.venueId` home fallback on a write.
 */
const GATED_WRITE_ROUTES = [
  'app/api/admin/inventory/route.ts',
  'app/api/admin/menus/route.ts',
  'app/api/admin/recipes/route.ts',
  'app/api/admin/menu-items/route.ts',
  'app/api/admin/orders/route.ts',
  'app/api/admin/stocktake/route.ts',
  'app/api/admin/tips/route.ts',
  'app/api/admin/notices/settings/route.ts',
  'app/api/admin/suppliers/route.ts',
  'app/api/admin/uoms/route.ts',
  'app/api/admin/ingredient-references/route.ts',
  'app/api/admin/api-keys/route.ts',
  'app/api/admin/meetings/route.ts',
  'app/api/admin/breach-notices/route.ts',
  'app/api/admin/staff-events/route.ts',
  'app/api/admin/followups/route.ts',
  'app/api/admin/calendar/sync/route.ts',
] as const

describe('venue write route contract (#324)', () => {
  it.each(GATED_WRITE_ROUTES)('%s gates its write with requireScopedVenueId', (relativePath) => {
    const source = readFileSync(
      join(process.cwd(), relativePath),
      'utf8',
    )
    // followups is a GET that writes when generate=1, so the gate is not always
    // below a POST symbol. The whole-file check catches a removed import too.
    expect(source).toContain('requireScopedVenueId')
    expect(source).toContain('venueScopeErrorResponse')
  })
})
