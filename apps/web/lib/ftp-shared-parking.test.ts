import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// #424 acceptance goal: across every venue sharing one FTP source, a plate must
// never be able to park twice or overlap two sessions by hopping between
// receiving venues. These tests wire the real resolver, claim/registration
// routes and a stateful in-memory Prisma double that filters by `venueId` like
// the real database, so the shared source dataset is exercised end to end.

const h = vi.hoisted(() => {
  type Row = Record<string, any>

  const state = {
    venues: new Map<string, Row>(),
    ftpSettings: new Map<string, Row>(),
    parkingConfig: new Map<string, Row>(),
    types: [] as Row[],
    members: [] as Row[],
    memberPlates: [] as Row[],
    claims: [] as Row[],
    registrations: [] as Row[],
    kioskEvents: [] as Row[],
    areas: [] as Row[],
    plates: [] as Row[],
    requests: [] as Row[],
  }
  let seq = 0
  const nextId = (prefix: string) => `${prefix}-${++seq}`

  function matchValue(actual: unknown, expected: unknown): boolean {
    if (expected === null) return actual === null || actual === undefined
    if (expected instanceof Date) {
      if (!(actual instanceof Date) && actual == null) return false
      return new Date(actual as string | Date).getTime() === expected.getTime()
    }
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      const obj = expected as Record<string, unknown>
      if ('in' in obj) return (obj.in as unknown[]).some((v) => matchValue(actual, v))
      if ('not' in obj) return !matchValue(actual, obj.not)
      if ('gte' in obj) {
        return (
          actual != null &&
          new Date(actual as string | Date).getTime() >=
            new Date(obj.gte as string | Date).getTime()
        )
      }
      if ('lte' in obj) {
        return (
          actual != null &&
          new Date(actual as string | Date).getTime() <=
            new Date(obj.lte as string | Date).getTime()
        )
      }
      if ('contains' in obj) {
        return String(actual ?? '')
          .toLowerCase()
          .includes(String(obj.contains).toLowerCase())
      }
    }
    return actual === expected
  }

  function matches(row: Row, where: Row | undefined): boolean {
    if (!where) return true
    return Object.entries(where).every(([key, expected]) => matchValue(row[key], expected))
  }

  function sorted<T extends Row>(rows: T[], args?: Row): T[] {
    const out = rows.filter((row) => matches(row, args?.where))
    const orderBy = args?.orderBy
    if (orderBy && typeof orderBy === 'object') {
      const entries = Array.isArray(orderBy)
        ? (orderBy as Row[]).flatMap((entry) => Object.entries(entry))
        : Object.entries(orderBy as Row)
      out.sort((a, b) => {
        for (const [key, dir] of entries) {
          const av = a[key] instanceof Date ? a[key].getTime() : a[key]
          const bv = b[key] instanceof Date ? b[key].getTime() : b[key]
          if (av === bv) continue
          const cmp = av > bv ? 1 : -1
          return dir === 'desc' ? -cmp : cmp
        }
        return 0
      })
    }
    if (typeof args?.take === 'number') return out.slice(0, args.take)
    return out
  }

  function first<T extends Row>(rows: T[], args?: Row): T | null {
    return sorted(rows, args)[0] ?? null
  }

  const prisma: Row = {
    venue: {
      findFirst: vi.fn(async (args?: Row) => {
        const row = [...state.venues.values()].find((v) => matches(v, args?.where))
        if (!row) return null
        const out: Row = { ...row }
        if (args?.select?.sharedFtpVenue && row.sharedFtpVenueId) {
          const source = state.venues.get(row.sharedFtpVenueId)
          out.sharedFtpVenue = source ? { ...source } : null
        }
        return out
      }),
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.venues.get(args?.where?.id)
        return row ? { ...row } : null
      }),
      findMany: vi.fn(async (args?: Row) =>
        [...state.venues.values()].filter((v) => matches(v, args?.where)),
      ),
    },
    ftpSettings: {
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.ftpSettings.get(args?.where?.venueId)
        return row ? { ...row } : null
      }),
      findFirst: vi.fn(async (args?: Row) =>
        first([...state.ftpSettings.values()], args),
      ),
      update: vi.fn(async (args: Row) => {
        const row = state.ftpSettings.get(args.where.venueId)
        if (!row) return null
        Object.assign(row, args.data)
        return { ...row }
      }),
    },
    parkingConfig: {
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.parkingConfig.get(args?.where?.venueId)
        return row ? { ...row } : null
      }),
      update: vi.fn(async (args: Row) => {
        const row = state.parkingConfig.get(args.where.venueId)
        if (!row) return null
        Object.assign(row, args.data)
        return { ...row }
      }),
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('config'), ...args.data }
        state.parkingConfig.set(row.venueId, row)
        return { ...row }
      }),
    },
    ftpParkingType: {
      findFirst: vi.fn(async (args?: Row) => first(state.types, args)),
      findMany: vi.fn(async (args?: Row) => sorted(state.types, args)),
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.types.find((t) => t.id === args?.where?.id)
        return row ? { ...row } : null
      }),
    },
    member: {
      findFirst: vi.fn(async (args?: Row) => first(state.members, args)),
      findMany: vi.fn(async (args?: Row) => sorted(state.members, args)),
    },
    memberPlate: {
      findFirst: vi.fn(async (args?: Row) => first(state.memberPlates, args)),
      findMany: vi.fn(async (args?: Row) => sorted(state.memberPlates, args)),
      count: vi.fn(async (args?: Row) => sorted(state.memberPlates, args).length),
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('mplate'), createdAt: new Date(), ...args.data }
        state.memberPlates.push(row)
        return { ...row }
      }),
      update: vi.fn(async (args: Row) => {
        const row = state.memberPlates.find((r) => r.id === args.where?.id)
        if (!row) return null
        Object.assign(row, args.data)
        return { ...row }
      }),
      updateMany: vi.fn(async (args: Row) => {
        const rows = state.memberPlates.filter((r) => matches(r, args.where))
        for (const row of rows) Object.assign(row, args.data)
        return { count: rows.length }
      }),
    },
    ftpClaim: {
      findMany: vi.fn(async (args?: Row) => sorted(state.claims, args)),
      findFirst: vi.fn(async (args?: Row) => first(state.claims, args)),
      create: vi.fn(async (args: Row) => {
        const row = {
          id: nextId('claim'),
          createdAt:
            args.data.createdAt instanceof Date ? args.data.createdAt : new Date(),
          ...args.data,
        }
        state.claims.push(row)
        return { ...row }
      }),
      update: vi.fn(async (args: Row) => {
        const row = state.claims.find((r) => r.id === args.where?.id)
        if (!row) return null
        Object.assign(row, args.data)
        return { ...row }
      }),
    },
    parkingRegistration: {
      findMany: vi.fn(async (args?: Row) => sorted(state.registrations, args)),
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('reg'), createdAt: new Date(), ...args.data }
        state.registrations.push(row)
        return { ...row }
      }),
    },
    parkingKioskEvent: {
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('event'), createdAt: new Date(), ...args.data }
        state.kioskEvents.push(row)
        return { ...row }
      }),
    },
    staffParkingArea: {
      findMany: vi.fn(async (args?: Row) => sorted(state.areas, args)),
      findFirst: vi.fn(async (args?: Row) => first(state.areas, args)),
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.areas.find((a) => a.id === args?.where?.id)
        return row ? { ...row } : null
      }),
    },
    staffParkingPlate: {
      findMany: vi.fn(async (args?: Row) => sorted(state.plates, args)),
      findFirst: vi.fn(async (args?: Row) => first(state.plates, args)),
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.plates.find((p) => p.id === args?.where?.id)
        return row ? { ...row } : null
      }),
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('plate'), createdAt: new Date(), ...args.data }
        state.plates.push(row)
        return { ...row }
      }),
    },
    staffParkingPlateRequest: {
      findMany: vi.fn(async (args?: Row) => sorted(state.requests, args)),
      findFirst: vi.fn(async (args?: Row) => first(state.requests, args)),
      findUnique: vi.fn(async (args?: Row) => {
        const row = state.requests.find((p) => p.id === args?.where?.id)
        return row ? { ...row } : null
      }),
      create: vi.fn(async (args: Row) => {
        const row = { id: nextId('req'), createdAt: new Date(), ...args.data }
        state.requests.push(row)
        return { ...row }
      }),
    },
    $queryRaw: vi.fn(async () => [{ locked: 1 }]),
    $transaction: vi.fn(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: Row) => unknown)({
          ...prisma,
          $queryRaw: async () => [{ locked: 1 }],
        })
      }
      return Promise.all(arg as Promise<unknown>[])
    }),
  }

  const reset = () => {
    for (const value of Object.values(state)) {
      if (value instanceof Map) value.clear()
      else if (Array.isArray(value)) value.length = 0
    }
    seq = 0
  }

  return {
    state,
    prisma,
    reset,
    getWorkerSession: vi.fn(),
    getKioskSession: vi.fn(),
    verifyCredentialToken: vi.fn(),
    claimWithVpermit: vi.fn(),
    writeFtpEvidence: vi.fn(),
    createManualToken: vi.fn(),
    registerParking: vi.fn(),
    fetchSelectTime: vi.fn(),
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma: h.prisma, Prisma: { JsonNull: null } }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession: h.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
vi.mock('@/lib/parking-kiosk.server', () => ({ getKioskSession: h.getKioskSession }))
vi.mock('@/lib/ftp-credentials.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-credentials.server')>()
  return {
    ...actual,
    verifyCredentialToken: h.verifyCredentialToken,
    createManualToken: h.createManualToken,
  }
})
vi.mock('@/lib/vpermit.server', () => ({ claimWithVpermit: h.claimWithVpermit }))
vi.mock('@/lib/ftp-evidence.server', () => ({ writeFtpEvidence: h.writeFtpEvidence }))
vi.mock('@/lib/scan2pay.server', () => ({
  registerParking: h.registerParking,
  fetchSelectTime: h.fetchSelectTime,
}))
vi.mock('@/lib/parking-health.server', () => ({
  parkingHealthForVenue: vi.fn(async () => ({ ok: true, stale: false, message: 'FORM READY' })),
  runParkingHealthCheck: vi.fn(),
  runParkingHealthChecks: vi.fn(),
}))
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') },
}))

