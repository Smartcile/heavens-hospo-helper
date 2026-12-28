import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

/**
 * Behavioural #324 gate: every mutating admin route named by the issue is
 * actually invoked with an ALL-VENUES cookie and must refuse with
 * 400 VENUE_REQUIRED. Domain helpers are stubbed so each handler reaches the
 * shared gate without touching the database.
 */

const mocks = vi.hoisted(() => {
  const prisma: Record<string, unknown> = {
    $transaction: vi.fn(),
    notice: { findUnique: vi.fn(), create: vi.fn() },
    event: { create: vi.fn(), findMany: vi.fn() },
    giftCard: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    rosterSlot: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    rosterTemplate: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    shift: { findMany: vi.fn() },
    staff: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
    venue: { findMany: vi.fn(), findUnique: vi.fn() },
    tipsPeriod: { create: vi.fn(), findMany: vi.fn() },
    menu: { findFirst: vi.fn(), create: vi.fn() },
    recipe: { create: vi.fn() },
    menuItem: { create: vi.fn() },
    inventoryItem: { create: vi.fn() },
    supplier: { create: vi.fn() },
    unitOfMeasure: { create: vi.fn(), findFirst: vi.fn() },
    ingredientReference: { create: vi.fn(), findFirst: vi.fn() },
    apiKey: { create: vi.fn() },
    stocktakeRecord: { create: vi.fn() },
    wooOrder: { findFirst: vi.fn() },
    customerMembership: { updateMany: vi.fn() },
  }
  class PrismaClientKnownRequestError extends Error {
    code = ''
  }
  return {
    prisma,
    Prisma: { PrismaClientKnownRequestError },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    canAccess: vi.fn(),
    syncVenueCalendar: vi.fn(),
    generateVenueFollowUps: vi.fn(),
    buildTipsPeriodPayload: vi.fn((x: unknown) => x),
    cleanCashCounts: vi.fn(() => ({})),
    checkRecipeLineUnits: vi.fn(async () => null),
    createEnquiry: vi.fn(),
    createBreachNotice: vi.fn(),
    createMeeting: vi.fn(),
    createEventFromTemplate: vi.fn(),
    createEventMock: vi.fn(),
    buildEventData: vi.fn(),
    loadBlockLibrary: vi.fn(async () => ({})),
    loadCustomDefRows: vi.fn(async () => []),
    buildCustomDefData: vi.fn(() => ({ data: {} })),
    validateBlockPayload: vi.fn(() => []),
    writeShiftWeek: vi.fn(),
    materialiseStaffEventInvites: vi.fn(),
    syncStaffEventNotice: vi.fn(),
    loadOptionGroupsForItems: vi.fn(async () => new Map()),
    resolveCustomer: vi.fn(),
    autoLinkBooking: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma, Prisma: mocks.Prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccess: mocks.canAccess,
  resolveAccess: () => true,
  guardVenueSharingManage: vi.fn(async () => null),
  canManageVenueSharing: vi.fn(async () => true),
}))
vi.mock('@/lib/menu-lines.server', () => ({
  menuInclude: {},
  shapeMenuLine: (x: unknown) => x,
  optionGroupInclude: {},
}))
vi.mock('@/lib/recipe-line-kinds.server', () => ({ checkRecipeLineUnits: mocks.checkRecipeLineUnits }))
vi.mock('@/lib/menu-item-allergens', () => ({ inheritedAllergensFromRecipe: () => [] }))
vi.mock('@/lib/gift-cards-woo', () => ({ isGiftCardCategorized: () => false }))
vi.mock('@/lib/tips.server', () => ({ buildTipsPeriodPayload: mocks.buildTipsPeriodPayload }))
vi.mock('@/lib/tips', () => ({ cleanCashCounts: mocks.cleanCashCounts }))
vi.mock('@/lib/enquiries.server', () => ({ createEnquiry: mocks.createEnquiry }))
vi.mock('@/lib/breach-notices.server', () => ({ createBreachNotice: mocks.createBreachNotice }))
vi.mock('@/lib/meetings-access.server', () => ({
  meetingAccessFor: async () => ({ canManage: true, canCreateTask: true, can: {} }),
}))
vi.mock('@/lib/meetings.server', () => ({
  createMeeting: mocks.createMeeting,
  listMeetings: async () => [],
  meetingStaffOptions: async () => [],
}))
vi.mock('@/lib/meeting-templates.server', () => ({ listMeetingTemplates: async () => [] }))
vi.mock('@/lib/events.server', () => ({
  EVENT_STATUS_VALUES: [],
  eventInclude: {},
  buildEventData: (body: Record<string, unknown>) =>
    mocks.buildEventData(body),
  validateBlockPayload: mocks.validateBlockPayload,
  createEventFromTemplate: mocks.createEventFromTemplate,
}))
vi.mock('@/lib/beo-block-defs.server', () => ({
  loadBlockLibrary: mocks.loadBlockLibrary,
  loadCustomDefRows: mocks.loadCustomDefRows,
  buildCustomDefData: mocks.buildCustomDefData,
}))
vi.mock('@/lib/area-scope.server', () => ({ areaVisibleToVenue: async () => true }))
vi.mock('@/lib/room-occupancy', () => ({ isEventOccupying: () => false }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy: vi.fn() }))
vi.mock('@/lib/roster-week.server', () => ({ writeShiftWeek: mocks.writeShiftWeek }))
vi.mock('@/lib/staff-events.server', () => ({
  materialiseStaffEventInvites: mocks.materialiseStaffEventInvites,
  staffEventNoticeBody: () => ({ title: 'T', body: 'B' }),
  syncStaffEventNotice: mocks.syncStaffEventNotice,
}))
vi.mock('@/lib/followups', () => ({ generateVenueFollowUps: mocks.generateVenueFollowUps }))
vi.mock('@/lib/external-sync', () => ({
  syncVenueCalendar: mocks.syncVenueCalendar,
  syncAllVenues: vi.fn(),
}))
vi.mock('@/lib/customer-match', () => ({ resolveCustomer: mocks.resolveCustomer }))
vi.mock('@/lib/order-booking-link', () => ({ autoLinkBooking: mocks.autoLinkBooking }))
vi.mock('@/lib/order-options', () => ({
  normaliseOrderOptions: () => [],
  optionPriceDelta: () => 0,
  validateOptionSelection: () => [],
}))
vi.mock('@/lib/order-options.server', () => ({
  loadOptionGroupsForItems: mocks.loadOptionGroupsForItems,
}))

