import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  PRODUCT_MAX_PAGES,
  fetchClerkSales,
  fetchCoversReport,
  fetchGroupedSales,
  fetchKitchenDockets,
  fetchLookups,
  fetchMemberTypes,
  fetchMembers,
  fetchPaidDockets,
  fetchProductSales,
  fetchProducts,
  fetchPromotions,
  fetchSwiftPosProbe,
  fetchTimeClock,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
  SwiftPosHttpError,
} from '@/lib/swiftpos.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'
import type { CoversQuery } from '@/lib/swiftpos-covers'
import { PAID_DOCKETS_MAX_PAGES, PAID_DOCKETS_PAGE_SIZE } from '@/lib/swiftpos-dockets'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 200 ? 'OK' : 'Bad Request',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

afterEach(() => { vi.restoreAllMocks() })

describe('fetchProducts', () => {
  it('pages while hasMore is true (page size capped at 100)', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      const u = String(url)
      calls.push(u)
      if (u.includes('page=1')) {
        return Promise.resolve(jsonResponse({ rows: [{ InventoryCode: 'A' }], hasMore: true, total: 2 }))
      }
      return Promise.resolve(jsonResponse({ rows: [{ InventoryCode: 'B' }], hasMore: false, total: 2 }))
    }) as unknown as typeof fetch

    const result = await fetchProducts('http://swift:5080/')
    expect(result.rows.map((r) => r.inventoryCode)).toEqual(['A', 'B'])
    expect(result.total).toBe(2)
    expect(result.truncated).toBe(false)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toBe('http://swift:5080/api/products?page=1&top=100')
  })

  it('accumulates the row count when the server omits total', async () => {
    globalThis.fetch = vi.fn((url: string) => {
      const u = String(url)
      if (u.includes('page=1')) {
        return Promise.resolve(jsonResponse({ rows: [{ InventoryCode: 'A' }], hasMore: true }))
      }
      return Promise.resolve(jsonResponse({ rows: [{ InventoryCode: 'B' }], hasMore: false }))
    }) as unknown as typeof fetch

    const result = await fetchProducts('http://swift:5080')
    expect(result.total).toBe(2)
  })

  it('stops at the hard page cap and reports truncation', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(() => {
      calls++
      return Promise.resolve(jsonResponse({ rows: [{ InventoryCode: `P${calls}` }], hasMore: true, total: 99999 }))
    }) as unknown as typeof fetch

    const result = await fetchProducts('http://swift:5080')
    expect(calls).toBe(PRODUCT_MAX_PAGES)
    expect(result.truncated).toBe(true)
    expect(result.rows).toHaveLength(PRODUCT_MAX_PAGES)
  })

  it('surfaces the SwiftDOSnet error text', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(jsonResponse({ title: 'Catalog unavailable', detail: 'SQL is down' }, 503))) as unknown as typeof fetch
    await expect(fetchProducts('http://swift:5080')).rejects.toThrow(/503.*SQL is down/)
  })
})

describe('fetchProductSales', () => {
  it('sends the date range and no filter for an all-locations report', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse({ rows: [{ Key: 'A', Qty: 2 }] }))
    }) as unknown as typeof fetch

    const result = await fetchProductSales('http://swift:5080/', '2026-11-01', '2026-11-02')

    expect(result.sales.map((s) => s.inventoryCode)).toEqual(['A'])
    expect(result.truncated).toBe(false)
    const params = new URL(calls[0]).searchParams
    expect(params.get('groupBy')).toBe('product')
    expect(params.get('from')).toBe('2026-11-01')
    expect(params.get('to')).toBe('2026-11-02')
    expect(params.get('location')).toBeNull()
    expect(params.get('terminal')).toBeNull()
  })

  it('sends one location and one terminal (the vendor filter)', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse({ rows: [] }))
    }) as unknown as typeof fetch

    await fetchProductSales('http://swift:5080', '2026-11-01', '2026-11-02', {
      location: 3,
      terminal: 7,
    })

    const params = new URL(calls[0]).searchParams
    expect(params.get('location')).toBe('3')
    expect(params.get('terminal')).toBe('7')
  })

  it('sends every location when the vendor supports a repeatable parameter', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse({ rows: [] }))
    }) as unknown as typeof fetch

    await fetchProductSales('http://swift:5080', '2026-11-01', '2026-11-02', {
      locations: [1, 2],
    })

    expect(new URL(calls[0]).searchParams.getAll('location')).toEqual(['1', '2'])
  })

  it('reports the declared truncation flag', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ rows: [{ Key: 'A', Qty: 1 }], truncated: true })),
    ) as unknown as typeof fetch

    const result = await fetchProductSales('http://swift:5080', '2026-11-01', '2026-11-02')
    expect(result.truncated).toBe(true)
  })

  it('throws a typed error whose status separates auth from a per-location failure', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_REQUIRED' }, 401)),
    ) as unknown as typeof fetch

    const failure = await fetchProductSales('http://swift:5080', '2026-11-01', '2026-11-02').catch(
      (e: unknown) => e,
    )
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toMatch(/401/)
    expect(isSwiftPosAuthFailure(failure)).toBe(true)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Sales unavailable' }, 503)),
    ) as unknown as typeof fetch
    const outage = await fetchProductSales('http://swift:5080', '2026-11-01', '2026-11-02').catch(
      (e: unknown) => e,
    )
    expect(isSwiftPosAuthFailure(outage)).toBe(false)
    expect(isSwiftPosAuthFailure(new Error('network'))).toBe(false)
  })
})