import { buildParkingWindow, wallClockParts } from './parking'
import { submitGuestEntryPlate } from './ftp-guest-entry.server'
import { POST as claimPost } from '@/app/api/public/parking/kiosk/claim/route'
import { POST as credentialPost } from '@/app/api/public/parking/kiosk/credential/route'
import { POST as registerPost } from '@/app/api/public/parking/kiosk/register/route'
import { POST as workerParkingPost } from '@/app/api/worker/parking/route'
import { POST as staffPlatePost } from '@/app/api/worker/parking/staff-plate/route'

const TZ = 'Pacific/Auckland'

let ip = 0
function postRequest(url: string, body: Record<string, unknown>): NextRequest {
  ip += 1
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `10.20.${Math.floor(ip / 250)}.${ip % 250}`,
    },
    body: JSON.stringify(body),
  })
}

function seedSharedWorld() {
  h.state.venues.set('SRC', {
    id: 'SRC',
    name: 'SOURCE VENUE',
    timezone: TZ,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { ftp: true },
    sharedFtpVenueId: null,
  })
  h.state.venues.set('RECA', {
    id: 'RECA',
    name: 'RECEIVER A',
    timezone: TZ,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
    sharedFtpVenueId: 'SRC',
  })
  h.state.venues.set('RECB', {
    id: 'RECB',
    name: 'RECEIVER B',
    timezone: TZ,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
    sharedFtpVenueId: 'SRC',
  })

  h.state.ftpSettings.set('SRC', {
    venueId: 'SRC',
    kioskEnabled: true,
    kioskRequireCode: false,
    kioskCodeHash: 'hash',
    kioskAutoResetSeconds: 60,
    contactEmail: 'carpark@source.nz',
    staffParkingEnabled: true,
    staffCarparkName: 'STAFF',
    staffCarparkNotes: null,
    customerEntryEnabled: true,
    customerEntryLabel: 'CUSTOMER ENTRY',
    deletedAt: null,
    updatedAt: new Date(),
  })
  h.state.parkingConfig.set('SRC', {
    venueId: 'SRC',
    enabled: true,
    carparkId: 19,
    carparkName: 'The Landing',
    durationMinutes: 90,
    deletedAt: null,
  })
  h.state.types.push({
    id: 't1',
    venueId: 'SRC',
    name: 'RAYC',
    claimUrl: 'https://vpermit.example/claim',
    claimCode: '12345',
    logPlates: true,
    durationMinutes: 240,
    slotLimit: null,
    availableFrom: null,
    availableUntil: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    useContactEmail: true,
    useContactPhone: true,
    guestEntryEnabled: true,
    guestEntryLabel: null,
    guestEntryPinHash: 'hash',
    guestPlateLimitEnabled: false,
    guestPlateLimit: null,
    plateRemovalRequiresPin: false,
    isActive: true,
    deletedAt: null,
    sortOrder: 0,
  })
  h.state.members.push({
    id: 'm1',
    venueId: 'SRC',
    membershipNumber: '1234',
    firstName: 'TEST',
    lastName: 'MEMBER',
    email: null,
    phone: null,
    parkingTypeId: 't1',
    savePlates: true,
    isActive: true,
    deletedAt: null,
  })

  // Receiver A's own legacy rows exist so the fail-closed tests prove they are
  // never consulted while the pointer is set.
  h.state.ftpSettings.set('RECA', {
    venueId: 'RECA',
    kioskEnabled: true,
    kioskRequireCode: false,
    kioskCodeHash: 'legacy-hash',
    kioskAutoResetSeconds: 60,
    contactEmail: 'legacy@reca.nz',
    staffParkingEnabled: true,
    customerEntryEnabled: true,
    deletedAt: null,
    updatedAt: new Date(),
  })
  h.state.parkingConfig.set('RECA', {
    venueId: 'RECA',
    enabled: true,
    carparkId: 99,
    carparkName: 'LEGACY CARPARK',
    durationMinutes: 90,
    deletedAt: null,
  })
  h.state.types.push({
    id: 'legacy-a',
    venueId: 'RECA',
    name: 'LEGACY TYPE',
    claimUrl: 'https://vpermit.example/legacy',
    claimCode: '999',
    logPlates: true,
    durationMinutes: 240,
    slotLimit: null,
    availableFrom: null,
    availableUntil: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    useContactEmail: true,
    useContactPhone: true,
    guestEntryEnabled: true,
    guestEntryLabel: null,
    guestEntryPinHash: 'hash',
    guestPlateLimitEnabled: false,
    guestPlateLimit: null,
    plateRemovalRequiresPin: false,
    isActive: true,
    deletedAt: null,
    sortOrder: 0,
  })
  h.state.members.push({
    id: 'legacy-m',
    venueId: 'RECA',
    membershipNumber: '5555',
    firstName: 'LEGACY',
    lastName: 'MEMBER',
    email: null,
    phone: null,
    parkingTypeId: 'legacy-a',
    savePlates: false,
    isActive: true,
    deletedAt: null,
  })
}