import { POST as inventoryPOST } from './inventory/route'
import { POST as menusPOST } from './menus/route'
import { POST as importMenuPOST } from './menus/import/route'
import { POST as recipesPOST } from './recipes/route'
import { POST as menuItemsPOST } from './menu-items/route'
import { POST as ordersPOST } from './orders/route'
import { POST as stocktakePOST } from './stocktake/route'
import { POST as tipsPOST } from './tips/route'
import { POST as giftCardsPOST } from './gift-cards/route'
import { PUT as noticesSettingsPUT } from './notices/settings/route'
import { POST as noticesPOST } from './notices/route'
import { PUT as noticePUT, DELETE as noticeDELETE } from './notices/[id]/route'
import { POST as suppliersPOST } from './suppliers/route'
import { POST as uomsPOST } from './uoms/route'
import { POST as ingredientRefsPOST } from './ingredient-references/route'
import { POST as apiKeysPOST } from './api-keys/route'
import { POST as meetingsPOST } from './meetings/route'
import { POST as breachPOST } from './breach-notices/route'
import { POST as staffEventsPOST } from './staff-events/route'
import { GET as followupsGET } from './followups/route'
import { POST as calendarSyncPOST } from './calendar/sync/route'
import { POST as enquiriesPOST } from './enquiries/route'
import { POST as eventsPOST } from './events/route'
import { POST as eventTemplatesPOST } from './event-templates/route'
import { POST as eventTemplateApplyPOST } from './event-templates/[id]/apply/route'
import { POST as blockDefsPOST } from './beo-block-defs/route'
import { POST as rosterTemplatesPOST } from './roster/templates/route'
import { POST as rosterCopyPOST } from './roster/copy/route'
import { POST as rosterSlotsPOST } from './roster/slots/route'
import { POST as importTasksPOST } from './import/tasks/route'
import { POST as importRecipesPOST } from './import/recipes/route'
import { POST as importMenuItemsPOST } from './import/menu-items/route'
import { POST as venueSharesPOST, PUT as venueSharesPUT } from './venue-shares/route'

const ALL_COOKIE = 'admin-active-venue=all'
const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'ADMIN' },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'home', availableVenueIds: ['home', 'v2'], name: 'MANAGER' },
}