describe('fetchKitchenDockets', () => {
  it('sends the wall-clock window and parses the bare array', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse([{ TransactionId: 1, TableNumber: 2, Opened: '2026-10-27 18:00:00', Lines: [] }]))
    }) as unknown as typeof fetch

    const dockets = await fetchKitchenDockets('http://swift:5080', '2026-10-27 17:00', '2026-10-27 18:00')
    expect(dockets[0]).toMatchObject({ transactionId: 1, tableNumber: 2 })
    expect(calls[0]).toContain('/api/table-tracking/kitchen-dockets?')
    const params = new URL(calls[0]).searchParams
    expect(params.get('from')).toBe('2026-10-27 17:00')
    expect(params.get('to')).toBe('2026-10-27 18:00')
  })

  it('omits from when every open line is requested', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse([]))
    }) as unknown as typeof fetch

    await fetchKitchenDockets('http://swift:5080', null, '2026-10-27 18:00')
    expect(calls[0]).not.toContain('from=')
  })

  it('surfaces the problem detail from SwiftDOSnet', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(jsonResponse({ title: 'Kitchen dockets are unavailable', detail: 'LIVE SQL OFFLINE' }, 500))) as unknown as typeof fetch
    await expect(fetchKitchenDockets('http://swift:5080', null, '2026-10-27 18:00')).rejects.toThrow(/LIVE SQL OFFLINE/)
  })
})

