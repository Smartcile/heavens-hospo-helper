import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

import { SupplierCertificatesPanel } from '@/components/admin/SupplierCertificatesPanel'

const payload = {
  items: [
    {
      id: 'c1',
      venueId: 'v1',
      supplierId: 's1',
      supplierName: 'BIDFOOD',
      supplierContact: 'JANE',
      kind: 'FOOD_REGISTRATION',
      title: 'MPI FOOD IMPORTER REGISTRATION',
      reference: 'FIMP000345',
      issuedOn: null,
      expiresOn: '2027-08-02',
      reminderDays: 30,
      daysLeft: 230,
      status: 'VALID',
      hasFile: true,
      fileName: 'cert.pdf',
      sourceUrl: 'https://mpi.example/register',
      notes: null,
      verifiedByName: 'ADMIN USER',
      verifiedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'c2',
      venueId: 'v1',
      supplierId: 's1',
      supplierName: 'BIDFOOD',
      supplierContact: 'JANE',
      kind: 'FOOD_CONTROL_PLAN',
      title: 'OLD FCP CERTIFICATE',
      reference: null,
      issuedOn: null,
      expiresOn: '2026-12-01',
      reminderDays: 30,
      daysLeft: -14,
      status: 'EXPIRED',
      hasFile: false,
      fileName: null,
      sourceUrl: null,
      notes: null,
      verifiedByName: null,
      verifiedAt: null,
      createdAt: '2025-12-01T00:00:00.000Z',
    },
  ],
  summary: { total: 2, expired: 1, expiresToday: 0, expiring: 0, valid: 1, noExpiry: 0, needsAttention: 1 },
  suppliers: [
    {
      id: 's1',
      name: 'BIDFOOD',
      contact: 'JANE',
      email: 'orders@bidfood.co.nz',
      phone: '0800 123',
      certificateCount: 2,
      expired: 1,
      expiresToday: 0,
      expiring: 0,
      valid: 1,
      noExpiry: 0,
      needsAttention: 1,
    },
  ],
  canEdit: true,
  today: '2026-12-15',
}

function mockFetch() {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('/attachment')) {
      return { ok: true, json: async () => ({ fileName: 'health.pdf' }) } as Response
    }
    if (url.includes('/api/admin/supplier-certificates')) {
      if (init?.method === 'POST' || init?.method === 'PUT' || init?.method === 'DELETE') {
        return { ok: true, json: async () => ({ certificate: { id: 'c-new' } }) } as Response
      }
      return { ok: true, json: async () => payload } as Response
    }
    return { ok: true, json: async () => ({}) } as Response
  })
}

