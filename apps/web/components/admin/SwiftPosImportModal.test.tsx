import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import {
  SwiftPosImportModal,
  type SwiftPosImportContext,
} from '@/components/admin/SwiftPosImportModal'
import { pushToast } from '@/components/ui/Toast'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

function product(
  inventoryCode: string,
  description: string,
  category = 'BEER',
  overrides: Partial<ProductLinkRow> = {},
): ProductLinkRow {
  return {
    inventoryCode,
    description,
    category,
    printGroupName: 'BAR',
    masterGroupName: 'BEVERAGE',
    active: true,
    discontinued: false,
    price: 12,
    linked: [],
    ...overrides,
  }
}

const CATEGORIES = [
  { id: 'cat-beer', name: 'BEER', isActive: true },
  { id: 'cat-wine', name: 'WINE', isActive: true },
]

const BASE_CONTEXT: SwiftPosImportContext = {
  canCreateRecipe: true,
  canCreateStock: true,
  recipes: [],
  inventoryItems: [],
  categories: CATEGORIES,
}

const MENU_ITEMS: MenuItemRef[] = []

function mockFetch(body: unknown, status = 200) {
  return vi.fn(() =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }),
  )
}

function renderModal(
  rows: ProductLinkRow[],
  overrides: {
    importContext?: Partial<SwiftPosImportContext>
    menuItems?: MenuItemRef[]
    onApplied?: () => void | Promise<void>
  } = {},
) {
  const onClose = vi.fn()
  const onApplied = overrides.onApplied ?? vi.fn()
  render(
    <SwiftPosImportModal
      isOpen
      onClose={onClose}
      venueId="v1"
      rows={rows}
      menuItems={overrides.menuItems ?? MENU_ITEMS}
      importContext={{ ...BASE_CONTEXT, ...overrides.importContext }}
      onApplied={onApplied}
    />,
  )
  return { onClose, onApplied }
}

