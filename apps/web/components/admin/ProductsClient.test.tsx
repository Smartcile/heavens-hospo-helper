import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { ProductsClient } from '@/components/admin/ProductsClient'
import type { ProductCard } from '@/lib/products'

function product(over: Partial<ProductCard> & Pick<ProductCard, 'id' | 'kind' | 'name'>): ProductCard {
  return {
    isActive: true,
    categoryName: null,
    unit: null,
    stockOnHand: null,
    supplier: null,
    keg: null,
    collectionPartner: null,
    costPrice: null,
    yieldQty: null,
    yieldUnit: null,
    stockedRecipe: null,
    price: null,
    variations: [],
    swiftPosId: null,
    isShared: false,
    sharedFromVenueId: null,
    sharedFromVenueName: null,
    build: null,
    serves: [],
    optionGroups: [],
    posCodes: [],
    usedIn: { recipeLines: [], serves: [], optionChoices: [], menus: [], products: [] },
    usageCounts: { recipeLines: 0, serves: 0, optionChoices: 0, menus: 0, products: 0 },
    ...over,
  }
}

const PRODUCTS: ProductCard[] = [
  product({
    id: 'i-flour',
    kind: 'PURCHASED',
    name: 'FLOUR',
    categoryName: 'DRY GOODS',
    unit: 'KG',
    stockOnHand: { qty: 7.5, unit: 'KG', source: 'LEDGER' },
    supplier: { id: 'sup1', name: 'BIDFOOD' },
    keg: { sizeLitres: 50, brand: 'ASAHI' },
    collectionPartner: 'KEGSTAR',
    usedIn: {
      recipeLines: [
        { id: 'rl-bun', recipeId: 'r-burger', recipeName: 'BURGER BUILD', qty: 0.15, uomName: 'KG' },
      ],
      serves: [],
      optionChoices: [
        {
          id: 'c1',
          menuItemId: 'm-burger',
          menuItemName: 'BEEF BURGER',
          groupName: 'SIDE',
          choiceName: 'WITH FRIES',
          action: 'ADD',
          swiftPosCode: 'FRIES',
        },
      ],
      menus: [{ menuId: 'menu1', menuName: 'LUNCH', lineName: 'FLOUR', legacyStockLine: true }],
      products: [],
    },
    posCodes: [{ code: 'FRIES', source: 'OPTION', label: 'BEEF BURGER · WITH FRIES' }],
    usageCounts: { recipeLines: 1, serves: 0, optionChoices: 1, menus: 1, products: 0 },
  }),
  product({
    id: 'r-aioli',
    kind: 'MADE',
    name: 'AIOLI',
    categoryName: 'MADE / PREP',
    unit: 'G',
    yieldQty: 500,
    yieldUnit: 'G',
    stockedRecipe: { itemId: 'i-aioli-stock', itemName: 'AIOLI' },
    stockOnHand: { qty: 250, unit: 'G', source: 'LEDGER' },
    build: { recipeId: 'r-aioli', recipeName: 'AIOLI', yieldQty: 500, yieldUnit: 'G', lines: [] },
    usedIn: {
      recipeLines: [],
      serves: [],
      optionChoices: [],
      menus: [],
      products: [{ id: 'm-aioli', name: 'AIOLI SIDE', swiftPosId: null }],
    },
    usageCounts: { recipeLines: 0, serves: 0, optionChoices: 0, menus: 0, products: 1 },
  }),
  product({
    id: 'm-burger',
    kind: 'SOLD',
    name: 'BEEF BURGER',
    price: 24,
    swiftPosId: 'BURG01',
    variations: [{ label: 'SINGLE', price: 24 }],
    supplier: { id: 'sup1', name: 'BIDFOOD' },
    stockOnHand: { qty: 24, unit: 'EA', source: 'TOTAL' },
    build: {
      recipeId: 'r-burger',
      recipeName: 'BURGER BUILD',
      yieldQty: 1,
      yieldUnit: 'EA',
      lines: [
        {
          id: 'rl-bun',
          kind: 'STOCK',
          targetId: 'i-flour',
          name: 'FLOUR',
          qty: 0.15,
          uomName: 'KG',
          notes: null,
        },
        {
          id: 'rl-aioli',
          kind: 'RECIPE',
          targetId: 'r-aioli',
          name: 'AIOLI',
          qty: 20,
          uomName: 'G',
          notes: null,
        },
      ],
    },
    serves: [
      {
        id: 'sv1',
        label: 'GLASS',
        method: 'WINE',
        qty: 150,
        uomName: 'ML',
        targetKind: 'STOCK',
        targetId: 'i-bottle',
        targetName: 'SAUV BLANC',
        swiftPosId: 'WINE-GL',
        price: 12.5,
        pricePeriods: [
          { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
        ],
      },
    ],
    optionGroups: [
      {
        id: 'og1',
        name: 'SIDE',
        minSelect: 0,
        maxSelect: 1,
        choices: [
          {
            id: 'c1',
            groupId: 'og1',
            groupName: 'SIDE',
            name: 'WITH FRIES',
            action: 'ADD',
            priceDelta: 6,
            swiftPosCode: 'FRIES',
            isDefault: false,
            targetKind: 'STOCK',
            targetId: 'i-flour',
            targetName: 'FLOUR',
          },
          {
            id: 'c2',
            groupId: 'og1',
            groupName: 'SIDE',
            name: 'NO ONION',
            action: 'REMOVE',
            priceDelta: -1,
            swiftPosCode: 'NOONION',
            isDefault: false,
            targetKind: 'STOCK',
            targetId: 'i-flour',
            targetName: 'FLOUR',
          },
        ],
      },
    ],
    posCodes: [
      { code: 'BURG01', source: 'PRODUCT', label: 'PRODUCT' },
      { code: 'WINE-GL', source: 'SERVE', label: 'SERVE GLASS' },
      { code: 'FRIES', source: 'OPTION', label: 'SIDE / WITH FRIES' },
      { code: 'NOONION', source: 'OPTION', label: 'SIDE / NO ONION' },
    ],
    usedIn: {
      recipeLines: [],
      serves: [],
      optionChoices: [],
      menus: [{ menuId: 'menu1', menuName: 'LUNCH', lineName: 'BEEF BURGER', legacyStockLine: false }],
      products: [],
    },
    usageCounts: { recipeLines: 0, serves: 1, optionChoices: 2, menus: 1, products: 0 },
  }),
  product({
    id: 'm-pie',
    kind: 'SOLD',
    name: 'SHARED PIE',
    price: 18,
    isShared: true,
    sharedFromVenueId: 'v2',
    sharedFromVenueName: 'OTHER VENUE',
    swiftPosId: 'PIE01',
  }),
]

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function mockFetch(products: ProductCard[] = PRODUCTS) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/admin/products')) return json({ venueId: 'v1', products })
    if (url.startsWith('/api/admin/menu-items/m-burger/serves')) return json([])
    if (url.startsWith('/api/admin/menu-items/m-burger/options/targets')) {
      return json({ menuItems: [], recipes: [], inventoryItems: [], uoms: [] })
    }
    if (url.startsWith('/api/admin/menu-items/m-burger/options')) return json([])
    return json([])
  })
}

