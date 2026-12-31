import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SupplierPortalPanel } from '@/components/admin/SupplierPortalPanel'
import type { SupplierPortalView } from '@/lib/supplier-portal'

const TOKEN_ONE = '1'.repeat(48)
const TOKEN_TWO = '2'.repeat(48)
const URL_ONE = `https://hospo.example.com/s/${TOKEN_ONE}`
const URL_TWO = `https://hospo.example.com/s/${TOKEN_TWO}`

const PREVIEW_VIEW: SupplierPortalView = {
  venueName: 'AKARANA WATERFRONT',
  supplier: {
    name: 'BIDFOOD',
    contact: 'JO',
    email: null,
    phone: null,
    repName: null,
    repRole: null,
    repEmail: null,
    repPhone: null,
  },
  terms: {
    deliveryDays: [],
    orderingDays: [],
    minimumDeliverySpend: null,
    minimumOrderQty: null,
    freightCharge: null,
    freightFreeThreshold: null,
    leadTimeDays: null,
    deliveryWindowFrom: null,
    deliveryWindowTo: null,
    deliveryMethod: null,
    orderCutoffDay: null,
    orderCutoffTime: null,
    orderingMethods: [],
    orderingUrl: null,
    orderingNotes: null,
  },
  exceptions: [],
  orders: [],
  deliveries: [],
  guide: null,
}

interface MockOptions {
  postStatus?: number
  postError?: string
  deleteStatus?: number
  deleteError?: string
  previewStatus?: number
  previewError?: string
}

function mockFetch(options: MockOptions = {}) {
  const calls: { url: string; method: string; body?: unknown; cache?: RequestCache }[] = []
  let postCount = 0
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    let body: unknown
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    calls.push({ url, method, body, cache: init?.cache })
    const json = (data: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => data }) as Response

    if (url.startsWith('/api/admin/suppliers/s1/portal-link') && method === 'POST') {
      if (options.postStatus) return json({ error: options.postError ?? 'ERR' }, options.postStatus)
      postCount += 1
      const token = postCount > 1 ? TOKEN_TWO : TOKEN_ONE
      return json({
        portalUrl: `https://hospo.example.com/s/${token}`,
        portalEnabled: true,
        portalSharedAt: '2026-12-01T10:00:00.000Z',
      })
    }
    if (url.startsWith('/api/admin/suppliers/s1/portal-link') && method === 'DELETE') {
      if (options.deleteStatus) {
        return json({ error: options.deleteError ?? 'ERR' }, options.deleteStatus)
      }
      return json({ portalUrl: null, portalEnabled: false })
    }
    if (url.startsWith('/api/admin/suppliers/s1/portal-preview')) {
      if (options.previewStatus) {
        return json({ error: options.previewError ?? 'ERR' }, options.previewStatus)
      }
      return json(PREVIEW_VIEW)
    }
    return json({})
  })
  return { spy, calls }
}