describe('SwiftPosImportModal', () => {
  beforeEach(() => {
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch({ ok: true }) as unknown as typeof fetch
  })

  it('explains the serves each target creates (MADE for RECIPE, 1:1 EACH for STOCK/RETAIL)', () => {
    renderModal([product('HEINEKEN', 'Heineken')])
    expect(
      screen.getByText(/RECIPE CREATES\s+A MADE SERVE; STOCK AND RETAIL EACH CREATE A 1:1 EACH SERVE SO SALES DRAW STOCK/),
    ).toBeTruthy()
    expect(screen.queryByText(/STOCK CREATES NO SERVE/)).toBeNull()
  })

  it('lists unlinked products, hides discontinued by default and warns on inactive ones', () => {
    renderModal([
      product('HEINEKEN', 'Heineken'),
      product('OLD', 'Old beer', 'BEER', { discontinued: true }),
      product('INACTIVE_ITEM', 'Inactive item', 'BEER', { active: false }),
      product('LINKED', 'Already linked', 'BEER', {
        linked: [{ id: 'm9', name: 'LINKED ITEM' }],
      }),
    ])

    expect(screen.getByLabelText('SELECT HEINEKEN')).toBeTruthy()
    expect(screen.getByLabelText('SELECT INACTIVE_ITEM')).toBeTruthy()
    expect(screen.queryByLabelText('SELECT LINKED')).toBeNull()
    expect(screen.queryByLabelText('SELECT OLD')).toBeNull()
    expect(screen.getByText('INACTIVE')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'SHOW DISCONTINUED' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'SHOW DISCONTINUED' }))
    expect(screen.getByLabelText('SELECT OLD')).toBeTruthy()
    expect(screen.getByText('DISCONTINUED')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('SELECT OLD'))
    expect(screen.getByText('1 READY · 0 CONFLICT')).toBeTruthy()
  })

  it('marks a recipe name conflict and clears it when the row switches to STOCK', async () => {
    renderModal([product('HEINEKEN', 'Heineken')], {
      importContext: { recipes: [{ id: 'r1', name: 'HEINEKEN' }] },
    })

    fireEvent.click(screen.getByLabelText('SELECT HEINEKEN'))
    expect(screen.getByText('0 READY · 1 CONFLICT')).toBeTruthy()
    expect(screen.getByText('A RECIPE WITH THIS NAME ALREADY EXISTS')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    fireEvent.change(screen.getByLabelText('TARGET FOR HEINEKEN'), {
      target: { value: 'STOCK' },
    })

    await waitFor(() =>
      expect(screen.getByLabelText('INVENTORY CATEGORY FOR STOCK ITEMS')).toBeTruthy(),
    )
    const categoryPicker = screen.getByLabelText(
      'INVENTORY CATEGORY FOR STOCK ITEMS',
    ) as HTMLInputElement
    await waitFor(() => expect(categoryPicker.value).toBe('BEER'))
    expect(screen.getByText('1 READY · 0 CONFLICT')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('requires an inventory category for stock rows when no exact match exists', async () => {
    renderModal([product('SNACKS', 'Snacks', 'SNACKS')])

    fireEvent.click(screen.getByLabelText('SELECT SNACKS'))
    fireEvent.change(screen.getByLabelText('TARGET FOR SNACKS'), {
      target: { value: 'STOCK' },
    })

    await waitFor(() =>
      expect(screen.getByLabelText('INVENTORY CATEGORY FOR STOCK ITEMS')).toBeTruthy(),
    )
    const categoryPicker = screen.getByLabelText(
      'INVENTORY CATEGORY FOR STOCK ITEMS',
    ) as HTMLInputElement
    expect(categoryPicker.value).toBe('')
    expect(screen.getAllByText('INVENTORY CATEGORY REQUIRED').length).toBeGreaterThan(0)
    expect(screen.getByText('0 READY · 1 CONFLICT')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    fireEvent.focus(categoryPicker)
    fireEvent.click(screen.getByRole('option', { name: 'BEER' }))
    expect(screen.getByText('1 READY · 0 CONFLICT')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('prefills the category from the most common exact POS match across rows', async () => {
    renderModal([
      product('HEINEKEN', 'Heineken', 'BEER'),
      product('WINE', 'Wine', 'WINE'),
      product('WINE2', 'Wine two', 'WINE'),
    ])

    fireEvent.click(screen.getByLabelText('SELECT HEINEKEN'))
    fireEvent.click(screen.getByLabelText('SELECT WINE'))
    fireEvent.click(screen.getByLabelText('SELECT WINE2'))
    fireEvent.click(screen.getByRole('button', { name: 'ALL STOCK ITEMS' }))

    await waitFor(() =>
      expect(screen.getByLabelText('INVENTORY CATEGORY FOR STOCK ITEMS')).toBeTruthy(),
    )
    const categoryPicker = screen.getByLabelText(
      'INVENTORY CATEGORY FOR STOCK ITEMS',
    ) as HTMLInputElement
    await waitFor(() => expect(categoryPicker.value).toBe('WINE'))
    expect(screen.getByText('3 READY · 0 CONFLICT')).toBeTruthy()
  })

  it('shows the link-instead hint when a local product with the same name exists', () => {
    renderModal([product('SALAD', 'Side salad', 'SIDE SALAD')], {
      menuItems: [{ id: 'm1', name: 'SIDE SALAD', swiftPosId: null }],
    })

    fireEvent.click(screen.getByLabelText('SELECT SALAD'))
    expect(screen.getAllByText('A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD').length)
      .toBeGreaterThan(0)
    expect(screen.getByText('0 READY · 1 CONFLICT')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('only offers the target the user is allowed to create', () => {
    renderModal([product('HEINEKEN', 'Heineken')], {
      importContext: { canCreateRecipe: false, canCreateStock: true },
    })

    const target = screen.getByLabelText('TARGET FOR HEINEKEN') as HTMLSelectElement
    expect(target.value).toBe('STOCK')
    expect(Array.from(target.options).map((o) => o.value)).toEqual(['STOCK'])
  })

  it('offers RETAIL and ALL RETAIL only when canCreateRetail is granted', () => {
    renderModal([product('BAIT', 'Bait pack', 'BEER')], {
      importContext: { canCreateRetail: true },
    })

    const target = screen.getByLabelText('TARGET FOR BAIT') as HTMLSelectElement
    expect(Array.from(target.options).map((o) => o.value)).toEqual(['RECIPE', 'STOCK', 'RETAIL'])
    expect(Array.from(target.options).map((o) => o.textContent)).toContain(
      'RETAIL — STOCK ITEM + 1:1 SERVE',
    )

    fireEvent.click(screen.getByLabelText('SELECT BAIT'))
    fireEvent.click(screen.getByRole('button', { name: 'ALL RETAIL' }))

    return waitFor(() => {
      expect((screen.getByLabelText('TARGET FOR BAIT') as HTMLSelectElement).value).toBe('RETAIL')
      expect(screen.getByText('1 READY · 0 CONFLICT')).toBeTruthy()
      expect(screen.getByLabelText('CATEGORY FOR BAIT')).toBeTruthy()
    })
  })

  it('posts edited local name, price and per-row category for RETAIL rows', async () => {
    const fetchMock = mockFetch({
      ok: true,
      created: { recipes: 0, inventoryItems: 2, menuItems: 2, serves: 2 },
      rows: [],
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    renderModal([product('BAIT', 'Bait pack', 'BEER'), product('WORMS', 'Worms', 'WINE')], {
      importContext: { canCreateRetail: true },
    })

    fireEvent.click(screen.getByLabelText('SELECT BAIT'))
    fireEvent.click(screen.getByLabelText('SELECT WORMS'))
    fireEvent.click(screen.getByRole('button', { name: 'ALL RETAIL' }))

    await waitFor(() => expect(screen.getByText('2 READY · 0 CONFLICT')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('LOCAL NAME FOR BAIT'), {
      target: { value: '  live   bait ' },
    })
    fireEvent.change(screen.getByLabelText('PRICE FOR BAIT'), { target: { value: '14.5' } })

    const wormsCategory = screen.getByLabelText('CATEGORY FOR WORMS')
    fireEvent.focus(wormsCategory)
    fireEvent.click(screen.getByRole('option', { name: 'WINE' }))

    expect(screen.getByText('2 READY · 0 CONFLICT')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/admin/swiftpos/menu-links/import')
    const posted = JSON.parse(String(init.body)) as { rows: Record<string, unknown>[] }
    expect(posted.rows).toHaveLength(2)
    expect(posted.rows[0]).toMatchObject({
      inventoryCode: 'BAIT',
      localName: '  live   bait ',
      price: 14.5,
      target: 'RETAIL',
      categoryId: 'cat-beer',
    })
    expect(posted.rows[1]).toMatchObject({
      inventoryCode: 'WORMS',
      localName: null,
      price: 12,
      target: 'RETAIL',
      categoryId: 'cat-wine',
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        'IMPORT APPLIED — 2 STOCK ITEMS · 2 MENU ITEMS · 2 SERVES',
        'success',
      ),
    )
  })

  it('posts the selected rows and reloads on success', async () => {
    const fetchMock = mockFetch({
      ok: true,
      created: { recipes: 1, inventoryItems: 0, menuItems: 1 },
      rows: [],
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onApplied = vi.fn()
    renderModal([product('HEINEKEN', 'Heineken', 'BEER')], { onApplied })

    fireEvent.click(screen.getByLabelText('SELECT HEINEKEN'))
    expect(screen.getByText('1 READY · 0 CONFLICT')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/admin/swiftpos/menu-links/import')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      venueId: 'v1',
      rows: [
        {
          inventoryCode: 'HEINEKEN',
          description: 'Heineken',
          localName: null,
          price: 12,
          category: 'BEER',
          masterGroupName: 'BEVERAGE',
          printGroupName: 'BAR',
          active: true,
          discontinued: false,
          target: 'RECIPE',
          categoryId: null,
        },
      ],
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        'IMPORT APPLIED — 1 RECIPES · 1 MENU ITEMS',
        'success',
      ),
    )
    expect(onApplied).toHaveBeenCalled()
  })

  it('surfaces a 409 IMPORT CONFLICTS without reloading and disables APPLY', async () => {
    globalThis.fetch = mockFetch(
      {
        error: 'IMPORT CONFLICTS',
        conflicts: [
          {
            index: 0,
            inventoryCode: 'HEINEKEN',
            localName: 'HEINEKEN',
            target: 'RECIPE',
            code: 'CODE_TAKEN',
            message: 'OTHER ITEM IS ALREADY LINKED TO SWIFTPOS CODE HEINEKEN',
          },
        ],
      },
      409,
    ) as unknown as typeof fetch
    const onApplied = vi.fn()
    renderModal([product('HEINEKEN', 'Heineken')], { onApplied })

    fireEvent.click(screen.getByLabelText('SELECT HEINEKEN'))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(screen.getByText('IMPORT CONFLICTS')).toBeTruthy())
    expect(
      screen.getAllByText(/OTHER ITEM IS ALREADY LINKED TO SWIFTPOS CODE HEINEKEN/).length,
    ).toBeGreaterThan(0)
    expect(onApplied).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })
})