describe('fetchPaidDockets (#396)', () => {
  const TOKEN = 'sdos_PaidDocketsToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080/',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('GETs paid-dockets with the wall-clock window, page/limit, Bearer auth, no includeCleared and no writes', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
          hasMore: false,
          clearedBefore: '2026-12-16T09:00:00',
          rows: [
            {
              transactionNumber: 501,
              receiptNumber: 12,
              tableNumber: 0,
              lines: [
                {
                  lineCounter: 1,
                  inventoryCode: 'COFFEE',
                  description: 'FLAT WHITE',
                  quantity: 1,
                  salesInc: 6,
                },
              ],
            },
          ],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets(CONNECTION, '2026-12-16 09:00', '2026-12-16 10:00')

    expect(calls).toHaveLength(1)
    expect(calls[0].url.startsWith('http://swift:5080/api/table-tracking/paid-dockets?')).toBe(true)
    const params = new URL(calls[0].url).searchParams
    expect(params.get('from')).toBe('2026-12-16 09:00')
    expect(params.get('to')).toBe('2026-12-16 10:00')
    expect(params.get('limit')).toBe(String(PAID_DOCKETS_PAGE_SIZE))
    expect(params.get('page')).toBe('1')
    expect(params.get('includeCleared')).toBeNull()
    expect(calls[0].url).not.toContain('/clear')
    expect(calls[0].url).not.toContain('/restore')
    expect(calls[0].url).not.toContain(TOKEN)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    const method = String(calls[0].init?.method ?? 'GET').toUpperCase()
    expect(method).toBe('GET')

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ transactionKey: '501', source: 'STRAIGHT' })
    expect(result.clearedBefore).toBe('2026-12-16 09:00:00')
    expect(result.truncated).toBe(false)
    expect(result.pages).toBe(1)
  })

  it('stops paging on hasMore=false and accumulates rows across pages', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      const page = Number(new URL(String(url)).searchParams.get('page'))
      return Promise.resolve(
        jsonResponse({
          page,
          pageSize: 100,
          total: 2,
          totalValue: 12,
          totalPages: 2,
          hasMore: page < 2,
          clearedBefore: null,
          rows: [
            {
              transactionNumber: 500 + page,
              lines: [
                {
                  lineCounter: 1,
                  inventoryCode: 'COFFEE',
                  description: `ITEM ${page}`,
                  quantity: 1,
                  salesInc: 6,
                  printGroupNumber: 4,
                },
              ],
            },
          ],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00')
    expect(calls).toHaveLength(2)
    expect(calls.map((url) => new URL(url).searchParams.get('page'))).toEqual(['1', '2'])
    expect(result.rows.map((row) => row.transactionKey)).toEqual(['501', '502'])
    expect(result.total).toBe(2)
    expect(result.pages).toBe(2)
    expect(result.truncated).toBe(false)
  })

  it('stops on a page beyond the last (empty rows) while keeping total intact', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return Promise.resolve(
          jsonResponse({
            page: 1,
            pageSize: 100,
            total: 2,
            totalPages: 2,
            hasMore: true,
            rows: [
              {
                transactionNumber: 501,
                lines: [{ lineCounter: 1, description: 'COFFEE', quantity: 1, printGroupNumber: 4 }],
              },
            ],
          }),
        )
      }
      // Page beyond the last: empty rows, total intact, hasMore still true.
      return Promise.resolve(
        jsonResponse({
          page: 2,
          pageSize: 100,
          total: 2,
          totalPages: 2,
          hasMore: true,
          rows: [],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00')
    expect(calls).toBe(2)
    expect(result.rows).toHaveLength(1)
    expect(result.total).toBe(2)
    expect(result.truncated).toBe(false)
    expect(result.pages).toBe(2)
  })

  it('pages while hasMore is true and reports truncation at the bounded cap', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      const page = Number(new URL(String(url)).searchParams.get('page'))
      return Promise.resolve(
        jsonResponse({
          page,
          pageSize: 100,
          total: 99999,
          hasMore: true,
          rows: [
            {
              transactionNumber: 500 + page,
              lines: [{ lineCounter: 1, description: `ITEM ${page}`, quantity: 1 }],
            },
          ],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00')
    expect(calls).toHaveLength(PAID_DOCKETS_MAX_PAGES)
    expect(result.truncated).toBe(true)
    expect(result.pages).toBe(PAID_DOCKETS_MAX_PAGES)
    expect(result.rows).toHaveLength(PAID_DOCKETS_MAX_PAGES)
  })

  it('surfaces the SwiftDOSnet problem detail on a 500', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Paid dockets are unavailable', detail: 'SQL DOWN' }, 500)),
    ) as unknown as typeof fetch
    await expect(
      fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00'),
    ).rejects.toThrow(/SQL DOWN/)
  })

  function paidRow(transactionNumber: number, description = 'COFFEE') {
    return {
      transactionNumber,
      lines: [
        { lineCounter: 1, description, quantity: 1, salesInc: 6, printGroupNumber: 4 },
      ],
    }
  }

  it('dedupes repeated receipts and stops paging when a page yields no new keys (#415)', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(() => {
      calls += 1
      return Promise.resolve(
        jsonResponse({
          page: calls,
          pageSize: 100,
          total: 500,
          hasMore: true,
          rows: [paidRow(501)],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00')

    // Page 2 repeats page 1 (vendor ignoring `page`): stop after one repeat, not at the cap.
    expect(calls).toBe(2)
    expect(result.rows.map((row) => row.transactionKey)).toEqual(['501'])
    expect(result.pages).toBe(2)
    expect(result.truncated).toBe(false)
    expect(result.total).toBe(500)
  })

  it('skips duplicate transactionKeys across pages while keeping new receipts (#415)', async () => {
    globalThis.fetch = vi.fn((url: string) => {
      const page = Number(new URL(String(url)).searchParams.get('page'))
      return Promise.resolve(
        jsonResponse({
          page,
          pageSize: 100,
          total: 3,
          hasMore: page < 2,
          rows:
            page === 1
              ? [paidRow(501, 'A'), paidRow(501, 'A DUP'), paidRow(502, 'B')]
              : [paidRow(502, 'B AGAIN'), paidRow(503, 'C')],
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets('http://swift:5080', '2026-12-16 09:00', '2026-12-16 10:00')

    expect(result.rows.map((row) => row.transactionKey)).toEqual(['501', '502', '503'])
    expect(result.pages).toBe(2)
    expect(result.truncated).toBe(false)
  })

  it('returns collected rows truncated when the deadline signal aborts mid-paging (#415)', async () => {
    const controller = new AbortController()
    let calls = 0
    globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => {
      calls += 1
      if (calls === 1) {
        return Promise.resolve(
          jsonResponse({
            page: 1,
            pageSize: 100,
            total: 2,
            hasMore: true,
            rows: [paidRow(501)],
          }),
        )
      }
      controller.abort()
      expect((init?.signal as AbortSignal | undefined)?.aborted).toBe(true)
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
    }) as unknown as typeof fetch

    const result = await fetchPaidDockets(
      'http://swift:5080',
      '2026-12-16 09:00',
      '2026-12-16 10:00',
      { signal: controller.signal },
    )

    expect(result.rows.map((row) => row.transactionKey)).toEqual(['501'])
    expect(result.pages).toBe(1)
    expect(result.truncated).toBe(true)
  })

  it('returns no rows truncated without calling the vendor when the deadline is already aborted (#415)', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await fetchPaidDockets(
      'http://swift:5080',
      '2026-12-16 09:00',
      '2026-12-16 10:00',
      { signal: controller.signal },
    )

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.rows).toEqual([])
    expect(result.pages).toBe(0)
    expect(result.truncated).toBe(true)
  })
})

describe('fetchSwiftPosProbe', () => {
  it('returns the parsed JSON body when the optional endpoint answers', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ lastSyncAt: '2026-11-30T03:00:00Z' })),
    ) as unknown as typeof fetch

    const probe = await fetchSwiftPosProbe('http://swift:5080/', '/api/status')
    expect(probe).toEqual({ httpStatus: 200, body: { lastSyncAt: '2026-11-30T03:00:00Z' } })
  })

  it('reports a 404 as unavailable instead of throwing', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Not Found' }, 404)),
    ) as unknown as typeof fetch

    const probe = await fetchSwiftPosProbe('http://swift:5080', '/api/health')
    expect(probe).toEqual({ httpStatus: 404, body: null })
  })

  it('treats a 200 with a non-JSON body (SPA fallback) as unavailable', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: async () => '<!doctype html>',
      }),
    ) as unknown as typeof fetch

    const probe = await fetchSwiftPosProbe('http://swift:5080', '/api/health')
    expect(probe).toEqual({ httpStatus: 200, body: null })
  })

  it('never throws when the request itself fails', async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('connection refused'))) as unknown as typeof fetch

    const probe = await fetchSwiftPosProbe('http://swift:5080', '/api/health')
    expect(probe).toEqual({ httpStatus: null, body: null })
  })
})

