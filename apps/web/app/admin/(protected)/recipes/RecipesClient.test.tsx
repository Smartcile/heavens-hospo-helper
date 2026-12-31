import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RecipesClient } from '@/app/admin/(protected)/recipes/RecipesClient'

const RECIPE = {
  id: 'r1',
  name: 'PIZZA DOUGH',
  yieldQty: 1,
  yieldUnitId: 'u-cup',
  yieldUnit: { id: 'u-cup', name: 'CUP' },
  instructions: null,
  prepTime: null,
  version: 1,
  isActive: true,
  lineItems: [
    {
      id: 'li1',
      qty: 2,
      uomId: 'u-cup',
      inventoryItemId: 'i-flour',
      childRecipeId: null,
      inventoryItem: { id: 'i-flour', name: 'FLOUR - 00', unit: 'EA', allergyInfo: null, densityGramsPerMl: 0.528, weightPerUnitGrams: null },
      childRecipe: null,
    },
    {
      id: 'li2',
      qty: 3,
      uomId: 'u-ea',
      inventoryItemId: 'i-eggs',
      childRecipeId: null,
      inventoryItem: { id: 'i-eggs', name: 'EGGS', unit: 'EA', allergyInfo: null, densityGramsPerMl: null, weightPerUnitGrams: null },
      childRecipe: null,
    },
  ],
  menuItem: null,
}

const UOMS = [
  { id: 'u-cup', name: 'CUP', baseUnit: 'mL', conversionRatio: 250, kind: 'VOLUME' },
  { id: 'u-ea', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
  { id: 'u-g', name: 'GRAM', baseUnit: 'g', conversionRatio: 1, kind: 'MASS' },
]

const INVENTORY = [
  { id: 'i-flour', name: 'FLOUR - 00', unit: 'KILOGRAM', densityGramsPerMl: 0.528, weightPerUnitGrams: null },
  { id: 'i-eggs', name: 'EGGS', unit: 'EACH', densityGramsPerMl: null, weightPerUnitGrams: 50 },
]

function mockFetch() {
  vi.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL) => {
    const url = String(input)
    const json = async () => {
      if (url.includes('/api/admin/recipes')) return [RECIPE]
      if (url.includes('/api/admin/uoms')) return UOMS
      if (url.includes('/api/admin/inventory/categories')) return []
      if (url.includes('/api/admin/menu-items')) return []
      if (url.includes('/api/admin/inventory')) return INVENTORY
      return []
    }
    return Promise.resolve({ ok: true, json } as Response)
  })
}

