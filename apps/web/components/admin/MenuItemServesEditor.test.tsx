import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MenuItemServesEditor } from '@/components/admin/MenuItemServesEditor'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

type FetchMock = ReturnType<typeof vi.fn>

function initialServe() {
  return {
    id: 's1',
    label: '30ML',
    method: 'POURED',
    qty: 30,
    uomId: 'u1',
    recipeId: null,
    inventoryItemId: 'i1',
    swiftPosId: 'GIN30',
    price: 12.5,
    pricePeriods: [
      { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
    ],
  }
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const json = (data: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
    const u = String(url)
    if (u === '/api/admin/menu-items/m1/serves') {
      if (init?.method === 'PUT') return json([])
      return json([initialServe()])
    }
    if (u.startsWith('/api/admin/recipes')) {
      return json([
        { id: 'r1', name: 'MARGARITA BUILD' },
        { id: 'r2', name: 'HOUSE SODA' },
      ])
    }
    if (u.startsWith('/api/admin/inventory')) {
      return json([
        { id: 'i1', name: 'SEA LOVERS GIN' },
        { id: 'i2', name: 'LIME JUICE' },
      ])
    }
    if (u.startsWith('/api/admin/uoms')) {
      return json([
        { id: 'u1', name: 'ML', kind: 'VOLUME' },
        { id: 'u2', name: 'EACH', kind: 'COUNT' },
      ])
    }
    return json(null)
  }) as unknown as typeof fetch
}

function lastPutServes() {
  const call = (globalThis.fetch as unknown as FetchMock).mock.calls.find(
    ([u, i]) => String(u) === '/api/admin/menu-items/m1/serves' && (i as RequestInit)?.method === 'PUT',
  )
  expect(call).toBeTruthy()
  return JSON.parse((call![1] as RequestInit).body as string).serves
}

const EXISTING_PRICE_PERIOD = {
  label: 'HAPPY HOUR',
  price: 9,
  dayOfWeek: 1,
  fromTime: '16:00',
  toTime: '18:00',
}

function existingServe(over: Record<string, unknown> = {}) {
  return {
    id: 's1',
    label: '30ML',
    method: 'POURED',
    recipeId: null,
    inventoryItemId: 'i1',
    qty: 30,
    uomId: 'u1',
    swiftPosId: 'GIN30',
    price: 12.5,
    pricePeriods: [EXISTING_PRICE_PERIOD],
    ...over,
  }
}

function newServe(over: Record<string, unknown> = {}) {
  return {
    id: null,
    label: null,
    method: 'POURED',
    recipeId: null,
    inventoryItemId: 'i2',
    qty: 1,
    uomId: 'u2',
    swiftPosId: null,
    price: null,
    pricePeriods: [],
    ...over,
  }
}

