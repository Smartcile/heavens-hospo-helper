import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MenuItemsClient } from './MenuItemsClient'

const ITEM = {
  id: 'm1',
  name: 'FISH & CHIPS',
  recipeId: null,
  price: 18,
  imageUrl: null,
  shortDescription: null,
  description: null,
  isActive: true,
  dietaryInfo: null,
  recipe: null,
}

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

describe('MenuItemsClient', () => {
  beforeEach(() => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menu-items') && init?.method === 'PUT') return json({ ...ITEM })
      if (url.startsWith('/api/admin/menu-items')) return json([ITEM])
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists a recipe-less product and saves it with recipeId: null', async () => {
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    expect(screen.getByText(/NO RECIPE/)).toBeTruthy()

    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.recipeId).toBeNull()
      expect(body.name).toBe('FISH & CHIPS')
    })
  })

  it('filters the attach-recipe picker, picks a recipe and saves its id', async () => {
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    const picker = screen.getByLabelText('ATTACH RECIPE (OPTIONAL)')
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'BAT' } })
    fireEvent.click(screen.getByRole('option', { name: 'BATTER' }))
    expect((picker as HTMLInputElement).value).toBe('BATTER')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.recipeId).toBe('r1')
    })
  })

  it('saves the ledger category in its normalised form (#465)', async () => {
    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menu-items') && init?.method === 'PUT') return json({ ...ITEM })
      if (url.startsWith('/api/admin/menu-items')) {
        return json([{ ...ITEM, ledgerCategory: 'BAIT' }])
      }
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      return json([])
    })
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() =>
      expect((screen.getByLabelText('LEDGER CATEGORY') as HTMLInputElement).value).toBe('BAIT'),
    )

    fireEvent.change(screen.getByLabelText('LEDGER CATEGORY'), { target: { value: 'tackle' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.ledgerCategory).toBe('TACKLE')
    })
  })

  it('selects the deep-linked product once the list loads (#465)', async () => {
    render(<MenuItemsClient sessionVenueId="v1" initialProductId="m1" />)
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())
    expect(screen.getByText('PROPERTIES')).toBeTruthy()
  })

  it('opens the product options editor from the product row OPTIONS button (#666 Phase 3)', async () => {
    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/options')) return json([])
      if (url.endsWith('/options/targets')) {
        return json({ menuItems: [], recipes: [], inventoryItems: [], uoms: [] })
      }
      if (url.startsWith('/api/admin/menu-items') && init?.method === 'PUT') return json({ ...ITEM })
      if (url.startsWith('/api/admin/menu-items')) return json([ITEM])
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      return json([])
    })
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'OPTIONS' }))

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/admin/menu-items/m1/options')).toBe(true),
    )
    expect(await screen.findByText(/OPTIONS — FISH & CHIPS/)).toBeTruthy()
    expect(await screen.findByText('NO OPTION GROUPS YET.')).toBeTruthy()
  })

  it('clears the attached recipe back to recipeId: null', async () => {
    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menu-items') && init?.method === 'PUT') return json({ ...ITEM })
      if (url.startsWith('/api/admin/menu-items')) {
        return json([{ ...ITEM, recipeId: 'r1', recipe: { id: 'r1', name: 'BATTER' } }])
      }
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      return json([])
    })
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    const picker = screen.getByLabelText('ATTACH RECIPE (OPTIONAL)')
    expect((picker as HTMLInputElement).value).toBe('BATTER')
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR' }))
    expect((picker as HTMLInputElement).value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.recipeId).toBeNull()
    })
  })
})

describe('MenuItemsClient — ALL VENUES', () => {
  beforeEach(() => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menu-items')) return json([ITEM])
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      return json([])
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('disables IMPORT and + ADD when the page passes an empty active venue', async () => {
    render(<MenuItemsClient role="ADMIN" sessionVenueId="home" defaultVenueId="" />)
    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())

    expect((screen.getByRole('button', { name: '⬆ IMPORT' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ ADD' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('MenuItemsClient — edit-mode product sharing (#351)', () => {
  const VENUES = [
    { id: 'v1', name: 'ONE' },
    { id: 'v2', name: 'TWO' },
    { id: 'v3', name: 'THREE' },
  ]

  function mockLoad(items: unknown[]) {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menu-items') && init?.method === 'PUT') return json({ ...ITEM })
      if (url.startsWith('/api/admin/menu-items')) return json(items)
      if (url.startsWith('/api/admin/recipes')) return json([{ id: 'r1', name: 'BATTER' }])
      if (url.startsWith('/api/admin/venues')) return json(VENUES)
      return json([])
    })
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prefills the picker on an existing product and PUTs adding a target', async () => {
    mockLoad([{ ...ITEM, venueId: 'v1', sharedToVenueIds: ['v2'] }])
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    expect(screen.getByText('SHARE TO VENUES (1) - THE SOURCE MUST HAVE PRODUCTS SHARING ON')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'TWO' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'THREE' }).getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'THREE' }))
    expect(screen.getByText('SHARE TO VENUES (2) - THE SOURCE MUST HAVE PRODUCTS SHARING ON')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body.sharedVenueIds).toEqual(['v2', 'v3'])
    })
  })

  it('omits sharedVenueIds when the selection is unchanged', async () => {
    mockLoad([{ ...ITEM, venueId: 'v1', sharedToVenueIds: ['v2'] }])
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/menu-items/m1' && init?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse(String((put![1] as RequestInit).body))
      expect(body).not.toHaveProperty('sharedVenueIds')
    })
  })

  it('keeps the existing target when the untick confirmation is cancelled', async () => {
    mockLoad([{ ...ITEM, venueId: 'v1', sharedToVenueIds: ['v2'] }])
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const fetchMock = vi.mocked(global.fetch)
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText('FISH & CHIPS')).toBeTruthy())
    fireEvent.click(screen.getByText('FISH & CHIPS'))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'TWO' }))

    expect(confirmSpy).toHaveBeenCalled()
    // Nothing was sent and the target is still selected.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    expect(screen.getByRole('button', { name: 'TWO' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('SHARE TO VENUES (1) - THE SOURCE MUST HAVE PRODUCTS SHARING ON')).toBeTruthy()
  })

  it('shows no share picker for a shared-incoming product', async () => {
    mockLoad([
      {
        ...ITEM,
        venueId: 'v2',
        sharedFromVenueId: 'v2',
        sharedFromVenueName: 'TWO',
        sharedPriceOverride: null,
        menuItemVenueId: 'mv1',
      },
    ])
    render(<MenuItemsClient sessionVenueId="v1" />)

    await waitFor(() => expect(screen.getByText(/SHARED FROM TWO/)).toBeTruthy())
    // A shared-incoming product cannot edit its owner's options.
    expect(screen.queryByRole('button', { name: 'OPTIONS' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /FISH & CHIPS/ }))
    await waitFor(() => expect(screen.getByDisplayValue('FISH & CHIPS')).toBeTruthy())

    expect(screen.queryByText(/SHARE TO VENUES/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'OPTIONS' })).toBeNull()
  })
})
