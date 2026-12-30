import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({ numPages: 0, destroy: vi.fn(), getPage: vi.fn() }),
  })),
}))

import { PrintProfilesPanel } from '@/components/admin/PrintProfilesPanel'

const PROFILE = {
  id: 'p1',
  name: 'A5 VOUCHER',
  paper: 'A5',
  orientation: 'LANDSCAPE',
  marginMm: 8,
  stubRatio: 0.3,
  stubSide: 'LEFT',
  remainderKind: 'ADVERT',
  blocks: [],
  isDefault: true,
}

const jsonResponse = (data: unknown, ok = true, status = ok ? 200 : 422) =>
  ({ ok, status, json: async () => data } as Response)

const pdfResponse = () =>
  ({ ok: true, status: 200, blob: async () => new Blob(['pdf']) } as Response)

const previewCalls: Record<string, unknown>[] = []
const savedBodies: Array<{ url: string; method: string; body: Record<string, unknown> }> = []

function mockApi(initialProfiles: unknown[] = [PROFILE]) {
  let profiles = [...initialProfiles]
  const spy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/print-profiles/preview')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      previewCalls.push(body)
      return pdfResponse()
    }
    if (url.startsWith('/api/admin/print-profiles?') && method === 'GET') {
      return jsonResponse(profiles)
    }
    if (url.startsWith('/api/admin/print-profiles?') && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      savedBodies.push({ url, method, body })
      const created = { id: 'p-new', ...body }
      profiles = [...profiles, created]
      return jsonResponse(created, true, 201)
    }
    if (url.includes('/api/admin/print-profiles/') && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      savedBodies.push({ url, method, body })
      const id = url.split('/api/admin/print-profiles/')[1].split('?')[0]
      if (body.isDefault === true) {
        profiles = profiles.map((p) => ({
          ...(p as Record<string, unknown>),
          isDefault: (p as { id: string }).id === id,
        })) as typeof profiles
      }
      const updated = (profiles.find((p) => (p as { id: string }).id === id) ?? { id, ...body }) as Record<string, unknown>
      return jsonResponse({ ...updated, ...body })
    }
    if (url.includes('/api/admin/print-profiles/') && method === 'DELETE') {
      const id = url.split('/api/admin/print-profiles/')[1].split('?')[0]
      savedBodies.push({ url, method, body: {} })
      profiles = profiles.filter((p) => (p as { id: string }).id !== id)
      return jsonResponse({ ok: true })
    }
    return jsonResponse({})
  })
  return spy
}

