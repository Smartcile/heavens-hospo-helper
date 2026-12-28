import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchKitchenDockets: vi.fn(),
  fetchPaidDockets: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
  loadDocketLineStates: vi.fn(),
  loadDocketTicketHolds: vi.fn(),
  loadDocketDietaryMap: vi.fn(),
  loadKvsCompositionMap: vi.fn(),
  loadDocketPrintGroupResolution: vi.fn(),
}))

vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchKitchenDockets: mocks.fetchKitchenDockets,
    fetchPaidDockets: mocks.fetchPaidDockets,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
  }
})

vi.mock('@/lib/docket-kvs.server', () => ({
  loadDocketLineStates: mocks.loadDocketLineStates,
  loadDocketTicketHolds: mocks.loadDocketTicketHolds,
}))

vi.mock('@/lib/docket-dietary.server', () => ({
  loadDocketDietaryMap: mocks.loadDocketDietaryMap,
}))

vi.mock('@/lib/kvs-prep-totals.server', () => ({
  loadKvsCompositionMap: mocks.loadKvsCompositionMap,
}))

vi.mock('@/lib/swiftpos-print-groups.server', () => ({
  loadDocketPrintGroupResolution: mocks.loadDocketPrintGroupResolution,
}))

import { loadKitchenDockets, resetSwiftPosDocketCache } from '@/lib/swiftpos-dockets.server'

const CONNECTION = {
  baseUrl: 'http://swift-a:5080',
  authMode: 'NONE' as const,
  authToken: null,
}

const baseInput = {
  connection: CONNECTION,
  venueId: 'A',
  fingerprint: 'http://swift-a:5080|NONE',
  minutes: 60,
  timezone: 'Pacific/Auckland',
}

const FRESH_HEALTH = {
  checkedAt: '2026-12-15T11:59:00Z',
  ok: true,
  sources: [
    {
      name: 'tabletracking',
      state: 'fresh',
      lastSuccess: { finishedAt: '2026-12-15T11:56:00Z' },
    },
  ],
}

let nowMs = Date.UTC(2026, 11, 15, 12, 0, 0)

function advance(ms: number) {
  nowMs += ms
}

