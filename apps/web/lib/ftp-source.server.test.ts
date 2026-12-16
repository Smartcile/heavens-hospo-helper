import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  FTP_OWNING_VENUE_WHERE,
  ftpContextFlags,
  ftpReadOnlyError,
  ftpSharedWriteMessage,
  resolveFtpContext,
  type FtpConsumerVenueRow,
  type FtpSourceVenueRow,
} from './ftp-source.server'

function venue(overrides: Partial<FtpSourceVenueRow> = {}): FtpSourceVenueRow {
  return {
    id: 'v1',
    name: 'VENUE ONE',
    timezone: 'Pacific/Auckland',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { ftp: true },
    sharedFtpVenueId: null,
    ...overrides,
  }
}

function consumer(overrides: Partial<FtpConsumerVenueRow> = {}): FtpConsumerVenueRow {
  return {
    ...venue(overrides),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findFirst.mockResolvedValue(null)
})

describe('resolveFtpContext — own venue', () => {
  it('resolves the venue itself when no pointer is set', async () => {
    prisma.venue.findFirst.mockResolvedValue(venue())
    const result = await resolveFtpContext('v1')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context).toMatchObject({
      consumerVenueId: 'v1',
      consumerVenueName: 'VENUE ONE',
      effectiveVenueId: 'v1',
      effectiveVenueName: 'VENUE ONE',
      shared: false,
      sourceVenueId: null,
      sourceVenueName: null,
      sourceVenue: null,
      timezone: 'Pacific/Auckland',
      sharedFrom: null,
    })
    expect(FTP_OWNING_VENUE_WHERE).toEqual({
      deletedAt: null,
      isActive: true,
      sharedFtpVenueId: null,
    })
  })

  it('404s a missing or deleted consumer venue', async () => {
    expect(await resolveFtpContext('v1')).toMatchObject({ ok: false, status: 404 })
    const deleted = await resolveFtpContext('v1', {
      venue: consumer({ deletedAt: new Date() }),
    })
    expect(deleted).toMatchObject({ ok: false, status: 404 })
  })

  it('does not need the source when the source is already nested', async () => {
    const result = await resolveFtpContext('v2', {
      venue: consumer({
        id: 'v2',
        name: 'RECEIVER',
        sharedFtpVenueId: 'v1',
        sharedFtpVenue: venue({ id: 'v1', name: 'OWNER' }),
      }),
    })
    expect(result.ok).toBe(true)
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })
})