function request(body: unknown = {}, options: { cookie?: string; url?: string; method?: string } = {}): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (options.cookie) headers.set('cookie', options.cookie)
  return new NextRequest(options.url ?? 'http://localhost/api/admin/thing', {
    method: options.method ?? 'POST',
    headers,
    body: options.method === 'GET' ? undefined : JSON.stringify(body),
  })
}

type Handler = (req: NextRequest, ctx?: { params: { id: string } }) => Promise<Response>

function invoke(handler: Handler, body: unknown = {}): Promise<Response> {
  return handler(request(body, { cookie: ALL_COOKIE }))
}

const PARAMS = { params: { id: 'x1' } }

const CASES: Array<{ name: string; run: () => Promise<Response> }> = [
  { name: 'inventory create', run: () => invoke(inventoryPOST, { name: 'SALT', categoryId: 'c1' }) },
  { name: 'menus create', run: () => invoke(menusPOST, { name: 'MENU' }) },
  { name: 'menus import', run: () => invoke(importMenuPOST, {}) },
  { name: 'recipes create', run: () => invoke(recipesPOST, { name: 'BATTER' }) },
  { name: 'menu-items create', run: () => invoke(menuItemsPOST, { name: 'LATTE' }) },
  { name: 'orders create', run: () => invoke(ordersPOST, {}) },
  { name: 'stocktake create', run: () => invoke(stocktakePOST, { date: '2026-01-01' }) },
  { name: 'tips create', run: () => invoke(tipsPOST, { fromDate: '2026-01-01', toDate: '2026-01-02' }) },
  { name: 'gift card create', run: () => invoke(giftCardsPOST, {}) },
  {
    name: 'notices settings PUT',
    run: () =>
      invoke(noticesSettingsPUT, {
        visibility: { noticeAcks: { STAFF: true }, staffEventRsvps: { STAFF: true } },
      }),
  },
  { name: 'notices create', run: () => invoke(noticesPOST, { title: 'T', body: 'B' }) },
  { name: 'notice PUT', run: () => noticePUT(request({}, { cookie: ALL_COOKIE }), PARAMS) },
  { name: 'notice DELETE', run: () => noticeDELETE(request({}, { cookie: ALL_COOKIE }), PARAMS) },
  { name: 'suppliers create', run: () => invoke(suppliersPOST, { name: 'SUPPLIER' }) },
  { name: 'uoms create', run: () => invoke(uomsPOST, { name: 'BOX', baseUnit: 'ea' }) },
  { name: 'ingredient references create', run: () => invoke(ingredientRefsPOST, { name: 'SALT' }) },
  { name: 'api keys create', run: () => invoke(apiKeysPOST, {}) },
  { name: 'meetings create', run: () => invoke(meetingsPOST, {}) },
  { name: 'breach notices create', run: () => invoke(breachPOST, {}) },
  { name: 'staff events create', run: () => invoke(staffEventsPOST, {}) },
  {
    name: 'followups generate',
    run: () =>
      followupsGET(
        request(undefined, {
          cookie: ALL_COOKIE,
          method: 'GET',
          url: 'http://localhost/api/admin/followups?generate=1',
        }),
      ),
  },
  { name: 'calendar sync', run: () => invoke(calendarSyncPOST, {}) },
  { name: 'enquiries create', run: () => invoke(enquiriesPOST, {}) },
  { name: 'events create', run: () => invoke(eventsPOST, {}) },
  { name: 'event templates create', run: () => invoke(eventTemplatesPOST, {}) },
  {
    name: 'event template apply',
    run: () =>
      eventTemplateApplyPOST(request({}, { cookie: ALL_COOKIE }), PARAMS),
  },
  { name: 'beo block defs create', run: () => invoke(blockDefsPOST, {}) },
  { name: 'roster templates create', run: () => invoke(rosterTemplatesPOST, {}) },
  { name: 'roster copy week', run: () => invoke(rosterCopyPOST, {}) },
  { name: 'roster slots create', run: () => invoke(rosterSlotsPOST, {}) },
  { name: 'import tasks', run: () => invoke(importTasksPOST, {}) },
  { name: 'import recipes', run: () => invoke(importRecipesPOST, {}) },
  { name: 'import menu items', run: () => invoke(importMenuItemsPOST, {}) },
  {
    name: 'venue sharing revoke',
    run: () =>
      invoke(venueSharesPOST, {
        direction: 'OUTGOING',
        scope: 'PRODUCTS',
        otherVenueId: 'v2',
        action: 'REVOKE',
      }),
  },
  {
    name: 'venue sharing settings PUT',
    run: () => invoke(venueSharesPUT, { sharingEnabled: true }),
  },
]

