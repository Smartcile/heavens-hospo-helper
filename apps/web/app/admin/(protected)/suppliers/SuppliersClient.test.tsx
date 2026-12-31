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
    leadTimeDays: 2,
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
    deliveryMethod: 'COURIER',
    orderCutoffDay: 2,
    orderCutoffTime: '15:00',
    orderingMethods: ['EMAIL', 'PORTAL'],
    orderingUrl: 'https://portal.example.com/order',
    orderingNotes: 'ORDER BEFORE 8AM',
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

    expect((screen.getByLabelText('LEAD TIME (DAYS)') as HTMLInputElement).value).toBe('2')
    expect((screen.getByLabelText('DELIVERY WINDOW FROM') as HTMLInputElement).value).toBe('06:00')
    expect((screen.getByLabelText('DELIVERY WINDOW TO') as HTMLInputElement).value).toBe('12:00')
    expect((screen.getByLabelText('DELIVERY METHOD') as HTMLSelectElement).value).toBe('COURIER')
    expect((screen.getByLabelText('ORDER CUT-OFF DAY') as HTMLSelectElement).value).toBe('2')
    expect((screen.getByLabelText('ORDER CUT-OFF TIME') as HTMLInputElement).value).toBe('15:00')
    expect((screen.getByLabelText('ORDERING LINK (URL)') as HTMLInputElement).value).toBe(
      'https://portal.example.com/order',
    )
    expect((screen.getByLabelText('ORDERING NOTES') as HTMLInputElement).value).toBe('ORDER BEFORE 8AM')
    expect(screen.getByLabelText('ORDERING METHOD EMAIL').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('ORDERING METHOD PORTAL').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('ORDERING METHOD PHONE').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('LEAD TIME: 2 DAYS')).toBeDefined()
    expect(screen.getByText('DELIVERY WINDOW: 06:00–12:00')).toBeDefined()
    expect(screen.getByText('DELIVERY METHOD: COURIER')).toBeDefined()
    expect(screen.getByText('ORDER CUT-OFF: TUE 15:00')).toBeDefined()
    expect(screen.getByText('ORDER VIA: EMAIL, PORTAL')).toBeDefined()
    expect(screen.getByText('ORDERING LINK: https://portal.example.com/order')).toBeDefined()
    expect(screen.getByText('ORDERING NOTES: ORDER BEFORE 8AM')).toBeDefined()

    const cutoffDay = screen.getByLabelText('ORDER CUT-OFF DAY') as HTMLSelectElement
    expect(Array.from(cutoffDay.options).map((option) => option.textContent)).toEqual([
      '— NONE —', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN',
    ])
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
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
        orderingUrl: 'https://portal.example.com/order',
        orderingNotes: 'ORDER BEFORE 8AM',
        groupIds: [],
      })
    })
  })

  it('updates timing and ordering terms and saves them on PUT', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('LEAD TIME (DAYS)')

    fireEvent.change(screen.getByLabelText('LEAD TIME (DAYS)'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW FROM'), { target: { value: '07:00' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW TO'), { target: { value: '11:30' } })
    fireEvent.change(screen.getByLabelText('DELIVERY METHOD'), { target: { value: 'SELF_DELIVERY' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF DAY'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF TIME'), { target: { value: '14:00' } })
    fireEvent.click(screen.getByLabelText('ORDERING METHOD EMAIL'))
    fireEvent.click(screen.getByLabelText('ORDERING METHOD PHONE'))
    fireEvent.change(screen.getByLabelText('ORDERING LINK (URL)'), {
      target: { value: ' https://new.example.com/order ' },
    })
    fireEvent.change(screen.getByLabelText('ORDERING NOTES'), { target: { value: '  USE THE FORM  ' } })

    expect(screen.getByText('LEAD TIME: 3 DAYS')).toBeDefined()
    expect(screen.getByText('DELIVERY WINDOW: 07:00–11:30')).toBeDefined()
    expect(screen.getByText('DELIVERY METHOD: SELF DELIVERY')).toBeDefined()
    expect(screen.getByText('ORDER CUT-OFF: THU 14:00')).toBeDefined()
    expect(screen.getByText('ORDER VIA: PORTAL, PHONE')).toBeDefined()

    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = calls.find(
        (c) => c.url === '/api/admin/suppliers/s1' && c.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put!.init!.body))).toMatchObject({
        leadTimeDays: 3,
        deliveryWindowFrom: '07:00',
        deliveryWindowTo: '11:30',
        deliveryMethod: 'SELF_DELIVERY',
        orderCutoffDay: 4,
        orderCutoffTime: '14:00',
        orderingMethods: ['PORTAL', 'PHONE'],
        orderingUrl: 'https://new.example.com/order',
        orderingNotes: 'USE THE FORM',
      })
    })
  })

  it('clears timing and ordering terms to null/[] on save', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('LEAD TIME (DAYS)')

    fireEvent.change(screen.getByLabelText('LEAD TIME (DAYS)'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW FROM'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW TO'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('DELIVERY METHOD'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF DAY'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF TIME'), { target: { value: '' } })
    fireEvent.click(screen.getByLabelText('ORDERING METHOD EMAIL'))
    fireEvent.click(screen.getByLabelText('ORDERING METHOD PORTAL'))
    fireEvent.change(screen.getByLabelText('ORDERING LINK (URL)'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('ORDERING NOTES'), { target: { value: '  ' } })

    fireEvent.click(screen.getByText('SAVE'))

    await waitFor(() => {
      const put = calls.find(
        (c) => c.url === '/api/admin/suppliers/s1' && c.init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put!.init!.body))).toMatchObject({
        leadTimeDays: null,
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
        deliveryMethod: null,
        orderCutoffDay: null,
        orderCutoffTime: null,
        orderingMethods: [],
        orderingUrl: null,
        orderingNotes: null,
      })
    })
  })

  it('blocks invalid timing and ordering fields client-side', async () => {
    const { spy, calls } = mockTermFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))
    await screen.findByLabelText('LEAD TIME (DAYS)')

    fireEvent.change(screen.getByLabelText('LEAD TIME (DAYS)'), { target: { value: '-1' } })
    fireEvent.click(screen.getByText('SAVE'))
    expect(
      await screen.findByText('LEAD TIME MUST BE A WHOLE NUMBER OF DAYS (0 OR MORE)'),
    ).toBeDefined()

    fireEvent.change(screen.getByLabelText('LEAD TIME (DAYS)'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW FROM'), { target: { value: '06:00' } })
    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW TO'), { target: { value: '' } })
    fireEvent.click(screen.getByText('SAVE'))
    expect(
      await screen.findByText('DELIVERY WINDOW NEEDS BOTH A START AND AN END TIME'),
    ).toBeDefined()

    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW TO'), { target: { value: '05:00' } })
    fireEvent.click(screen.getByText('SAVE'))
    expect(await screen.findByText('DELIVERY WINDOW END MUST BE AFTER THE START')).toBeDefined()

    fireEvent.change(screen.getByLabelText('DELIVERY WINDOW TO'), { target: { value: '12:00' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF DAY'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF TIME'), { target: { value: '' } })
    fireEvent.click(screen.getByText('SAVE'))
    expect(
      await screen.findByText('ORDER CUT-OFF NEEDS BOTH A DAY AND A TIME'),
    ).toBeDefined()

    fireEvent.change(screen.getByLabelText('ORDER CUT-OFF TIME'), { target: { value: '15:00' } })
    fireEvent.change(screen.getByLabelText('ORDERING LINK (URL)'), {
      target: { value: 'portal.example.com' },
    })
    fireEvent.click(screen.getByText('SAVE'))
    expect(await screen.findByText('ORDERING LINK MUST BE A VALID http(s) URL')).toBeDefined()

    expect(calls.some((c) => c.init?.method === 'PUT')).toBe(false)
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
    fireEvent.change(screen.getByLabelText('LEAD TIME (DAYS)'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('DELIVERY METHOD'), { target: { value: 'OTHER' } })
    fireEvent.click(screen.getByLabelText('ORDERING METHOD EMAIL'))
    fireEvent.change(screen.getByLabelText('ORDERING NOTES'), {
      target: { value: 'RING THE BELL' },
    })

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
        leadTimeDays: 0,
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
        deliveryMethod: 'OTHER',
        orderCutoffDay: null,
        orderCutoffTime: null,
        orderingMethods: ['EMAIL'],
        orderingUrl: null,
        orderingNotes: 'RING THE BELL',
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

describe('SuppliersClient delivery exceptions panel (#680)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('mounts the delivery exceptions panel for the selected supplier', async () => {
    const EXCEPTIONS = [
      {
        id: 'e1',
        supplierId: 's1',
        date: '2026-12-07',
        kind: 'CHANGED_TIME',
        timeFrom: '14:00',
        timeTo: '15:00',
        replacementDate: null,
        note: 'AFTER LUNCH',
        source: 'MANUAL',
      },
    ]
    const spy = vi.fn((url: string, init?: RequestInit) => {
      const json = (data: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
      const u = String(url)
      if (u === '/api/admin/suppliers/dropoff-guide-options') return json(OPTIONS)
      if (u === '/api/admin/suppliers' && !init?.method) return json(SUPPLIERS)
      if (u.startsWith('/api/admin/supplier-delivery-exceptions?')) {
        return json({
          canEdit: true,
          suppliers: [
            {
              id: 's1',
              name: 'BIDFOOD',
              isActive: true,
              deliveryDays: [1, 4],
              deliveryWindowFrom: '06:00',
              deliveryWindowTo: '12:00',
            },
          ],
          exceptions: EXCEPTIONS,
          deliveriesByDay: {},
          holidays: [],
        })
      }
      return json([])
    }) as unknown as FetchSpy
    globalThis.fetch = spy
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    expect(await screen.findByText('DELIVERY EXCEPTIONS')).toBeDefined()
    expect(await screen.findByText(/CHANGED TIME/)).toBeDefined()
    expect(screen.getByRole('button', { name: '+ ADD EXCEPTION' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'APPLY PUBLIC HOLIDAYS' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'IMPORT .ICS' })).toBeDefined()
  })
})

describe('SuppliersClient supplier portal panel (#681)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  const PORTAL_VIEW = {
    venueName: 'AKARANA WATERFRONT',
    supplier: {
      name: 'BIDFOOD', contact: 'JO', email: null, phone: null,
      repName: null, repRole: null, repEmail: null, repPhone: null,
    },
    terms: {
      deliveryDays: [], orderingDays: [], minimumDeliverySpend: null, minimumOrderQty: null,
      freightCharge: null, freightFreeThreshold: null, leadTimeDays: null,
      deliveryWindowFrom: null, deliveryWindowTo: null, deliveryMethod: null,
      orderCutoffDay: null, orderCutoffTime: null, orderingMethods: [],
      orderingUrl: null, orderingNotes: null,
    },
    exceptions: [], orders: [], deliveries: [], guide: null,
  }

  it('mounts the portal panel for the selected supplier and previews the dashboard', async () => {
    const portalSuppliers = [
      { ...SUPPLIERS[0], portalEnabled: true, portalSharedAt: '2026-12-01T10:00:00.000Z' },
      SUPPLIERS[1],
      SUPPLIERS[2],
    ]
    const calls: string[] = []
    const spy = vi.fn((url: string, init?: RequestInit) => {
      calls.push(String(url))
      const okJson = (data: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
      const u = String(url)
      if (u === '/api/admin/suppliers/dropoff-guide-options') return okJson(OPTIONS)
      if (u === '/api/admin/suppliers' && !init?.method) return okJson(portalSuppliers)
      if (u.startsWith('/api/admin/suppliers/s1/portal-preview')) return okJson(PORTAL_VIEW)
      return okJson([])
    }) as unknown as FetchSpy
    globalThis.fetch = spy
    render(<SuppliersClient />)

    await screen.findByText('DROP-OFF: BIDFOOD DROP-OFF')
    fireEvent.click(screen.getByText('BIDFOOD'))

    expect(await screen.findByText('SUPPLIER PORTAL')).toBeDefined()
    expect(screen.getByText('ACTIVE')).toBeDefined()
    expect(screen.getByText('REGENERATE LINK')).toBeDefined()
    expect(screen.getByText('REVOKE')).toBeDefined()

    fireEvent.click(screen.getByText('PREVIEW'))
    expect(await screen.findByText('PREVIEW — THIS IS WHAT THE SUPPLIER SEES')).toBeDefined()
    expect(screen.getByText('NO ORDERS YET')).toBeDefined()
    expect(calls).toContain('/api/admin/suppliers/s1/portal-preview?venueId=v1')
  })
})