describe('ProductsClient (#666 Phase 4)', () => {
  beforeEach(() => {
    mockFetch()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('loads the catalogue for the active venue and renders all three kinds', async () => {
    const fetchMock = vi.mocked(global.fetch)
    render(<ProductsClient sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByRole('heading', { name: 'PRODUCTS' })).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/products?venueId=v1')
    for (const name of ['FLOUR', 'AIOLI', 'BEEF BURGER', 'SHARED PIE']) {
      expect(screen.getByRole('heading', { name })).toBeTruthy()
    }
    expect(screen.getByText('4 OF 4')).toBeTruthy()
  })

  it('filters ALL / PURCHASED / MADE / SOLD', async () => {
    render(<ProductsClient sessionVenueId="v1" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    fireEvent.click(screen.getByRole('button', { name: 'MADE' }))
    expect(screen.getByRole('heading', { name: 'AIOLI' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'FLOUR' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'BEEF BURGER' })).toBeNull()
    expect(screen.getByText('1 OF 4')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'PURCHASED' }))
    expect(screen.getByRole('heading', { name: 'FLOUR' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'AIOLI' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'SOLD' }))
    expect(screen.getByRole('heading', { name: 'BEEF BURGER' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'SHARED PIE' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'FLOUR' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(screen.getByText('4 OF 4')).toBeTruthy()
  })

  it('searches by name and POS code', async () => {
    render(<ProductsClient sessionVenueId="v1" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    const search = screen.getByPlaceholderText('SEARCH NAME OR POS CODE...')
    fireEvent.change(search, { target: { value: 'WINE-GL' } })
    expect(screen.getByRole('heading', { name: 'BEEF BURGER' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'FLOUR' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'SHARED PIE' })).toBeNull()
    expect(screen.getByText('1 OF 4')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'aioli' } })
    expect(screen.getByRole('heading', { name: 'AIOLI' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'BEEF BURGER' })).toBeNull()

    fireEvent.change(search, { target: { value: 'NOPE' } })
    expect(screen.getByText('NO PRODUCTS MATCH THIS FILTER.')).toBeTruthy()
  })

  it('shows build, used-in, POS codes, prices, stock and supplier on cards', async () => {
    render(<ProductsClient sessionVenueId="v1" venueTimezone="UTC" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    const flour = screen.getByTestId('product-card-purchased-i-flour')
    expect(within(flour).getByText('7.5 KG')).toBeTruthy()
    expect(within(flour).getByText('BIDFOOD')).toBeTruthy()
    expect(within(flour).getByText(/KEG 50L/)).toBeTruthy()
    expect(within(flour).getByText(/COLLECTION KEGSTAR/)).toBeTruthy()
    expect(within(flour).getByText(/BURGER BUILD/)).toBeTruthy()
    expect(within(flour).getByText(/LUNCH/)).toBeTruthy()
    expect(within(flour).getByText(/LEGACY STOCK LINE/)).toBeTruthy()
    expect(within(flour).getAllByText(/FRIES/).length).toBeGreaterThan(0)

    const aioli = screen.getByTestId('product-card-made-r-aioli')
    expect(within(aioli).getByText(/STOCKED AS AIOLI/)).toBeTruthy()
    expect(within(aioli).getByText('250 G')).toBeTruthy()
    expect(within(aioli).getByText(/AIOLI SIDE/)).toBeTruthy()

    const burger = screen.getByTestId('product-card-sold-m-burger')
    expect(within(burger).getByText('$24.00')).toBeTruthy()
    expect(within(burger).getByText('SINGLE $24.00')).toBeTruthy()
    expect(within(burger).getByText('24 EA')).toBeTruthy()
    expect(within(burger).getByText('BIDFOOD')).toBeTruthy()
    expect(within(burger).getByText(/BURGER BUILD/)).toBeTruthy()
    expect(within(burger).getByText('FLOUR')).toBeTruthy()
    const subRecipe = within(burger).getByRole('link', { name: 'AIOLI (SUB-RECIPE)' })
    expect(subRecipe.getAttribute('href')).toBe('/admin/ops?tab=inventory&sub=recipes')
    expect(within(burger).getByText(/SERVING OPTIONS \(1\)/)).toBeTruthy()
    expect(within(burger).getByText(/GLASS · 150 ML/)).toBeTruthy()
    expect(within(burger).getByText(/WINE · SAUV BLANC/)).toBeTruthy()
    expect(within(burger).getByText(/POS WINE-GL/)).toBeTruthy()
    expect(within(burger).getByText(/\$12\.50 · HAPPY HOUR MON 16:00–18:00 \$9\.00/)).toBeTruthy()
    expect(within(burger).getByText(/MODIFIERS \/ OPTIONS \(1\)/)).toBeTruthy()
    expect(within(burger).getByText(/ADD WITH FRIES/)).toBeTruthy()
    expect(within(burger).getByText(/\+\$6\.00/)).toBeTruthy()
    expect(within(burger).getByText(/REMOVE NO ONION/)).toBeTruthy()
    expect(within(burger).getByText(/-\$1\.00/)).toBeTruthy()
    expect(within(burger).getByText(/POS NOONION/)).toBeTruthy()
    expect(within(burger).getByText('LUNCH')).toBeTruthy()
    expect(within(burger).getAllByText(/BURG01/).length).toBeGreaterThan(0)
  })

  it('shows the effective happy-hour price at venue-local now', async () => {
    // Monday 17:00 UTC — inside the Monday 16:00–18:00 HAPPY HOUR period.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-14T17:00:00.000Z'))
    render(<ProductsClient sessionVenueId="v1" venueTimezone="UTC" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    const burger = screen.getByTestId('product-card-sold-m-burger')
    expect(within(burger).getByText('NOW $9.00 · HAPPY HOUR')).toBeTruthy()
  })

  it('opens the existing serves and options editors and links to the product/recipe/item tabs', async () => {
    const fetchMock = vi.mocked(global.fetch)
    render(<ProductsClient sessionVenueId="v1" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    const burger = screen.getByTestId('product-card-sold-m-burger')
    fireEvent.click(within(burger).getByRole('button', { name: 'SERVES' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/admin/menu-items/m-burger/serves')).toBe(true),
    )
    expect(await screen.findByText('SERVES — BEEF BURGER')).toBeTruthy()

    // Close the modal and open OPTIONS.
    fireEvent.click(screen.getByRole('button', { name: '[ESC]' }))
    fireEvent.click(within(burger).getByRole('button', { name: 'OPTIONS' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/admin/menu-items/m-burger/options')).toBe(true),
    )
    expect(await screen.findByText('OPTIONS — BEEF BURGER')).toBeTruthy()

    const productLink = within(burger).getByRole('link', { name: 'EDIT PRODUCT' })
    expect(productLink.getAttribute('href')).toBe('/admin/ops?tab=inventory&sub=menu-items&product=m-burger')

    const made = screen.getByTestId('product-card-made-r-aioli')
    expect(within(made).getByRole('link', { name: 'EDIT RECIPE' }).getAttribute('href')).toBe(
      '/admin/ops?tab=inventory&sub=recipes',
    )

    const purchased = screen.getByTestId('product-card-purchased-i-flour')
    expect(within(purchased).getByRole('link', { name: 'EDIT ITEM' }).getAttribute('href')).toBe(
      '/admin/ops?tab=inventory&sub=inventory',
    )
  })

  it('keeps shared products read-only with a link to MENU ITEMS', async () => {
    render(<ProductsClient sessionVenueId="v1" />)
    await screen.findByRole('heading', { name: 'PRODUCTS' })

    const pie = screen.getByTestId('product-card-sold-m-pie')
    expect(within(pie).getByText('SHARED FROM OTHER VENUE')).toBeTruthy()
    expect(within(pie).queryByRole('button', { name: 'SERVES' })).toBeNull()
    expect(within(pie).queryByRole('button', { name: 'OPTIONS' })).toBeNull()
    expect(within(pie).getByRole('link', { name: 'OPEN IN MENU ITEMS' }).getAttribute('href')).toBe(
      '/admin/ops?tab=inventory&sub=menu-items&product=m-pie',
    )
    expect(within(pie).getByText('$18.00')).toBeTruthy()
  })
})