beforeEach(() => {
  previewCalls.length = 0
  savedBodies.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:a5-preview'),
    configurable: true,
    writable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    configurable: true,
    writable: true,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PrintProfilesPanel', () => {
  it('lists profiles, opens the builder and debounces the live A5 preview', async () => {
    mockApi()
    render(<PrintProfilesPanel venueId="v1" />)

    expect(await screen.findByText('A5 VOUCHER')).toBeTruthy()
    expect(screen.getByText('A5 PRINT PROFILES')).toBeTruthy()
    expect(screen.getByText('DEFAULT')).toBeTruthy()
    const nameInput = (await screen.findByLabelText('Profile name')) as HTMLInputElement
    expect(nameInput.value).toBe('A5 VOUCHER')
    expect((screen.getByLabelText('Stub side') as HTMLSelectElement).value).toBe('LEFT')

    // Initial preview renders after the 350ms debounce.
    expect(await screen.findByTitle('A5 PRINT PREVIEW', {}, { timeout: 2000 })).toBeTruthy()
    expect(previewCalls).toHaveLength(1)
    expect(previewCalls[0]).toMatchObject({
      name: 'A5 VOUCHER',
      paper: 'A5',
      orientation: 'LANDSCAPE',
      remainderKind: 'ADVERT',
    })

    // Editing the stub side re-renders the preview after a debounce.
    previewCalls.length = 0
    fireEvent.change(screen.getByLabelText('Stub side'), { target: { value: 'RIGHT' } })
    expect(previewCalls).toHaveLength(0)
    await waitFor(() => expect(previewCalls).toHaveLength(1), { timeout: 2000 })
    expect(previewCalls[0].stubSide).toBe('RIGHT')
  })

  it('creates a new profile with builder blocks and saves via POST', async () => {
    mockApi([])
    render(<PrintProfilesPanel venueId="v1" />)
    await screen.findByText(/NO PRINT PROFILES YET/)

    fireEvent.click(screen.getByRole('button', { name: '+ NEW PROFILE' }))
    expect(screen.queryByText(/NO PRINT PROFILES YET/)).toBeTruthy() // list empty hint stays
    expect((screen.getByLabelText('Profile name') as HTMLInputElement).value).toBe('NEW A5 PROFILE')
    expect((screen.getByLabelText('Default profile') as HTMLInputElement).checked).toBe(true)

    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Summer A5' } })
    fireEvent.click(screen.getByRole('button', { name: '+ TEXT' }))
    fireEvent.change(screen.getByLabelText('Block text'), {
      target: { value: 'Hello {{card.customer}}' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE PROFILE' }))

    await waitFor(() => expect(savedBodies.some((b) => b.method === 'POST')).toBe(true))
    const post = savedBodies.find((b) => b.method === 'POST')!
    expect(post.url).toBe('/api/admin/print-profiles?venueId=v1')
    expect(post.body).toMatchObject({
      name: 'Summer A5',
      paper: 'A5',
      orientation: 'LANDSCAPE',
      remainderKind: 'ADVERT',
      isDefault: true,
      blocks: [expect.objectContaining({ type: 'TEXT', text: 'Hello {{card.customer}}' })],
    })
    expect(await screen.findByText('PROFILE CREATED')).toBeTruthy()
    expect(await screen.findByText('Summer A5')).toBeTruthy()
  })

  it('shows preview validation errors from the server', async () => {
    const spy = mockApi()
    spy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/admin/print-profiles/preview')) {
        return jsonResponse({ error: 'STUB RATIO MUST BE BETWEEN 0.15 AND 0.5' }, false, 422)
      }
      if (url.startsWith('/api/admin/print-profiles?') && (init?.method ?? 'GET') === 'GET') {
        return jsonResponse([PROFILE])
      }
      return jsonResponse({})
    })
    render(<PrintProfilesPanel venueId="v1" />)
    expect(await screen.findByText('STUB RATIO MUST BE BETWEEN 0.15 AND 0.5', {}, { timeout: 2000 })).toBeTruthy()
  })

  it('sets the default profile and deletes a profile via the API', async () => {
    const second = { ...PROFILE, id: 'p2', name: 'Message Sheet', isDefault: false, remainderKind: 'MESSAGE' }
    mockApi([PROFILE, second])
    render(<PrintProfilesPanel venueId="v1" />)
    await screen.findByText('Message Sheet')

    const listRow = screen.getByText('Message Sheet').closest('.panel-outline') as HTMLElement
    fireEvent.click(within(listRow).getByRole('button', { name: 'SET DEFAULT' }))
    await waitFor(() => expect(savedBodies.some((b) => b.method === 'PUT')).toBe(true))
    const put = savedBodies.find((b) => b.method === 'PUT')!
    expect(put.url).toContain('/api/admin/print-profiles/p2?venueId=v1')
    expect(put.body).toEqual({ isDefault: true })

    await waitFor(() => expect(screen.getByText(/DEFAULT: Message Sheet/)).toBeTruthy())
    savedBodies.length = 0
    const row = screen.getByText('Message Sheet').closest('.panel-outline') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'DELETE' }))
    await waitFor(() => expect(savedBodies.some((b) => b.method === 'DELETE')).toBe(true))
    expect(savedBodies.find((b) => b.method === 'DELETE')!.url).toContain('/api/admin/print-profiles/p2?venueId=v1')
    expect(await screen.findByText('DELETED: Message Sheet')).toBeTruthy()
  })
})