describe('SupplierCertificatesPanel', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the certificate list, expiry badges, private file link, register and summary', async () => {
    mockFetch()
    render(<SupplierCertificatesPanel venueId="v1" />)

    expect(await screen.findByText('SUPPLIER CERTIFICATES')).toBeDefined()
    expect(await screen.findByText('MPI FOOD IMPORTER REGISTRATION')).toBeDefined()
    expect(screen.getByText('OLD FCP CERTIFICATE')).toBeDefined()
    expect(screen.getAllByText('VALID').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('EXPIRED').length).toBeGreaterThanOrEqual(2)
    const view = screen.getByText('VIEW FILE ↗').getAttribute('href') ?? ''
    expect(view).toBe('/api/admin/supplier-certificates/c1/file?venueId=v1&inline=1')
    expect(screen.getByText('MPI SOURCE ↗').getAttribute('href')).toBe('https://mpi.example/register')
    expect(screen.getAllByText('BIDFOOD').length).toBeGreaterThan(0)
    expect(screen.getByText(/JANE · 0800 123 · orders@bidfood\.co\.nz/)).toBeDefined()
    expect(screen.getByText('2 CERTIFICATES')).toBeDefined()
    expect(screen.getByText('SUPPLIER REGISTER (1)')).toBeDefined()
    expect(screen.getByText('⬇ PDF').getAttribute('href')).toContain('scope=suppliers')
    const csv = screen.getByText('⬇ CSV').getAttribute('href') ?? ''
    expect(csv).toContain('/api/admin/food-safety/report/export?format=csv&scope=suppliers')
    expect(csv).toContain('venueId=v1')
    const json = screen.getByText('⬇ JSON').getAttribute('href') ?? ''
    expect(json).toContain('/api/admin/food-safety/report/export?format=json&scope=suppliers')
    expect(json).toContain('venueId=v1')
  })

  it('adds a certificate and uploads its file to private storage', async () => {
    const fetchMock = mockFetch()
    render(<SupplierCertificatesPanel venueId="v1" />)
    await screen.findByText('MPI FOOD IMPORTER REGISTRATION')

    fireEvent.click(screen.getByText('+ ADD CERTIFICATE'))
    expect(await screen.findByText('ADD CERTIFICATE')).toBeDefined()
    const supplierSelects = screen.getAllByLabelText('SUPPLIER')
    fireEvent.change(supplierSelects[supplierSelects.length - 1], { target: { value: 's1' } })
    fireEvent.change(screen.getByLabelText('CERTIFICATE TITLE'), { target: { value: 'HEALTH CERT' } })
    fireEvent.change(screen.getByLabelText('EXPIRES ON (OPTIONAL)'), { target: { value: '2027-01-01' } })

    const file = new File(['%PDF-1.4'], 'health.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('CERTIFICATE FILE'), { target: { files: [file] } })
    fireEvent.click(screen.getByText('SAVE CERTIFICATE'))

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/supplier-certificates' && call[1]?.method === 'POST',
      )
      expect(createCall).toBeDefined()
      const body = JSON.parse(createCall![1]!.body as string)
      expect(body).toMatchObject({
        venueId: 'v1',
        supplierId: 's1',
        kind: 'FOOD_REGISTRATION',
        title: 'HEALTH CERT',
        expiresOn: '2027-01-01',
      })
      const uploadCall = fetchMock.mock.calls.find(
        (call) => String(call[0]).includes('/api/admin/supplier-certificates/c-new/attachment?venueId=v1'),
      )
      expect(uploadCall).toBeDefined()
      expect(uploadCall![1]?.method).toBe('POST')
      expect(uploadCall![1]?.body).toBeInstanceOf(FormData)
    })
  })

  it('renders the embedded supplier panel scoped to that supplier', async () => {
    const fetchMock = mockFetch()
    render(<SupplierCertificatesPanel venueId="v1" fixedSupplierId="s1" fixedSupplierName="BIDFOOD" />)

    expect(await screen.findByText('FOOD SAFETY CERTIFICATES')).toBeDefined()
    await screen.findByText('MPI FOOD IMPORTER REGISTRATION')
    const getUrl = String(fetchMock.mock.calls[0][0])
    expect(getUrl).toContain('/api/admin/supplier-certificates?')
    expect(getUrl).toContain('venueId=v1')
    expect(getUrl).toContain('supplierId=s1')
    expect(screen.getByText('+ ADD CERTIFICATE')).toBeDefined()
    expect(screen.getByText('MPI LOOKUP')).toBeDefined()
    // The embedded supplier panel deliberately has no report/export buttons.
    expect(screen.queryByText('⬇ PDF')).toBeNull()
    expect(screen.queryByText('⬇ CSV')).toBeNull()
    expect(screen.queryByText('⬇ JSON')).toBeNull()
  })

  it('opens the MPI lookup modal from the certificates tab', async () => {
    mockFetch()
    render(<SupplierCertificatesPanel venueId="v1" />)
    await screen.findByText('MPI FOOD IMPORTER REGISTRATION')
    fireEvent.click(screen.getByText('MPI LOOKUP'))
    expect(await screen.findByText('MPI REGISTER LOOKUP')).toBeDefined()
  })
})
