import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

import { SuppliersClient } from './SuppliersClient'

type FetchSpy = typeof fetch & { mock: { calls: unknown[][] } }

const SUPPLIERS = [
  {
    id: 's1',
    name: 'BIDFOOD',
    contact: 'JO',
    email: null,
    phone: null,
    notes: null,
    isActive: true,
    venueId: 'v1',
    deliveryDays: [1, 4],
    orderingDays: [3],
    minimumDeliverySpend: 150,
    minimumOrderQty: 2,
    freightCharge: 20,
    freightFreeThreshold: 250,
    repName: 'JANE DOE',
    repRole: 'ACCOUNT MANAGER',
    repEmail: 'jane@bidfood.co.nz',
    repPhone: '0800 123',
    dropOffGuide: {
      id: 'g1',
      title: 'BIDFOOD DROP-OFF',
      status: 'PUBLISHED',
      guideType: 'SUPPLIER_INFO',
      shareEnabled: true,
      shareUrl: 'https://hospo.example.com/g/shared-token',
    },
  },
  {
    id: 's2',
    name: 'NEW WORLD',
    contact: null,
    email: null,
    phone: null,
    notes: null,
    isActive: true,
    venueId: 'v1',
    dropOffGuide: {
      id: 'g2',
      title: 'NEW WORLD DROP-OFF',
      status: 'DRAFT',
      guideType: 'SUPPLIER_INFO',
      shareEnabled: true,
      shareUrl: 'https://hospo.example.com/g/draft-token',
    },
  },
  {
    id: 's3',
    name: 'NO GUIDE SUPPLIER',
    contact: null,
    email: null,
    phone: null,
    notes: null,
    isActive: true,
    venueId: 'v1',
    dropOffGuide: null,
  },
]

