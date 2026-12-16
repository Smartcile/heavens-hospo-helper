import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

import { ProvenMethodsClient } from '@/components/admin/ProvenMethodsClient'

const baseProof = {
  proven: true,
  progress: 3,
  streak: 3,
  status: 'PROVEN',
  label: 'PROVEN',
  lastProofOn: '2026-12-01',
  lastCheckOn: '2026-12-03',
  lastBatchOn: null,
  lastBatchPassed: null,
  batchDueOn: '2026-12-10',
  attention: false,
  proofRuns: 3,
  batchChecks: 0,
}

const payload = {
  methods: [
    {
      id: 'm1',
      name: 'ROAST CHICKEN',
      methodType: 'COOK_POULTRY_MINCE_LIVER',
      description: '180C oven',
      menuItemId: 'mi1',
      menuItemName: 'ROAST CHICKEN',
      recipeId: null,
      isActive: true,
      proof: baseProof,
    },
    {
      id: 'm2',
      name: 'CHICKEN SOUP',
      methodType: 'REHEAT',
      description: null,
      menuItemId: null,
      menuItemName: null,
      recipeId: null,
      isActive: true,
      proof: { ...baseProof, proven: false, progress: 1, streak: 1, status: 'UNPROVEN', label: '1/3', batchDueOn: null },
    },
    {
      id: 'm3',
      name: 'DUCK',
      methodType: 'ROAST_DUCK',
      description: null,
      menuItemId: null,
      menuItemName: null,
      recipeId: null,
      isActive: true,
      proof: { ...baseProof, status: 'DUE_WEEKLY', label: 'DUE WEEKLY', attention: true },
    },
  ],
  options: {
    suppliers: [],
    staff: [],
    menuItems: [{ id: 'mi1', name: 'ROAST CHICKEN' }],
    inventoryItems: [],
    methods: [],
  },
  today: '2026-12-15',
  canEdit: true,
}

function mockFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('/api/admin/food-safety/methods')) {
      if (init?.method === 'POST' || init?.method === 'PUT' || init?.method === 'DELETE') {
        return { ok: true, json: async () => ({ method: { id: 'm-new' } }) } as Response
      }
      return { ok: true, json: async () => payload } as Response
    }
    return { ok: true, json: async () => ({ ok: true }) } as Response
  })
}

describe('ProvenMethodsClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders methods with proof progress (n/3), PROVEN/DUE WEEKLY badges and dish links', async () => {
    mockFetch()
    render(<ProvenMethodsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('PROVEN METHODS')).toBeDefined()
    expect(await screen.findByText('CHICKEN SOUP')).toBeDefined()
    expect(screen.getByText('DUCK')).toBeDefined()
    expect(screen.getAllByText('3/3').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('1/3')).toBeDefined()
    expect(screen.getAllByText('PROVEN').length).toBeGreaterThan(0)
    expect(screen.getByText('DUE WEEKLY')).toBeDefined()
    expect(screen.getByText('NOT YET PROVEN')).toBeDefined()
    expect(screen.getByText('DISH: ROAST CHICKEN')).toBeDefined()
    expect(screen.getAllByText('HISTORY')[0].getAttribute('href')).toContain('/admin/compliance?tab=records&methodId=m1')
    expect(screen.getByText('⬇ PDF').getAttribute('href')).toContain('scope=methods')
    const csv = screen.getByText('⬇ CSV').getAttribute('href') ?? ''
    expect(csv).toContain('/api/admin/food-safety/report/export?format=csv&scope=methods')
    expect(csv).toContain('venueId=v1')
    const json = screen.getByText('⬇ JSON').getAttribute('href') ?? ''
    expect(json).toContain('/api/admin/food-safety/report/export?format=json&scope=methods')
    expect(json).toContain('venueId=v1')
  })

  it('creates a method attached to a dish and POSTs the payload', async () => {
    const fetchMock = mockFetch()
    render(<ProvenMethodsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('CHICKEN SOUP')

    fireEvent.click(screen.getByText('+ ADD METHOD'))
    expect(await screen.findByText('ADD PROVEN METHOD')).toBeDefined()
    fireEvent.change(screen.getByLabelText('METHOD NAME'), { target: { value: 'ROAST BEEF' } })
    fireEvent.change(screen.getByLabelText('METHOD TYPE'), { target: { value: 'REHEAT' } })
    fireEvent.change(screen.getByLabelText('ATTACH TO DISH (OPTIONAL)'), { target: { value: 'mi1' } })

    fireEvent.click(screen.getByText('SAVE METHOD'))
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/food-safety/methods' && call[1]?.method === 'POST',
      )
      expect(post).toBeDefined()
      expect(JSON.parse(post![1]!.body as string)).toEqual({
        venueId: 'v1',
        name: 'ROAST BEEF',
        methodType: 'REHEAT',
        description: null,
        menuItemId: 'mi1',
        isActive: true,
      })
    })
  })

  it('opens a batch check record pre-linked to the method and its record type', async () => {
    mockFetch()
    render(<ProvenMethodsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('CHICKEN SOUP')

    fireEvent.click(screen.getAllByText('+ BATCH CHECK')[0])
    expect(await screen.findByText('ADD RECORD')).toBeDefined()
    expect(screen.getByText('COOKING CHECKS (POULTRY, MINCE, LIVER)')).toBeDefined()
    expect((screen.getByLabelText('LINKED METHOD') as HTMLSelectElement).value).toBe('m1')
    expect((screen.getByLabelText('PROOF RUN') as HTMLInputElement).checked).toBe(false)
  })
})