describe('RecipesClient — volume/weight display mode', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function openRecipe() {
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())
  }

  it('shows native units in VOLUME mode (default)', async () => {
    await openRecipe()
    expect(screen.getByText('×2 CUP')).toBeTruthy()
    expect(screen.getByText('×3 EACH')).toBeTruthy()
  })

  it('WEIGHT mode converts volume lines to grams via density and flags missing density', async () => {
    await openRecipe()
    fireEvent.click(screen.getByRole('button', { name: 'WEIGHT' }))
    expect(screen.getByText('×2 CUP · ≈ 264 G')).toBeTruthy() // 2 × 250 mL × 0.528
    expect(screen.getByText('×3 EACH · NO DENSITY')).toBeTruthy()
  })

  it('switching back to VOLUME restores native display', async () => {
    await openRecipe()
    fireEvent.click(screen.getByRole('button', { name: 'WEIGHT' }))
    fireEvent.click(screen.getByRole('button', { name: 'VOLUME' }))
    expect(screen.getByText('×2 CUP')).toBeTruthy()
  })

  it('opens the shared recipe importer from the header', async () => {
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /IMPORT/ }))

    await waitFor(() => expect(screen.getByText(/I'm importing recipes/)).toBeTruthy())
    expect(screen.getByText('COPY PROMPT')).toBeTruthy()
  })

  it('filters the line unit list to the ingredient\u2019s kind plus its bridges', async () => {
    await openRecipe()
    // Second line is EGGS — an EACH item with a 50 g unit weight.
    fireEvent.click(screen.getAllByText('EDIT')[1])
    await waitFor(() => expect(screen.getByText('EDIT INGREDIENT')).toBeTruthy())

    const picker = screen.getByLabelText('UNIT') as HTMLInputElement
    expect(picker.value).toBe('EACH')
    fireEvent.focus(picker)
    expect(screen.getByRole('option', { name: 'EACH' })).toBeTruthy() // EACH — the item's own kind
    expect(screen.getByRole('option', { name: 'GRAM' })).toBeTruthy() // GRAM — allowed via the 50 g unit weight
    expect(screen.queryByRole('option', { name: 'CUP' })).toBeNull() // CUP — a COUNT item can't be measured by volume here
  })

  it('filters the ingredient picker, clears it, then picks and adds a line', async () => {
    await openRecipe()
    const picker = screen.getByLabelText('SEARCH INGREDIENT OR RECIPE') as HTMLInputElement

    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'egg' } })
    expect(screen.getByRole('option', { name: 'EGGS' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'FLOUR - 00' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'EGGS' }))
    expect(picker.value).toBe('EGGS')
    expect((screen.getByLabelText('INGREDIENT UNIT') as HTMLInputElement).value).toBe('EACH')

    fireEvent.click(picker.parentElement!.querySelector('button[aria-label="CLEAR"]') as HTMLButtonElement)
    expect(picker.value).toBe('')

    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'egg' } })
    fireEvent.click(screen.getByRole('option', { name: 'EGGS' }))
    const addButtons = screen.getAllByRole('button', { name: '+ ADD' })
    fireEvent.click(addButtons[addButtons.length - 1])

    expect(screen.getByText('\u00d71 EACH')).toBeTruthy()
    expect(screen.getAllByText('EGGS')).toHaveLength(2)
  })
})

describe('RecipesClient — ALL VENUES', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('disables IMPORT and + ADD when the page passes an empty active venue', async () => {
    render(<RecipesClient role="ADMIN" sessionVenueId="home" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())

    expect((screen.getByRole('button', { name: /IMPORT/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ ADD' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('RecipesClient — add ingredient failures', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('surfaces an inventory failure in the ADD INGREDIENT modal', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/admin/inventory' && init?.method === 'POST') {
        return { ok: false, status: 400, json: async () => ({ error: 'NAME ALREADY EXISTS' }) } as Response
      }
      if (url.startsWith('/api/admin/recipes')) return { ok: true, status: 200, json: async () => [RECIPE] } as Response
      if (url.startsWith('/api/admin/uoms')) return { ok: true, status: 200, json: async () => UOMS } as Response
      if (url.startsWith('/api/admin/inventory/categories')) {
        return { ok: true, status: 200, json: async () => [{ id: 'cat1', name: 'FOOD', tab: 'FOOD' }] } as Response
      }
      if (url.startsWith('/api/admin/inventory')) return { ok: true, status: 200, json: async () => INVENTORY } as Response
      return { ok: true, status: 200, json: async () => [] } as Response
    })

    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.focus(screen.getByPlaceholderText('SEARCH INGREDIENT OR RECIPE...'))
    fireEvent.click(await screen.findByRole('button', { name: '+ ADD INGREDIENT' }))
    fireEvent.change(await screen.findByPlaceholderText('INGREDIENT NAME'), { target: { value: 'SUGAR' } })

    const categoryPicker = screen.getByLabelText('CATEGORY')
    fireEvent.focus(categoryPicker)
    fireEvent.click(screen.getByRole('option', { name: 'FOOD' }))
    const unitPicker = screen.getByLabelText('UNIT')
    fireEvent.focus(unitPicker)
    fireEvent.click(screen.getByRole('option', { name: 'EACH' }))
    fireEvent.click(screen.getByRole('button', { name: 'CREATE' }))

    expect(await screen.findByText('NAME ALREADY EXISTS')).toBeInTheDocument()
  })
})

