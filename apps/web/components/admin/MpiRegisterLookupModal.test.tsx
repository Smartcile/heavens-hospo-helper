import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

import { MpiRegisterLookupModal } from '@/components/admin/MpiRegisterLookupModal'

const lookupResponse = {
  query: 'Tasti',
  registers: [
    {
      register: 'FOOD_IMPORTER',
      results: [
        {
          register: 'FOOD_IMPORTER',
          registrationNumber: 'FIMP000345',
          status: 'Registered',
          expiryDate: '02/08/2027',
          expiresOn: '2027-08-02',
          legalName: 'Tasti Products Limited',
          tradingName: 'Tasti & Co',
          nzbn: '9421000000000',
          physicalLocation: '12 Rosebank Road',
          townCity: 'Auckland',
          suspensionType: null,
          registrationType: null,
          fcpTemplateType: null,
        },
      ],
    },
    {
      register: 'FOOD_CONTROL_PLAN',
      results: [
        {
          register: 'FOOD_CONTROL_PLAN',
          registrationNumber: 'MPI000631/1',
          status: 'Registered',
          expiryDate: '7/08/2027',
          expiresOn: '2027-08-07',
          legalName: 'Bidfood New Zealand Limited',
          tradingName: 'Bidfood Foodservice Whangarei',
          nzbn: null,
          physicalLocation: 'Cnr Central Ave & Porowini Ave',
          townCity: 'Whangarei',
          suspensionType: null,
          registrationType: 'Template FCP',
          fcpTemplateType: 'MPI Issued Template (s.39)',
        },
        {
          register: 'FOOD_CONTROL_PLAN',
          registrationNumber: 'AKC001793/1',
          status: 'Registered',
          expiryDate: null,
          expiresOn: null,
          legalName: 'Tasti Foods Ltd',
          tradingName: 'Tasti',
          nzbn: null,
          physicalLocation: '1 Factory Road',
          townCity: 'Auckland',
          suspensionType: null,
          registrationType: 'Template FCP',
          fcpTemplateType: 'Template FCP - Food Service',
        },
      ],
    },
  ],
  links: {
    fcpRegister: 'https://mpi.my.salesforce-sites.com/publicregister/',
    importerRegister: 'https://mpi.my.salesforce-sites.com/publicregister/FoodImporterSearch',
  },
}

function mockFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('/api/admin/food-safety/mpi-lookup')) {
      return { ok: true, json: async () => lookupResponse } as Response
    }
    if (url.includes('/api/admin/supplier-certificates') && init?.method === 'POST') {
      return { ok: true, json: async () => ({ certificate: { id: 'c1' } }) } as Response
    }
    return { ok: true, json: async () => ({}) } as Response
  })
}