function installClipboard(writeText = vi.fn(async () => {})) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SupplierPortalPanel (#681)', () => {
  it('generates a one-time link, shows the copy hint, copies and opens it', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const writeText = installClipboard()
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    const onChanged = vi.fn()

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled={false}
        portalSharedAt={null}
        onChanged={onChanged}
      />,
    )

    expect(screen.getByText('SUPPLIER PORTAL')).toBeDefined()
    expect(screen.getByText('OFF')).toBeDefined()
    expect(screen.getByText('THE LINK IS SHOWN ONCE — COPY IT RIGHT AWAY.')).toBeDefined()
    expect(screen.queryByText('COPY LINK')).toBeNull()
    expect(screen.queryByText('REGENERATE LINK')).toBeNull()
    expect(screen.queryByText('REVOKE')).toBeNull()

    fireEvent.click(screen.getByText('GENERATE LINK'))

    await screen.findByText(URL_ONE)
    expect(confirmSpy).not.toHaveBeenCalled()
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.url).toBe('/api/admin/suppliers/s1/portal-link')
    expect(post?.body).toEqual({ venueId: 'v1' })
    expect(screen.getByText('ACTIVE')).toBeDefined()
    expect(screen.getByText('LINK GENERATED — COPY IT NOW, IT IS ONLY SHOWN ONCE')).toBeDefined()
    expect(screen.getByText('LINK GENERATED 2026-12-01')).toBeDefined()
    const open = screen.getByText('OPEN')
    expect(open.getAttribute('href')).toBe(URL_ONE)
    expect(open.getAttribute('target')).toBe('_blank')
    expect(onChanged).toHaveBeenCalled()

    fireEvent.click(screen.getByText('COPY LINK'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_ONE))
    expect(await screen.findByText('COPIED')).toBeDefined()
  })

  it('after reload shows ACTIVE without a copyable link and confirms before regenerating', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const confirmSpy = vi.fn(() => false)
    vi.stubGlobal('confirm', confirmSpy)

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled
        portalSharedAt="2026-12-01T10:00:00.000Z"
      />,
    )

    expect(screen.getByText('ACTIVE')).toBeDefined()
    expect(screen.getByText('LINK GENERATED 2026-12-01')).toBeDefined()
    expect(screen.getByText('REGENERATE TO COPY A NEW LINK.')).toBeDefined()
    expect(screen.getByText('REGENERATE LINK')).toBeDefined()
    expect(screen.getByText('REVOKE')).toBeDefined()
    expect(screen.queryByText('COPY LINK')).toBeNull()
    expect(screen.queryByText('OPEN')).toBeNull()

    fireEvent.click(screen.getByText('REGENERATE LINK'))
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByText('REGENERATE LINK'))
    await screen.findByText(URL_ONE)
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(screen.getByText('COPY LINK')).toBeDefined()
  })

  it('confirms and revokes the link, clearing the session copy', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    const onChanged = vi.fn()

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled
        portalSharedAt="2026-12-01T10:00:00.000Z"
        onChanged={onChanged}
      />,
    )

    fireEvent.click(screen.getByText('REVOKE'))
    await screen.findByText('LINK REVOKED')
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    const del = calls.find((call) => call.method === 'DELETE')
    expect(del?.url).toBe('/api/admin/suppliers/s1/portal-link?venueId=v1')
    expect(screen.getByText('OFF')).toBeDefined()
    expect(screen.queryByText('REVOKE')).toBeNull()
    expect(onChanged).toHaveBeenCalled()
  })

  it('opens the admin preview modal with the same dashboard', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled={false}
        portalSharedAt={null}
      />,
    )

    fireEvent.click(screen.getByText('PREVIEW'))

    expect(await screen.findByText('PREVIEW — THIS IS WHAT THE SUPPLIER SEES')).toBeDefined()
    expect(screen.getByText('SUPPLIER PORTAL PREVIEW')).toBeDefined()
    expect(screen.getByText('BIDFOOD')).toBeDefined()
    const preview = calls.find((call) => call.method === 'GET')
    expect(preview?.url).toBe('/api/admin/suppliers/s1/portal-preview?venueId=v1')
    expect(preview?.cache).toBe('no-store')
  })

  it('shows a preview load error inside the modal', async () => {
    const { spy } = mockFetch({ previewStatus: 404, previewError: 'Not found' })
    globalThis.fetch = spy as unknown as typeof fetch

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled={false}
        portalSharedAt={null}
      />,
    )

    fireEvent.click(screen.getByText('PREVIEW'))
    expect(await screen.findByText('NOT FOUND')).toBeDefined()
  })

  it('is permission-aware: a 403 hides the edit controls and keeps PREVIEW', async () => {
    const { spy } = mockFetch({ postStatus: 403, postError: 'Forbidden' })
    globalThis.fetch = spy as unknown as typeof fetch
    vi.stubGlobal('confirm', vi.fn(() => true))

    render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled={false}
        portalSharedAt={null}
      />,
    )

    fireEvent.click(screen.getByText('GENERATE LINK'))

    expect(await screen.findByText('FORBIDDEN')).toBeDefined()
    expect(
      screen.getByText('EDIT ACCESS REQUIRED — ASK AN ADMIN TO MANAGE THE PORTAL LINK.'),
    ).toBeDefined()
    expect(screen.queryByText('GENERATE LINK')).toBeNull()
    expect(screen.queryByText('REGENERATE LINK')).toBeNull()
    expect(screen.queryByText('REVOKE')).toBeNull()
    expect(screen.getByText('PREVIEW')).toBeDefined()
  })

  it('clears a session link when switching suppliers', async () => {
    const { spy } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    vi.stubGlobal('confirm', vi.fn(() => true))

    const { rerender } = render(
      <SupplierPortalPanel
        venueId="v1"
        supplierId="s1"
        portalEnabled={false}
        portalSharedAt={null}
      />,
    )
    fireEvent.click(screen.getByText('GENERATE LINK'))
    await screen.findByText(URL_ONE)

    await act(async () => {
      rerender(
        <SupplierPortalPanel
          venueId="v1"
          supplierId="s2"
          portalEnabled={false}
          portalSharedAt={null}
        />,
      )
    })

    expect(screen.queryByText(URL_ONE)).toBeNull()
    expect(screen.getByText('OFF')).toBeDefined()
    expect(screen.getByText('GENERATE LINK')).toBeDefined()
  })
})
