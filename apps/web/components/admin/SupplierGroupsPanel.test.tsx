import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SupplierGroupsPanel } from './SupplierGroupsPanel'

const GROUPS = [
  {
    id: 'g1',
    name: 'KITCHEN',
    departmentId: 'd1',
    departmentName: 'BOH',
    sortOrder: 1,
    isActive: true,
    supplierCount: 2,
  },
  {
    id: 'g2',
    name: 'OLD GROUP',
    departmentId: 'd2',
    departmentName: 'FOH',
    sortOrder: 0,
    isActive: false,
    supplierCount: 0,
  },
]

const DEPARTMENTS = [
  { id: 'd1', name: 'BOH' },
  { id: 'd2', name: 'FOH' },
]

function okJson(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status < 400,
    status,
    json: async () => data,
  } as Response)
}

function mockFetch(options: { error?: string } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const spy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === '/api/admin/supplier-groups/department-options') return okJson(DEPARTMENTS)
    if (url === '/api/admin/supplier-groups' && (!init?.method || init.method === 'GET')) {
      return okJson(GROUPS)
    }
    if (url === '/api/admin/supplier-groups' && init?.method === 'POST') {
      if (options.error) return okJson({ error: options.error }, 409)
      return okJson({ ...GROUPS[0], id: 'g-new', name: 'BAR', sortOrder: 5 }, 201)
    }
    if (url.startsWith('/api/admin/supplier-groups/') && init?.method === 'PUT') {
      if (options.error) return okJson({ error: options.error }, 409)
      return okJson({ ...GROUPS[0], name: 'KITCHEN 2' })
    }
    if (url.startsWith('/api/admin/supplier-groups/') && init?.method === 'DELETE') {
      return okJson({ success: true, suppliersDetached: 2 })
    }
    return okJson([])
  })
  vi.spyOn(global, 'fetch').mockImplementation(spy)
  return { spy, calls }
}

describe('SupplierGroupsPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists groups with department, sort order, active state and supplier count', async () => {
    mockFetch()
    render(<SupplierGroupsPanel />)

    expect(await screen.findByText('KITCHEN')).toBeTruthy()
    expect(screen.getByText('MASTER GROUPS (2)')).toBeTruthy()
    expect(screen.getByText(/DEPARTMENT: BOH · SORT 1 · 2 SUPPLIERS/)).toBeTruthy()
    expect(screen.getByText(/DEPARTMENT: FOH · SORT 0 · 0 SUPPLIERS/)).toBeTruthy()
    expect(screen.getByText('[INACTIVE]')).toBeTruthy()
  })

  it('creates a group with owning department, sort order and active flag', async () => {
    const { calls } = mockFetch()
    const onChanged = vi.fn()
    render(<SupplierGroupsPanel onChanged={onChanged} />)

    await screen.findByText('KITCHEN')
    fireEvent.click(screen.getByText('+ NEW GROUP'))
    fireEvent.change(screen.getByLabelText('GROUP NAME'), { target: { value: 'bar' } })
    fireEvent.change(screen.getByLabelText('OWNING DEPARTMENT'), { target: { value: 'd2' } })
    fireEvent.change(screen.getByLabelText('SORT ORDER'), { target: { value: '5' } })
    fireEvent.click(screen.getByLabelText('ACTIVE'))
    fireEvent.click(screen.getByText('SAVE GROUP'))

    await waitFor(() => {
      const post = calls.find(
        (call) => call.url === '/api/admin/supplier-groups' && call.init?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init!.body))).toEqual({
        name: 'BAR',
        departmentId: 'd2',
        sortOrder: 5,
        isActive: false,
      })
    })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('edits a group and deletes one with a supplier ungroup warning', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { calls } = mockFetch()
    const onChanged = vi.fn()
    render(<SupplierGroupsPanel onChanged={onChanged} />)

    await screen.findByText('KITCHEN')
    fireEvent.click(screen.getByLabelText('EDIT MASTER GROUP KITCHEN'))
    fireEvent.change(screen.getByLabelText('GROUP NAME'), { target: { value: 'kitchen 2' } })
    fireEvent.click(screen.getByText('SAVE GROUP'))

    await waitFor(() => {
      const put = calls.find(
        (call) =>
          call.url === '/api/admin/supplier-groups/g1' && call.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put!.init!.body))).toMatchObject({
        name: 'KITCHEN 2',
        departmentId: 'd1',
        sortOrder: 1,
        isActive: true,
      })
    })

    fireEvent.click(screen.getByLabelText('DELETE MASTER GROUP KITCHEN'))
    expect(window.confirm).toHaveBeenCalledWith(
      'DELETE MASTER GROUP "KITCHEN"? 2 SUPPLIERS WILL BE UNGROUPED.',
    )
    await waitFor(() => {
      const del = calls.find(
        (call) =>
          call.url === '/api/admin/supplier-groups/g1' && call.init?.method === 'DELETE',
      )
      expect(del).toBeTruthy()
    })
  })

  it('shows inline API errors and keeps the form open', async () => {
    mockFetch({ error: 'MASTER GROUP NAME ALREADY EXISTS' })
    render(<SupplierGroupsPanel />)

    await screen.findByText('KITCHEN')
    fireEvent.click(screen.getByText('+ NEW GROUP'))
    fireEvent.change(screen.getByLabelText('GROUP NAME'), { target: { value: 'BAR' } })
    fireEvent.click(screen.getByText('SAVE GROUP'))

    expect(await screen.findByText('MASTER GROUP NAME ALREADY EXISTS')).toBeTruthy()
    expect(screen.getByText('NEW MASTER GROUP')).toBeTruthy()
  })
})