const OPTIONS = [
  { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED' },
  { id: 'g2', title: 'NEW WORLD DROP-OFF', status: 'DRAFT' },
  { id: 'g3', title: 'TEMPLATE DROP-OFF', status: 'DRAFT' },
]

function mockFetch(suppliers = SUPPLIERS) {
  return vi.fn((url: string, init?: RequestInit) => {
    const json = (data: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
    const u = String(url)
    if (u === '/api/admin/suppliers/dropoff-guide-options') return json(OPTIONS)
    if (u === '/api/admin/suppliers' && !init?.method) return json(suppliers)
    if (u.startsWith('/api/admin/suppliers/') && init?.method === 'PUT') return json({ id: 's1' })
    return json([])
  }) as unknown as FetchSpy
}

describe('SuppliersClient drop-off guides', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('shows whether each supplier has drop-off info', async () => {
    globalThis.fetch = mockFetch()
    render(<SuppliersClient />)

    expect(await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')).toBeDefined()
    expect(screen.getAllByText('NO DROP-OFF GUIDE').length).toBeGreaterThan(0)
  })

  it('shows the assigned guide and assigns another one', async () => {
    const spy = mockFetch()
    globalThis.fetch = spy
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    expect(await screen.findByText('DROP-OFF GUIDE: BIDFOOD DROP-OFF · PUBLISHED')).toBeDefined()

    fireEvent.change(screen.getByLabelText('DROP-OFF GUIDE'), { target: { value: 'g3' } })
    fireEvent.click(screen.getByText('CHANGE'))

    await waitFor(() => {
      const put = spy.mock.calls.find(
        (c) => String(c[0]) === '/api/admin/suppliers/s1' && (c[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse((put![1] as RequestInit).body as string)).toEqual({ dropOffGuideId: 'g3' })
    })
  })

  it('warns that a draft guide is not visible to workers yet', async () => {
    globalThis.fetch = mockFetch()
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: NEW WORLD DROP-OFF')
    fireEvent.click(screen.getByText('NEW WORLD'))

    expect(await screen.findByText('DROP-OFF GUIDE: NEW WORLD DROP-OFF · DRAFT')).toBeDefined()
    expect(screen.getByText('PUBLISH TO SHOW WORKERS')).toBeDefined()
  })

  it('clears the assigned guide', async () => {
    const spy = mockFetch()
    globalThis.fetch = spy
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByText('DROP-OFF GUIDE: BIDFOOD DROP-OFF · PUBLISHED')

    fireEvent.click(screen.getByText('CLEAR'))

    await waitFor(() => {
      const put = spy.mock.calls.find(
        (c) => String(c[0]) === '/api/admin/suppliers/s1' && (c[1] as RequestInit | undefined)?.method === 'PUT',
      )
      expect(JSON.parse((put![1] as RequestInit).body as string)).toEqual({ dropOffGuideId: null })
    })
  })

  it('shows the share state and copyable link on the supplier record', async () => {
    const writeText = vi.fn()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    globalThis.fetch = mockFetch()
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    expect(await screen.findByText('SHARE LINK: SHARED')).toBeDefined()
    expect(screen.getByText('https://hospo.example.com/g/shared-token')).toBeDefined()
    fireEvent.click(screen.getByText('COPY LINK'))
    expect(writeText).toHaveBeenCalledWith('https://hospo.example.com/g/shared-token')

    fireEvent.click(screen.getByText('NEW WORLD'))
    expect(await screen.findByText('SHARE LINK: NOT SHARED')).toBeDefined()
    expect(screen.getByText('LINK PAUSED — PUBLISH THE GUIDE TO MAKE IT LIVE')).toBeDefined()
  })
})

function mockTermFetch(options: { error?: string } = {}) {
  const calls: { url: string; init?: RequestInit }[] = []
  const spy = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const okJson = (data: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
    const u = String(url)
    if (u === '/api/admin/suppliers/dropoff-guide-options') return okJson(OPTIONS)
    if (u === '/api/admin/suppliers' && !init?.method) return okJson(SUPPLIERS)
    if (u.startsWith('/api/admin/suppliers/') && init?.method === 'PUT') {
      if (options.error) return okJson({ error: options.error }, 400)
      return okJson({ id: 's1' })
    }
    if (u === '/api/admin/suppliers' && init?.method === 'POST') {
      if (options.error) return okJson({ error: options.error }, 400)
      return okJson({ id: 's-new' }, 201)
    }
    return okJson([])
  })
  return { spy, calls }
}

describe('SuppliersClient ordering & delivery terms', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('populates the terms, Mon-first toggles, rep and summary for a selected supplier', async () => {
    globalThis.fetch = mockTermFetch().spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    expect((await screen.findByLabelText('MINIMUM DELIVERY SPEND ($)') as HTMLInputElement).value).toBe('150')
    expect((screen.getByLabelText('MINIMUM ORDER QTY') as HTMLInputElement).value).toBe('2')
    expect((screen.getByLabelText('FREIGHT CHARGE ($)') as HTMLInputElement).value).toBe('20')
    expect((screen.getByLabelText('FREIGHT-FREE THRESHOLD ($)') as HTMLInputElement).value).toBe('250')
    expect((screen.getByLabelText('REP NAME') as HTMLInputElement).value).toBe('JANE DOE')
    expect((screen.getByLabelText('REP ROLE') as HTMLInputElement).value).toBe('ACCOUNT MANAGER')
    expect((screen.getByLabelText('REP EMAIL') as HTMLInputElement).value).toBe('jane@bidfood.co.nz')
    expect((screen.getByLabelText('REP PHONE') as HTMLInputElement).value).toBe('0800 123')

    const deliveryButtons = Array.from(document.querySelectorAll('button[aria-label^="DELIVERY DAY"]'))
    expect(deliveryButtons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'DELIVERY DAY MON',
      'DELIVERY DAY TUE',
      'DELIVERY DAY WED',
      'DELIVERY DAY THU',
      'DELIVERY DAY FRI',
      'DELIVERY DAY SAT',
      'DELIVERY DAY SUN',
    ])
    expect(screen.getByLabelText('DELIVERY DAY MON').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('DELIVERY DAY THU').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('DELIVERY DAY TUE').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByLabelText('ORDERING DAY WED').getAttribute('aria-pressed')).toBe('true')

    expect(screen.getByText('DELIVERS: MON, THU')).toBeDefined()
    expect(screen.getByText('ORDERS: WED')).toBeDefined()
    expect(screen.getByText('MIN SPEND: $150.00')).toBeDefined()
    expect(screen.getByText('MIN QTY: 2')).toBeDefined()
    expect(screen.getByText('FREIGHT $20.00 · FREE OVER $250.00')).toBeDefined()
  })

  it('saves toggles, money and rep details on PUT and turns blank inputs into null', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('MINIMUM DELIVERY SPEND ($)')

    fireEvent.click(screen.getByLabelText('DELIVERY DAY WED'))
    fireEvent.click(screen.getByLabelText('ORDERING DAY WED'))
    fireEvent.change(screen.getByLabelText('MINIMUM DELIVERY SPEND ($)'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('MINIMUM ORDER QTY'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('FREIGHT CHARGE ($)'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('FREIGHT-FREE THRESHOLD ($)'), { target: { value: '300' } })
    fireEvent.change(screen.getByLabelText('REP NAME'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('REP PHONE'), { target: { value: ' 021 999 ' } })

    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = calls.find(
        (c) => c.url === '/api/admin/suppliers/s1' && c.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put!.init!.body))).toEqual({
        name: 'BIDFOOD',
        contact: 'JO',
        email: null,
        phone: null,
        notes: null,
        deliveryDays: [1, 3, 4],
        orderingDays: [],
        minimumDeliverySpend: null,
        minimumOrderQty: null,
        freightCharge: 0,
        freightFreeThreshold: 300,
        repName: null,
        repRole: 'ACCOUNT MANAGER',
        repEmail: 'jane@bidfood.co.nz',
        repPhone: '021 999',
        groupIds: [],
      })
    })
  })

  it('creates a new supplier with the terms body', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('+ ADD'))

    fireEvent.change(screen.getByPlaceholderText('SUPPLIER NAME'), { target: { value: 'new supplier' } })
    fireEvent.click(screen.getByLabelText('DELIVERY DAY MON'))
    fireEvent.click(screen.getByLabelText('ORDERING DAY FRI'))
    fireEvent.change(screen.getByLabelText('MINIMUM DELIVERY SPEND ($)'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('FREIGHT CHARGE ($)'), { target: { value: '15.5' } })
    fireEvent.change(screen.getByLabelText('REP NAME'), { target: { value: '  SAM REP ' } })

    fireEvent.click(screen.getByText('CREATE'))

    await waitFor(() => {
      const post = calls.find((c) => c.url === '/api/admin/suppliers' && c.init?.method === 'POST')
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init!.body))).toMatchObject({
        name: 'NEW SUPPLIER',
        deliveryDays: [1],
        orderingDays: [5],
        minimumDeliverySpend: 100,
        minimumOrderQty: null,
        freightCharge: 15.5,
        freightFreeThreshold: null,
        repName: 'SAM REP',
      })
    })
  })

  it('shows API validation errors inline and does not clear the form', async () => {
    const { spy } = mockTermFetch({ error: 'MINIMUM DELIVERY SPEND CANNOT BE NEGATIVE' })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('MINIMUM DELIVERY SPEND ($)')
    fireEvent.click(screen.getByText('SAVE'))

    expect(await screen.findByText('MINIMUM DELIVERY SPEND CANNOT BE NEGATIVE')).toBeDefined()
    expect((screen.getByLabelText('MINIMUM DELIVERY SPEND ($)') as HTMLInputElement).value).toBe('150')
  })

  it('blocks invalid client-side money before calling the API', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('MINIMUM DELIVERY SPEND ($)')
    fireEvent.change(screen.getByLabelText('MINIMUM DELIVERY SPEND ($)'), { target: { value: '-5' } })
    fireEvent.click(screen.getByText('SAVE'))

    expect(await screen.findByText('MINIMUM DELIVERY SPEND CANNOT BE NEGATIVE')).toBeDefined()
    expect(calls.some((c) => c.init?.method === 'PUT')).toBe(false)
  })

  it('links the header PDF button to the supplier list PDF', async () => {
    globalThis.fetch = mockTermFetch().spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    const pdf = screen.getByText('⬇ PDF')
    expect(pdf.getAttribute('href')).toBe('/api/admin/suppliers/pdf')
    expect(pdf.getAttribute('download')).toBe('')
  })
})

