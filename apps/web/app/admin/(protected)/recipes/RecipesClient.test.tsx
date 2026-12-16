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