beforeEach(() => {
  vi.clearAllMocks()
  nowMs = Date.UTC(2026, 11, 15, 12, 0, 0)
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
  resetSwiftPosDocketCache()
  mocks.fetchKitchenDockets.mockResolvedValue([
    { transactionId: 9001, tableNumber: 12, lines: [] },
  ])
  mocks.fetchPaidDockets.mockResolvedValue({
    rows: [],
    clearedBefore: null,
    truncated: false,
    pages: 1,
    total: 0,
  })
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: FRESH_HEALTH })
  mocks.loadDocketLineStates.mockResolvedValue(new Map())
  mocks.loadDocketTicketHolds.mockResolvedValue(new Map())
  mocks.loadDocketDietaryMap.mockResolvedValue({})
  mocks.loadKvsCompositionMap.mockResolvedValue({})
  mocks.loadDocketPrintGroupResolution.mockResolvedValue({
    printGroups: [],
    context: { groups: [], categories: [], products: [] },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadKitchenDockets cache (#312 + #374)', () => {
  it('serves a repeat within 4 s from cache with the original fetchedAt/window/freshness', async () => {
    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(first.cached).toBe(false)
    expect(first.fetchedAt).toBe(nowMs)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    advance(3_999)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(true)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)
    expect(second.fetchedAt).toBe(first.fetchedAt)
    expect(second.from).toBe(first.from)
    expect(second.to).toBe(first.to)
    expect(second.freshness).toEqual(first.freshness)
    expect(second.dockets).toEqual(first.dockets)
    expect(second.freshness.level).toBe('LIVE')
  })

  it('refetches dockets after the 4 s expiry but reuses the ~10 s health probe', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    advance(4_001)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    // Still inside the health TTL; once past 10 s the probe refetches too.
    advance(6_000)
    const third = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(third.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(3)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('separates the cache per minutes window, venue and connection fingerprint', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    await loadKitchenDockets({ ...baseInput, minutes: 30, now: () => nowMs })
    await loadKitchenDockets({ ...baseInput, venueId: 'B', now: () => nowMs })
    await loadKitchenDockets({
      ...baseInput,
      fingerprint: 'http://swift-a:5080|TOKEN:abc123',
      now: () => nowMs,
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(4)
  })

  it('single-flights concurrent loads into one vendor call', async () => {
    let resolveDockets!: (value: unknown) => void
    mocks.fetchKitchenDockets.mockReturnValue(
      new Promise((resolve) => {
        resolveDockets = resolve
      }),
    )

    const first = loadKitchenDockets({ ...baseInput, now: () => nowMs })
    const second = loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    resolveDockets([{ transactionId: 1, lines: [] }])
    const results = await Promise.all([first, second])
    const plainDocket = {
      transactionId: 1,
      source: 'OPEN_TABLE',
      transactionKey: '1',
      held: false,
      heldAt: null,
      heldById: null,
      heldByName: null,
      lines: [],
    }
    expect(results.map((r) => r.dockets)).toEqual([[plainDocket], [plainDocket]])
  })

  it('force (manual refresh) bypasses both caches', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    const forced = await loadKitchenDockets({ ...baseInput, force: true, now: () => nowMs })
    expect(forced.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('health failure yields UNKNOWN freshness but still returns dockets', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toMatchObject([{ transactionId: 9001, tableNumber: 12, lines: [] }])
    expect(result.freshness).toMatchObject({ level: 'UNKNOWN', vendorState: null })
  })

  it('does not cache a resolved probe failure for the 10 s health TTL', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    // Dockets cache expires at 4 s; the failed probe was not cached, so it retries.
    advance(4_001)
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('a throwing health probe never fails the dockets read', async () => {
    mocks.fetchSwiftPosProbe.mockRejectedValue(new Error('probe broke'))
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toHaveLength(1)
    expect(result.freshness.level).toBe('UNKNOWN')
  })

  it('maps a stale tabletracking source to STALE while dockets still return', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T11:59:00Z',
        ok: false,
        sources: [{ name: 'tabletracking', state: 'stale' }],
      },
    })
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.freshness.level).toBe('STALE')
    expect(result.dockets).toHaveLength(1)
  })

  it('never caches a thrown vendor error and reset clears the cache', async () => {
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('connection refused'))
    await expect(loadKitchenDockets({ ...baseInput, now: () => nowMs })).rejects.toThrow(
      'connection refused',
    )
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)

    resetSwiftPosDocketCache()
    const third = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(third.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(3)
  })
})

function straightReceipt(overrides: Record<string, unknown> = {}) {
  return {
    transactionId: 501,
    transactionKey: '501',
    source: 'STRAIGHT' as const,
    tableNumber: 0,
    tableName: '',
    booking: '',
    covers: 0,
    clerk: 'JANE',
    terminal: 'REG 1',
    opened: '2026-12-15 11:55:00',
    receiptNumber: 12,
    lines: [
      {
        detailId: 1,
        lineKey: '1',
        addedAt: '2026-12-15 11:55:00',
        inventoryCode: 'COFFEE',
        description: 'FLAT WHITE',
        quantity: 1,
        value: 6,
        seat: null,
        clerk: 3,
        printGroup: 'DRINKS',
        pluText: '',
        system: false,
        instruction: false,
      },
    ],
    ...overrides,
  }
}