describe('resolveFtpContext — shared source', () => {
  const SOURCE = venue({
    id: 'SRC',
    name: 'OWNER VENUE',
    timezone: 'Australia/Sydney',
  })
  const LINKED_CONSUMER = consumer({
    id: 'REC',
    name: 'RECEIVER VENUE',
    timezone: 'Pacific/Auckland',
    sharedFtpVenueId: 'SRC',
    sharedFtpVenue: SOURCE,
  })

  it('resolves the source venue, timezone and sharedFrom label', async () => {
    const result = await resolveFtpContext('REC', { venue: LINKED_CONSUMER })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context).toMatchObject({
      consumerVenueId: 'REC',
      consumerVenueName: 'RECEIVER VENUE',
      effectiveVenueId: 'SRC',
      effectiveVenueName: 'OWNER VENUE',
      shared: true,
      sourceVenueId: 'SRC',
      sourceVenueName: 'OWNER VENUE',
      timezone: 'Australia/Sydney',
      sharedFrom: { venueId: 'SRC', venueName: 'OWNER VENUE' },
    })
    expect(ftpContextFlags(result.context)).toEqual({
      shared: true,
      canEdit: false,
      sharedFrom: { venueId: 'SRC', venueName: 'OWNER VENUE' },
    })
    expect(ftpReadOnlyError(result.context)).toEqual({
      status: 409,
      error: 'SHARED FROM OWNER VENUE - MANAGE FREE THE PARKING IN OWNER VENUE',
    })
    expect(ftpSharedWriteMessage(result.context)).toBe(
      'SHARED FROM OWNER VENUE - MANAGE FREE THE PARKING IN OWNER VENUE',
    )
  })

  it('loads the source in a second query when the consumer row was passed without the relation', async () => {
    const { sharedFtpVenue: _ignored, ...withoutNested } = LINKED_CONSUMER
    prisma.venue.findFirst.mockResolvedValue(SOURCE)
    const result = await resolveFtpContext('REC', { venue: withoutNested })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.context.effectiveVenueId).toBe('SRC')
    expect(prisma.venue.findFirst).toHaveBeenCalledTimes(1)
  })

  it('is owner-editable only: own venue has no read-only error', async () => {
    const result = await resolveFtpContext('v1', { venue: venue() })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(ftpReadOnlyError(result.context)).toBeNull()
    expect(ftpContextFlags(result.context)).toEqual({
      shared: false,
      canEdit: true,
      sharedFrom: null,
    })
  })

  it('resolves two different receivers of one source to the same effective venue/pool (#424)', async () => {
    const receiverA = consumer({
      id: 'RECA',
      name: 'RECEIVER A',
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: SOURCE,
    })
    const receiverB = consumer({
      id: 'RECB',
      name: 'RECEIVER B',
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: SOURCE,
    })
    const a = await resolveFtpContext('RECA', { venue: receiverA })
    const b = await resolveFtpContext('RECB', { venue: receiverB })
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.context.effectiveVenueId).toBe('SRC')
    expect(b.context.effectiveVenueId).toBe('SRC')
    expect(a.context.consumerVenueId).toBe('RECA')
    expect(b.context.consumerVenueId).toBe('RECB')
  })

  it('source state changes (scope off / revoke / inactive) fail closed for every receiver (#424)', async () => {
    const rows: Record<string, FtpSourceVenueRow | null> = {
      SRC: venue({ id: 'SRC', name: 'OWNER VENUE' }),
    }
    const receivers = ['RECA', 'RECB']
    for (const id of receivers) {
      rows[id] = consumer({
        id,
        name: `CONSUMER ${id}`,
        sharedFtpVenueId: 'SRC',
        sharedFtpVenue: rows.SRC,
      })
    }
    const consumerRows = new Map(receivers.map((id) => [id, rows[id] as FtpConsumerVenueRow]))

    // While the source shares FTP both receivers resolve it.
    for (const id of receivers) {
      const ok = await resolveFtpContext(id, { venue: consumerRows.get(id) })
      expect(ok.ok).toBe(true)
    }

    // Scope off, master off and inactive each break every receiver.
    for (const source of [
      venue({ id: 'SRC', sharingScopes: { ftp: false } }),
      venue({ id: 'SRC', sharingEnabled: false }),
      venue({ id: 'SRC', isActive: false }),
    ]) {
      for (const id of receivers) {
        const result = await resolveFtpContext(id, {
          venue: consumer({
            id,
            name: `CONSUMER ${id}`,
            sharedFtpVenueId: 'SRC',
            sharedFtpVenue: source,
          }),
        })
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.status).toBe(409)
      }
    }
  })

  it('fails closed for every broken link state — never falling back to the consumer rows', async () => {
    const cases: Array<[string, FtpConsumerVenueRow, RegExp]> = [
      [
        'self-link',
        consumer({ id: 'v1', sharedFtpVenueId: 'v1', sharedFtpVenue: null }),
        /CANNOT BE SHARED FROM THIS VENUE/,
      ],
      [
        'consumer master gate off',
        consumer({ sharingEnabled: false, sharedFtpVenueId: 'SRC', sharedFtpVenue: SOURCE }),
        /SHARING IS OFF/,
      ],
      [
        'source missing',
        consumer({ sharedFtpVenueId: 'SRC', sharedFtpVenue: null }),
        /NO LONGER EXISTS/,
      ],
      [
        'source deleted',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, deletedAt: new Date() }),
        }),
        /NO LONGER EXISTS/,
      ],
      [
        'source inactive',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, isActive: false }),
        }),
        /INACTIVE/,
      ],
      [
        'source sharing disabled',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, sharingEnabled: false }),
        }),
        /SHARING DISABLED/,
      ],
      [
        'source FTP scope off (explicit)',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, sharingScopes: { ftp: false } }),
        }),
        /NOT SHARING FREE THE PARKING/,
      ],
      [
        'source FTP scope off (legacy all-on null)',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, sharingScopes: null }),
        }),
        /NOT SHARING FREE THE PARKING/,
      ],
      [
        'single hop chain',
        consumer({
          sharedFtpVenueId: 'SRC',
          sharedFtpVenue: venue({ ...SOURCE, sharedFtpVenueId: 'OTHER' }),
        }),
        /SINGLE-HOP/,
      ],
    ]

    for (const [label, row, message] of cases) {
      const result = await resolveFtpContext(row.id, { venue: row })
      expect(result.ok, label).toBe(false)
      if (result.ok) continue
      expect(result.status, label).toBe(409)
      expect(result.error, label).toMatch(message)
    }
  })
})
