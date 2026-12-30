import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SupplierOrderingAccountsPanel } from '@/components/admin/SupplierOrderingAccountsPanel'

interface MockAccount {
  id: string
  supplierId: string
  label: string
  sortOrder: number
  hasUsername: boolean
  hasPassword: boolean
  url?: string | null
  username?: string | null
  notes?: string | null
}

function account(over: Partial<MockAccount> = {}): MockAccount {
  return {
    id: 'a1',
    supplierId: 's1',
    label: 'BIDFOOD PORTAL',
    sortOrder: 0,
    hasUsername: true,
    hasPassword: true,
    url: 'https://portal.example.com',
    username: 'jane@example.com',
    notes: 'ACCOUNT 123',
    ...over,
  }
}

function mockFetch(options: {
  accounts?: MockAccount[]
  canManage?: boolean
  password?: string
  revealError?: { status: number; error: string }
  listError?: { status: number; error: string }
} = {}) {
  const accounts = options.accounts ?? [account()]
  const calls: { url: string; init?: RequestInit }[] = []
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const okJson = (data: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => data }) as Response

    if (url.startsWith('/api/admin/supplier-accounts?')) {
      if (options.listError) return okJson({ error: options.listError.error }, options.listError.status)
      const params = new URL(url, 'http://localhost').searchParams
      const supplierId = params.get('supplierId')
      const items = accounts.filter((row) => !supplierId || row.supplierId === supplierId)
      return okJson({ items, canManage: options.canManage ?? true })
    }
    if (url.endsWith('/reveal')) {
      if (options.revealError) {
        return okJson({ error: options.revealError.error }, options.revealError.status)
      }
      return okJson({ password: options.password ?? 's3cret' })
    }
    if (url.startsWith('/api/admin/supplier-accounts/') && init?.method === 'DELETE') {
      return okJson({ ok: true })
    }
    if (url === '/api/admin/supplier-accounts' && init?.method === 'POST') {
      return okJson({ account: account() }, 201)
    }
    if (url.startsWith('/api/admin/supplier-accounts/') && init?.method === 'PUT') {
      return okJson({ account: account() })
    }
    return okJson({})
  })
  return { spy, calls }
}

