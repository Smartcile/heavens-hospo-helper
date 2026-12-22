import { afterEach, describe, expect, it, vi } from 'vitest'
import { SwiftPosHttpError, fetchGiftCardActivity } from './swiftpos.server'

function mockResponse(body: unknown, status = 200): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERROR',
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => text,
  } as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fetchGiftCardActivity (#595, contract §5.11)', () => {
  it('sends a GET with unqualified local from/to, narrow filters, cursor and clamped limit', async () => {
    const fetchMock = vi.fn(async () =>
      mockResponse({
        source: 'sqlserver',
        limit: 500,
        hasMore: false,
        nextCursor: null,
        rows: [],
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const page = await fetchGiftCardActivity('http://swift.local/prefix', {
      from: '2026-11-30T05:00:00',
      to: '2026-11-30T23:59:59',
      product: ['GIFTCARD', 'GIFTCARD-50'],
      cursor: '9007199254740993',
      limit: 9999,
    })

    expect(page).toEqual({
      source: 'sqlserver',
      limit: 500,
      hasMore: false,
      nextCursor: null,
      rows: [],
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(
      'http://swift.local/prefix/api/gift-card-activity',
    )
    expect(parsed.searchParams.get('from')).toBe('2026-11-30T05:00:00')
    expect(parsed.searchParams.get('to')).toBe('2026-11-30T23:59:59')
    expect(parsed.searchParams.get('product')).toBe('GIFTCARD,GIFTCARD-50')
    expect(parsed.searchParams.get('cursor')).toBe('9007199254740993')
    expect(parsed.searchParams.get('limit')).toBe('500')
    expect(parsed.searchParams.has('media')).toBe(false)
    expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(JSON.stringify(init?.headers ?? {})).not.toContain('Bearer')
  })

  it('omits empty product/media lists and sends media for the redemption stream', async () => {
    const fetchMock = vi.fn(async () =>
      mockResponse({ source: 'postgres', limit: 100, hasMore: false, nextCursor: null, rows: [] }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await fetchGiftCardActivity(
      { baseUrl: 'http://swift.local', authMode: 'TOKEN', authToken: 'secret-token' },
      { product: [], media: ['30', '31'], masterGroup: '5' },
    )

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.searchParams.has('product')).toBe(false)
    expect(parsed.searchParams.get('media')).toBe('30,31')
    expect(parsed.searchParams.get('masterGroup')).toBe('5')
    expect(parsed.searchParams.get('limit')).toBe('100')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer secret-token')
    expect(url).not.toContain('secret-token')
  })

  it('surfaces 404 / 403 / 500 as SwiftPosHttpError instead of an empty result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => mockResponse({}, 404)))
    await expect(fetchGiftCardActivity('http://swift.local')).rejects.toMatchObject({
      name: 'SwiftPosHttpError',
      status: 404,
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockResponse({ error: 'SCOPE_DENIED' }, 403)),
    )
    await expect(fetchGiftCardActivity('http://swift.local')).rejects.toMatchObject({
      status: 403,
      authCode: 'SCOPE_DENIED',
    })

    vi.stubGlobal('fetch', vi.fn(async () => mockResponse('', 500)))
    try {
      await fetchGiftCardActivity('http://swift.local')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(SwiftPosHttpError)
      expect((error as SwiftPosHttpError).status).toBe(500)
    }
  })

  it('throws SyntaxError on a 200 response whose envelope is unrecognised', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => mockResponse({ source: 'sqlserver' })))
    await expect(fetchGiftCardActivity('http://swift.local')).rejects.toBeInstanceOf(SyntaxError)
  })
})