function claimRequest(token: string, plate: string): NextRequest {
  return postRequest('/api/public/parking/kiosk/claim', { token, plate })
}

const CONFIRMED_CLAIM_RESULT = {
  status: 'CONFIRMED',
  ok: true,
  message: 'PARKING CONFIRMED',
  httpStatus: 200,
  validFrom: null,
  validUntil: null,
  locations: [],
  confirmationText: null,
  durationMs: 5,
  screenshot: null,
  html: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  h.reset()
  seedSharedWorld()
  h.verifyCredentialToken.mockImplementation(async (token: string) => {
    if (token === 'tok-reca') {
      return { kind: 'MEMBER', venueId: 'RECA', typeId: 't1', memberId: 'm1' }
    }
    if (token === 'tok-recb') {
      return { kind: 'MEMBER', venueId: 'RECB', typeId: 't1', memberId: 'm1' }
    }
    return null
  })
  h.claimWithVpermit.mockResolvedValue(CONFIRMED_CLAIM_RESULT)
  h.writeFtpEvidence.mockResolvedValue({ pdfPath: null, imagePath: null, htmlPath: null })
  h.createManualToken.mockResolvedValue('manual-token')
  h.getKioskSession.mockResolvedValue(null)
  h.getWorkerSession.mockResolvedValue(null)
  h.fetchSelectTime.mockResolvedValue({
    ok: true,
    status: 200,
    url: '',
    html: '',
    token: 'token',
    jar: {},
    existing: { active: true, existingKind: 'LIVE', expiry: '16-12-2026 10:00' },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('shared 4-hour/guest/member claim pool across two consumers (#424)', () => {
  it('A confirms a claim at the source; B claiming the same plate is rejected as a duplicate', async () => {
    const first = await claimPost(claimRequest('tok-reca', 'ABC123'))
    expect(first.status).toBe(200)
    expect((await first.json()).status).toBe('CONFIRMED')

    expect(h.state.claims).toHaveLength(1)
    expect(h.state.claims[0]).toMatchObject({
      venueId: 'SRC',
      typeId: 't1',
      licensePlate: 'ABC123',
      status: 'CONFIRMED',
    })
    expect(h.state.memberPlates).toEqual([
      expect.objectContaining({ venueId: 'SRC', memberId: 'm1', plate: 'ABC123' }),
    ])

    const second = await claimPost(claimRequest('tok-recb', 'abc-123'))
    expect(second.status).toBe(200)
    const body = await second.json()
    expect(body.status).toBe('ALREADY_CLAIMED')
    expect(body.claimId).toBe(h.state.claims[0].id)
    // No second claim row and no second vPermit submission.
    expect(h.state.claims).toHaveLength(1)
    expect(h.claimWithVpermit).toHaveBeenCalledTimes(1)
  })

  it('guest links share the same duplicate dataset (A member claim blocks a B guest plate)', async () => {
    const first = await claimPost(claimRequest('tok-reca', 'ABC123'))
    expect((await first.json()).status).toBe('CONFIRMED')

    const guest = await submitGuestEntryPlate({
      venueId: 'RECB',
      typeId: 't1',
      plate: 'ABC123',
      timezone: TZ,
    })
    expect(guest.ok).toBe(true)
    if (guest.ok) {
      expect(guest.claim.status).toBe('ALREADY_CLAIMED')
      expect(guest.claim.claimId).toBe(h.state.claims[0].id)
    }
    expect(h.state.claims).toHaveLength(1)
    expect(h.claimWithVpermit).toHaveBeenCalledTimes(1)
  })

  it('treats a MANUAL_CONFIRMED claim at the source as an existing claim for both consumers', async () => {
    h.state.claims.push({
      id: 'manual-claim',
      venueId: 'SRC',
      typeId: 't1',
      typeName: 'RAYC',
      licensePlate: 'ABC123',
      status: 'MANUAL_CONFIRMED',
      validFrom: null,
      validUntil: null,
      locations: null,
      createdAt: new Date(),
      deletedAt: null,
    })

    const res = await claimPost(claimRequest('tok-recb', 'ABC123'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.status).toBe('ALREADY_CLAIMED')
    expect(body.claimId).toBe('manual-claim')
    expect(h.claimWithVpermit).not.toHaveBeenCalled()
    expect(h.state.claims).toHaveLength(1)
  })

  it('the slot pool is shared once: a full source rejects both consumers and the guest link', async () => {
    h.state.types[0].slotLimit = 1

    const first = await claimPost(claimRequest('tok-reca', 'AAA111'))
    expect((await first.json()).status).toBe('CONFIRMED')

    const fromB = await claimPost(claimRequest('tok-recb', 'BBB222'))
    expect((await fromB.json()).status).toBe('SLOT_LIMIT')
    const fromA = await claimPost(claimRequest('tok-reca', 'CCC333'))
    expect((await fromA.json()).status).toBe('SLOT_LIMIT')

    // The early credential step also reads the shared pool and rejects both
    // consumers before issuing a token.
    for (const venueId of ['RECA', 'RECB']) {
      const credential = await credentialPost(
        postRequest('/api/public/parking/kiosk/credential', {
          venueId,
          typeId: 't1',
          credential: '1234',
          mode: 'MEMBER',
        }),
      )
      expect(credential.status).toBe(409)
      expect((await credential.json()).error).toBe('THIS PARKING TYPE IS FULL')
    }

    const guest = await submitGuestEntryPlate({
      venueId: 'RECB',
      typeId: 't1',
      plate: 'DDD444',
      timezone: TZ,
    })
    expect(guest.ok).toBe(false)
    if (!guest.ok) {
      expect(guest.full).toBe(true)
      expect(guest.slots.full).toBe(true)
    }

    expect(h.claimWithVpermit).toHaveBeenCalledTimes(1)
    expect(h.state.claims.filter((c) => c.status === 'CONFIRMED')).toHaveLength(1)
    expect(
      h.state.claims.filter((c) => c.status === 'SLOT_LIMIT').every((c) => c.venueId === 'SRC'),
    ).toBe(true)
  })

  it('a plate cannot overlap an active claim by claiming at the other consumer after local midnight', async () => {
    vi.useFakeTimers()
    // 2026-12-15T10:50Z = 2026-12-15 23:50 NZDT (source timezone).
    vi.setSystemTime(new Date('2026-12-15T10:50:00Z'))
    const first = await claimPost(claimRequest('tok-reca', 'ABC123'))
    expect((await first.json()).status).toBe('CONFIRMED')

    // 2026-12-15T11:10Z = 2026-12-16 00:10 NZDT — next local day but well
    // inside the 4-hour rolling window of the first claim.
    vi.setSystemTime(new Date('2026-12-15T11:10:00Z'))
    expect(wallClockParts(new Date(), TZ).date).toBe('2026-12-16')
    const second = await claimPost(claimRequest('tok-recb', 'ABC123'))
    const body = await second.json()

    expect(second.status).toBe(200)
    expect(body.status).toBe('ALREADY_CLAIMED')
    expect(body.claimId).toBe(h.state.claims[0].id)
    expect(h.state.claims).toHaveLength(1)
    expect(h.claimWithVpermit).toHaveBeenCalledTimes(1)
  })

  it('fails closed for every consumer when the source turns FTP off — receiver legacy rows are never used', async () => {
    const source = h.state.venues.get('SRC')
    source!.sharingScopes = { ftp: false }

    for (const token of ['tok-reca', 'tok-recb']) {
      const res = await claimPost(claimRequest(token, 'ABC123'))
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'KIOSK LOCKED' })
    }
    // Guest links also fail closed instead of falling back to RECA's own type.
    const guest = await submitGuestEntryPlate({
      venueId: 'RECA',
      typeId: 'legacy-a',
      plate: 'ZZZ999',
      timezone: TZ,
    })
    expect(guest.ok).toBe(false)
    if (!guest.ok) expect(guest.error).toContain('IS NOT SHARING FREE THE PARKING')

    expect(h.state.claims).toHaveLength(0)
    expect(h.claimWithVpermit).not.toHaveBeenCalled()
  })

  it('fails closed when the source is inactive and never falls back to receiver rows', async () => {
    h.state.venues.get('SRC')!.isActive = false
    const res = await claimPost(claimRequest('tok-recb', 'ABC123'))
    expect(res.status).toBe(401)
    expect(h.state.claims).toHaveLength(0)
    expect(h.claimWithVpermit).not.toHaveBeenCalled()
  })
})

describe('shared 90-minute Scan2Pay registrations across two consumers (#424)', () => {
  function installStatefulVendor() {
    const sessions = new Set<string>()
    h.registerParking.mockImplementation(
      async (args: {
        target: { durationMinutes: number; carparkId: number }
        plate: string
        arrivedAt: Date
        timezone: string
      }) => {
        const window = buildParkingWindow(
          args.arrivedAt,
          args.timezone,
          args.target.durationMinutes,
        )
        if (sessions.has(`${args.target.carparkId}:${args.plate}`)) {
          return {
            status: 'ALREADY_ACTIVE',
            ok: true,
            message: 'THIS PLATE ALREADY HAS A SESSION TODAY',
            licensePlate: args.plate,
            window,
            snippet: '',
            httpStatus: 200,
            existing: {
              active: true,
              existingKind: 'LIVE',
              expiry: '16-12-2026 10:00',
            },
          }
        }
        sessions.add(`${args.target.carparkId}:${args.plate}`)
        return {
          status: 'CONFIRMED',
          ok: true,
          message: 'PARKING REGISTERED',
          licensePlate: args.plate,
          window,
          confirmationRef: 'ref-1',
          snippet: 'ok',
          httpStatus: 200,
        }
      },
    )
    return sessions
  }

  it('worker registration via A blocks worker registration via B on the shared day', async () => {
    installStatefulVendor()
    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECA', role: 'STAFF' })
    const first = await workerParkingPost(
      postRequest('/api/worker/parking', {
        licensePlate: 'ABC123',
        arrivedAt: new Date().toISOString(),
      }),
    )
    expect(first.status).toBe(200)
    expect((await first.json()).result.status).toBe('CONFIRMED')
    expect(h.state.registrations).toHaveLength(1)
    expect(h.state.registrations[0]).toMatchObject({
      venueId: 'SRC',
      licensePlate: 'ABC123',
      status: 'CONFIRMED',
    })

    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECB', role: 'STAFF' })
    const second = await workerParkingPost(
      postRequest('/api/worker/parking', {
        licensePlate: 'ABC123',
        arrivedAt: new Date().toISOString(),
      }),
    )
    expect(second.status).toBe(409)
    const body = await second.json()
    expect(body.error).toContain('ALREADY REGISTERED TODAY')
    expect(body.registration.id).toBe(h.state.registrations[0].id)
    expect(h.registerParking).toHaveBeenCalledTimes(1)
    expect(h.state.registrations).toHaveLength(1)
  })

  it('kiosk registration via B sees a shared registration created via A and returns ALREADY_ACTIVE', async () => {
    installStatefulVendor()
    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECA', role: 'STAFF' })
    const first = await workerParkingPost(
      postRequest('/api/worker/parking', {
        licensePlate: 'ABC123',
        arrivedAt: new Date().toISOString(),
      }),
    )
    expect(first.status).toBe(200)
    expect(h.state.registrations).toHaveLength(1)

    h.getKioskSession.mockResolvedValue({ venueId: 'RECB', codeHash: 'hash' })
    const second = await registerPost(
      postRequest('/api/public/parking/kiosk/register', { licensePlate: 'ABC123' }),
    )
    const body = await second.json()
    expect(second.status).toBe(200)
    expect(body.status).toBe('ALREADY_ACTIVE')
    expect(body.alreadyActive).toBe(true)
    expect(body.existingKind).toBe('LIVE')
    // The kiosk reused the shared registration instead of calling Scan2Pay.
    expect(h.registerParking).toHaveBeenCalledTimes(1)
    expect(h.state.registrations).toHaveLength(1)
    expect(h.state.kioskEvents[0]).toMatchObject({
      venueId: 'SRC',
      status: 'ALREADY_ACTIVE',
    })
  })

  it('kiosk registration via A is seen as an existing live session by worker registration via B', async () => {
    const sessions = installStatefulVendor()
    h.getKioskSession.mockResolvedValue({ venueId: 'RECA', codeHash: 'hash' })
    const kiosk = await registerPost(
      postRequest('/api/public/parking/kiosk/register', { licensePlate: 'KIOSK1' }),
    )
    expect((await kiosk.json()).status).toBe('CONFIRMED')
    expect(sessions.size).toBe(1)
    expect(h.state.registrations).toHaveLength(0)

    h.getWorkerSession.mockResolvedValue({ staffId: 's2', venueId: 'RECB', role: 'STAFF' })
    const worker = await workerParkingPost(
      postRequest('/api/worker/parking', {
        licensePlate: 'KIOSK1',
        arrivedAt: new Date().toISOString(),
      }),
    )
    const body = await worker.json()
    // Vendor says ALREADY_ACTIVE: the worker route receives an existing session
    // rather than creating a second one, and returns the duplicate shape.
    expect(worker.status).toBe(409)
    expect(body.alreadyActive).toBe(true)
    expect(body.result.status).toBe('ALREADY_ACTIVE')
    expect(body.existingKind).toBe('LIVE')
    expect(body.existingExpiry).toBe('16-12-2026 10:00')
    expect(sessions.size).toBe(1)
    expect(h.state.registrations.filter((r) => r.venueId === 'SRC')).toEqual([
      expect.objectContaining({ venueId: 'SRC', licensePlate: 'KIOSK1', status: 'ALREADY_ACTIVE' }),
    ])
  })

  it('never consults the receiver own legacy registrations while shared', async () => {
    installStatefulVendor()
    h.state.registrations.push({
      id: 'legacy-rec',
      venueId: 'RECB',
      licensePlate: 'OLD1',
      status: 'CONFIRMED',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      deletedAt: null,
    })

    // Worker via RECB registers OLD1: the shared SRC rows do not contain it, so
    // it succeeds at the source instead of being blocked by RECB's legacy row.
    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECB', role: 'STAFF' })
    const worker = await workerParkingPost(
      postRequest('/api/worker/parking', {
        licensePlate: 'OLD1',
        arrivedAt: new Date().toISOString(),
      }),
    )
    expect(worker.status).toBe(200)
    expect(
      h.state.registrations.filter(
        (r) => r.venueId === 'SRC' && r.licensePlate === 'OLD1',
      ),
    ).toHaveLength(1)

    // And the kiosk at RECB also ignores RECB's legacy row (only SRC is read).
    h.state.registrations.push({
      id: 'legacy-rec-2',
      venueId: 'RECB',
      licensePlate: 'OLD2',
      status: 'CONFIRMED',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      deletedAt: null,
    })
    h.getKioskSession.mockResolvedValue({ venueId: 'RECB', codeHash: 'hash' })
    const kiosk = await registerPost(
      postRequest('/api/public/parking/kiosk/register', { licensePlate: 'OLD2' }),
    )
    expect((await kiosk.json()).status).toBe('CONFIRMED')
  })
})

describe('shared staff parking plates across two consumers (#424)', () => {
  beforeEach(() => {
    h.state.areas.push({
      id: 'a1',
      venueId: 'SRC',
      name: 'BACK LOT',
      notes: null,
      isActive: true,
      sortOrder: 0,
      deletedAt: null,
    })
  })

  it('a plate pending via consumer A cannot be requested again via consumer B', async () => {
    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECA', role: 'STAFF' })
    const first = await staffPlatePost(
      postRequest('/api/worker/parking/staff-plate', {
        licensePlate: 'ABC123',
        staffParkingAreaId: 'a1',
      }),
    )
    expect(first.status).toBe(200)
    expect(h.state.requests).toHaveLength(1)
    expect(h.state.requests[0]).toMatchObject({
      venueId: 'SRC',
      staffId: 's1',
      plate: 'ABC123',
      status: 'PENDING',
    })

    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECB', role: 'STAFF' })
    const second = await staffPlatePost(
      postRequest('/api/worker/parking/staff-plate', {
        licensePlate: 'abc-123',
        staffParkingAreaId: 'a1',
      }),
    )
    expect(second.status).toBe(422)
    expect((await second.json()).error).toContain('ALREADY WAITING FOR APPROVAL')
    expect(h.state.requests).toHaveLength(1)
  })

  it('a plate active at the source blocks another consumer, while a receiver legacy plate is ignored', async () => {
    h.state.plates.push({
      id: 'p-s2',
      venueId: 'SRC',
      staffId: 's2',
      staffParkingAreaId: 'a1',
      plate: 'XYZ789',
      status: 'ACTIVE',
      deletedAt: null,
      createdAt: new Date(),
    })

    h.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'RECB', role: 'STAFF' })
    const blocked = await staffPlatePost(
      postRequest('/api/worker/parking/staff-plate', {
        licensePlate: 'XYZ789',
        staffParkingAreaId: 'a1',
      }),
    )
    expect(blocked.status).toBe(422)
    expect((await blocked.json()).error).toContain('ANOTHER STAFF MEMBER')

    // A legacy plate row that only exists on the receiver must not block.
    h.state.plates.push({
      id: 'p-legacy',
      venueId: 'RECB',
      staffId: 's1',
      staffParkingAreaId: 'a1',
      plate: 'LEGACY',
      status: 'ACTIVE',
      deletedAt: null,
      createdAt: new Date(),
    })
    const allowed = await staffPlatePost(
      postRequest('/api/worker/parking/staff-plate', {
        licensePlate: 'LEGACY',
        staffParkingAreaId: 'a1',
      }),
    )
    expect(allowed.status).toBe(200)
    expect(h.state.requests).toHaveLength(1)
    expect(h.state.requests[0]).toMatchObject({
      venueId: 'SRC',
      staffId: 's1',
      plate: 'LEGACY',
    })
  })
})