describe('loadKitchenDockets dual feed (#396)', () => {
  it('fetches open-table and paid dockets and normalises the straight feed', async () => {
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [
        straightReceipt({
          lines: [
            {
              detailId: 1,
              lineKey: '1',
              addedAt: '2026-12-15 11:55:00',
              inventoryCode: 'COFFEE',
              description: 'FLAT WHITE',
              quantity: 1,
              value: 6,
              seat: null,
              clerk: 3,
              printGroup: 'DRINKS',
              pluText: '',
              system: false,
              instruction: false,
            },
          ],
        }),
      ],
      clearedBefore: '2026-12-15 11:00:00',
      truncated: true,
      pages: 2,
      total: 120,
    })

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })

    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(
      CONNECTION,
      expect.any(String),
      expect.any(String),
    )
    expect(mocks.fetchPaidDockets).toHaveBeenCalledWith(
      CONNECTION,
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ signal: expect.anything() }),
    )
    expect(result.dockets[0]).toMatchObject({ source: 'OPEN_TABLE', transactionKey: '9001' })
    expect(result.straightDockets).toHaveLength(1)
    expect(result.straightDockets[0]).toMatchObject({
      transactionId: 501,
      transactionKey: '501',
      source: 'STRAIGHT',
      tableNumber: 0,
    })
    expect(result.straightDockets[0].lines[0]).toMatchObject({
      lineKey: '1',
      status: 'PENDING',
    })
    expect(result.straight).toMatchObject({
      available: true,
      error: null,
      truncated: true,
      clearedBefore: '2026-12-15 11:00:00',
    })
  })

  it('caps ALL LINES for paid receipts to 24 h while open dockets stay all open', async () => {
    await loadKitchenDockets({ ...baseInput, minutes: 0, timezone: 'UTC', now: () => nowMs })

    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(CONNECTION, null, '2026-12-15 12:00')
    expect(mocks.fetchPaidDockets).toHaveBeenCalledWith(
      CONNECTION,
      '2026-12-14 12:00',
      '2026-12-15 12:00',
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('runs open dockets, paid paging and the health probe concurrently (#415)', async () => {
    let resolveOpen!: (value: unknown) => void
    mocks.fetchKitchenDockets.mockReturnValue(
      new Promise((resolve) => {
        resolveOpen = resolve
      }),
    )

    const pending = loadKitchenDockets({ ...baseInput, now: () => nowMs })
    // All three vendor reads have started before the open feed resolves.
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    resolveOpen([{ transactionId: 9001, tableNumber: 12, lines: [] }])
    const result = await pending
    expect(result.dockets).toHaveLength(1)
  })

  it('still rejects and skips the cache when the open feed fails while paid/health settle (#415)', async () => {
    mocks.fetchKitchenDockets.mockRejectedValue(new Error('open feed exploded'))

    await expect(loadKitchenDockets({ ...baseInput, now: () => nowMs })).rejects.toThrow(
      'open feed exploded',
    )
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    // Not cached: the next call retries the vendor.
    mocks.fetchKitchenDockets.mockResolvedValue([{ transactionId: 9001, tableNumber: 12, lines: [] }])
    const next = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(next.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })

  it('soft-fails the paid source on a 500/404 and still returns open dockets', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      { transactionId: 9001, tableNumber: 12, lines: [] },
    ])
    mocks.fetchPaidDockets.mockRejectedValue(new Error('paid source exploded'))

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })

    expect(result.dockets).toHaveLength(1)
    expect(result.straightDockets).toEqual([])
    expect(result.straight).toMatchObject({
      available: false,
      error: 'paid source exploded',
      truncated: false,
      clearedBefore: null,
    })
  })

  it('reports AUTH FAILED when the paid endpoint rejects with an auth error', async () => {
    const { SwiftPosHttpError } = await import('@/lib/swiftpos.server')
    mocks.fetchPaidDockets.mockRejectedValue(new SwiftPosHttpError(403, 'forbidden', 'SCOPE_DENIED'))

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.straight.available).toBe(false)
    expect(result.straight.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
  })

  it('merges line states AFTER the vendor cache so a bump is visible on the next poll', async () => {
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [straightReceipt()],
      clearedBefore: null,
      truncated: false,
      pages: 1,
      total: 1,
    })

    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(first.cached).toBe(false)
    expect(first.straightDockets[0].lines[0]).toMatchObject({
      lineKey: '1',
      status: 'PENDING',
      statusAt: null,
      statusByName: null,
    })

    const statusAt = new Date(nowMs).toISOString()
    mocks.loadDocketLineStates.mockResolvedValue(
      new Map([
        [
          'STRAIGHT:501:1',
          {
            status: 'READY',
            statusAt,
            statusById: 'staff-1',
            statusByName: 'JANE COOK',
          },
        ],
      ]),
    )
    advance(1_000)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })

    expect(second.cached).toBe(true)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchPaidDockets).toHaveBeenCalledTimes(1)
    expect(mocks.loadDocketLineStates).toHaveBeenCalledTimes(2)
    expect(second.straightDockets[0].lines[0]).toMatchObject({
      status: 'READY',
      statusAt,
      statusById: 'staff-1',
      statusByName: 'JANE COOK',
    })
  })

  it('merges line holds and whole-ticket holds after the vendor cache (#464)', async () => {
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [straightReceipt()],
      clearedBefore: null,
      truncated: false,
      pages: 1,
      total: 1,
    })
    const heldAt = new Date(nowMs).toISOString()
    mocks.loadDocketLineStates.mockResolvedValue(
      new Map([
        [
          'STRAIGHT:501:1',
          {
            status: 'PENDING',
            statusAt: null,
            statusById: null,
            statusByName: null,
            held: true,
            heldAt,
            heldById: 'staff-2',
            heldByName: 'SAM CHEF',
          },
        ],
      ]),
    )
    mocks.loadDocketTicketHolds.mockResolvedValue(
      new Map([
        ['STRAIGHT:501', { heldAt, heldById: 'staff-2', heldByName: 'SAM CHEF' }],
      ]),
    )

    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(first.straightDockets[0]).toMatchObject({
      held: true,
      heldAt,
      heldById: 'staff-2',
      heldByName: 'SAM CHEF',
    })
    expect(first.straightDockets[0].lines[0]).toMatchObject({
      status: 'PENDING',
      held: true,
      heldAt,
      heldById: 'staff-2',
      heldByName: 'SAM CHEF',
    })
    // Untouched open dockets default to not held.
    expect(first.dockets[0]).toMatchObject({ held: false, heldAt: null, heldByName: null })

    // Holds are re-read after the cache like the line states.
    mocks.loadDocketLineStates.mockResolvedValue(new Map())
    mocks.loadDocketTicketHolds.mockResolvedValue(new Map())
    advance(1_000)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(true)
    expect(mocks.loadDocketTicketHolds).toHaveBeenCalledTimes(2)
    expect(second.straightDockets[0]).toMatchObject({ held: false, heldAt: null })
    expect(second.straightDockets[0].lines[0]).toMatchObject({ held: false, heldAt: null })
  })

  it('keeps a completed straight ticket in straightDockets so the client can show it under DONE for undo (#415)', async () => {
    const ticket = straightReceipt({
      lines: [
        {
          detailId: 1,
          lineKey: '1',
          addedAt: '2026-12-15 11:55:00',
          inventoryCode: 'COFFEE',
          description: 'FLAT WHITE',
          quantity: 1,
          value: 6,
          seat: null,
          clerk: 3,
          printGroup: 'DRINKS',
          pluText: '',
          system: false,
          instruction: false,
        },
        {
          detailId: 2,
          lineKey: '2',
          addedAt: '2026-12-15 11:55:00',
          inventoryCode: '',
          description: 'NO SUGAR',
          quantity: 0,
          value: 0,
          seat: null,
          clerk: 3,
          printGroup: 'DRINKS',
          pluText: '',
          system: false,
          instruction: true,
        },
      ],
    })
    mocks.fetchPaidDockets.mockResolvedValue({
      rows: [ticket],
      clearedBefore: null,
      truncated: false,
      pages: 1,
      total: 1,
    })
    mocks.loadDocketLineStates.mockResolvedValue(
      new Map([
        ['STRAIGHT:501:1', { status: 'SERVED', statusAt: new Date(nowMs).toISOString(), statusById: null, statusByName: null }],
        ['STRAIGHT:501:2', { status: 'PENDING', statusAt: null, statusById: null, statusByName: null }],
      ]),
    )

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.straight.available).toBe(true)
    expect(result.straightDockets).toHaveLength(1)
    expect(result.straightDockets[0]).toMatchObject({
      transactionKey: '501',
      source: 'STRAIGHT',
    })
    expect(result.straightDockets[0].lines[0]).toMatchObject({ status: 'SERVED' })
    expect(result.straightDockets[0].lines[1]).toMatchObject({
      instruction: true,
      status: 'PENDING',
    })
  })

  it('keeps an open-table ticket even when every dish line is SERVED', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          { detailId: 1, addedAt: '2026-12-15 11:55:00', inventoryCode: 'STEAK', description: 'STEAK', quantity: 1, value: 30, seat: 1, clerk: 1, printGroup: 'GRILL', pluText: '', system: false, instruction: false },
        ],
      },
    ])
    mocks.loadDocketLineStates.mockResolvedValue(
      new Map([
        ['OPEN_TABLE:9001:1', { status: 'SERVED', statusAt: new Date(nowMs).toISOString(), statusById: null, statusByName: null }],
      ]),
    )

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toHaveLength(1)
    expect(result.dockets[0].lines[0]).toMatchObject({ status: 'SERVED' })
  })

  it('loads the dietary map for visible docket codes and tolerates local DB failures', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          { detailId: 1, addedAt: '2026-12-15 11:55:00', inventoryCode: 'STEAK', description: 'STEAK', quantity: 1, value: 30, seat: 1, clerk: 1, printGroup: 'GRILL', pluText: '', system: false, instruction: false },
        ],
      },
    ])
    mocks.loadDocketDietaryMap.mockResolvedValue({ STEAK: ['GLUTEN', 'MILK'] })

    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.loadDocketDietaryMap).toHaveBeenCalledWith('A', ['STEAK'])
    expect(result.dietary).toEqual({ STEAK: ['GLUTEN', 'MILK'] })

    resetSwiftPosDocketCache()
    mocks.loadDocketLineStates.mockRejectedValue(new Error('state db down'))
    mocks.loadDocketDietaryMap.mockRejectedValue(new Error('dietary db down'))
    const degraded = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(degraded.dockets).toHaveLength(1)
    expect(degraded.dockets[0].lines[0]).toMatchObject({ status: 'PENDING' })
    expect(degraded.dietary).toEqual({})
  })

  it('loads the composition map post-cache and tolerates local DB failures (#467 PR4)', async () => {
    mocks.loadKvsCompositionMap.mockResolvedValue({
      STEAK: {
        role: 'PARENT',
        productName: 'STEAK',
        choiceName: null,
        parent: null,
      },
    })

    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.loadKvsCompositionMap).toHaveBeenCalledWith('A')
    expect(first.cached).toBe(false)
    expect(first.composition).toMatchObject({
      STEAK: { role: 'PARENT', productName: 'STEAK' },
    })

    // Re-read after the vendor cache so option edits land on the next poll.
    advance(1_000)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(true)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.loadKvsCompositionMap).toHaveBeenCalledTimes(2)

    resetSwiftPosDocketCache()
    mocks.loadKvsCompositionMap.mockRejectedValue(new Error('composition db down'))
    const degraded = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(degraded.dockets).toHaveLength(1)
    expect(degraded.composition).toEqual({})
  })

  it('resolves HOSPO print groups post-cache and returns printGroups + per-line printGroupId (#630)', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      {
        transactionId: 9001,
        tableNumber: 12,
        lines: [
          {
            detailId: 1,
            addedAt: '2026-12-15 11:55:00',
            inventoryCode: 'STEAK',
            description: 'STEAK',
            quantity: 1,
            value: 30,
            seat: 1,
            clerk: 1,
            printGroup: 'Wrong Label',
            printGroupNumber: 18,
            instruction: false,
          },
          {
            detailId: 2,
            addedAt: '2026-12-15 11:55:00',
            inventoryCode: '',
            description: 'NO SAUCE',
            quantity: 0,
            value: 0,
            seat: null,
            clerk: 1,
            printGroup: 'Global Instructions',
            printGroupNumber: 20,
            instruction: true,
          },
        ],
      },
    ])
    mocks.loadDocketPrintGroupResolution.mockResolvedValueOnce({
      printGroups: [
        { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
      ],
      context: {
        groups: [{ id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1 }],
        categories: [
          {
            categoryKey: '#3',
            printGroupId: 'g-grill',
            swiftPosCategoryNumber: 3,
          },
        ],
        products: [{ inventoryCode: 'STEAK', category: 'Mains', categoryNumber: 3 }],
      },
    })

    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(first.cached).toBe(false)
    expect(first.printGroups).toEqual([
      { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
    ])
    expect(first.dockets[0].lines[0].printGroupId).toBe('g-grill')
    expect(first.dockets[0].lines[1].printGroupId).toBe('g-grill')
    expect(mocks.loadDocketPrintGroupResolution).toHaveBeenCalledTimes(1)

    // Within the ~4 s vendor cache a changed local mapping is resolved again.
    advance(1_000)
    mocks.loadDocketPrintGroupResolution.mockResolvedValueOnce({
      printGroups: [],
      context: { groups: [], categories: [], products: [] },
    })
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(true)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.loadDocketPrintGroupResolution).toHaveBeenCalledTimes(2)
    expect(second.printGroups).toEqual([])
    expect(second.dockets[0].lines[0].printGroupId).toBeNull()
  })

  it('keeps the live pass working when print-group resolution fails (#630 best-effort)', async () => {
    mocks.loadDocketPrintGroupResolution.mockRejectedValue(new Error('print groups db down'))
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toHaveLength(1)
    expect(result.printGroups).toEqual([])
  })
})