describe('MpiRegisterLookupModal', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('searches both registers, supports multi-select and adds one certificate per selected result', async () => {
    const fetchMock = mockFetch()
    const onAdded = vi.fn()
    const onClose = vi.fn()
    render(
      <MpiRegisterLookupModal
        venueId="v1"
        supplierOptions={[{ id: 's1', name: 'BIDFOOD' }]}
        onClose={onClose}
        onAdded={onAdded}
      />,
    )

    expect(screen.getByText('MPI REGISTER LOOKUP')).toBeDefined()
    fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's1' } })
    fireEvent.change(screen.getByLabelText('SEARCH MPI REGISTERS'), { target: { value: 'Tasti' } })
    fireEvent.click(screen.getByText('SEARCH'))

    const importerBox = await screen.findByLabelText('SELECT FIMP000345')
    const fcpBox = await screen.findByLabelText('SELECT AKC001793/1')
    expect(screen.getByLabelText('SELECT MPI000631/1')).toBeDefined()
    expect(screen.getByText(/Tasti Products Limited/)).toBeDefined()
    expect(screen.getAllByText(/Template FCP/).length).toBeGreaterThan(0)
    expect(screen.getByText(/EXPIRES 7\/08\/2027/)).toBeDefined()
    expect(screen.getByText(/NO EXPIRY LISTED/)).toBeDefined()

    fireEvent.click(importerBox)
    fireEvent.click(fcpBox)
    expect(screen.getByText('ADD SELECTED CERTIFICATES (2)')).toBeDefined()
    fireEvent.click(screen.getByText('ADD SELECTED CERTIFICATES (2)'))

    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === '/api/admin/supplier-certificates' && call[1]?.method === 'POST',
      )
      expect(posts).toHaveLength(2)
      const first = JSON.parse(posts[0][1]!.body as string)
      expect(first).toMatchObject({
        venueId: 'v1',
        supplierId: 's1',
        kind: 'FOOD_REGISTRATION',
        title: 'MPI FOOD IMPORTER REGISTRATION',
        reference: 'FIMP000345',
        expiresOn: '2027-08-02',
        sourceUrl: 'https://mpi.my.salesforce-sites.com/publicregister/FoodImporterSearch',
      })
      expect(first.notes).toContain('LEGAL NAME: Tasti Products Limited')
      const second = JSON.parse(posts[1][1]!.body as string)
      expect(second).toMatchObject({
        title: 'MPI FOOD CONTROL PLAN / NATIONAL PROGRAMME REGISTRATION',
        reference: 'AKC001793/1',
        expiresOn: null,
        sourceUrl: 'https://mpi.my.salesforce-sites.com/publicregister/',
      })
    })
    expect(onAdded).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('shows a resolved FCP expiry and saves it on the certificate', async () => {
    const fetchMock = mockFetch()
    const onAdded = vi.fn()
    const onClose = vi.fn()
    render(
      <MpiRegisterLookupModal
        venueId="v1"
        supplierId="s1"
        supplierName="Bidfood"
        onClose={onClose}
        onAdded={onAdded}
      />,
    )

    fireEvent.change(screen.getByLabelText('SEARCH MPI REGISTERS'), { target: { value: 'Bidfood' } })
    fireEvent.click(screen.getByText('SEARCH'))

    const fcpBox = await screen.findByLabelText('SELECT MPI000631/1')
    expect(screen.getByText(/EXPIRES 7\/08\/2027/)).toBeDefined()
    expect(screen.queryByText(/NO EXPIRY LISTED/)).not.toBeNull()
    fireEvent.click(fcpBox)
    fireEvent.click(screen.getByText('ADD SELECTED CERTIFICATES (1)'))

    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === '/api/admin/supplier-certificates' && call[1]?.method === 'POST',
      )
      expect(posts).toHaveLength(1)
      const body = JSON.parse(posts[0][1]!.body as string)
      expect(body).toMatchObject({
        venueId: 'v1',
        supplierId: 's1',
        kind: 'FOOD_REGISTRATION',
        title: 'MPI FOOD CONTROL PLAN / NATIONAL PROGRAMME REGISTRATION',
        reference: 'MPI000631/1',
        expiresOn: '2027-08-07',
        sourceUrl: 'https://mpi.my.salesforce-sites.com/publicregister/',
      })
    })
    expect(onAdded).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('requires a keyword of at least 2 characters before searching', async () => {
    const fetchMock = mockFetch()
    render(<MpiRegisterLookupModal venueId="v1" supplierId="s1" supplierName="" onClose={vi.fn()} onAdded={vi.fn()} />)

    fireEvent.click(screen.getByText('SEARCH'))
    expect(await screen.findByText('ENTER AT LEAST 2 CHARACTERS TO SEARCH THE MPI REGISTERS')).toBeDefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires a supplier before adding certificates', async () => {
    const fetchMock = mockFetch()
    render(<MpiRegisterLookupModal venueId="v1" onClose={vi.fn()} onAdded={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('SEARCH MPI REGISTERS'), { target: { value: 'Tasti' } })
    fireEvent.click(screen.getByText('SEARCH'))
    fireEvent.click(await screen.findByLabelText('SELECT FIMP000345'))
    const addButton = screen.getByText('ADD SELECTED CERTIFICATES (1)') as HTMLButtonElement
    expect(addButton.disabled).toBe(true)
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/admin/supplier-certificates')).toBe(false)
  })

  it('shows per-register status + last success/failure and never renders NO MATCHES for an unexpected response', async () => {
    const response = {
      query: 'Tasti',
      registers: [
        {
          register: 'FOOD_IMPORTER',
          results: [],
          status: 'UNEXPECTED',
          error: 'MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY',
          fetchedAt: '2026-12-17T01:00:00.000Z',
          cached: false,
        },
        {
          register: 'FOOD_CONTROL_PLAN',
          results: [],
          status: 'EMPTY',
          fetchedAt: '2026-12-17T01:00:00.000Z',
          cached: true,
        },
      ],
      diagnostics: [
        {
          register: 'FOOD_IMPORTER',
          lastSuccessAt: null,
          lastErrorAt: '2026-12-17T01:00:00.000Z',
          lastStatus: 'UNEXPECTED',
          lastError: 'MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY',
          resultCount: null,
        },
        {
          register: 'FOOD_CONTROL_PLAN',
          lastSuccessAt: '2026-12-16T23:00:00.000Z',
          lastErrorAt: null,
          lastStatus: 'EMPTY',
          lastError: null,
          resultCount: 0,
        },
      ],
      links: {
        fcpRegister: 'https://mpi.my.salesforce-sites.com/publicregister/',
        importerRegister: 'https://mpi.my.salesforce-sites.com/publicregister/FoodImporterSearch',
      },
    }
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/admin/food-safety/mpi-lookup')) {
        return { ok: true, json: async () => response } as Response
      }
      return { ok: true, json: async () => ({}) } as Response
    })

    render(<MpiRegisterLookupModal venueId="v1" supplierId="s1" supplierName="Tasti" onClose={vi.fn()} onAdded={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('SEARCH MPI REGISTERS'), { target: { value: 'Tasti' } })
    fireEvent.click(screen.getByText('SEARCH'))

    expect(await screen.findByText('MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY')).toBeDefined()
    expect(screen.getAllByText('NO MATCHES')).toHaveLength(1)
    expect(screen.getAllByText('ERROR')).toHaveLength(1)
    expect(screen.getByText(/NO RESULTS · CACHED/)).toBeDefined()
    expect(screen.getByText(/LAST SUCCESS NEVER/)).toBeDefined()
    expect(screen.getByText(/LAST FAILURE 2026-12-17 01:00/)).toBeDefined()
    expect(screen.getByText(/LAST STATUS UNEXPECTED/)).toBeDefined()
    expect(screen.getByText(/LAST STATUS EMPTY · 0 RESULTS/)).toBeDefined()
  })
})