describe('SwiftPosConnection auth', () => {
  const TOKEN = 'sdos_SecretBearerToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('injects the Bearer header on every call and never puts the token in a URL', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('/api/products')) {
        return Promise.resolve(jsonResponse({ rows: [], hasMore: false }))
      }
      return Promise.resolve(jsonResponse([]))
    }) as unknown as typeof fetch

    await fetchLookups(CONNECTION)
    await fetchProducts(CONNECTION)
    await fetchProductSales(CONNECTION, '2026-11-01', '2026-11-02')
    await fetchKitchenDockets(CONNECTION, null, '2026-11-02 18:00')
    await fetchSwiftPosProbe(CONNECTION, '/api/health')

    expect(calls).toHaveLength(5)
    for (const call of calls) {
      const headers = (call.init?.headers ?? {}) as Record<string, string>
      expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
      expect(call.url).not.toContain(TOKEN)
    }
  })

  it('sends no Authorization header for AUTH NONE (or a TOKEN mode with no token)', async () => {
    const calls: Array<{ init?: RequestInit }> = []
    globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => {
      calls.push({ init })
      return Promise.resolve(jsonResponse({}))
    }) as unknown as typeof fetch

    await fetchLookups('http://swift:5080')
    await fetchLookups({ baseUrl: 'http://swift:5080', authMode: 'TOKEN', authToken: null })

    expect((calls[0].init?.headers ?? {}) as Record<string, string>).not.toHaveProperty('Authorization')
    expect((calls[1].init?.headers ?? {}) as Record<string, string>).not.toHaveProperty('Authorization')
  })

  it('maps a 401 to a typed auth error without echoing the vendor body', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID', detail: 'token leaked in detail' }, 401)),
    ) as unknown as typeof fetch

    const failure = await fetchLookups(CONNECTION).catch((e: unknown) => e)

    expect(failure).toBeInstanceOf(SwiftPosHttpError)
    const error = failure as SwiftPosHttpError
    expect(error.authCode).toBe('AUTH_INVALID')
    expect(isSwiftPosAuthFailure(error)).toBe(true)
    expect(error.message).not.toContain('AUTH_INVALID')
    expect(error.message).not.toContain('leaked')
    expect(swiftPosFailureResponse(error)).toEqual({
      status: 502,
      body: {
        error: SWIFTPOS_AUTH_FAILED_MESSAGE,
        authFailed: true,
        vendorCode: 'AUTH_INVALID',
      },
    })
  })

  it('maps a 403 to SCOPE_DENIED', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'SCOPE_DENIED' }, 403)),
    ) as unknown as typeof fetch

    const failure = await fetchProductSales(CONNECTION, '2026-11-01', '2026-11-02').catch(
      (e: unknown) => e,
    )
    expect(failure).toBeInstanceOf(SwiftPosHttpError)
    expect((failure as SwiftPosHttpError).authCode).toBe('SCOPE_DENIED')
    expect((failure as SwiftPosHttpError).status).toBe(403)
  })

  it('keeps the vendor detail for a non-auth failure', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Sales unavailable', detail: 'SQL is down' }, 503)),
    ) as unknown as typeof fetch

    const failure = await fetchProductSales(CONNECTION, '2026-11-01', '2026-11-02').catch(
      (e: unknown) => e,
    )
    expect(isSwiftPosAuthFailure(failure)).toBe(false)
    expect((failure as Error).message).toContain('SQL is down')
    expect(swiftPosFailureResponse(failure)).toEqual({
      status: 502,
      body: { error: `COULD NOT REACH SWIFTDOSNET: ${(failure as Error).message}` },
    })
  })
})

describe('fetchClerkSales', () => {
  const CONNECTION = {
    baseUrl: 'http://swift:5080',
    authMode: 'TOKEN' as const,
    authToken: 'test-token',
  }

  it('requests groupBy=clerk for the inclusive day range and parses rows/totals', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          groupBy: 'clerk',
          rows: [{ Key: '1', Label: 'Jane', Gross: 100, Net: 86.96, Receipts: 4 }],
          totals: { gross: 100, net: 86.96, receipts: 4 },
          truncated: false,
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchClerkSales(CONNECTION, '2026-12-15', '2026-12-15')

    expect(result).toEqual({
      rows: [{ clerkId: '1', label: 'Jane', gross: 100, net: 86.96, receipts: 4 }],
      totals: { gross: 100, net: 86.96, receipts: 4 },
      truncated: false,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].url.startsWith('http://swift:5080/api/analytics/sales?')).toBe(true)
    const params = new URL(calls[0].url).searchParams
    expect(params.get('groupBy')).toBe('clerk')
    expect(params.get('from')).toBe('2026-12-15')
    expect(params.get('to')).toBe('2026-12-15')
    expect(params.get('location')).toBeNull()
    expect(params.get('terminal')).toBeNull()
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe('Bearer test-token')
  })

  it('accepts location/terminal filters and reports the declared truncation flag', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(jsonResponse({ rows: [], truncated: true }))
    }) as unknown as typeof fetch

    const result = await fetchClerkSales(CONNECTION, '2026-12-15', '2026-12-15', {
      location: 3,
      terminal: 7,
    })
    const params = new URL(calls[0]).searchParams
    expect(params.get('location')).toBe('3')
    expect(params.get('terminal')).toBe('7')
    expect(result.truncated).toBe(true)
    expect(result.totals).toBeNull()
  })

  it('maps 401 to a typed auth failure and other errors to reachability detail', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID' }, 401)),
    ) as unknown as typeof fetch
    const authFailure = await fetchClerkSales(CONNECTION, '2026-12-15', '2026-12-15').catch(
      (e: unknown) => e,
    )
    expect(authFailure).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(authFailure)).toBe(true)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Clerk report unavailable', detail: 'SQL is down' }, 503)),
    ) as unknown as typeof fetch
    const outage = await fetchClerkSales(CONNECTION, '2026-12-15', '2026-12-15').catch(
      (e: unknown) => e,
    )
    expect(isSwiftPosAuthFailure(outage)).toBe(false)
    expect((outage as Error).message).toContain('SQL is down')
  })
})

