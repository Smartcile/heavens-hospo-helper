import { describe, it, expect } from 'vitest'
import { parseDocketsResponse } from './live-dockets'

describe('parseDocketsResponse', () => {
  it('parses a 200 payload into a normalised feed', () => {
    const result = parseDocketsResponse(200, {
      venueName: 'TESTURANT',
      minutes: 60,
      refreshSeconds: 10,
      from: '2026-12-15 17:10',
      to: '2026-12-15 18:10',
      generatedAt: '2026-12-15T05:10:00.000Z',
      fetchedAt: '2026-12-15T05:09:55.000Z',
      cached: true,
      freshness: {
        level: 'LIVE',
        vendorState: 'fresh',
        checkedAt: '2026-12-15T05:09:00.000Z',
        lastSuccessAt: '2026-12-15T05:06:00.000Z',
        message: 'SYNCED 4 MIN AGO',
      },
      dockets: [
        {
          transactionId: 42,
          tableNumber: 7,
          booking: 'SMITH',
          covers: 4,
          opened: '2026-12-15 17:45:00',
          lines: [
            { detailId: 1, addedAt: '2026-12-15 17:46:00', description: 'Steak', quantity: 1 },
          ],
        },
      ],
    })
    expect(result.status).toBe('OK')
    if (result.status !== 'OK') return
    expect(result.feed.venueName).toBe('TESTURANT')
    expect(result.feed.to).toBe('2026-12-15 18:10')
    expect(result.feed.generatedAt).toBe('2026-12-15T05:10:00.000Z')
    expect(result.feed.fetchedAt).toBe('2026-12-15T05:09:55.000Z')
    expect(result.feed.refreshSeconds).toBe(10)
    expect(result.feed.cached).toBe(true)
    expect(result.feed.freshness).toMatchObject({ level: 'LIVE', vendorState: 'fresh' })
    expect(result.feed.dockets).toHaveLength(1)
    expect(result.feed.dockets[0].transactionId).toBe(42)
  })

  it('falls back to generatedAt for fetchedAt and tolerates legacy payloads', () => {
    const result = parseDocketsResponse(200, {
      generatedAt: '2026-12-15T05:10:00.000Z',
      freshness: 'SNAPSHOT',
      dockets: [],
    })
    expect(result.status).toBe('OK')
    if (result.status !== 'OK') return
    expect(result.feed.freshness).toBe('SNAPSHOT')
    expect(result.feed.fetchedAt).toBe('2026-12-15T05:10:00.000Z')
    expect(result.feed.refreshSeconds).toBeNull()
    expect(result.feed.cached).toBe(false)
  })

  it('degrades a malformed 200 payload to an empty feed', () => {
    for (const body of [null, 'nope', [], { dockets: 'nope' }, { dockets: [null, 5] }]) {
      const result = parseDocketsResponse(200, body)
      expect(result.status).toBe('OK')
      if (result.status !== 'OK') return
      expect(result.feed.dockets).toEqual([])
      expect(result.feed.generatedAt).toBe('')
    }
  })

  it('maps 401/403 to NO_ACCESS without leaking a message', () => {
    expect(parseDocketsResponse(403, { error: 'Forbidden' })).toEqual({ status: 'NO_ACCESS' })
    expect(parseDocketsResponse(401, null)).toEqual({ status: 'NO_ACCESS' })
  })

  it('maps 400 to NOT_CONNECTED and 409 to IDENTITY_BLOCKED', () => {
    expect(
      parseDocketsResponse(400, { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
    ).toEqual({
      status: 'NOT_CONNECTED',
      message: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
    })
    expect(parseDocketsResponse(409, { error: 'NOT A SWIFTDOSNET ENDPOINT' })).toEqual({
      status: 'IDENTITY_BLOCKED',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
  })

  it('maps vendor failures to ERROR and preserves authFailed', () => {
    expect(
      parseDocketsResponse(502, {
        error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
        authFailed: true,
      }),
    ).toEqual({
      status: 'ERROR',
      message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      authFailed: true,
    })
    expect(parseDocketsResponse(502, { error: 'COULD NOT REACH SWIFTDOSNET' })).toEqual({
      status: 'ERROR',
      message: 'COULD NOT REACH SWIFTDOSNET',
      authFailed: false,
    })
    expect(parseDocketsResponse(500, null)).toEqual({
      status: 'ERROR',
      message: 'COULD NOT LOAD KITCHEN DOCKETS',
      authFailed: false,
    })
  })

  it('parses additive appliedLocations and the open-docket note (#443)', () => {
    const withFilter = parseDocketsResponse(200, {
      generatedAt: '2026-12-15T05:10:00.000Z',
      appliedLocations: ['2', 1],
      openDocketsNote: 'OPEN DOCKETS NOT LOCATION-SCOPED',
      dockets: [],
    })
    expect(withFilter.status).toBe('OK')
    if (withFilter.status !== 'OK') return
    expect(withFilter.feed.appliedLocations).toEqual([1, 2])
    expect(withFilter.feed.openDocketsNote).toBe('OPEN DOCKETS NOT LOCATION-SCOPED')

    const withoutFilter = parseDocketsResponse(200, {
      generatedAt: '2026-12-15T05:10:00.000Z',
      appliedLocations: [],
      openDocketsNote: null,
      dockets: [],
    })
    expect(withoutFilter.status).toBe('OK')
    if (withoutFilter.status !== 'OK') return
    expect(withoutFilter.feed.appliedLocations).toBeUndefined()
    expect(withoutFilter.feed.openDocketsNote).toBeNull()
  })

  it('parses additive venueId, printGroups and per-line printGroupId (#630)', () => {
    const result = parseDocketsResponse(200, {
      venueId: 'v1',
      generatedAt: '2026-12-15T05:10:00.000Z',
      printGroups: [
        { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
        { id: 'g-beer', name: 'Beer', swiftPosPrintGroupNumber: 18, sortOrder: 2 },
      ],
      dockets: [
        {
          transactionId: 42,
          lines: [
            {
              detailId: 1,
              description: 'STEAK',
              quantity: 1,
              printGroup: 'Grill',
              printGroupNumber: 1,
              printGroupId: 'g-grill',
            },
            {
              detailId: 2,
              description: 'MYSTERY',
              quantity: 1,
              printGroup: 'Unknown',
              printGroupNumber: 999,
              printGroupId: null,
            },
          ],
        },
      ],
    })
    expect(result.status).toBe('OK')
    if (result.status !== 'OK') return
    expect(result.feed.venueId).toBe('v1')
    expect(result.feed.printGroups).toEqual([
      { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
      { id: 'g-beer', name: 'Beer', swiftPosPrintGroupNumber: 18, sortOrder: 2 },
    ])
    expect(result.feed.dockets[0].lines[0]).toMatchObject({
      printGroupNumber: 1,
      printGroupId: 'g-grill',
    })
    expect(result.feed.dockets[0].lines[1]).toMatchObject({
      printGroupNumber: 999,
      printGroupId: null,
    })
  })
})
