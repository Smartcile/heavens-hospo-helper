import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Cross-route coverage for #424: every admin FTP/parking route resolves a
// shared receiver at the source venue, returns additive flags, redacts
// secrets, and rejects owner-only writes/reveals with the shared message.

const mocks = vi.hoisted(() => {
  const prisma = {
    venue: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    ftpSettings: { findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn() },
    parkingConfig: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    ftpParkingType: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    parkingHealthCheck: { findFirst: vi.fn(), create: vi.fn() },
    ftpClaim: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    member: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    memberPlate: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    staffParkingArea: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    staffParkingPlate: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    staffParkingPlateRequest: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    parkingRegistration: { findMany: vi.fn() },
    parkingKioskEvent: { create: vi.fn() },
    staff: { findUnique: vi.fn() },
    customerGroup: { findFirst: vi.fn() },
    customerMembership: { findMany: vi.fn() },
    $transaction: vi.fn(),
  }
  return {
    prisma,
    getServerSession: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    guardAccess: vi.fn(),
    guardFtpManage: vi.fn(),
    guardVenueSharingManage: vi.fn(),
    parkingHealthForVenue: vi.fn(),
    runParkingHealthCheck: vi.fn(),
    ftpHealthForVenue: vi.fn(),
    runFtpHealthCheck: vi.fn(),
    runFtpHealthChecksForVenue: vi.fn(),
    runFtpHealthChecks: vi.fn(),
    runParkingHealthChecks: vi.fn(),
    loadParkingLiveBoard: vi.fn(),
    loadParkingMetrics: vi.fn(),
    setFtpClaimNote: vi.fn(),
    syncCustomerGroupToParking: vi.fn(),
    readFile: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma, Prisma: { DbNull: 'DbNull' } }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId: mocks.resolveScopedVenueId }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  guardFtpManage: mocks.guardFtpManage,
  guardVenueSharingManage: mocks.guardVenueSharingManage,
}))
vi.mock('@/lib/secret-encryption.server', () => ({
  encryptSecret: vi.fn(() => 'enc'),
  decryptSecret: vi.fn(() => 'SHOULD-NOT-DECRYPT'),
}))
vi.mock('@/lib/ftp-credentials.server', () => ({
  hashAdminPin: vi.fn(async () => 'hash'),
  generateAdminPin: vi.fn(() => '123456'),
  createCredentialToken: vi.fn(),
  resolveFtpCredential: vi.fn(),
}))
vi.mock('@/lib/parking-health.server', () => ({
  parkingHealthForVenue: mocks.parkingHealthForVenue,
  runParkingHealthCheck: mocks.runParkingHealthCheck,
  runParkingHealthChecks: mocks.runParkingHealthChecks,
}))
vi.mock('@/lib/ftp-health-state.server', () => ({ ftpHealthForVenue: mocks.ftpHealthForVenue }))
vi.mock('@/lib/ftp-health.server', () => ({
  runFtpHealthCheck: mocks.runFtpHealthCheck,
  runFtpHealthChecksForVenue: mocks.runFtpHealthChecksForVenue,
  runFtpHealthChecks: mocks.runFtpHealthChecks,
}))
vi.mock('@/lib/parking-live.server', () => ({ loadParkingLiveBoard: mocks.loadParkingLiveBoard }))
vi.mock('@/lib/parking-metrics.server', () => ({ loadParkingMetrics: mocks.loadParkingMetrics }))
vi.mock('@/lib/ftp-claims.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-claims.server')>()
  return { ...actual, setFtpClaimNote: mocks.setFtpClaimNote }
})
vi.mock('@/lib/ftp-member-plates.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-member-plates.server')>()
  return {
    ...actual,
    applyMemberPlateAction: vi.fn(),
    removeMemberPlate: vi.fn(),
  }
})
vi.mock('@/lib/customer-group-parking.server', () => ({
  syncCustomerGroupToParking: mocks.syncCustomerGroupToParking,
}))
vi.mock('@/lib/storage', () => ({
  storageRoot: () => '/tmp/uploads',
  resolveWithinRoot: (root: string, rel: string) => `${root}/${rel}`,
}))
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))