describe('ALL VENUES write gate (#324)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.canAccess.mockResolvedValue(true)
    mocks.buildEventData.mockReturnValue({
      data: { name: 'EVENT', eventDate: new Date('2026-12-12T00:00:00Z'), status: 'DRAFT' },
    })
    ;(mocks.prisma.notice as { findUnique: ReturnType<typeof vi.fn> }).findUnique.mockResolvedValue({
      id: 'x1',
      venueId: 'v1',
      deletedAt: null,
      calendarNotification: null,
    })
    ;(mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create.mockResolvedValue({ id: 'e1', venueId: 'v2' })
    mocks.syncVenueCalendar.mockResolvedValue({ venues: 1 })
  })

  it.each(CASES)('$name returns 400 VENUE_REQUIRED under ALL VENUES', async ({ run }) => {
    const res = await run()
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
  })
})

describe('manager active venue wins (B3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(MANAGER)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.buildEventData.mockReturnValue({
      data: { name: 'EVENT', eventDate: new Date('2026-12-12T00:00:00Z'), status: 'DRAFT' },
    })
    ;(mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create.mockResolvedValue({ id: 'e1', venueId: 'v2' })
  })

  it('creates in the manager validated active venue, not the home venue', async () => {
    const res = await eventsPOST(request({}, { cookie: 'admin-active-venue=v2' }))

    expect(res.status).toBe(201)
    expect((mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses a manager naming an inaccessible venue', async () => {
    const res = await eventsPOST(request({ venueId: 'v9' }, { cookie: 'admin-active-venue=v2' }))

    expect(res.status).toBe(403)
    expect((mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled()
  })
})

describe('admin explicit venue (B3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.buildEventData.mockReturnValue({
      data: { name: 'EVENT', eventDate: new Date('2026-12-12T00:00:00Z'), status: 'DRAFT' },
    })
    ;(mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create.mockResolvedValue({ id: 'e1', venueId: 'v2' })
  })

  it('creates in an accessible venue while on ALL VENUES', async () => {
    const res = await eventsPOST(request({ venueId: 'v2' }, { cookie: ALL_COOKIE }))
    expect(res.status).toBe(201)
    expect((mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an inaccessible venue', async () => {
    const res = await eventsPOST(request({ venueId: 'v3' }, { cookie: ALL_COOKIE }))
    expect(res.status).toBe(403)
    expect((mocks.prisma.event as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled()
  })
})

/**
 * Supplementary guard only: the behavioural table above is the acceptance.
 * This catches a future rewrite that drops the shared gate import entirely.
 */
const GATED_WRITE_ROUTES = [
  'app/api/admin/inventory/route.ts',
  'app/api/admin/menus/route.ts',
  'app/api/admin/recipes/route.ts',
  'app/api/admin/menu-items/route.ts',
  'app/api/admin/orders/route.ts',
  'app/api/admin/stocktake/route.ts',
  'app/api/admin/tips/route.ts',
  'app/api/admin/gift-cards/route.ts',
  'app/api/admin/notices/route.ts',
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
  'app/api/admin/enquiries/route.ts',
  'app/api/admin/events/route.ts',
  'app/api/admin/event-templates/route.ts',
  'app/api/admin/event-templates/[id]/apply/route.ts',
  'app/api/admin/beo-block-defs/route.ts',
  'app/api/admin/roster/templates/route.ts',
  'app/api/admin/roster/copy/route.ts',
  'app/api/admin/roster/slots/route.ts',
  'app/api/admin/import/tasks/route.ts',
  'app/api/admin/import/recipes/route.ts',
  'app/api/admin/import/menu-items/route.ts',
  'app/api/admin/menus/import/route.ts',
  'app/api/admin/swiftpos/menu-links/import/route.ts',
  'app/api/admin/swiftpos/menu-links/create-recipe/route.ts',
] as const

describe('venue write route contract (supplementary)', () => {
  it.each(GATED_WRITE_ROUTES)('%s keeps the shared gate', (relativePath) => {
    const source = readFileSync(join(process.cwd(), relativePath), 'utf8')
    expect(source).toContain('requireScopedVenueId')
    expect(source).toContain('venueScopeErrorResponse')
  })
})
