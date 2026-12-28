import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { SwiftPosPrintGroups } from '@/components/admin/SwiftPosPrintGroups'
import { pushToast } from '@/components/ui/Toast'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const PAYLOAD = {
  venueId: 'v1',
  canEdit: true,
  printGroups: [
    {
      id: 'g-grill',
      name: 'Grill',
      swiftPosPrintGroupNumber: 1,
      sortOrder: 1,
      categories: [
        { id: 'c1', categoryKey: '#3', label: 'Mains', swiftPosCategoryNumber: 3 },
      ],
      printerIds: ['p1'],
    },
    {
      id: 'g-bar',
      name: 'Bar',
      swiftPosPrintGroupNumber: 4,
      sortOrder: 2,
      categories: [],
      printerIds: [],
    },
  ],
  printers: [
    { id: 'p1', name: 'Grill Printer', printGroupIds: ['g-grill'] },
  ],
  swiftpos: {
    available: true,
    source: 'print-groups',
    truncated: false,
    error: null,
    printGroups: [
      {
        printGroupNumber: 1,
        printGroupName: 'Main Meals',
        categories: [{ categoryNumber: 3, categoryName: 'Mains' }],
      },
    ],
    printerMapping: {
      available: false,
      note: 'SwiftPOS does not expose a reliable print-group to kitchen-printer mapping; manage printer assignments locally.',
    },
  },
}

interface Call {
  url: string
  method: string
  body: Record<string, unknown> | null
}

const calls: Call[] = []

function mockFetch(payload: typeof PAYLOAD = PAYLOAD) {
  return vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({
      url: String(url),
      method,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    })
    if (method === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) })
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) })
  }) as unknown as typeof fetch
}

