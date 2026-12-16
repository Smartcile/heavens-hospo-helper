import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import { FoodSafetyRecordsClient } from '@/components/admin/FoodSafetyRecordsClient'

const payload = {
  records: [
    {
      id: 'r1',
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-10',
      recordTime: '08:00',
      title: 'FRIDGE CHECK',
      summary: 'FRIDGE 1 · 3°C',
      result: 'PASS',
      isProof: false,
      notes: null,
      data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 3 },
      methodId: null,
      supplierId: null,
      staffId: null,
      menuItemId: null,
      inventoryItemId: null,
      recordedByName: 'JANE',
    },
    {
      id: 'r2',
      type: 'COOK_CHECK',
      recordDate: '2026-12-11',
      recordTime: '12:00',
      title: 'LUNCH COOK',
      summary: 'CHICKEN · 60°C',
      result: 'FAIL',
      isProof: true,
      notes: 'RECHECKED',
      data: { food: 'CHICKEN', tempC: 60 },
      methodId: 'm1',
      methodName: 'ROAST CHICKEN',
      supplierId: null,
      staffId: null,
      menuItemId: null,
      inventoryItemId: null,
      recordedByName: 'JANE',
    },
  ],
  options: {
    suppliers: [{ id: 's1', name: 'BIDFOOD' }],
    staff: [{ id: 'st1', name: 'JANE SMITH' }],
    menuItems: [{ id: 'mi1', name: 'ROAST CHICKEN' }],
    inventoryItems: [],
    methods: [{ id: 'm1', name: 'ROAST CHICKEN' }],
  },
  today: '2026-12-15',
  canCreate: true,
  canEdit: true,
  canDelete: true,
}

const recallResult = {
  checkedAt: '2026-12-15T01:00:00.000Z',
  recallCount: 2,
  recalls: [],
  matches: [
    {
      recallTitle: 'Tasti sesame snack recalled',
      recallUrl: 'https://www.mpi.govt.nz/recalls/tasti',
      kind: 'SUPPLIER' as const,
      id: 's1',
      name: 'TASTI',
    },
  ],
}

function mockFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('/api/admin/food-safety/records')) {
      if (init?.method === 'POST' || init?.method === 'PUT' || init?.method === 'DELETE') {
        return { ok: true, json: async () => ({ record: payload.records[0], ok: true }) } as Response
      }
      return { ok: true, json: async () => payload } as Response
    }
    if (url.includes('/api/admin/food-safety/recalls/check')) {
      return { ok: true, json: async () => recallResult } as Response
    }
    return { ok: true, json: async () => ({}) } as Response
  })
}