const STOCKED_RECIPE = {
  ...RECIPE,
  stockItemId: 'i-made',
  stockItem: {
    id: 'i-made',
    name: 'PIZZA DOUGH',
    unit: 'EA',
    totalQty: 1,
    category: { id: 'c-made', name: 'MADE / PREP', tab: 'FOOD' },
    stockBalance: { qty: 7, unit: 'EA', deletedAt: null },
  },
}

const CATEGORIES = [
  { id: 'c-food', name: 'FOOD', tab: 'FOOD' },
  { id: 'c-made', name: 'MADE / PREP', tab: 'FOOD' },
]

function mockStockFetch(opts: {
  recipes?: unknown[]
  onPost?: () => Response
  onDelete?: () => Response
} = {}) {
  const calls: { url: string; init?: RequestInit }[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === '/api/admin/recipes/r1/stock-item' && init?.method === 'POST') {
      return opts.onPost ? opts.onPost() : ({ ok: true, status: 201, json: async () => ({ recipeId: 'r1', created: true }) } as Response)
    }
    if (url.startsWith('/api/admin/recipes/r1/stock-item') && init?.method === 'DELETE') {
      return opts.onDelete ? opts.onDelete() : ({ ok: true, status: 200, json: async () => ({ ok: true }) } as Response)
    }
    if (url.startsWith('/api/admin/recipes')) return { ok: true, status: 200, json: async () => opts.recipes ?? [RECIPE] } as Response
    if (url.startsWith('/api/admin/uoms')) return { ok: true, status: 200, json: async () => UOMS } as Response
    if (url.startsWith('/api/admin/inventory/categories')) return { ok: true, status: 200, json: async () => CATEGORIES } as Response
    if (url.startsWith('/api/admin/inventory')) return { ok: true, status: 200, json: async () => INVENTORY } as Response
    return { ok: true, status: 200, json: async () => [] } as Response
  })
  return calls
}

