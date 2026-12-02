import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  typeFindFirst,
  memberFindFirst,
  claimFindMany,
  claimFindFirst,
  claimCreate,
  claimUpdate,
  venueFindUnique,
  plateFindFirst,
  plateCreate,
  plateUpdate,
  plateCount,
  claimWithVpermit,
  writeFtpEvidence,
  createManualToken,
  transaction,
  queryRaw,
} = vi.hoisted(() => ({
  typeFindFirst: vi.fn(),
  memberFindFirst: vi.fn(),
  claimFindMany: vi.fn(),
  claimFindFirst: vi.fn(),
  claimCreate: vi.fn(),
  claimUpdate: vi.fn(),
  venueFindUnique: vi.fn(),
  plateFindFirst: vi.fn(),
  plateCreate: vi.fn(),
  plateUpdate: vi.fn(),
  plateCount: vi.fn(),
  claimWithVpermit: vi.fn(),
  writeFtpEvidence: vi.fn(),
  createManualToken: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  Prisma: { JsonNull: null },
  prisma: {
    ftpParkingType: { findFirst: typeFindFirst },
    member: { findFirst: memberFindFirst },
    ftpClaim: {
      findMany: claimFindMany,
      findFirst: claimFindFirst,
      create: claimCreate,
      update: claimUpdate,
    },
    venue: { findUnique: venueFindUnique },
    memberPlate: {
      findFirst: plateFindFirst,
      create: plateCreate,
      update: plateUpdate,
      count: plateCount,
    },
    $transaction: transaction,
  },
}))
vi.mock('./vpermit.server', () => ({ claimWithVpermit }))
vi.mock('./ftp-evidence.server', () => ({ writeFtpEvidence }))
vi.mock('./ftp-credentials.server', () => ({ createManualToken }))

import { submitFtpClaim } from './ftp-claims.server'

const TYPE = {
  id: 't1',
  venueId: 'v1',
  name: 'RAYC',
  claimUrl: 'https://vpermit.com.au/tld/ClaimableEvents/Claim?code=12345',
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
}

const MEMBER = {
  id: 'm1',
  venueId: 'v1',
  membershipNumber: '1234',
  firstName: 'TEST',
  lastName: 'MEMBER',
  email: null,
  phone: null,
  savePlates: true,
}

const CLAIM_RESULT = {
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

function submit() {
  return submitFtpClaim({
    venueId: 'v1',
    typeId: 't1',
    memberId: 'm1',
    credentialKind: 'MEMBER',
    plate: 'ABC12',
    timezone: 'Pacific/Auckland',
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  typeFindFirst.mockResolvedValue(TYPE)
  memberFindFirst.mockResolvedValue(MEMBER)
  claimFindMany.mockResolvedValue([])
  claimFindFirst.mockResolvedValue(null)
  claimCreate.mockResolvedValue({ id: 'c1' })
  claimUpdate.mockResolvedValue({})
  venueFindUnique.mockResolvedValue({ name: 'VENUE', timezone: 'Pacific/Auckland' })
  plateFindFirst.mockResolvedValue(null)
  plateCount.mockResolvedValue(0)
  plateCreate.mockResolvedValue({})
  claimWithVpermit.mockResolvedValue(CLAIM_RESULT)
  writeFtpEvidence.mockResolvedValue({ pdfPath: null, imagePath: null, htmlPath: null })
  createManualToken.mockResolvedValue('manual-token')
  transaction.mockImplementation(
    async (callback: (tx: unknown) => unknown) =>
      callback({
        $queryRaw: queryRaw,
        ftpClaim: {
          findMany: claimFindMany,
          findFirst: claimFindFirst,
          create: claimCreate,
        },
      }),
  )
})

describe('submitFtpClaim plate memory', () => {
  it('remembers a plate when both the member and type allow it', async () => {
    const result = await submit()
    expect(result.status).toBe('CONFIRMED')
    expect(plateFindFirst).toHaveBeenCalledWith({
      where: { memberId: 'm1', plate: 'ABC12' },
    })
    expect(plateCreate).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        memberId: 'm1',
        plate: 'ABC12',
        isDefault: true,
      },
    })
  })

  it('does not remember a plate when the member turned saving off', async () => {
    memberFindFirst.mockResolvedValue({ ...MEMBER, savePlates: false })
    const result = await submit()
    expect(result.status).toBe('CONFIRMED')
    expect(plateFindFirst).not.toHaveBeenCalled()
    expect(plateCreate).not.toHaveBeenCalled()
  })

  it('does not remember a plate when the type stops logging plates', async () => {
    typeFindFirst.mockResolvedValue({ ...TYPE, logPlates: false })
    const result = await submit()
    expect(result.status).toBe('CONFIRMED')
    expect(claimFindMany.mock.calls.some(([args]) => args.where.licensePlate)).toBe(false)
    expect(plateFindFirst).not.toHaveBeenCalled()
    expect(plateCreate).not.toHaveBeenCalled()
  })
})