describe('FoodSafetyRecordsClient', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the record list with PASS/FAIL badges, report links and category PDFs', async () => {
    mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)

    expect(await screen.findByText('FOOD SAFETY RECORDS')).toBeDefined()
    expect(await screen.findByText('FRIDGE CHECK')).toBeDefined()
    expect(screen.getByText('LUNCH COOK')).toBeDefined()
    expect(screen.getAllByText('PASS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FAIL').length).toBeGreaterThan(0)
    expect(screen.getByText('ALERT RAISED')).toBeDefined()
    expect(screen.getByText('PROOF RUN')).toBeDefined()

    const full = screen.getByText('⬇ FULL REPORT').getAttribute('href') ?? ''
    expect(full).toContain('/api/admin/food-safety/report/pdf?scope=full')
    const csv = screen.getByText('⬇ CSV').getAttribute('href') ?? ''
    expect(csv).toContain('/api/admin/food-safety/report/export?format=csv&scope=full')
    expect(csv).toContain('venueId=v1')
    const json = screen.getByText('⬇ JSON').getAttribute('href') ?? ''
    expect(json).toContain('/api/admin/food-safety/report/export?format=json&scope=full')
    expect(json).toContain('venueId=v1')
    const tempsPdf = screen.getByText('⬇ TEMPERATURES').getAttribute('href') ?? ''
    expect(tempsPdf).toContain('scope=category&category=TEMPERATURES')
  })

  it('passes the selected from/to period through the report and export links', async () => {
    mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('FRIDGE CHECK')

    fireEvent.change(screen.getByLabelText('FILTER FROM'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('FILTER TO'), { target: { value: '2026-12-15' } })

    expect(screen.getByText('⬇ FULL REPORT').getAttribute('href')).toBe(
      '/api/admin/food-safety/report/pdf?scope=full&venueId=v1&from=2026-12-01&to=2026-12-15',
    )
    expect(screen.getByText('⬇ CSV').getAttribute('href')).toBe(
      '/api/admin/food-safety/report/export?format=csv&scope=full&venueId=v1&from=2026-12-01&to=2026-12-15',
    )
    expect(screen.getByText('⬇ JSON').getAttribute('href')).toBe(
      '/api/admin/food-safety/report/export?format=json&scope=full&venueId=v1&from=2026-12-01&to=2026-12-15',
    )
  })

  it('filters by category, type and result', async () => {
    mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('FRIDGE CHECK')

    fireEvent.change(screen.getByLabelText('FILTER CATEGORY'), { target: { value: 'COOKING_COOLING' } })
    await waitFor(() => expect(screen.queryByText('FRIDGE CHECK')).toBeNull())
    expect(screen.getByText('LUNCH COOK')).toBeDefined()

    fireEvent.click(screen.getByText('CLEAR FILTERS'))
    await screen.findByText('FRIDGE CHECK')
    fireEvent.change(screen.getByLabelText('FILTER RESULT'), { target: { value: 'FAIL' } })
    await waitFor(() => expect(screen.queryByText('FRIDGE CHECK')).toBeNull())
    expect(screen.getByText('LUNCH COOK')).toBeDefined()
  })

  it('opens the schema-driven add modal, shows the live verdict and POSTs the record', async () => {
    const fetchMock = mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('FRIDGE CHECK')

    fireEvent.click(screen.getByText('+ ADD RECORD'))
    expect(await screen.findByText('ADD RECORD')).toBeDefined()

    fireEvent.change(screen.getByLabelText('FRIDGE / FREEZER'), { target: { value: 'FRIDGE 1' } })
    const typeSelects = screen.getAllByLabelText('TYPE')
    fireEvent.change(typeSelects[typeSelects.length - 1], { target: { value: 'CHILLED' } })
    fireEvent.change(screen.getByLabelText('TEMPERATURE'), { target: { value: '8' } })

    // Live summary + verdict update as the fields are typed.
    expect(await screen.findByText('FRIDGE 1 · 8°C')).toBeDefined()

    fireEvent.click(screen.getByText('SAVE RECORD'))
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/food-safety/records' && call[1]?.method === 'POST',
      )
      expect(post).toBeDefined()
      const body = JSON.parse(post![1]!.body as string)
      expect(body.venueId).toBe('v1')
      expect(body.type).toBe('FRIDGE_TEMP')
      expect(body.recordDate).toBe('2026-12-15')
      expect(body.data).toEqual({ fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 8 })
    })
  })

  it('runs the MPI recall cross-check panel', async () => {
    mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('FRIDGE CHECK')

    fireEvent.click(screen.getByText('CHECK RECALLS'))
    expect(await screen.findByText('SUPPLIER: TASTI')).toBeDefined()
    expect(screen.getByText('Tasti sesame snack recalled ↗')).toBeDefined()
    expect(screen.getByText(/2 RECALLS CHECKED/)).toBeDefined()
    expect(screen.getByText(/MPI LIST IS THE AUTHORITY/)).toBeDefined()
  })

  it('shows curated Food Standards Code guidance in RESOURCES and the add-record modal', async () => {
    mockFetch()
    render(<FoodSafetyRecordsClient role="ADMIN" sessionVenueId="v1" defaultVenueId="v1" />)
    await screen.findByText('FRIDGE CHECK')

    // The existing flat Code button stays, with the curated block below it.
    expect(screen.getByText('AUSTRALIA NZ FOOD STANDARDS CODE ↗')).toBeDefined()
    expect(screen.getByText('FOOD STANDARDS CODE - GUIDANCE ONLY')).toBeDefined()
    expect(screen.getByText(/GUIDANCE ONLY - CHECK THE FOOD STANDARDS CODE AND YOUR VERIFIER/)).toBeDefined()

    const additives = screen.getByText('ADDITIVES AND PROCESSING AIDS ↗')
    expect(additives.getAttribute('href')).toBe('https://www.foodstandards.gov.au/consumer/additives')
    expect(additives.getAttribute('target')).toBe('_blank')
    expect(additives.getAttribute('rel')).toBe('noreferrer')
    expect(screen.getByText('FOOD STANDARDS CODE LEGISLATION ↗')).toBeDefined()

    fireEvent.click(screen.getByText('+ ADD RECORD'))
    expect(await screen.findByText('ADD RECORD')).toBeDefined()
    // Modal guidance defaults to the selected type (FRIDGE_TEMP -> TEMPERATURES).
    expect(screen.getByText('KEEPING FOOD AT THE RIGHT TEMPERATURE ↗')).toBeDefined()

    fireEvent.change(screen.getByLabelText('RECORD TYPE'), { target: { value: 'ALLERGEN_CHECK' } })
    expect(screen.queryByText('KEEPING FOOD AT THE RIGHT TEMPERATURE ↗')).toBeNull()
    // ALLERGEN_CHECK prepends allergen labelling + labelling, then its category links.
    expect(screen.getByText('FOOD TRACEABILITY ↗')).toBeDefined()
    const allergenLinks = screen.getAllByRole('link', { name: /ALLERGEN LABELLING FOR FOOD BUSINESSES/ })
    expect(allergenLinks).toHaveLength(2) // RESOURCES general topic + modal type guidance
    for (const link of allergenLinks) {
      expect(link.getAttribute('href')).toBe(
        'https://www.foodstandards.gov.au/business/labelling/allergen-labelling',
      )
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noreferrer')
    }
    expect(screen.getAllByRole('link', { name: 'LABELLING ↗' })).toHaveLength(2)
    expect(
      screen.getAllByText(/GUIDANCE ONLY - CHECK THE FOOD STANDARDS CODE AND YOUR VERIFIER/).length,
    ).toBeGreaterThanOrEqual(2)
  })
})