describe('fetchGroupedSales', () => {
  const TOKEN = 'sdos_GroupedSalesToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080/',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('requests groupBy=location for the inclusive day range with the auth header', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          groupBy: 'location',
          rows: [
            {
              Key: '1',
              Label: 'MAIN BAR',
              Gross: 250,
              Net: 217.39,
              Gst: 32.61,
              Receipts: 8,
              Qty: 14,
              Avg: 31.25,
            },
          ],
          totals: { Gross: 250, Net: 217.39, Gst: 32.61, Receipts: 8, Qty: 14, Avg: 31.25 },
          adjustments: { gross: 10, net: 8.7, gst: 1.3 },
          truncated: false,
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchGroupedSales(CONNECTION, {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
    })

    expect(result.groupBy).toBe('location')
    expect(result.groupByMismatch).toBe(false)
    expect(result.rows).toEqual([
      {
        key: '1',
        label: 'MAIN BAR',
        gross: 250,
        net: 217.39,
        gst: 32.61,
        receipts: 8,
        qty: 14,
        avg: 31.25,
      },
    ])
    expect(result.totals?.gross).toBe(250)
    expect(result.adjustments).toEqual({ gross: 10, net: 8.7, gst: 1.3 })
    expect(result.truncated).toBe(false)
    expect(calls).toHaveLength(1)
    const params = new URL(calls[0].url).searchParams
    expect(calls[0].url.startsWith('http://swift:5080/api/analytics/sales?')).toBe(true)
    expect(params.get('groupBy')).toBe('location')
    expect(params.get('from')).toBe('2026-12-15')
    expect(params.get('to')).toBe('2026-12-15')
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(calls[0].url).not.toContain(TOKEN)
  })

  it('sends the optional attribute map and parses the attribution echo (#552)', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(
        jsonResponse({
          groupBy: 'location',
          rows: [],
          totals: { gross: 10, net: 8.7, gst: 1.3, receipts: 1, qty: 1, avg: 10 },
          attribution: 'mastergroup',
          truncated: false,
        }),
      )
    }) as unknown as typeof fetch

    const result = await fetchGroupedSales(CONNECTION, {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
      location: 1,
      attribute: '1:1,6:2',
    })
    const params = new URL(calls[0]).searchParams
    expect(params.get('location')).toBe('1')
    expect(params.get('attribute')).toBe('1:1,6:2')
    expect(result.attribution).toBe('mastergroup')

    await fetchGroupedSales(CONNECTION, {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
      attribute: '  ',
    })
    const plain = new URL(calls[1]).searchParams
    expect(plain.has('attribute')).toBe(false)
    expect(result.groupByMismatch).toBe(false)
  })

  it('maps 401 to a typed auth failure and 5xx to reachability detail', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_REQUIRED' }, 401)),
    ) as unknown as typeof fetch
    const authFailure = await fetchGroupedSales(CONNECTION, {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
    }).catch((e: unknown) => e)
    expect(authFailure).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(authFailure)).toBe(true)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Sales unavailable', detail: 'SQL is down' }, 503)),
    ) as unknown as typeof fetch
    const outage = await fetchGroupedSales(CONNECTION, {
      groupBy: 'location',
      from: '2026-12-15',
      to: '2026-12-15',
    }).catch((e: unknown) => e)
    expect(isSwiftPosAuthFailure(outage)).toBe(false)
    expect((outage as Error).message).toContain('SQL is down')
  })
})

