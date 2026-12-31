import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosMenuLinks } from '@/components/admin/SwiftPosMenuLinks'
import { pushToast } from '@/components/ui/Toast'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const product = (
  inventoryCode: string,
  description: string,
  category: string,
  linked: { id: string; name: string; serveId?: string; serveLabel?: string | null }[] = [],
) => ({
  inventoryCode,
  description,
  category,
  printGroupName: 'BAR',
  masterGroupName: 'BEVERAGE',
  active: true,
  discontinued: false,
  price: 12,
  linked,
})

const PAYLOAD = {
  venueName: 'DEMO',
  baseUrl: 'http://swift:5080',
  total: 4,
  truncated: false,
  rows: [
    product('TAP ASAHI', 'Asahi', 'BEER', [{ id: 'm1', name: 'ASAHI TAP' }]),
    product('BTL HEINEKEN', 'Heineken', 'BEER'),
    product('DUP', 'Duplicated', 'WINE', [{ id: 'm4', name: 'DUP ONE' }, { id: 'm5', name: 'DUP TWO' }]),
    product('UNMAPPED', 'Nothing local', 'WINE'),
  ],
  orphans: [{ code: 'GONE', items: [{ id: 'm3', name: 'GONE PRODUCT' }] }],
  duplicates: [{ code: 'DUP', items: [{ id: 'm4', name: 'DUP ONE' }, { id: 'm5', name: 'DUP TWO' }] }],
  linkedCount: 2,
  unlinkedCount: 2,
  canLink: true,
  menuItems: [
    { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'TAP ASAHI' },
    { id: 'm2', name: 'HEINEKEN', swiftPosId: null },
    { id: 'm3', name: 'GONE PRODUCT', swiftPosId: 'GONE' },
    { id: 'm4', name: 'DUP ONE', swiftPosId: 'DUP' },
    { id: 'm5', name: 'DUP TWO', swiftPosId: 'DUP' },
  ],
  import: {
    canCreateRecipe: true,
    canCreateStock: true,
    canCreateRetail: true,
    canCreateProduct: true,
    recipes: [],
    inventoryItems: [],
    categories: [
      { id: 'cat-beer', name: 'BEER', isActive: true },
      { id: 'cat-wine', name: 'WINE', isActive: true },
    ],
    uoms: [{ id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' }],
    ingredientReferences: [],
  },
}

let puts: Record<string, unknown>[] = []
let posts: { url: string; body: Record<string, unknown> }[] = []
let menuLinkGets = 0

function mockFetch(payload: typeof PAYLOAD = PAYLOAD) {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    const json = (d: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(d) })
    if (u.startsWith('/api/admin/swiftpos/menu-links') && init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)))
      return json({ ok: true })
    }
    if (init?.method === 'POST') {
      posts.push({ url: u, body: JSON.parse(String(init.body)) })
      if (u === '/api/admin/menu-items') return json({ id: 'm9' }, 201)
      if (u === '/api/admin/swiftpos/menu-links/create-recipe') {
        return json({ ok: true, recipeId: 'r1', menuItemId: 'm9' })
      }
      return json({ ok: true })
    }
    if (u === '/api/admin/menu-items/m1' && init?.method === 'PUT') {
      return json({ ok: true })
    }
    if (u === '/api/admin/menu-items/m1') {
      return json({
        tastingNotes: '',
        vintage: '',
        howToServe: '',
        swiftPosId: 'TAP ASAHI',
        ledgerCategory: 'BAIT',
        pricingMode: null,
        servesMin: null,
        servesMax: null,
        minQty: null,
        leadTimeDays: null,
      })
    }
    if (u.endsWith('/equipment') || u.startsWith('/api/admin/inventory')) return json([])
    if (u.startsWith('/api/admin/swiftpos/menu-links')) {
      menuLinkGets += 1
      return json(payload)
    }
    return json(null)
  }) as unknown as typeof fetch
}