import { GET as ftpGet, PUT as ftpPut } from './ftp/route'
import { GET as configGet, PUT as configPut } from './config/route'
import { GET as kioskCodeGet, POST as kioskCodePost } from './ftp/kiosk-code/route'
import { GET as typesGet, POST as typesPost } from './ftp/types/route'
import { PUT as typePut, DELETE as typeDelete } from './ftp/types/[id]/route'
import { POST as guestPinPost } from './ftp/types/[id]/guest-pin/route'
import { POST as kioskPinPost } from './ftp/types/[id]/kiosk-pin/route'
import { GET as pinsGet } from './ftp/types/[id]/pins/route'
import { GET as membersGet, POST as membersPost } from './ftp/test-members/route'
import { PUT as memberPut, DELETE as memberDelete } from './ftp/test-members/[id]/route'
import { PATCH as platePatch, DELETE as plateDelete } from './ftp/test-members/[id]/plates/[plateId]/route'
import { GET as claimsGet } from './ftp/claims/route'
import { PATCH as claimPatch } from './ftp/claims/[id]/route'
import { GET as evidenceGet } from './ftp/claims/[id]/evidence/route'
import { GET as evidencePackGet } from './ftp/claims/evidence-pack/route'
import { GET as exportGet } from './ftp/claims/export/route'
import { POST as ftpHealthPost } from './ftp/health/route'
import { POST as parkingHealthPost } from './health/route'
import { GET as registrationsGet } from './registrations/route'
import { GET as metricsGet } from './metrics/route'
import { GET as liveGet } from './live/route'
import { GET as staffAreasGet, POST as staffAreasPost } from './staff-areas/route'
import { PUT as staffAreaPut, DELETE as staffAreaDelete } from './staff-areas/[id]/route'
import { GET as staffPlatesGet } from './staff-plates/route'
import { PATCH as staffPlatePatch } from './staff-plates/[id]/route'
import { POST as staffPlateReviewPost } from './staff-plates/[id]/review/route'
import { POST as syncParkingPost } from '../customer-groups/[id]/sync-parking/route'

const SOURCE = {
  id: 'SRC',
  name: 'SOURCE VENUE',
  timezone: 'Australia/Sydney',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { ftp: true },
  sharedFtpVenueId: null,
  sharedFtpVenue: null,
}
const CONSUMER = {
  id: 'REC',
  name: 'RECEIVER VENUE',
  timezone: 'Pacific/Auckland',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: null,
  sharedFtpVenueId: 'SRC',
  sharedFtpVenue: SOURCE,
}
const SHARED_ERROR = 'SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE'
const SHARED_FROM = { venueId: 'SRC', venueName: 'SOURCE VENUE' }

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'REC', availableVenueIds: ['REC', 'SRC'] } }