describe('fetchTimeClock (#397)', () => {
  const TOKEN = 'sdos_TimeClockToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080/',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('GETs /api/timeclock?from=&to= with Bearer auth and parses the envelope', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          sources: { touch: { state: 'snapshot', note: 'fallback' } },
          live: [
            {
              id: 12,
              clockingGuid: 'guid-live',
              source: 'snapshot',
              clerk: 17,
              clerkName: 'Jane Doe',
              clockOn: '2026-12-16 08:02:11',
              clockOff: null,
              breaks: [],
            },
          ],
          committed: [],
          truncated: { live: false, committed: false },
        }),
      )
    }) as unknown as typeof fetch

    const report = await fetchTimeClock(CONNECTION, '2026-12-16', '2026-12-16')

    expect(calls).toHaveLength(1)
    expect(calls[0].url.startsWith('http://swift:5080/api/timeclock?')).toBe(true)
    const params = new URL(calls[0].url).searchParams
    expect(params.get('from')).toBe('2026-12-16')
    expect(params.get('to')).toBe('2026-12-16')
    expect(calls[0].url).not.toContain(TOKEN)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(String(calls[0].init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(report.touchState).toBe('snapshot')
    expect(report.live[0]).toMatchObject({ id: '12', clerk: '17', source: 'snapshot' })
  })

  it('maps 401 to the shared auth failure and surfaces vendor problem detail on 500', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID' }, 401)),
    ) as unknown as typeof fetch
    const authFailure = await fetchTimeClock(CONNECTION, '2026-12-16', '2026-12-16').catch(
      (e: unknown) => e,
    )
    expect(authFailure).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(authFailure)).toBe(true)
    expect(swiftPosFailureResponse(authFailure).body.error).toBe(SWIFTPOS_AUTH_FAILED_MESSAGE)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse({ title: 'Time clock is unavailable', detail: 'SALES DB OFFLINE' }, 500),
      ),
    ) as unknown as typeof fetch
    await expect(fetchTimeClock(CONNECTION, '2026-12-16', '2026-12-16')).rejects.toThrow(
      /SALES DB OFFLINE/,
    )
  })
})

describe('fetchMembers (#540 Phase 1)', () => {
  const TOKEN = 'sdos_MembersToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080/',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('GETs /api/members with Bearer auth, no token in the URL, strips PII and nulls absent #85/#91 fields', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse([
          {
            memberNumber: 20260001,
            firstName: 'Alice',
            surname: 'Secret',
            membershipType: 3,
            membershipTypeDescription: 'GIFT CARD',
            membershipGroup: 1,
            membershipGroupDescription: 'GIFT CARDS',
            membershipStatus: 1,
            email: 'alice@example.com',
            mobile: '0211234567',
            homePhone: '095551234',
            address: '1 Private Road',
          },
        ]),
      )
    }) as unknown as typeof fetch

    const members = await fetchMembers(CONNECTION)

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://swift:5080/api/members')
    expect(calls[0].url).not.toContain(TOKEN)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(String(calls[0].init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
    expect(members).toEqual([
      {
        memberNumber: 20260001,
        membershipType: 3,
        membershipTypeDescription: 'GIFT CARD',
        membershipGroup: 1,
        membershipGroupDescription: 'GIFT CARDS',
        membershipStatus: 1,
        accountBalance: null,
        accountTotalSales: null,
        accountLastSale: null,
        pointsBalance: null,
      },
    ])
    const text = JSON.stringify(members)
    expect(text).not.toContain('Alice')
    expect(text).not.toContain('Secret')
    expect(text).not.toContain('alice@example.com')
    expect(text).not.toContain('0211234567')
    expect(text).not.toContain('095551234')
    expect(text).not.toContain('1 Private Road')
  })

  it('parses the additive #85/#91 fields and tolerates partial/malformed rows', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse([
          { memberNumber: 'bad' },
          null,
          {
            memberNumber: 20260002,
            membershipType: 4,
            membershipStatus: 0,
            accountBalance: 25.5,
            accountTotalSales: '100.25',
            accountLastSale: '2026-12-01T09:30:00',
            pointsBalance: '30.5',
          },
        ]),
      ),
    ) as unknown as typeof fetch

    const members = await fetchMembers('http://swift:5080')

    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({
      memberNumber: 20260002,
      membershipType: 4,
      membershipStatus: 0,
      accountBalance: 25.5,
      accountTotalSales: 100.25,
      accountLastSale: '2026-12-01T09:30:00',
      pointsBalance: 30.5,
    })
  })

  it('maps 401 to the shared auth failure and surfaces vendor problem detail on 500', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID' }, 401)),
    ) as unknown as typeof fetch
    const authFailure = await fetchMembers(CONNECTION).catch((e: unknown) => e)
    expect(authFailure).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(authFailure)).toBe(true)
    expect(swiftPosFailureResponse(authFailure).body.error).toBe(SWIFTPOS_AUTH_FAILED_MESSAGE)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse({ title: 'Members are unavailable', detail: 'LIVE SQL OFFLINE' }, 500),
      ),
    ) as unknown as typeof fetch
    await expect(fetchMembers(CONNECTION)).rejects.toThrow(/LIVE SQL OFFLINE/)
  })

  it('propagates a timeout/abort instead of returning a partial member list', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
      ),
    ) as unknown as typeof fetch

    await expect(fetchMembers(CONNECTION)).rejects.toThrow(/timeout/i)
  })

  it('throws SyntaxError on an unrecognised 200 shape and accepts items/data wrappers', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ unexpected: 'shape' })),
    ) as unknown as typeof fetch
    await expect(fetchMembers(CONNECTION)).rejects.toThrow(SyntaxError)

    for (const key of ['items', 'data']) {
      globalThis.fetch = vi.fn(() =>
        Promise.resolve(jsonResponse({ [key]: [{ memberNumber: 20260001 }] })),
      ) as unknown as typeof fetch
      const members = await fetchMembers(CONNECTION)
      expect(members.map((row) => row.memberNumber)).toEqual([20260001])
    }
  })
})