describe('submitFtpClaim advisory lock', () => {
  it('keeps the void lock in a subquery and returns a supported int column', async () => {
    // Prisma 7.8's PG adapter cannot deserialize `pg_advisory_xact_lock`'s void
    // return, so the outer select must project an int instead (#241). The mock
    // cannot reproduce the driver error, but it can guard the SQL shape.
    await submit()

    expect(queryRaw).toHaveBeenCalledTimes(1)
    const [strings, ...values] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
    const sql = strings.join('?')

    expect(sql).toContain('SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock')
    expect(sql).toContain('AS lock_acquired')
    expect(sql).not.toMatch(/^\s*SELECT pg_advisory_xact_lock/)
    expect(values).toEqual(['t1'])
  })
})

function submitEventPin() {
  return submitFtpClaim({
    venueId: 'v1',
    typeId: 't1',
    memberId: null,
    credentialKind: 'EVENT_PIN',
    plate: 'ABC12',
    timezone: 'Pacific/Auckland',
  })
}

describe('submitFtpClaim capacity and in-flight guard', () => {
  it('reserves the slot under the advisory lock and inserts PENDING', async () => {
    const result = await submit()
    expect(result.status).toBe('CONFIRMED')
    expect(transaction).toHaveBeenCalled()
    expect(queryRaw).toHaveBeenCalled()
    expect(claimCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'PENDING' }),
    })
  })

  it('refuses at the soft limit and writes a SLOT_LIMIT audit row', async () => {
    typeFindFirst.mockResolvedValue({ ...TYPE, slotLimit: 1 })
    // A row inside the rolling window but strictly before `submitFtpClaim`
    // captures its own `now` (a lazy `new Date()` can land a millisecond after).
    claimFindMany.mockImplementation(async (args: { where: { licensePlate?: string } }) =>
      args.where.licensePlate
        ? []
        : [{ createdAt: new Date(Date.now() - 60_000), status: 'CONFIRMED' }],
    )

    const result = await submit()

    expect(result.status).toBe('SLOT_LIMIT')
    expect(result.ok).toBe(false)
    expect(result.message).toBe('THIS PARKING TYPE IS FULL')
    expect(claimCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'SLOT_LIMIT', licensePlate: null }),
    })
    expect(claimCreate).toHaveBeenCalledTimes(1)
    expect(claimWithVpermit).not.toHaveBeenCalled()
  })

  it('treats a fresh PENDING row for the same plate as in-flight', async () => {
    claimFindFirst.mockResolvedValue({ id: 'c9' })

    const result = await submit()

    expect(result.status).toBe('PENDING')
    expect(result.message).toContain('ALREADY STARTING')
    expect(queryRaw).toHaveBeenCalled()
    expect(claimCreate).not.toHaveBeenCalled()
    expect(claimWithVpermit).not.toHaveBeenCalled()
  })

  it('allows only one same-plate PENDING insert under the lock', async () => {
    claimFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'c9' })

    const first = await submit()
    const second = await submit()

    expect(first.status).toBe('CONFIRMED')
    expect(second.status).toBe('PENDING')
    expect(claimCreate).toHaveBeenCalledTimes(1)
  })

  it('re-checks the one-off window at claim time', async () => {
    typeFindFirst.mockResolvedValue({
      ...TYPE,
      availableFrom: new Date('2020-01-01T00:00:00.000Z'),
      availableUntil: new Date('2020-01-02T00:00:00.000Z'),
    })

    const result = await submit()

    expect(result.status).toBe('FAILED')
    expect(result.message).toBe('THIS PARKING TYPE IS NOT AVAILABLE TODAY')
    expect(claimCreate).not.toHaveBeenCalled()
  })

  it('claims with EVENT_PIN and no member', async () => {
    const result = await submitEventPin()

    expect(result.status).toBe('CONFIRMED')
    expect(result.memberName).toBeNull()
    expect(claimCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ credentialKind: 'EVENT_PIN', memberId: null }),
    })
  })
})