function req(url: string, method = 'GET', body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function claimRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'SRC',
    typeId: 't1',
    typeName: 'RAYC',
    memberId: 'm1',
    membershipNumber: '12345',
    credentialKind: 'MEMBER',
    licensePlate: 'ABC123',
    contactName: 'TEST MEMBER',
    contactEmail: 'test@example.com',
    contactPhone: null,
    claimCode: 'CLAIM-SECRET-CODE',
    status: 'CONFIRMED',
    message: 'PARKING CONFIRMED',
    httpStatus: 200,
    validFrom: null,
    validUntil: null,
    locations: ['Carpark'],
    confirmationText: null,
    evidencePdfPath: 'evidence/ftp/c1/evidence.pdf',
    evidenceImagePath: null,
    evidenceHtmlPath: null,
    durationMs: 1000,
    note: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.resolveScopedVenueId.mockReturnValue({ venueId: 'REC' })
  mocks.guardAccess.mockResolvedValue(null)
  mocks.guardFtpManage.mockResolvedValue(null)
  mocks.guardVenueSharingManage.mockResolvedValue(null)
  mocks.prisma.venue.findFirst.mockImplementation(async ({ where }: { where?: { id?: string } }) => {
    if (where?.id === 'SRC') return SOURCE
    if (where?.id === 'REC') return CONSUMER
    return null
  })
  mocks.prisma.venue.findUnique.mockImplementation(async ({ where }: { where?: { id?: string } }) => ({
    timezone: where?.id === 'SRC' ? 'Australia/Sydney' : 'Pacific/Auckland',
  }))
  mocks.prisma.venue.findMany.mockResolvedValue([])
  mocks.prisma.ftpSettings.findUnique.mockResolvedValue(null)
  mocks.prisma.ftpSettings.findFirst.mockResolvedValue(null)
  mocks.prisma.parkingConfig.findUnique.mockResolvedValue(null)
  mocks.prisma.parkingConfig.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'c1', ...data }))
  mocks.prisma.parkingConfig.update.mockImplementation(async ({ data }: { data: object }) => ({ id: 'c1', ...data }))
  mocks.prisma.ftpParkingType.findMany.mockResolvedValue([])
  mocks.prisma.ftpParkingType.findFirst.mockResolvedValue(null)
  mocks.prisma.ftpParkingType.count.mockResolvedValue(0)
  mocks.prisma.ftpParkingType.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 't1', ...data }))
  mocks.prisma.ftpParkingType.update.mockImplementation(async ({ data }: { data: object }) => ({ id: 't1', ...data }))
  mocks.prisma.parkingHealthCheck.findFirst.mockResolvedValue(null)
  mocks.prisma.parkingHealthCheck.create.mockResolvedValue({})
  mocks.prisma.ftpClaim.findMany.mockResolvedValue([])
  mocks.prisma.ftpClaim.findFirst.mockResolvedValue(null)
  mocks.prisma.ftpClaim.count.mockResolvedValue(0)
  mocks.prisma.ftpClaim.create.mockResolvedValue({ id: 'c1' })
  mocks.prisma.member.findMany.mockResolvedValue([])
  mocks.prisma.member.findFirst.mockResolvedValue(null)
  mocks.prisma.member.create.mockResolvedValue({ id: 'm1' })
  mocks.prisma.member.update.mockResolvedValue({ id: 'm1' })
  mocks.prisma.memberPlate.findMany.mockResolvedValue([])
  mocks.prisma.memberPlate.findFirst.mockResolvedValue(null)
  mocks.prisma.staffParkingArea.findMany.mockResolvedValue([])
  mocks.prisma.staffParkingArea.findFirst.mockResolvedValue(null)
  mocks.prisma.staffParkingArea.findUnique.mockResolvedValue(null)
  mocks.prisma.staffParkingArea.create.mockResolvedValue({ id: 'a1' })
  mocks.prisma.staffParkingArea.update.mockResolvedValue({ id: 'a1' })
  mocks.prisma.staffParkingPlate.findMany.mockResolvedValue([])
  mocks.prisma.staffParkingPlate.findUnique.mockResolvedValue(null)
  mocks.prisma.staffParkingPlate.findFirst.mockResolvedValue(null)
  mocks.prisma.staffParkingPlate.groupBy.mockResolvedValue([])
  mocks.prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
  mocks.prisma.staffParkingPlateRequest.findUnique.mockResolvedValue(null)
  mocks.prisma.staffParkingPlateRequest.findFirst.mockResolvedValue(null)
  mocks.prisma.staffParkingPlateRequest.groupBy.mockResolvedValue([])
  mocks.prisma.staffParkingPlateRequest.update.mockResolvedValue({})
  mocks.prisma.staffParkingPlateRequest.create.mockResolvedValue({ id: 'r1' })
  mocks.prisma.staffParkingPlate.update.mockResolvedValue({})
  mocks.prisma.parkingRegistration.findMany.mockResolvedValue([])
  mocks.prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  mocks.prisma.$transaction.mockImplementation(async (fn: unknown) => {
    if (typeof fn === 'function') return (fn as (tx: unknown) => unknown)(mocks.prisma)
    return []
  })
  mocks.parkingHealthForVenue.mockResolvedValue({ ok: true, stale: false, message: 'FORM READY' })
  mocks.runParkingHealthCheck.mockResolvedValue(null)
  mocks.ftpHealthForVenue.mockResolvedValue([])
  mocks.runFtpHealthCheck.mockResolvedValue(null)
  mocks.runFtpHealthChecksForVenue.mockResolvedValue([])
  mocks.loadParkingLiveBoard.mockResolvedValue({
    generatedAt: '2026-12-01T00:00:00.000Z',
    timezone: 'Australia/Sydney',
    types: [],
    totals: {},
  })
  mocks.loadParkingMetrics.mockResolvedValue({
    metrics: { plateEntries: 0 },
    range: { from: null, to: '2026-12-01T00:00:00.000Z', timezone: 'Australia/Sydney' },
  })
  mocks.setFtpClaimNote.mockResolvedValue(true)
  mocks.syncCustomerGroupToParking.mockResolvedValue({
    linked: true,
    parkingTypeId: 't1',
    synced: 0,
    deactivated: 0,
    skipped: 0,
  })
  mocks.readFile.mockResolvedValue(Buffer.from('EVIDENCE'))
})