describe('RecipesClient — made stock (#666 Phase 2a)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function open(recipes: unknown[]) {
    mockStockFetch({ recipes })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())
  }

  it('shows STOCKED with the ledger balance and a backing item link', async () => {
    await open([STOCKED_RECIPE])

    expect(screen.getAllByText('STOCKED').length).toBeGreaterThan(0)
    expect(screen.getByText(/ON HAND: 7 EA/)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'PIZZA DOUGH' })
    expect(link.getAttribute('href')).toBe('/admin/ops?tab=inventory&sub=inventory')
    expect(screen.getByRole('button', { name: 'UNSTOCK' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'STOCK THIS RECIPE' })).toBeNull()
  })

  it('falls back to totalQty for on-hand when there is no ledger balance', async () => {
    await open([
      {
        ...STOCKED_RECIPE,
        stockItem: { ...STOCKED_RECIPE.stockItem, totalQty: 3, stockBalance: null },
      },
    ])

    expect(screen.getByText(/ON HAND: 3 EA/)).toBeInTheDocument()
  })

  it('opens the STOCK THIS RECIPE modal defaulting to MADE / PREP and posts the stock fields', async () => {
    mockStockFetch({ recipes: [RECIPE] })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'STOCK THIS RECIPE' }))
    await waitFor(() => expect(screen.getByText('STOCK THIS RECIPE', { selector: 'h2' })).toBeTruthy())

    const categoryPicker = screen.getByLabelText('CATEGORY') as HTMLInputElement
    expect(categoryPicker.value).toBe('MADE / PREP')
    fireEvent.change(screen.getByPlaceholderText('OPENING QTY'), { target: { value: '4' } })
    fireEvent.change(screen.getByPlaceholderText('COST PRICE (OPTIONAL)'), { target: { value: '2.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'STOCK' }))

    await waitFor(() => {
      const post = vi.mocked(global.fetch).mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/recipes/r1/stock-item' && init?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post![1]!.body))).toEqual({
        totalQty: 4,
        categoryId: 'c-made',
        costPrice: 2.5,
        venueId: 'v1',
      })
    })
    await waitFor(() => expect(screen.queryByPlaceholderText('OPENING QTY')).toBeNull())
  })

  it('surfaces a stock failure in the modal', async () => {
    mockStockFetch({
      recipes: [RECIPE],
      onPost: () => ({ ok: false, status: 409, json: async () => ({ error: 'THIS RECIPE IS ALREADY STOCKED' }) } as Response),
    })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'STOCK THIS RECIPE' }))
    fireEvent.click(screen.getByRole('button', { name: 'STOCK' }))

    expect(await screen.findByText('THIS RECIPE IS ALREADY STOCKED')).toBeInTheDocument()
  })

  it('unlinks the backing item with DELETE', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const calls = mockStockFetch({ recipes: [STOCKED_RECIPE] })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'UNSTOCK' }))

    await waitFor(() => {
      const del = calls.find((c) => c.init?.method === 'DELETE')
      expect(del?.url).toBe('/api/admin/recipes/r1/stock-item?venueId=v1')
    })
  })

  it('surfaces the blocker details when UNSTOCK is refused with IN USE', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    mockStockFetch({
      recipes: [STOCKED_RECIPE],
      onDelete: () =>
        ({
          ok: false,
          status: 409,
          json: async () => ({
            error: 'IN USE',
            blockers: [
              { kind: 'STOCKTAKE', count: 2, label: 'Counted in 2 stocktakes', href: '#' },
              { kind: 'SERVE', count: 1, label: 'Used as a serve on a menu product', href: '#' },
            ],
          }),
        }) as Response,
    })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'UNSTOCK' }))

    expect(
      await screen.findByText(
        'IN USE — COUNTED IN 2 STOCKTAKES; USED AS A SERVE ON A MENU PRODUCT',
      ),
    ).toBeInTheDocument()
  })

  it('treats a soft-deleted backing item as not stocked and offers STOCK THIS RECIPE', async () => {
    await open([
      {
        ...STOCKED_RECIPE,
        stockItem: { ...STOCKED_RECIPE.stockItem, deletedAt: '2026-12-01T00:00:00.000Z' },
      },
    ])

    expect(screen.queryByText('STOCKED')).toBeNull()
    expect(screen.getByText('NOT STOCKED')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'STOCK THIS RECIPE' })).toBeInTheDocument()
  })

  it('validates opening qty and cost price client-side before posting', async () => {
    const calls = mockStockFetch({ recipes: [RECIPE] })
    render(<RecipesClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await waitFor(() => expect(screen.getByText('PIZZA DOUGH')).toBeTruthy())
    fireEvent.click(screen.getByText('PIZZA DOUGH'))
    await waitFor(() => expect(screen.getByText('INGREDIENTS & SUB-RECIPES')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'STOCK THIS RECIPE' }))
    fireEvent.change(screen.getByPlaceholderText('OPENING QTY'), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'STOCK' }))
    expect(
      await screen.findByText('OPENING QUANTITY MUST BE A WHOLE NUMBER ZERO OR MORE'),
    ).toBeInTheDocument()
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false)

    fireEvent.change(screen.getByPlaceholderText('OPENING QTY'), { target: { value: '2' } })
    fireEvent.change(screen.getByPlaceholderText('COST PRICE (OPTIONAL)'), { target: { value: '-3' } })
    fireEvent.click(screen.getByRole('button', { name: 'STOCK' }))
    expect(
      await screen.findByText('COST PRICE MUST BE A FINITE NUMBER ZERO OR MORE'),
    ).toBeInTheDocument()
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false)
  })
})
