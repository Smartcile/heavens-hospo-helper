import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MenuItemOptionsEditor } from '@/components/admin/MenuItemOptionsEditor'
import type { MenuOptionGroup } from '@/lib/menu-options'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const GROUPS: MenuOptionGroup[] = [
  {
    id: 'og1',
    name: 'SIDE',
    minSelect: 1,
    maxSelect: 1,
    choices: [
      { id: 'c1', name: 'FRIES', priceDelta: 0, isDefault: true },
      { id: 'c2', name: 'SALAD', priceDelta: 3, isDefault: false },
    ],
  },
]

type FetchMock = ReturnType<typeof vi.fn>

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    void url
    const json = (data: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
    if (init?.method === 'PUT') return json(GROUPS)
    return json(GROUPS)
  }) as unknown as typeof fetch
}

describe('MenuItemOptionsEditor', () => {
  beforeEach(() => { globalThis.fetch = mockFetch() })
  afterEach(() => { vi.restoreAllMocks() })

  it('saves the normalised groups with ids, upcharges and defaults', async () => {
    const onSaved = vi.fn()
    render(
      <MenuItemOptionsEditor
        menuItemId="p1"
        menuItemName="FISH & CHIPS"
        initialOptions={GROUPS}
        onSaved={onSaved}
      />,
    )

    expect(screen.getByDisplayValue('SIDE')).toBeTruthy()
    expect(screen.getByDisplayValue('FRIES')).toBeTruthy()
    expect(screen.getByDisplayValue('SALAD')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE OPTIONS'))

    await waitFor(() => {
      const call = (globalThis.fetch as unknown as FetchMock).mock.calls.find(
        ([u, i]) => String(u) === '/api/admin/menu-items/p1/options' && (i as RequestInit)?.method === 'PUT',
      )
      expect(call).toBeTruthy()
      const body = JSON.parse((call![1] as RequestInit).body as string)
      expect(body.groups[0]).toMatchObject({
        id: 'og1',
        name: 'SIDE',
        minSelect: 1,
        maxSelect: 1,
        choices: [
          { id: 'c1', name: 'FRIES', priceDelta: 0, isDefault: true },
          { id: 'c2', name: 'SALAD', priceDelta: 3, isDefault: false },
        ],
      })
    })
  })

  it('blocks a max select above the number of choices before saving', async () => {
    render(
      <MenuItemOptionsEditor menuItemId="p1" menuItemName="FISH & CHIPS" initialOptions={GROUPS} />,
    )

    fireEvent.change(screen.getAllByDisplayValue('1')[1], { target: { value: '3' } })
    fireEvent.click(screen.getByText('SAVE OPTIONS'))

    expect(screen.getByText(/MAX SELECT CANNOT EXCEED THE NUMBER OF CHOICES/)).toBeTruthy()
    const put = (globalThis.fetch as unknown as FetchMock).mock.calls.find(
      ([u, i]) => String(u) === '/api/admin/menu-items/p1/options' && (i as RequestInit)?.method === 'PUT',
    )
    expect(put).toBeFalsy()
  })

  it('adds a group and a choice', () => {
    render(
      <MenuItemOptionsEditor menuItemId="p1" menuItemName="FISH & CHIPS" initialOptions={[]} />,
    )
    fireEvent.click(screen.getByText('+ ADD GROUP'))
    expect(screen.getByPlaceholderText('SIDE / COOKING / EXTRA')).toBeTruthy()
    fireEvent.click(screen.getByText('+ ADD CHOICE'))
    expect(screen.getAllByPlaceholderText('CHOICE NAME').length).toBe(2)
  })

  it('round-trips quantity basis, component target, multiplier and $0 POS code', async () => {
    const withTarget: MenuOptionGroup[] = [
      {
        id: 'og1',
        name: 'MAIN',
        minSelect: 1,
        maxSelect: 1,
        quantityBasis: 'PER_COVER',
        choices: [
          {
            id: 'c1',
            name: 'STEAK',
            priceDelta: 0,
            isDefault: true,
            menuItemId: 'child-1',
            componentQty: 2,
            swiftPosCode: 'PLU STEAK',
          },
        ],
      },
    ]
    render(
      <MenuItemOptionsEditor
        menuItemId="p1"
        menuItemName="SET MENU"
        initialOptions={withTarget}
      />,
    )

    const perCover = screen.getByText('PER COVER')
    expect(perCover.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/PER COVER — MULTIPLIES BY THE PARENT SOLD QTY/)).toBeTruthy()
    expect(screen.getByDisplayValue('PLU STEAK')).toBeTruthy()

    fireEvent.click(screen.getByText('SAVE OPTIONS'))

    await waitFor(() => {
      const call = (globalThis.fetch as unknown as FetchMock).mock.calls.find(
        ([u, i]) => String(u) === '/api/admin/menu-items/p1/options' && (i as RequestInit)?.method === 'PUT',
      )
      expect(call).toBeTruthy()
      const body = JSON.parse((call![1] as RequestInit).body as string)
      expect(body.groups[0]).toMatchObject({
        quantityBasis: 'PER_COVER',
        choices: [
          {
            id: 'c1',
            name: 'STEAK',
            menuItemId: 'child-1',
            componentQty: 2,
            swiftPosCode: 'PLU STEAK',
          },
        ],
      })
    })
  })

  it('picks a component target from the grouped searchable picker and saves it', async () => {
    const targets = {
      menuItems: [{ id: 'child-1', name: 'FRIES', swiftPosId: 'FRIES' }],
      recipes: [{ id: 'r1', name: 'HALF FRY' }],
      inventoryItems: [{ id: 'i1', name: 'POTATOES', unit: 'kg' }],
      uoms: [{ id: 'u1', name: 'G', kind: 'MASS' }],
    }
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      const u = String(url)
      if (u.endsWith('/options/targets')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(targets) })
      }
      if (init?.method === 'PUT') {
        const body = JSON.parse((init.body as string) as string)
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body.groups) })
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(GROUPS) })
    }) as unknown as typeof fetch

    render(
      <MenuItemOptionsEditor menuItemId="p1" menuItemName="SET MENU" initialOptions={GROUPS} />,
    )

    const pickers = await screen.findAllByRole('combobox', { name: 'COMPONENT TARGET' })
    fireEvent.focus(pickers[0])
    // Options are labelled by name; click the product option.
    const option = await screen.findByRole('option', { name: /FRIES/ })
    fireEvent.click(option)

    fireEvent.change(await screen.findByPlaceholderText('1'), { target: { value: '2' } })
    fireEvent.change(screen.getAllByPlaceholderText('PLU / INSTRUCTION')[0], { target: { value: 'plu fries' } })
    fireEvent.click(screen.getByText('SAVE OPTIONS'))

    await waitFor(() => {
      const put = (globalThis.fetch as unknown as FetchMock).mock.calls.find(
        ([u, i]) => String(u) === '/api/admin/menu-items/p1/options' && (i as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.groups[0].choices[0]).toMatchObject({
        menuItemId: 'child-1',
        componentQty: 2,
        swiftPosCode: 'PLU FRIES',
      })
    })
  })
})