function expectOwnerOnlyWrite(res: Response | undefined, label: string) {
  expect(res, label).toBeDefined()
  if (!res) return Promise.resolve()
  expect(res.status, label).toBe(409)
  return res.json().then((body) => {
    expect(body.error, label).toBe(SHARED_ERROR)
  })
}

describe('shared FTP admin GETs read the source venue and redact secrets (#424)', () => {
  it('GET /api/admin/parking/ftp reads source settings, redacts the code hint and returns flags', async () => {
    mocks.prisma.ftpSettings.findUnique.mockResolvedValue({
      venueId: 'SRC',
      kioskEnabled: true,
      kioskCodeHint: '12',
      deletedAt: null,
      updatedAt: new Date(),
    })
    const res = await ftpGet(req('/api/admin/parking/ftp'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.prisma.ftpSettings.findUnique).toHaveBeenCalledWith({ where: { venueId: 'SRC' } })
    expect(body).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
      settings: { kioskCodeHint: null, kioskEnabled: true },
    })
    expect(body.kioskUrl).toContain('venue=REC')
    expect(JSON.stringify(body)).not.toContain('kioskCodeEncrypted')
  })

  it('GET /api/admin/parking/config reads the source config and includes flags', async () => {
    mocks.prisma.parkingConfig.findUnique.mockResolvedValue({
      venueId: 'SRC',
      enabled: true,
      carparkId: 19,
      deletedAt: null,
    })
    const res = await configGet(req('/api/admin/parking/config'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.prisma.parkingConfig.findUnique).toHaveBeenCalledWith({ where: { venueId: 'SRC' } })
    expect(mocks.parkingHealthForVenue).toHaveBeenCalledWith('SRC')
    expect(body).toMatchObject({ shared: true, canEdit: false, sharedFrom: SHARED_FROM })
  })

  it('GET /api/admin/parking/ftp/types reads source types and redacts claimUrl/claimCode/hints', async () => {
    mocks.prisma.ftpParkingType.findMany.mockResolvedValue([
      {
        id: 't1',
        venueId: 'SRC',
        name: 'RAYC',
        claimUrl: 'https://vpermit.example/claim?code=SECRET',
        claimCode: 'SECRET',
        adminPinEnabled: true,
        adminPinHash: 'hash',
        adminPinHint: '12',
        kioskPinHash: 'hash',
        kioskPinHint: '34',
        guestEntryPinHash: 'hash',
        guestEntryPinHint: '56',
        guestEntryEnabled: true,
        healthCheckMode: 'BROWSER',
        healthPlate: 'STELLA',
        sortOrder: 0,
        isActive: true,
        deletedAt: null,
        _count: { members: 1, claims: 2 },
      },
    ])
    const res = await typesGet(req('/api/admin/parking/ftp/types'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.prisma.ftpParkingType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )
    expect(body.types[0]).toMatchObject({
      claimUrl: null,
      claimCode: null,
      adminPinHint: null,
      kioskPinHint: null,
      guestEntryPinHint: null,
      adminPinSet: true,
      kioskPinSet: true,
      guestEntryPinSet: true,
    })
    expect(JSON.stringify(body)).not.toContain('SECRET')
    expect(body).toMatchObject({ shared: true, canEdit: false, sharedFrom: SHARED_FROM })
  })

  it('GET test-members, claims and registrations read the source and carry flags/redaction', async () => {
    const members = await membersGet(req('/api/admin/parking/ftp/test-members'))
    expect(members.status).toBe(200)
    expect(mocks.prisma.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )
    expect(await members.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })

    mocks.prisma.ftpClaim.findMany.mockResolvedValue([claimRow()])
    mocks.prisma.ftpClaim.count.mockResolvedValue(1)
    const claims = await claimsGet(req('/api/admin/parking/ftp/claims'))
    const claimsBody = await claims.json()
    expect(mocks.prisma.ftpClaim.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'SRC' }) }),
    )
    expect(claimsBody.claims[0].claimCode).toBeNull()
    expect(claimsBody).toMatchObject({ shared: true, canEdit: false, sharedFrom: SHARED_FROM })

    const regs = await registrationsGet(req('/api/admin/parking/registrations'))
    expect(mocks.prisma.parkingRegistration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )
    expect(await regs.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })
  })

  it('GET claims export, evidence and evidence-pack read the source and redact the claim code', async () => {
    mocks.prisma.ftpClaim.findMany.mockResolvedValue([claimRow()])
    const csv = await exportGet(req('/api/admin/parking/ftp/claims/export'))
    expect(csv.status).toBe(200)
    const text = await csv.text()
    expect(text).not.toContain('CLAIM-SECRET-CODE')
    expect(mocks.prisma.ftpClaim.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'SRC' }) }),
    )

    mocks.prisma.ftpClaim.findFirst.mockResolvedValue({
      id: 'c1',
      evidencePdfPath: 'evidence/ftp/c1/evidence.pdf',
      evidenceImagePath: null,
      evidenceHtmlPath: null,
    })
    const ev = await evidenceGet(req('/api/admin/parking/ftp/claims/c1/evidence?format=pdf'), {
      params: { id: 'c1' },
    })
    expect(ev.status).toBe(200)
    expect(mocks.prisma.ftpClaim.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c1', venueId: 'SRC', deletedAt: null },
      }),
    )

    mocks.prisma.ftpClaim.findMany.mockResolvedValue([])
    const pack = await evidencePackGet(req('/api/admin/parking/ftp/claims/evidence-pack?ids=c1'))
    expect(pack.status).toBe(404)
    expect(mocks.prisma.ftpClaim.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'SRC' }),
      }),
    )
  })

  it('metrics, live, staff-areas and staff-plates GETs read the source and carry flags', async () => {
    const metrics = await metricsGet(req('/api/admin/parking/metrics'))
    expect(mocks.loadParkingMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'SRC' }),
    )
    expect(await metrics.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })

    const live = await liveGet(req('/api/admin/parking/live'))
    expect(mocks.loadParkingLiveBoard).toHaveBeenCalledWith({ venueId: 'SRC' })
    expect(await live.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })

    const areas = await staffAreasGet(req('/api/admin/parking/staff-areas'))
    expect(mocks.prisma.staffParkingArea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )
    expect(await areas.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })

    const plates = await staffPlatesGet(req('/api/admin/parking/staff-plates'))
    expect(mocks.prisma.staffParkingPlate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC', deletedAt: null } }),
    )
    expect(await plates.json()).toMatchObject({
      shared: true,
      canEdit: false,
      sharedFrom: SHARED_FROM,
    })
  })
})