describe('SwiftPosPrintGroups', () => {
  beforeEach(() => {
    calls.length = 0
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders HOSPO groups, SwiftPOS preview, printer mapping note and attached printers', async () => {
    render(<SwiftPosPrintGroups venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SWIFTPOS PRINT GROUPS')).toBeTruthy())

    expect(screen.getByText('#1 Main Meals')).toBeTruthy()
    expect(screen.getByText(/SwiftPOS does not expose a reliable print-group to kitchen-printer mapping/)).toBeTruthy()
    expect(screen.getByText('Mains')).toBeTruthy()
    expect((screen.getByLabelText('PRINT GROUP NAME g-grill') as HTMLInputElement).value).toBe('Grill')
    const toggle = screen.getByRole('button', { name: 'TOGGLE Grill ON Grill Printer' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(
      screen.getByRole('button', { name: 'TOGGLE Bar ON Grill Printer' }).getAttribute('aria-pressed'),
    ).toBe('false')
  })

  it('creates a print group, assigns/moves/removes categories and deletes a group', async () => {
    render(<SwiftPosPrintGroups venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('NEW PRINT GROUP NAME')).toBeTruthy())

    fireEvent.change(screen.getByLabelText('NEW PRINT GROUP NAME'), {
      target: { value: 'Desserts' },
    })
    fireEvent.change(screen.getByLabelText('NEW PRINT GROUP NUMBER'), {
      target: { value: '8' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'ADD PRINT GROUP' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/print-groups')).toBe(true),
    )
    expect(
      calls.find((c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/print-groups')?.body,
    ).toEqual({ venueId: 'v1', name: 'Desserts', swiftPosPrintGroupNumber: '8' })

    fireEvent.change(screen.getByLabelText('CATEGORY NAME g-grill'), {
      target: { value: 'Pizzas' },
    })
    fireEvent.change(screen.getByLabelText('CATEGORY NUMBER g-grill'), {
      target: { value: '12' },
    })
    fireEvent.change(screen.getByLabelText('CATEGORY LABEL g-grill'), {
      target: { value: 'Hot Pizzas' },
    })
    fireEvent.click(within(withinGroup('g-grill')).getByRole('button', { name: 'ASSIGN CATEGORY' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/admin/swiftpos/print-groups/g-grill/categories',
        ),
      ).toBe(true),
    )
    expect(
      calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url === '/api/admin/swiftpos/print-groups/g-grill/categories',
      )?.body,
    ).toEqual({
      venueId: 'v1',
      categoryKey: 'Pizzas',
      swiftPosCategoryNumber: '12',
      label: 'Hot Pizzas',
    })

    fireEvent.change(screen.getByLabelText('MOVE Mains TO'), { target: { value: 'g-bar' } })
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/admin/swiftpos/print-groups/g-bar/categories',
        ),
      ).toBe(true),
    )
    expect(
      calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url === '/api/admin/swiftpos/print-groups/g-bar/categories',
      )?.body,
    ).toEqual({
      venueId: 'v1',
      categoryKey: '#3',
      swiftPosCategoryNumber: 3,
      label: 'Mains',
    })

    fireEvent.click(within(withinGroup('g-grill')).getByRole('button', { name: 'REMOVE CATEGORY' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'DELETE' &&
            c.url.startsWith('/api/admin/swiftpos/print-groups/g-grill/categories/c1'),
        ),
      ).toBe(true),
    )

    fireEvent.click(within(withinGroup('g-grill')).getByRole('button', { name: 'DELETE GROUP' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'DELETE' &&
            c.url.startsWith('/api/admin/swiftpos/print-groups/g-grill?'),
        ),
      ).toBe(true),
    )
  })

  it('copies SwiftPOS print groups + categories on IMPORT', async () => {
    render(<SwiftPosPrintGroups venueId="v1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'IMPORT / COPY FROM SWIFTPOS' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT / COPY FROM SWIFTPOS' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/print-groups/import',
        ),
      ).toBe(true),
    )
    expect(
      calls.find(
        (c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/print-groups/import',
      )?.body,
    ).toEqual({ venueId: 'v1' })
  })

  it('adds a printer, toggles its print groups and deletes it', async () => {
    render(<SwiftPosPrintGroups venueId="v1" />)
    await waitFor(() => expect(screen.getByLabelText('NEW PRINTER NAME')).toBeTruthy())

    fireEvent.change(screen.getByLabelText('NEW PRINTER NAME'), { target: { value: 'Bar Printer' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD PRINTER' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/printers')).toBe(true),
    )
    expect(
      calls.find((c) => c.method === 'POST' && c.url === '/api/admin/swiftpos/printers')?.body,
    ).toEqual({ venueId: 'v1', name: 'Bar Printer', printGroupIds: [] })

    fireEvent.click(screen.getByRole('button', { name: 'TOGGLE Bar ON Grill Printer' }))
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'PUT' && c.url === '/api/admin/swiftpos/printers/p1'),
      ).toBe(true),
    )
    expect(
      calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/swiftpos/printers/p1')?.body,
    ).toEqual({ venueId: 'v1', printGroupIds: ['g-grill', 'g-bar'] })

    fireEvent.click(screen.getByRole('button', { name: 'DELETE PRINTER' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === 'DELETE' && c.url.startsWith('/api/admin/swiftpos/printers/p1?'),
        ),
      ).toBe(true),
    )
  })

  it('is view-only when the viewer lacks ops.menus.edit', async () => {
    globalThis.fetch = mockFetch({ ...PAYLOAD, canEdit: false })
    render(<SwiftPosPrintGroups venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/VIEW ONLY/)).toBeTruthy())
    expect((screen.getByRole('button', { name: 'ADD PRINT GROUP' }) as HTMLButtonElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'IMPORT / COPY FROM SWIFTPOS' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'ADD PRINTER' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})

function withinGroup(groupId: string): HTMLElement {
  const input = screen.getByLabelText(`PRINT GROUP NAME ${groupId}`)
  const container = input.closest('div.border')
  if (!container) throw new Error(`group container ${groupId} not found`)
  return container as HTMLElement
}