describe('SwiftPosMenuLinks', () => {
  beforeEach(() => {
    puts = []
    posts = []
    menuLinkGets = 0
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('groups products by category, shows counts, duplicates and orphans', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)

    await waitFor(() => expect(screen.getByText('SWIFTPOS MENU LINKS')).toBeTruthy())
    expect(screen.getByText(/▾ BEER/)).toBeTruthy()
    expect(screen.getByText(/▾ WINE/)).toBeTruthy()
    expect(screen.getByText('ASAHI TAP')).toBeTruthy()
    expect(screen.getByText(/DUPLICATE ×2/)).toBeTruthy()
    expect(screen.getByText('DUPLICATE CODES (1)')).toBeTruthy()
    expect(screen.getByText('ORPHAN CODES (1)')).toBeTruthy()
    expect(screen.getAllByText(/GONE/).length).toBeGreaterThan(0)
  })

  it('links an unlinked SwiftPOS product to a local product', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN')).toBeTruthy())

    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))
    fireEvent.click(screen.getByLabelText('LINK BTL HEINEKEN'))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({ venueId: 'v1', menuItemId: 'm2', swiftPosId: 'BTL HEINEKEN' })
  })

  it('unlinks an existing code', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('UNLINK TAP ASAHI FROM ASAHI TAP')).toBeTruthy())

    fireEvent.click(screen.getByLabelText('UNLINK TAP ASAHI FROM ASAHI TAP'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({ venueId: 'v1', menuItemId: 'm1', swiftPosId: null })
  })

  it('shows the not-connected error instead of a product list', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
    })) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/SWIFTPOS NOT CONNECTED/)).toBeTruthy())
    expect(screen.queryByText('SWIFTPOS MENU LINKS')).toBeTruthy()
  })

  it('asks for a venue instead of fetching when none is selected', () => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="" />)
    expect(screen.getByText('SELECT A VENUE.')).toBeTruthy()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('hides orphans when the catalogue is truncated', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ...PAYLOAD, truncated: true, orphans: [], orphansSuppressed: true }),
    })) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByText('ORPHAN CODES (HIDDEN)')).toBeTruthy())
    expect(screen.getByText(/CATALOGUE IS TRUNCATED/)).toBeTruthy()
    expect(screen.getByText('HIDDEN.')).toBeTruthy()
  })

  it('clears the busy state when the link request fails on the network', async () => {
    const base = mockFetch()
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/admin/swiftpos/menu-links') && init?.method === 'PUT') {
        return Promise.reject(new Error('network down'))
      }
      return base(url, init)
    }) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN')).toBeTruthy())

    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))
    fireEvent.click(screen.getByLabelText('LINK BTL HEINEKEN'))

    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('COULD NOT REACH THE SERVER', 'error'))
    expect(screen.queryByText('LOADING')).toBeNull()
  })

  it('opens the bulk link modal from BULK LINK', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'BULK LINK' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'BULK LINK' }))

    expect(screen.getByRole('heading', { name: 'BULK LINK' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'SUGGEST MATCHES' })).toBeTruthy()
  })

  it('preselects a non-ambiguous suggestion with a SUGGESTED hint', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN')).toBeTruthy())

    const picker = screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN') as HTMLInputElement
    expect(picker.value).toBe('HEINEKEN')
    expect(screen.getByText('SUGGESTED')).toBeTruthy()
  })

  it('shows the unmatched products report and downloads both CSV reports', async () => {
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:csv')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      render(<SwiftPosMenuLinks venueId="v1" />)
      await waitFor(() => expect(screen.getByText(/UNMATCHED SWIFT POS PRODUCTS \(2\)/)).toBeTruthy())

      fireEvent.click(screen.getByLabelText('DOWNLOAD UNMATCHED PRODUCTS CSV'))
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob)

      fireEvent.click(screen.getByLabelText('DOWNLOAD ORPHAN CODES CSV'))
      expect(createObjectURL).toHaveBeenCalledTimes(2)
      expect(revokeObjectURL).toHaveBeenCalledTimes(2)
      expect(clickSpy).toHaveBeenCalledTimes(2)
    } finally {
      clickSpy.mockRestore()
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
      else delete (URL as unknown as Record<string, unknown>).createObjectURL
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL
    }
  })

  it('disables the orphan CSV export when the catalogue is truncated', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ...PAYLOAD, truncated: true, orphans: [], orphansSuppressed: true }),
    })) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('DOWNLOAD ORPHAN CODES CSV')).toBeTruthy())
    const button = screen.getByLabelText('DOWNLOAD ORPHAN CODES CSV') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toMatch(/TRUNCATED/)
  })

  it('opens the import modal for the currently filtered unlinked rows', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'IMPORT' })).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SEARCH SWIFTPOS PRODUCTS'), {
      target: { value: 'HEINEKEN' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT' }))

    expect(screen.getByRole('heading', { name: 'IMPORT SWIFTPOS PRODUCTS' })).toBeTruthy()
    expect(screen.getByLabelText('SELECT BTL HEINEKEN')).toBeTruthy()
    expect(screen.queryByLabelText('SELECT UNMAPPED')).toBeNull()
    expect(screen.queryByLabelText('SELECT TAP ASAHI')).toBeNull()
  })

  it('disables IMPORT when the user cannot create recipes or stock items', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        ...PAYLOAD,
        import: { ...PAYLOAD.import, canCreateRecipe: false, canCreateStock: false },
      }),
    })) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'IMPORT' })).toBeTruthy())
    expect((screen.getByRole('button', { name: 'IMPORT' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('shows CREATE PRODUCT / CREATE RECIPE on unlinked rows only (#420)', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('CREATE PRODUCT FOR BTL HEINEKEN')).toBeTruthy(),
    )
    expect(screen.getByLabelText('CREATE RECIPE FOR BTL HEINEKEN')).toBeTruthy()
    expect(screen.getByLabelText('CREATE PRODUCT FOR UNMAPPED')).toBeTruthy()
    expect(screen.getByLabelText('CREATE RECIPE FOR UNMAPPED')).toBeTruthy()
    // Linked rows only offer UNLINK.
    expect(screen.queryByLabelText('CREATE PRODUCT FOR TAP ASAHI')).toBeNull()
    expect(screen.queryByLabelText('CREATE RECIPE FOR TAP ASAHI')).toBeNull()
  })

  it('hides CREATE PRODUCT / CREATE RECIPE when the grants are missing (#420)', async () => {
    globalThis.fetch = vi.fn((url: string) => {
      if (String(url).startsWith('/api/admin/swiftpos/menu-links')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ...PAYLOAD, canLink: false }),
        })
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(null) })
    }) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN')).toBeTruthy(),
    )
    expect(screen.queryByLabelText('CREATE PRODUCT FOR BTL HEINEKEN')).toBeNull()
    expect(screen.queryByLabelText('CREATE RECIPE FOR BTL HEINEKEN')).toBeNull()
  })

  it('hides each create action when its create grant is missing (#420)', async () => {
    globalThis.fetch = vi.fn((url: string) => {
      if (String(url).startsWith('/api/admin/swiftpos/menu-links')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              ...PAYLOAD,
              import: { ...PAYLOAD.import, canCreateProduct: false, canCreateRecipe: false },
            }),
        })
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(null) })
    }) as unknown as typeof fetch

    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('LOCAL PRODUCT FOR BTL HEINEKEN')).toBeTruthy(),
    )
    expect(screen.queryByLabelText('CREATE PRODUCT FOR BTL HEINEKEN')).toBeNull()
    expect(screen.queryByLabelText('CREATE RECIPE FOR BTL HEINEKEN')).toBeNull()
  })

  it('shows PRODUCT INFO + OPEN IN MENU ITEMS per linked item and opens the product info modal (#465)', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('OPEN PRODUCT FOR TAP ASAHI — ASAHI TAP')).toBeTruthy(),
    )
    // Duplicate linked products each get their own actions.
    expect(screen.getByLabelText('OPEN PRODUCT FOR DUP — DUP ONE')).toBeTruthy()
    expect(screen.getByLabelText('OPEN PRODUCT FOR DUP — DUP TWO')).toBeTruthy()
    const link = screen.getByLabelText(
      'OPEN IN MENU ITEMS FOR TAP ASAHI — ASAHI TAP',
    ) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(
      '/admin/ops?tab=inventory&sub=menu-items&product=m1',
    )
    // Unlinked rows keep LINK / CREATE only.
    expect(screen.queryByLabelText('OPEN PRODUCT FOR BTL HEINEKEN — HEINEKEN')).toBeNull()

    fireEvent.click(screen.getByLabelText('OPEN PRODUCT FOR TAP ASAHI — ASAHI TAP'))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'PRODUCT INFO — ASAHI TAP' })).toBeTruthy(),
    )
    await waitFor(() =>
      expect((screen.getByLabelText('LEDGER CATEGORY') as HTMLInputElement).value).toBe('BAIT'),
    )
    expect(screen.getByRole('button', { name: 'SAVE' })).toBeTruthy()
  })

  it('shows a serve-coded link without an UNLINK product action (#666)', async () => {
    const payload = {
      ...PAYLOAD,
      rows: [
        product('TAP ASAHI', 'Asahi', 'BEER', [
          { id: 'm1', name: 'ASAHI TAP', serveId: 's1', serveLabel: '400ML' },
        ]),
      ],
      orphans: [],
      duplicates: [],
      linkedCount: 1,
      unlinkedCount: 0,
    }
    globalThis.fetch = mockFetch(payload) as unknown as typeof fetch
    render(<SwiftPosMenuLinks venueId="v1" />)

    await waitFor(() =>
      expect(screen.getByLabelText('OPEN PRODUCT FOR TAP ASAHI — ASAHI TAP — 400ML')).toBeTruthy(),
    )
    expect(screen.getByText('SERVE CODE — ASAHI TAP — 400ML')).toBeTruthy()
    expect(screen.queryByLabelText('UNLINK TAP ASAHI FROM ASAHI TAP — 400ML')).toBeNull()
    expect(screen.getByText('ASAHI TAP — 400ML')).toBeTruthy()
  })

  it('opens the product info modal read-only when the viewer lacks ops.menus.edit (#465)', async () => {
    globalThis.fetch = mockFetch({ ...PAYLOAD, canLink: false }) as unknown as typeof fetch
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('OPEN PRODUCT FOR TAP ASAHI — ASAHI TAP')).toBeTruthy(),
    )
    fireEvent.click(screen.getByLabelText('OPEN PRODUCT FOR TAP ASAHI — ASAHI TAP'))
    await waitFor(() => expect(screen.getByLabelText('LEDGER CATEGORY')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'SAVE' })).toBeNull()
    expect(screen.getByRole('button', { name: 'CLOSE' })).toBeTruthy()
  })

  it('opens the prefilled product modal, creates the product, toasts and reloads (#420)', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('CREATE PRODUCT FOR UNMAPPED')).toBeTruthy(),
    )
    expect(menuLinkGets).toBe(1)

    fireEvent.click(screen.getByLabelText('CREATE PRODUCT FOR UNMAPPED'))
    expect(screen.getByRole('heading', { name: 'CREATE PRODUCT — UNMAPPED' })).toBeTruthy()
    expect((screen.getByLabelText('PRODUCT NAME') as HTMLInputElement).value).toBe('NOTHING LOCAL')
    expect((screen.getByLabelText('PRICE') as HTMLInputElement).value).toBe('12')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].url).toBe('/api/admin/menu-items')
    expect(posts[0].body).toMatchObject({
      venueId: 'v1',
      swiftPosId: 'UNMAPPED',
      name: 'NOTHING LOCAL',
      price: 12,
    })
    expect(pushToast).toHaveBeenCalledWith(
      'PRODUCT CREATED & LINKED TO UNMAPPED',
      'success',
    )
    await waitFor(() => expect(menuLinkGets).toBe(2))
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'CREATE PRODUCT — UNMAPPED' })).toBeNull(),
    )
  })

  it('opens the prefilled recipe modal, creates the recipe, toasts and reloads (#420)', async () => {
    render(<SwiftPosMenuLinks venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByLabelText('CREATE RECIPE FOR UNMAPPED')).toBeTruthy(),
    )

    fireEvent.click(screen.getByLabelText('CREATE RECIPE FOR UNMAPPED'))
    expect(screen.getByRole('heading', { name: 'CREATE RECIPE — UNMAPPED' })).toBeTruthy()
    expect((screen.getByLabelText('RECIPE NAME') as HTMLInputElement).value).toBe('NOTHING LOCAL')
    expect((screen.getByLabelText('YIELD UNIT') as HTMLInputElement).value).toBe('EACH')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].url).toBe('/api/admin/swiftpos/menu-links/create-recipe')
    expect(posts[0].body).toMatchObject({
      venueId: 'v1',
      swiftPosId: 'UNMAPPED',
      name: 'NOTHING LOCAL',
      price: 12,
      yieldQty: 1,
      yieldUnitId: 'uom-each',
    })
    expect(pushToast).toHaveBeenCalledWith(
      'RECIPE CREATED & LINKED TO UNMAPPED',
      'success',
    )
    await waitFor(() => expect(menuLinkGets).toBe(2))
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'CREATE RECIPE — UNMAPPED' })).toBeNull(),
    )
  })
})