describe('MenuItemServesEditor', () => {
  beforeEach(() => { globalThis.fetch = mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('loads a product\u2019s serves and saves qty edits', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)

    // The loaded serve renders its label + qty + price + happy hour period.
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())
    expect(screen.getByDisplayValue('GIN30')).toBeTruthy()
    expect(screen.getByDisplayValue('12.5')).toBeTruthy()
    expect(screen.getByDisplayValue('HAPPY HOUR')).toBeTruthy()
    expect(screen.getByDisplayValue('9')).toBeTruthy()

    fireEvent.change(screen.getByDisplayValue('30'), { target: { value: '45' } })
    fireEvent.click(screen.getByText('SAVE SERVES'))

    await waitFor(() => {
      expect(lastPutServes()).toEqual([existingServe({ qty: 45 })])
    })
  })

  it('saves POS code, price and added price period rows', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())

    fireEvent.change(screen.getByLabelText('SERVE POS CODE'), { target: { value: ' GIN30H ' } })
    fireEvent.change(screen.getByLabelText('SERVE PRICE'), { target: { value: '11.5' } })
    fireEvent.click(screen.getByText('+ ADD PRICE PERIOD'))

    fireEvent.change(screen.getByLabelText('PRICE PERIOD DAY 2'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('PRICE PERIOD FROM 2'), { target: { value: '17:00' } })
    fireEvent.change(screen.getByLabelText('PRICE PERIOD TO 2'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('PRICE PERIOD PRICE 2'), { target: { value: '8.5' } })
    fireEvent.change(screen.getByLabelText('PRICE PERIOD LABEL 2'), { target: { value: 'late' } })

    fireEvent.click(screen.getByText('SAVE SERVES'))
    await waitFor(() => {
      expect(lastPutServes()).toEqual([
        existingServe({
          swiftPosId: 'GIN30H',
          price: 11.5,
          pricePeriods: [
            EXISTING_PRICE_PERIOD,
            { label: 'LATE', price: 8.5, dayOfWeek: 5, fromTime: '17:00', toTime: null },
          ],
        }),
      ])
    })
  })

  it('removes a price period row', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())

    fireEvent.click(screen.getByLabelText('REMOVE PRICE PERIOD 1'))
    fireEvent.click(screen.getByText('SAVE SERVES'))
    await waitFor(() => {
      expect(lastPutServes()).toEqual([existingServe({ pricePeriods: [] })])
    })
  })

  it('filters the stock item and unit pickers and saves the picked values', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '+ ADD SERVE' }))

    const stockPickers = screen.getAllByLabelText('STOCK ITEM')
    const stockPicker = stockPickers[stockPickers.length - 1]
    fireEvent.focus(stockPicker)
    fireEvent.change(stockPicker, { target: { value: 'LIME' } })
    expect(screen.getByRole('option', { name: 'LIME JUICE' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'SEA LOVERS GIN' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'LIME JUICE' }))
    expect((stockPicker as HTMLInputElement).value).toBe('LIME JUICE')

    const unitPickers = screen.getAllByLabelText('UNIT')
    const unitPicker = unitPickers[unitPickers.length - 1]
    fireEvent.focus(unitPicker)
    fireEvent.change(unitPicker, { target: { value: 'EACH' } })
    fireEvent.click(screen.getByRole('option', { name: 'EACH' }))
    expect((unitPicker as HTMLInputElement).value).toBe('EACH')

    fireEvent.click(screen.getByText('SAVE SERVES'))
    await waitFor(() => {
      expect(lastPutServes()).toEqual([existingServe(), newServe()])
    })
  })

  it('clears a picked stock item back to null on save', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())

    const stockPicker = screen.getByLabelText('STOCK ITEM')
    expect((stockPicker as HTMLInputElement).value).toBe('SEA LOVERS GIN')
    fireEvent.click(screen.getAllByRole('button', { name: 'CLEAR' })[0])
    expect((stockPicker as HTMLInputElement).value).toBe('')

    fireEvent.click(screen.getByText('SAVE SERVES'))
    await waitFor(() => {
      expect(lastPutServes()).toEqual([existingServe({ inventoryItemId: null })])
    })
  })

  it('filters the recipe picker when the serve draws from a recipe', async () => {
    render(<MenuItemServesEditor menuItemId="m1" menuItemName="SEA LOVERS GIN" venueId="v1" />)
    await waitFor(() => expect(screen.getByDisplayValue('30ML')).toBeTruthy())

    fireEvent.change(screen.getByDisplayValue('A STOCK ITEM (POUR / BOTTLE)'), {
      target: { value: 'RECIPE' },
    })
    const recipePicker = await screen.findByLabelText('RECIPE')
    fireEvent.focus(recipePicker)
    fireEvent.change(recipePicker, { target: { value: 'SODA' } })
    expect(screen.getByRole('option', { name: 'HOUSE SODA' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'MARGARITA BUILD' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'HOUSE SODA' }))

    fireEvent.click(screen.getByText('SAVE SERVES'))
    await waitFor(() => {
      expect(lastPutServes()).toEqual([
        existingServe({ recipeId: 'r2', inventoryItemId: null, uomId: null }),
      ])
    })
  })
})