function installClipboard(writeText = vi.fn(async () => {})) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SupplierOrderingAccountsPanel (#679)', () => {
  it('shows account rows with masked password, portal link, username, notes and actions', async () => {
    const { spy } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const writeText = installClipboard()

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)

    expect(await screen.findByText('BIDFOOD PORTAL')).toBeDefined()
    expect(screen.getByText('ORDERING ACCOUNTS')).toBeDefined()
    expect(screen.getByText('••••••••')).toBeDefined()
    expect(screen.queryByText('s3cret')).toBeNull()
    expect(screen.getByText('jane@example.com')).toBeDefined()
    expect(screen.getByText('ACCOUNT 123')).toBeDefined()

    const link = screen.getByText('OPEN PORTAL')
    expect(link.getAttribute('href')).toBe('https://portal.example.com')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.getByText('+ ADD ACCOUNT')).toBeDefined()
    expect(screen.getByText('EDIT')).toBeDefined()
    expect(screen.getByText('DELETE')).toBeDefined()

    fireEvent.click(screen.getByText('COPY USERNAME'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('jane@example.com'))
    expect(await screen.findByText('COPIED')).toBeDefined()
  })

  it('reveals via the reveal endpoint, toggles HIDE, and COPY PASSWORD uses the same endpoint', async () => {
    const { spy, calls } = mockFetch({ password: 's3cret' })
    globalThis.fetch = spy as unknown as typeof fetch
    const writeText = installClipboard()

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)
    await screen.findByText('BIDFOOD PORTAL')

    fireEvent.click(screen.getByText('REVEAL'))
    expect(await screen.findByText('s3cret')).toBeDefined()
    expect(screen.getByText('HIDE')).toBeDefined()
    const revealCall = calls.find((c) => c.url === '/api/admin/supplier-accounts/a1/reveal')
    expect(revealCall?.init?.method).toBe('POST')
    expect(JSON.parse(String(revealCall?.init?.body))).toEqual({ venueId: 'v1' })

    fireEvent.click(screen.getByText('HIDE'))
    expect(screen.queryByText('s3cret')).toBeNull()
    expect(screen.getByText('••••••••')).toBeDefined()

    fireEvent.click(screen.getByText('COPY PASSWORD'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('s3cret'))
    expect(calls.filter((c) => c.url.endsWith('/reveal'))).toHaveLength(2)
    expect(await screen.findByText('COPIED')).toBeDefined()
  })

  it('shows only labels + hidden notice when canManage is false, with no actions', async () => {
    const { spy } = mockFetch({ canManage: false })
    globalThis.fetch = spy as unknown as typeof fetch

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)

    expect(await screen.findByText('BIDFOOD PORTAL')).toBeDefined()
    expect(screen.getByText('CREDENTIALS HIDDEN — OWNER ACCESS REQUIRED')).toBeDefined()
    expect(screen.queryByText('jane@example.com')).toBeNull()
    expect(screen.queryByText('https://portal.example.com')).toBeNull()
    expect(screen.queryByText('OPEN PORTAL')).toBeNull()
    expect(screen.queryByText('COPY USERNAME')).toBeNull()
    expect(screen.queryByText('REVEAL')).toBeNull()
    expect(screen.queryByText('+ ADD ACCOUNT')).toBeNull()
    expect(screen.queryByText('EDIT')).toBeNull()
    expect(screen.queryByText('DELETE')).toBeNull()
  })

  it('adds an account from the modal, sending the typed password only', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)
    await screen.findByText('BIDFOOD PORTAL')

    fireEvent.click(screen.getByText('+ ADD ACCOUNT'))
    expect(await screen.findByText('ADD ORDERING ACCOUNT')).toBeDefined()
    fireEvent.change(screen.getByLabelText('LABEL'), { target: { value: 'bidfood portal' } })
    fireEvent.change(screen.getByLabelText('URL'), {
      target: { value: 'https://portal.example.com/order' },
    })
    fireEvent.change(screen.getByLabelText('USERNAME'), { target: { value: 'jane@example.com' } })
    fireEvent.change(screen.getByLabelText('PASSWORD'), { target: { value: 's3cret' } })
    fireEvent.change(screen.getByLabelText('NOTES'), { target: { value: 'Account 123' } })
    fireEvent.click(screen.getByText('SAVE ACCOUNT'))

    await waitFor(() => {
      const post = calls.find(
        (c) => c.url === '/api/admin/supplier-accounts' && c.init?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init!.body))).toEqual({
        venueId: 'v1',
        supplierId: 's1',
        label: 'BIDFOOD PORTAL',
        url: 'https://portal.example.com/order',
        username: 'jane@example.com',
        notes: 'Account 123',
        password: 's3cret',
      })
    })
  })

  it('edit modal keeps the password blank, omits it when untouched, and CLEAR PASSWORD sends clearPassword', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)
    await screen.findByText('BIDFOOD PORTAL')

    fireEvent.click(screen.getByText('EDIT'))
    expect(await screen.findByText('EDIT ORDERING ACCOUNT')).toBeDefined()
    const passwordInput = screen.getByLabelText('PASSWORD') as HTMLInputElement
    expect(passwordInput.value).toBe('')
    expect(passwordInput.getAttribute('placeholder')).toBe('LEAVE BLANK TO KEEP EXISTING')
    fireEvent.change(screen.getByLabelText('LABEL'), { target: { value: 'BIDFOOD NEW' } })
    fireEvent.click(screen.getByText('SAVE ACCOUNT'))

    await waitFor(() => {
      const put = calls.find(
        (c) => c.url === '/api/admin/supplier-accounts/a1' && c.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put!.init!.body))
      expect(body).toMatchObject({
        venueId: 'v1',
        label: 'BIDFOOD NEW',
        url: 'https://portal.example.com',
        username: 'jane@example.com',
        notes: 'ACCOUNT 123',
      })
      expect(body).not.toHaveProperty('password')
      expect(body).not.toHaveProperty('clearPassword')
    })

    await screen.findByText('BIDFOOD PORTAL')
    fireEvent.click(screen.getByText('EDIT'))
    await screen.findByText('EDIT ORDERING ACCOUNT')
    fireEvent.click(screen.getByLabelText('CLEAR PASSWORD'))
    expect((screen.getByLabelText('PASSWORD') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('SAVE ACCOUNT'))

    await waitFor(() => {
      const puts = calls.filter(
        (c) => c.url === '/api/admin/supplier-accounts/a1' && c.init?.method === 'PUT',
      )
      expect(puts).toHaveLength(2)
      const body = JSON.parse(String(puts[1].init!.body))
      expect(body.clearPassword).toBe(true)
      expect(body).not.toHaveProperty('password')
    })
  })

  it('deletes an account after confirm and clears a revealed password on supplier change', async () => {
    const accounts = [
      account(),
      account({ id: 'a2', supplierId: 's2', label: 'KONVOY PORTAL' }),
    ]
    const { spy, calls } = mockFetch({ accounts, password: 's3cret' })
    globalThis.fetch = spy as unknown as typeof fetch
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

    const { rerender } = render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)
    await screen.findByText('BIDFOOD PORTAL')

    fireEvent.click(screen.getByText('REVEAL'))
    expect(await screen.findByText('s3cret')).toBeDefined()

    rerender(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s2" />)
    expect(await screen.findByText('KONVOY PORTAL')).toBeDefined()
    expect(screen.queryByText('s3cret')).toBeNull()
    expect(screen.queryByText('BIDFOOD PORTAL')).toBeNull()

    fireEvent.click(screen.getByText('DELETE'))
    expect(confirm).toHaveBeenCalled()
    await waitFor(() => {
      const del = calls.find(
        (c) => c.url.startsWith('/api/admin/supplier-accounts/a2?') && c.init?.method === 'DELETE',
      )
      expect(del).toBeTruthy()
      expect(del!.url).toContain('venueId=v1')
    })
  })

  it('shows a manual-copy message when the clipboard is unavailable', async () => {
    const { spy } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    installClipboard(vi.fn(async () => { throw new Error('denied') }))

    render(<SupplierOrderingAccountsPanel venueId="v1" supplierId="s1" />)
    await screen.findByText('BIDFOOD PORTAL')
    fireEvent.click(screen.getByText('COPY USERNAME'))
    expect(await screen.findByText('COPY FAILED — SELECT THE TEXT MANUALLY')).toBeDefined()
  })
})