describe('shared FTP admin writes and reveals are blocked with 409 (#424)', () => {
  it('blocks ftp settings, config, kiosk code (POST + reveal GET), types and health routes', async () => {
    await expectOwnerOnlyWrite(await ftpPut(req('/api/admin/parking/ftp', 'PUT', { kioskEnabled: true })), 'ftp put')
    expect(mocks.prisma.ftpSettings.upsert).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await configPut(req('/api/admin/parking/config', 'PUT', { enabled: true })), 'config put')
    expect(mocks.prisma.parkingConfig.create).not.toHaveBeenCalled()
    expect(mocks.prisma.parkingConfig.update).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await kioskCodePost(req('/api/admin/parking/ftp/kiosk-code', 'POST', { code: 'ABCD2345' })), 'kiosk-code post')
    expect(mocks.prisma.ftpSettings.upsert).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await kioskCodeGet(req('/api/admin/parking/ftp/kiosk-code')), 'kiosk-code get')
    expect(mocks.prisma.ftpSettings.findFirst).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await typesPost(req('/api/admin/parking/ftp/types', 'POST', { name: 'NEW' })), 'types post')
    expect(mocks.prisma.ftpParkingType.create).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await typePut(req('/api/admin/parking/ftp/types/t1', 'PUT', { name: 'NEW' }), { params: { id: 't1' } }), 'type put')
    await expectOwnerOnlyWrite(await typeDelete(req('/api/admin/parking/ftp/types/t1', 'DELETE'), { params: { id: 't1' } }), 'type delete')
    expect(mocks.prisma.ftpParkingType.update).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await guestPinPost(req('/api/admin/parking/ftp/types/t1/guest-pin', 'POST', { pin: '1234' }), { params: { id: 't1' } }), 'guest pin')
    await expectOwnerOnlyWrite(await kioskPinPost(req('/api/admin/parking/ftp/types/t1/kiosk-pin', 'POST', { pin: '1234' }), { params: { id: 't1' } }), 'kiosk pin')
    await expectOwnerOnlyWrite(await pinsGet(req('/api/admin/parking/ftp/types/t1/pins'), { params: { id: 't1' } }), 'pins get')
    expect(mocks.prisma.ftpParkingType.findFirst).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await ftpHealthPost(req('/api/admin/parking/ftp/health', 'POST', { mode: 'BROWSER' })), 'ftp health')
    await expectOwnerOnlyWrite(await parkingHealthPost(req('/api/admin/parking/health', 'POST', {})), 'parking health')
    expect(mocks.runFtpHealthChecksForVenue).not.toHaveBeenCalled()
    expect(mocks.runParkingHealthCheck).not.toHaveBeenCalled()
  })

  it('blocks member writes, claim note, staff area/plate writes and customer-group parking sync', async () => {
    await expectOwnerOnlyWrite(await membersPost(req('/api/admin/parking/ftp/test-members', 'POST', { membershipNumber: '12345' })), 'member post')
    expect(mocks.prisma.member.create).not.toHaveBeenCalled()

    mocks.prisma.member.findFirst.mockResolvedValue(null)
    await expectOwnerOnlyWrite(await memberPut(req('/api/admin/parking/ftp/test-members/m1', 'PUT', { membershipNumber: '12345' }), { params: { id: 'm1' } }), 'member put')
    await expectOwnerOnlyWrite(await memberDelete(req('/api/admin/parking/ftp/test-members/m1', 'DELETE'), { params: { id: 'm1' } }), 'member delete')
    await expectOwnerOnlyWrite(await platePatch(req('/api/admin/parking/ftp/test-members/m1/plates/p1', 'PATCH', { action: 'REMOVE' }), { params: { id: 'm1', plateId: 'p1' } }), 'plate patch')
    await expectOwnerOnlyWrite(await plateDelete(req('/api/admin/parking/ftp/test-members/m1/plates/p1', 'DELETE'), { params: { id: 'm1', plateId: 'p1' } }), 'plate delete')
    expect(mocks.prisma.member.update).not.toHaveBeenCalled()
    expect(mocks.prisma.member.findFirst).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await claimPatch(req('/api/admin/parking/ftp/claims/c1', 'PATCH', { note: 'x' }), { params: { id: 'c1' } }), 'claim patch')
    expect(mocks.setFtpClaimNote).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await staffAreasPost(req('/api/admin/parking/staff-areas', 'POST', { name: 'NEW' })), 'staff area post')
    expect(mocks.prisma.staffParkingArea.create).not.toHaveBeenCalled()

    mocks.prisma.staffParkingArea.findUnique.mockResolvedValue({ id: 'a1', venueId: 'SRC', deletedAt: null })
    await expectOwnerOnlyWrite(await staffAreaPut(req('/api/admin/parking/staff-areas/a1', 'PUT', { name: 'X' }), { params: { id: 'a1' } }), 'staff area put')
    await expectOwnerOnlyWrite(await staffAreaDelete(req('/api/admin/parking/staff-areas/a1', 'DELETE'), { params: { id: 'a1' } }), 'staff area delete')
    expect(mocks.prisma.staffParkingArea.update).not.toHaveBeenCalled()

    mocks.prisma.staffParkingPlate.findUnique.mockResolvedValue({ id: 'p1', venueId: 'SRC', deletedAt: null, status: 'ACTIVE' })
    await expectOwnerOnlyWrite(await staffPlatePatch(req('/api/admin/parking/staff-plates/p1', 'PATCH', { enteredInSystem: true }), { params: { id: 'p1' } }), 'staff plate patch')
    expect(mocks.prisma.staffParkingPlate.update).not.toHaveBeenCalled()

    mocks.prisma.staffParkingPlateRequest.findUnique.mockResolvedValue({ id: 'r1', venueId: 'SRC', deletedAt: null, status: 'PENDING' })
    await expectOwnerOnlyWrite(await staffPlateReviewPost(req('/api/admin/parking/staff-plates/r1/review', 'POST', { action: 'APPROVE' }), { params: { id: 'r1' } }), 'staff plate review')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()

    await expectOwnerOnlyWrite(await syncParkingPost(req('/api/admin/customer-groups/g1/sync-parking', 'POST', { venueId: 'REC' }), { params: { id: 'g1' } }), 'customer sync')
    expect(mocks.syncCustomerGroupToParking).not.toHaveBeenCalled()
  })
})