describe('fetchMemberTypes (#550)', () => {
  const TOKEN = 'sdos_MemberTypesToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080/',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('GETs /api/members/types with Bearer auth, no token in the URL and parses both lists', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          types: [
            { value: '4', text: 'Gift Cards', groupDescription: null },
            { value: '2', text: 'Member', groupDescription: 'Loyalty' },
          ],
          statuses: [],
        }),
      )
    }) as unknown as typeof fetch

    const lookups = await fetchMemberTypes(CONNECTION)

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://swift:5080/api/members/types')
    expect(calls[0].url).not.toContain(TOKEN)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(String(calls[0].init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
    expect(lookups).toEqual({
      types: [
        { value: '2', text: 'Member', groupDescription: 'Loyalty' },
        { value: '4', text: 'Gift Cards', groupDescription: null },
      ],
      statuses: [],
    })
  })

  it('tolerates PascalCase keys and malformed rows', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          Types: [
            { Value: 4, Text: 'Gift Cards', GroupDescription: 'Gift Cards' },
            { Value: '', Text: 'Blank' },
            null,
          ],
          Statuses: [{ Value: 1, Text: 'Active' }],
        }),
      ),
    ) as unknown as typeof fetch

    const lookups = await fetchMemberTypes('http://swift:5080')

    expect(lookups.types).toEqual([
      { value: '4', text: 'Gift Cards', groupDescription: 'Gift Cards' },
    ])
    expect(lookups.statuses).toEqual([{ value: '1', text: 'Active' }])
  })

  it('maps 401 to the shared auth failure without echoing the vendor body', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID', detail: 'secret' }, 401)),
    ) as unknown as typeof fetch

    const failure = await fetchMemberTypes(CONNECTION).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(failure)).toBe(true)
    expect(swiftPosFailureResponse(failure).body.error).toBe(SWIFTPOS_AUTH_FAILED_MESSAGE)
    expect((failure as Error).message).not.toContain('secret')
  })

  it('keeps a 404 distinguishable for an older build and surfaces 500 detail', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Not Found' }, 404)),
    ) as unknown as typeof fetch

    const missing = await fetchMemberTypes(CONNECTION).catch((e: unknown) => e)
    expect(missing).toBeInstanceOf(SwiftPosHttpError)
    expect((missing as SwiftPosHttpError).status).toBe(404)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse({ title: 'Member lookups are unavailable', detail: 'LIVE SQL OFFLINE' }, 500),
      ),
    ) as unknown as typeof fetch
    await expect(fetchMemberTypes(CONNECTION)).rejects.toThrow(/LIVE SQL OFFLINE/)
  })

  it('propagates a timeout/abort instead of returning empty lists', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
      ),
    ) as unknown as typeof fetch

    await expect(fetchMemberTypes(CONNECTION)).rejects.toThrow(/timeout/i)
  })
})

describe('fetchCoversReport', () => {
  const TOKEN = 'sdos_CoversBearerToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }
  const QUERY: CoversQuery = {
    from: '2026-11-01',
    to: '2026-11-30',
    groupBy: 'location',
    location: 1,
    terminal: 5,
    clerk: 2,
    table: 0,
    compareFrom: '2026-10-01',
    compareTo: '2026-10-31',
  }

  it('calls /api/analytics/covers with the shared query params, Bearer header and parsed report', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          groupBy: 'location',
          rows: [
            {
              key: '1',
              label: 'MAIN BAR',
              adultCovers: 10,
              childCovers: 2,
              covers: 12,
              receipts: 5,
              coversPerReceipt: 2.4,
              gross: 240,
              avgSpendPerCover: 20,
            },
            {
              key: '2',
              label: 'UPSTAIRS',
              adultCovers: 0,
              childCovers: 0,
              covers: 0,
              receipts: 0,
              coversPerReceipt: null,
              gross: 0,
              avgSpendPerCover: null,
            },
          ],
          totals: {
            key: 'TOTAL',
            label: 'Total',
            adultCovers: 10,
            childCovers: 2,
            covers: 12,
            receipts: 5,
            coversPerReceipt: 2.4,
            gross: 240,
            avgSpendPerCover: 20,
          },
          comparison: null,
          truncated: true,
        }),
      )
    }) as unknown as typeof fetch

    const report = await fetchCoversReport(CONNECTION, QUERY)

    expect(calls).toHaveLength(1)
    const url = new URL(calls[0].url)
    expect(url.pathname).toBe('/api/analytics/covers')
    expect(url.searchParams.get('groupBy')).toBe('location')
    expect(url.searchParams.get('from')).toBe('2026-11-01')
    expect(url.searchParams.get('to')).toBe('2026-11-30')
    expect(url.searchParams.get('location')).toBe('1')
    expect(url.searchParams.get('terminal')).toBe('5')
    expect(url.searchParams.get('clerk')).toBe('2')
    expect(url.searchParams.get('table')).toBe('0')
    expect(url.searchParams.get('compareFrom')).toBe('2026-10-01')
    expect(url.searchParams.get('compareTo')).toBe('2026-10-31')
    expect(calls[0].url).not.toContain(TOKEN)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(report.groupBy).toBe('location')
    expect(report.truncated).toBe(true)
    expect(report.rows).toHaveLength(2)
    expect(report.rows[1].coversPerReceipt).toBeNull()
    expect(report.rows[1].avgSpendPerCover).toBeNull()
    expect(report.comparison).toBeNull()
  })

  it('surfaces the vendor 400 { error } detail on the typed error', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'media is not supported for covers' }, 400)),
    ) as unknown as typeof fetch

    const failure = await fetchCoversReport(CONNECTION, QUERY).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(SwiftPosHttpError)
    expect((failure as SwiftPosHttpError).status).toBe(400)
    expect(isSwiftPosAuthFailure(failure)).toBe(false)
    expect((failure as Error).message).toContain('media is not supported for covers')
  })

  it('maps a 401 to a typed auth error without echoing the vendor body', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID', detail: 'secret detail' }, 401)),
    ) as unknown as typeof fetch

    const failure = await fetchCoversReport(CONNECTION, QUERY).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(SwiftPosHttpError)
    expect((failure as SwiftPosHttpError).authCode).toBe('AUTH_INVALID')
    expect(isSwiftPosAuthFailure(failure)).toBe(true)
    expect((failure as Error).message).not.toContain('secret detail')
    expect((failure as Error).message).not.toContain('AUTH_INVALID')
  })
})

