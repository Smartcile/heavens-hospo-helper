import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SupplierPurchasingPanel } from '@/components/admin/SupplierPurchasingPanel'

let posts: { url: string; body: Record<string, unknown> }[] = []
let learnError: { status: number; body: unknown } | null = null

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const u = String(url)
    const json = (data: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
    if (init?.method === 'POST') {
      posts.push({ url: u, body: JSON.parse(String(init.body)) })
      if (u.startsWith('/api/admin/supplier-templates/learn-prompt') && learnError) {
        return Promise.resolve({
          ok: false,
          status: learnError.status,
          json: () => Promise.resolve(learnError?.body),
        })
      }
      return json({ ok: true })
    }
    if (u.startsWith('/api/admin/supplier-item-codes')) return json([])
    if (u.startsWith('/api/admin/supplier-aliases')) return json([])
    if (u.startsWith('/api/admin/supplier-templates')) return json([])
    if (u.startsWith('/api/admin/inventory')) {
      return json([
        { id: 'i1', name: 'FLOUR', unit: 'KG' },
        { id: 'i2', name: 'SUGAR', unit: 'KG' },
      ])
    }
    return json([])
  }) as unknown as typeof fetch
}

describe('SupplierPurchasingPanel', () => {
  beforeEach(() => {
    posts = []
    learnError = null
    globalThis.fetch = mockFetch()
  })
  afterEach(() => vi.restoreAllMocks())

  it('filters the SKU and alias item pickers and posts the picked item', async () => {
    render(<SupplierPurchasingPanel supplierId="sup1" venueId="v1" />)

    const skuPicker = await screen.findByLabelText('SKU ITEM')
    // Wait for the inventory options to load before opening the picker.
    fireEvent.focus(skuPicker)
    await waitFor(() => expect(screen.getByRole('option', { name: 'SUGAR · KG' })).toBeTruthy())
    fireEvent.change(skuPicker, { target: { value: 'SUG' } })
    expect(screen.getByRole('option', { name: 'SUGAR · KG' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'FLOUR · KG' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'SUGAR · KG' }))
    expect((skuPicker as HTMLInputElement).value).toBe('SUGAR · KG')

    fireEvent.change(screen.getByLabelText('SKU CODE'), { target: { value: 'SUG-1' } })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD SKU' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].url).toBe('/api/admin/supplier-item-codes')
    expect(posts[0].body).toMatchObject({ inventoryItemId: 'i2', supplierSku: 'SUG-1' })

    const aliasPicker = screen.getByLabelText('ALIAS ITEM')
    fireEvent.focus(aliasPicker)
    fireEvent.change(aliasPicker, { target: { value: 'FLO' } })
    expect(screen.getByRole('option', { name: 'FLOUR · KG' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'SUGAR · KG' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'FLOUR · KG' }))
    fireEvent.change(screen.getByLabelText('ALIAS TEXT'), { target: { value: 'PLAIN FLOUR' } })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD ALIAS' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].url).toBe('/api/admin/supplier-aliases')
    expect(posts[1].body).toMatchObject({ inventoryItemId: 'i1', text: 'PLAIN FLOUR' })
  })

  it('shows the server error detail when the learn prompt fails', async () => {
    learnError = {
      status: 422,
      body: { error: 'COULD NOT READ THE PDF', detail: 'PDF TEXT EXTRACTION FAILED: missing worker' },
    }
    render(<SupplierPurchasingPanel supplierId="sup1" venueId="v1" />)

    fireEvent.click(await screen.findByText('LEARN TEMPLATE'))
    fireEvent.change(screen.getByLabelText('SAMPLE INVOICE TEXT'), {
      target: { value: 'TAX INVOICE: 1' },
    })
    fireEvent.click(screen.getByText('BUILD PROMPT'))

    await screen.findByText(
      'COULD NOT READ THE PDF — PDF TEXT EXTRACTION FAILED: missing worker',
    )
  })
})