const MASTER_GROUPS = [
  {
    id: 'g1',
    name: 'KITCHEN',
    departmentId: 'd1',
    departmentName: 'BOH',
    sortOrder: 1,
    isActive: true,
    supplierCount: 1,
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

function mockGroupsFetch(suppliers = SUPPLIERS) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const spy = vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const okJson = (data: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
    const u = String(url)
    if (u === '/api/admin/suppliers/dropoff-guide-options') return okJson(OPTIONS)
    if (u === '/api/admin/supplier-groups/department-options') {
      return okJson([
        { id: 'd1', name: 'BOH' },
        { id: 'd2', name: 'FOH' },
      ])
    }
    if (u === '/api/admin/supplier-groups' && !init?.method) return okJson(MASTER_GROUPS)
    if (u === '/api/admin/suppliers' && !init?.method) return okJson(suppliers)
    if (u.startsWith('/api/admin/suppliers/') && init?.method === 'PUT') return okJson({ id: 's1' })
    if (u === '/api/admin/suppliers' && init?.method === 'POST') return okJson({ id: 's-new' }, 201)
    return okJson([])
  })
  return { spy, calls }
}

describe('SuppliersClient views and master groups', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('defaults to LIST and toggles TABLE / EDIT back to LIST and GROUPS', async () => {
    const { spy } = mockGroupsFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    expect(screen.getByText('SUPPLIERS (3)')).toBeDefined()

    fireEvent.click(screen.getByText('TABLE'))
    expect(await screen.findByText(/SUPPLIER DIRECTORY/)).toBeDefined()
    expect(screen.getByPlaceholderText('SEARCH SUPPLIER, CONTACT, REP')).toBeDefined()

    fireEvent.click(screen.getAllByRole('button', { name: 'EDIT BIDFOOD' })[0])
    expect(await screen.findByText('PROPERTIES')).toBeDefined()
    expect((screen.getByPlaceholderText('SUPPLIER NAME') as HTMLInputElement).value).toBe('BIDFOOD')

    fireEvent.click(screen.getByText('GROUPS'))
    expect(await screen.findByText('MASTER GROUPS (2)')).toBeDefined()
  })

  it('shows master-group chips on the supplier form, including selected inactive groups', async () => {
    const grouped = [
      {
        ...SUPPLIERS[0],
        groups: [
          { ...MASTER_GROUPS[0] },
          { ...MASTER_GROUPS[1] },
        ],
      },
      SUPPLIERS[1],
      SUPPLIERS[2],
    ]
    const { spy, calls } = mockGroupsFetch(grouped)
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    const kitchen = (await screen.findByLabelText('MASTER GROUP KITCHEN')) as HTMLButtonElement
    const old = screen.getByLabelText('MASTER GROUP OLD GROUP') as HTMLButtonElement
    expect(kitchen.getAttribute('aria-pressed')).toBe('true')
    expect(old.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('OLD GROUP [INACTIVE]')).toBeDefined()

    fireEvent.click(kitchen)
    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = calls.find(
        (call) => call.url === '/api/admin/suppliers/s1' && call.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put!.init!.body))).toMatchObject({ groupIds: ['g2'] })
    })
  })

  it('clears all master groups and saves selected groups for a new supplier', async () => {
    const { spy, calls } = mockGroupsFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('+ ADD'))
    fireEvent.change(screen.getByPlaceholderText('SUPPLIER NAME'), { target: { value: 'NEW SUPPLIER' } })
    fireEvent.click(screen.getByLabelText('MASTER GROUP KITCHEN'))
    fireEvent.click(screen.getByText('CREATE'))

    await waitFor(() => {
      const post = calls.find(
        (call) => call.url === '/api/admin/suppliers' && call.init?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init!.body))).toMatchObject({ groupIds: ['g1'] })
    })
  })
})