describe('fetchPromotions (#671, contract §5.13)', () => {
  const TOKEN = 'sdos_PromotionsToken1234'
  const CONNECTION = {
    baseUrl: 'http://swift:5080',
    authMode: 'TOKEN' as const,
    authToken: TOKEN,
  }

  it('calls GET /api/promotions with the bearer header and parses all six sections', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({
          promotions: [
            { promotionId: 25, name: 'Cocktail Happy Hour', promotionType: 1, enabled: true, items: [] },
          ],
          happyHours: [],
          discounts: [{ discountId: 11, name: '10% Discount', enabled: true, discountType: 0 }],
          mixAndMatch: [],
          combos: [],
          priceLevels: [{ priceLevel: 1, displayName: 'Eatery' }],
        }),
      )
    }) as unknown as typeof fetch

    const parsed = await fetchPromotions(CONNECTION)

    expect(calls).toHaveLength(1)
    expect(calls[0].url.startsWith('http://swift:5080/api/promotions')).toBe(true)
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(calls[0].url).not.toContain(TOKEN)
    expect(parsed.valid).toBe(true)
    expect(parsed.complete).toBe(true)
    expect(parsed.counts).toMatchObject({ PROMOTION: 1, DISCOUNT: 1, PRICE_LEVEL: 1, HAPPY_HOUR: 0 })
  })

  it('maps a 404 (older build) to SwiftPosHttpError(404) and a 401 to auth', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Not Found' }, 404)),
    ) as unknown as typeof fetch
    const missing = await fetchPromotions(CONNECTION).catch((e: unknown) => e)
    expect(missing).toBeInstanceOf(SwiftPosHttpError)
    expect((missing as SwiftPosHttpError).status).toBe(404)
    expect(isSwiftPosAuthFailure(missing)).toBe(false)

    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ error: 'AUTH_INVALID' }, 401)),
    ) as unknown as typeof fetch
    const auth = await fetchPromotions(CONNECTION).catch((e: unknown) => e)
    expect(auth).toBeInstanceOf(SwiftPosHttpError)
    expect(isSwiftPosAuthFailure(auth)).toBe(true)
  })
})

describe('fetchGroupedSales discounts opt-in (#671)', () => {
  const CONNECTION = { baseUrl: 'http://swift:5080', authMode: 'NONE' as const, authToken: null }

  it('sends discounts=true only when requested and parses both blocks', async () => {
    const calls: string[] = []
    globalThis.fetch = vi.fn((url: string) => {
      calls.push(String(url))
      return Promise.resolve(
        jsonResponse({
          groupBy: 'day',
          rows: [],
          totals: { gross: 10, net: 8.7, gst: 1.3, receipts: 1, qty: 1, avg: 10 },
          discounts: [{ kind: 'mixmatch', id: 2, lines: 6, receipts: 3, amount: 45 }],
          promotionPricing: { lines: 12, actualGross: 180, standardGross: 225, discount: 45 },
        }),
      )
    }) as unknown as typeof fetch

    const withDiscounts = await fetchGroupedSales(CONNECTION, {
      groupBy: 'day',
      from: '2026-12-15',
      to: '2026-12-15',
      discounts: true,
    })
    expect(new URL(calls[0]).searchParams.get('discounts')).toBe('true')
    expect(withDiscounts.discounts).toEqual([
      { kind: 'mixmatch', id: 2, lines: 6, receipts: 3, amount: 45 },
    ])
    expect(withDiscounts.promotionPricing).toEqual({
      lines: 12,
      actualGross: 180,
      standardGross: 225,
      discount: 45,
    })

    await fetchGroupedSales(CONNECTION, {
      groupBy: 'day',
      from: '2026-12-15',
      to: '2026-12-15',
    })
    expect(new URL(calls[1]).searchParams.has('discounts')).toBe(false)
  })
})
