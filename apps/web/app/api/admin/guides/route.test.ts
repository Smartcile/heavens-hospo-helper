import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, loadGuideTemplateContexts } = vi.hoisted(() => ({
  prisma: { guide: { create: vi.fn(), findMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  loadGuideTemplateContexts: vi.fn(async () => new Map()),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/reference-table.server', () => ({ loadMenuItemIndex: vi.fn(async () => new Map()) }))
vi.mock('@/lib/guide-templates.server', () => ({ loadGuideTemplateContexts }))
vi.mock('@/lib/guides.server', () => ({
  cleanAudiences: vi.fn((a: unknown) => a ?? []),
  cleanBodyHtml: vi.fn((v: unknown) => v),
  cleanGuideSteps: vi.fn((s: unknown) => s ?? []),
  cleanTableColumns: vi.fn((c: unknown) => c ?? []),
  cleanTableRows: vi.fn((r: unknown) => r ?? []),
  cleanTaskGuides: vi.fn((t: unknown) => t ?? []),
  guideStepsCreate: vi.fn((s: unknown) => s),
  guideTypeValue: vi.fn((v: unknown) => v),
  scopedFolderId: vi.fn(async () => null),
  scopedMenuId: vi.fn(async () => null),
  tableRowsCreate: vi.fn((r: unknown) => r),
}))

import { GET, POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

describe('POST /api/admin/guides reference-only supplier guides', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(staffHasPermission).mockResolvedValue(true)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.guide.create.mockResolvedValue({ id: 'g1' })
  })

  it('forces a SUPPLIER_INFO guide to be untracked and unsigned', async () => {
    const res = await POST(
      req({
        title: 'BIDFOOD DROP-OFF',
        guideType: 'SUPPLIER_INFO',
        venueId: 'v1',
        isTracked: true,
        requiresSignOff: true,
        deliveryLocation: ' boat shed ',
        steps: [{ content: 'Use the back door.' }],
      }),
    )

    expect(res.status).toBe(201)
    expect(prisma.guide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          guideType: 'SUPPLIER_INFO',
          isTracked: false,
          requiresSignOff: false,
          deliveryLocation: 'BOAT SHED',
        }),
      }),
    )
  })
})

describe('GET /api/admin/guides share metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    guardAccess.mockResolvedValue(null)
    vi.mocked(staffHasPermission).mockResolvedValue(true)
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.guide.findMany.mockResolvedValue([
      {
        id: 'g1',
        title: 'BOAT SHED DELIVERY',
        venueId: 'v1',
        guideType: 'SUPPLIER_INFO',
        status: 'PUBLISHED',
        deliveryLocation: 'BOAT SHED',
        shareEnabled: true,
        shareToken: 'shared-guide-token-0123456789',
        steps: [],
        tableRows: [],
        taskGuides: [],
        audiences: [],
        department: null,
        folder: null,
      },
    ])
  })

  it('never returns the raw share token and adds a server-built shareUrl', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/guides?venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body[0]).not.toHaveProperty('shareToken')
    expect(body[0].shareEnabled).toBe(true)
    expect(body[0].deliveryLocation).toBe('BOAT SHED')
    expect(body[0].shareUrl).toMatch(/\/g\/shared-guide-token-0123456789$/)
    // No template steps → no context lookup and an explicit null context.
    expect(loadGuideTemplateContexts).not.toHaveBeenCalled()
    expect(body[0].templateContext).toBeNull()
  })

  it('adds template fields + templateContext for guides with template steps', async () => {
    loadGuideTemplateContexts.mockResolvedValueOnce(
      new Map([
        ['g1', {
          venue: { name: 'HARBOUR', address: '1 QUAY ST', email: 'hi@harbour.example', hours: null },
          suppliers: [],
          today: '2026-12-30',
        }],
      ]),
    )
    prisma.guide.findMany.mockResolvedValue([
      {
        id: 'g1',
        title: 'COLLECTION EMAIL',
        venueId: 'v1',
        guideType: 'HOW_TO',
        status: 'DRAFT',
        steps: [
          {
            id: 's1',
            order: 0,
            heading: null,
            content: 'Collect {{item_qty}}',
            isTemplate: true,
            templateSubject: 'AKARANA COLLECTION',
            links: [],
          },
        ],
        tableRows: [],
        taskGuides: [],
        audiences: [],
        department: null,
        folder: null,
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/guides?venueId=v1'))
    const body = await res.json()

    expect(loadGuideTemplateContexts).toHaveBeenCalledWith([{ guideId: 'g1', venueId: 'v1' }])
    expect(body[0].steps[0]).toMatchObject({
      isTemplate: true,
      templateSubject: 'AKARANA COLLECTION',
    })
    expect(body[0].templateContext.venue.name).toBe('HARBOUR')
  })
})

describe('POST /api/admin/guides per-venue target permission (#631)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    guardAccess.mockResolvedValue(null)
    vi.mocked(staffHasPermission).mockResolvedValue(true)
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.guide.create.mockResolvedValue({ id: 'g1' })
  })

  it('refuses a guide at a venue where the caller lacks training.playbook.create', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await POST(req({ title: 'MENU', venueId: 'v2' }))
    expect(res.status).toBe(403)
    expect(prisma.guide.create).not.toHaveBeenCalled()
  })
})