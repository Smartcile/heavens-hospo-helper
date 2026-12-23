import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SwiftPosMembersPanel } from './SwiftPosMembersPanel'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const group = {
  id: 'g1',
  venueId: 'v1',
  name: 'RAYC MEMBERS',
  slug: 'rayc-members',
  kind: 'MEMBER_DATABASE',
  description: null,
  colour: null,
  isActive: true,
  sortOrder: 0,
  areas: ['CUSTOMERS'],
  parkingTypeId: null,
  parkingTypeName: null,
  mapping: { typeActive: 3, statusActive: 1, typeRemoved: 9, statusRemoved: 0, exportEncoding: 'UTF8_BOM', groupCode: null },
  memberCount: 12,
  createdAt: '',
  updatedAt: '',
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url.startsWith('/api/admin/swiftpos/members') && init?.method === 'PUT') {
      return jsonResponse({ group })
    }
    return jsonResponse({ groups: [group] })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SwiftPosMembersPanel', () => {
  it('loads databases and saves an edited mapping', async () => {
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()

    const inputs = container.querySelectorAll('input[type="number"]')
    fireEvent.change(inputs[0], { target: { value: '4' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/swiftpos/members',
        expect.objectContaining({ method: 'PUT' }),
      )
    })
    const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT')
    const body = JSON.parse(String(call?.[1]?.body))
    expect(body).toMatchObject({ groupId: 'g1', swiftPosTypeActive: 4 })
  })
})

describe('SwiftPosMembersPanel SwiftPOS member lookups (#550)', () => {
  const TYPES = [
    { value: '4', text: 'Gift Cards', groupDescription: null },
    { value: '3', text: 'Member', groupDescription: null },
  ]

  function mockPanel(options: {
    groups?: unknown[]
    lookupBody?: unknown
    lookupStatus?: number
    lookupReject?: boolean
  } = {}) {
    const groups = options.groups ?? [group]
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/admin/swiftpos/members/lookups')) {
        if (options.lookupReject) return Promise.reject(new Error('network'))
        return jsonResponse(
          options.lookupBody ?? { state: 'OK', types: TYPES, statuses: [] },
          options.lookupStatus ?? 200,
        )
      }
      if (url === '/api/admin/swiftpos/members' && init?.method === 'PUT') {
        return jsonResponse({ group: groups[0] })
      }
      return jsonResponse({ groups })
    })
  }

  function putCall() {
    const call = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
    )
    return JSON.parse(String(call?.[1]?.body))
  }

  it('renders type selects with labels + saved-not-in-list option, keeps statuses numeric with a note and saves the selected code', async () => {
    mockPanel()
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    await screen.findByText('NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE')

    // Only the two status fields and the group code remain number inputs.
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(3)
    const selects = Array.from(container.querySelectorAll('select'))
    expect(selects).toHaveLength(3)
    expect(Array.from(selects[0].options).map((o) => o.textContent)).toEqual([
      '3 - Member',
      '4 - Gift Cards',
    ])
    expect(selects[0]).toHaveDisplayValue('3 - Member')
    expect(Array.from(selects[1].options).map((o) => o.textContent)).toEqual([
      '3 - Member',
      '4 - Gift Cards',
      '9 - SAVED (NOT IN SWIFTPOS LIST)',
    ])
    expect(selects[1]).toHaveDisplayValue('9 - SAVED (NOT IN SWIFTPOS LIST)')

    fireEvent.change(selects[0], { target: { value: '4' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall()).toMatchObject({
      groupId: 'g1',
      swiftPosTypeActive: 4,
      swiftPosTypeRemoved: 9,
      swiftPosStatusActive: 1,
      swiftPosStatusRemoved: 0,
    })
  })

  it('keeps a saved code absent from the live list selectable and saveable without changes', async () => {
    mockPanel({
      lookupBody: {
        state: 'OK',
        types: [{ value: '4', text: 'Gift Cards', groupDescription: null }],
        statuses: [],
      },
    })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    await screen.findByText('NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE')

    const selects = Array.from(container.querySelectorAll('select'))
    expect(Array.from(selects[0].options).map((o) => o.textContent)).toEqual([
      '4 - Gift Cards',
      '3 - SAVED (NOT IN SWIFTPOS LIST)',
    ])
    expect(selects[0]).toHaveDisplayValue('3 - SAVED (NOT IN SWIFTPOS LIST)')
    expect(selects[1]).toHaveDisplayValue('9 - SAVED (NOT IN SWIFTPOS LIST)')

    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall()).toMatchObject({ swiftPosTypeActive: 3, swiftPosTypeRemoved: 9 })
  })

  it('filters the type dropdowns with the search input while keeping the selected option', async () => {
    mockPanel({
      lookupBody: {
        state: 'OK',
        types: [
          { value: '3', text: 'Member', groupDescription: null },
          { value: '4', text: 'Gift Cards', groupDescription: null },
          { value: '7', text: 'Staff', groupDescription: null },
        ],
        statuses: [],
      },
    })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    await screen.findByText('NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE')

    expect(screen.getByText('FILTER MEMBER TYPES')).toBeInTheDocument()
    const filter = screen.getByPlaceholderText('SEARCH TYPE OR DESCRIPTION')
    fireEvent.change(filter, { target: { value: 'gift' } })

    const selects = Array.from(container.querySelectorAll('select'))
    expect(Array.from(selects[0].options).map((o) => o.textContent)).toEqual([
      '4 - Gift Cards',
      '3 - Member',
    ])
    expect(Array.from(selects[1].options).map((o) => o.textContent)).toEqual([
      '4 - Gift Cards',
      '9 - SAVED (NOT IN SWIFTPOS LIST)',
    ])
    expect(selects[0]).toHaveDisplayValue('3 - Member')
    expect(selects[1]).toHaveDisplayValue('9 - SAVED (NOT IN SWIFTPOS LIST)')
  })

  it('renders status selects when the lookup returns status rows and saves the selected status', async () => {
    mockPanel({
      lookupBody: {
        state: 'OK',
        types: TYPES,
        statuses: [
          { value: '1', text: 'Active' },
          { value: '0', text: 'Inactive' },
        ],
      },
    })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    await waitFor(() => {
      expect(container.querySelectorAll('select')).toHaveLength(5)
    })
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(1)
    expect(screen.queryByText('NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE')).toBeNull()

    const selects = Array.from(container.querySelectorAll('select'))
    // DOM order: ACTIVE TYPE, ACTIVE STATUS, REMOVED TYPE, REMOVED STATUS, ENCODING.
    expect(Array.from(selects[1].options).map((o) => o.textContent)).toEqual([
      '0 - Inactive',
      '1 - Active',
    ])
    expect(selects[1]).toHaveDisplayValue('1 - Active')
    expect(selects[3]).toHaveDisplayValue('0 - Inactive')

    fireEvent.change(selects[3], { target: { value: '1' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall()).toMatchObject({
      swiftPosStatusActive: 1,
      swiftPosStatusRemoved: 1,
    })
  })

  it.each([
    ['NOT_CONNECTED', 'SWIFTPOS NOT CONNECTED — ENTER MAPPING CODES MANUALLY'],
    [
      'NOT_AVAILABLE',
      'SWIFTPOS MEMBER LOOKUPS NOT AVAILABLE — CHECK THE SWIFTDOSNET BUILD — ENTER MAPPING CODES MANUALLY',
    ],
    [
      'UNAVAILABLE',
      'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — COULD NOT REACH SWIFTDOSNET: timeout — ENTER MAPPING CODES MANUALLY',
    ],
  ])('falls back to number inputs with a clear %s notice and still saves', async (state, notice) => {
    mockPanel({
      lookupBody: {
        state,
        types: [],
        statuses: [],
        error: 'COULD NOT REACH SWIFTDOSNET: timeout',
      },
    })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    expect(await screen.findByText(notice)).toBeInTheDocument()
    const inputs = container.querySelectorAll('input[type="number"]')
    expect(inputs).toHaveLength(5)

    fireEvent.change(inputs[0], { target: { value: '5' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall()).toMatchObject({ swiftPosTypeActive: 5 })
  })

  it('treats OK with no returned types as a manual-entry fallback', async () => {
    mockPanel({ lookupBody: { state: 'OK', types: [], statuses: [] } })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    expect(
      await screen.findByText('NO MEMBER TYPES RETURNED BY SWIFT POS — ENTER THE CODE MANUALLY'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE'),
    ).toBeInTheDocument()
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(5)
  })

  it('lookup network failure does not hide the groups and saving still works', async () => {
    mockPanel({ lookupReject: true })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — COULD NOT LOAD SWIFT POS MEMBER OPTIONS — ENTER MAPPING CODES MANUALLY',
      ),
    ).toBeInTheDocument()
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(5)

    fireEvent.change(container.querySelectorAll('input[type="number"]')[0], {
      target: { value: '6' },
    })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall()).toMatchObject({ swiftPosTypeActive: 6 })
  })

  it('lookup HTTP failure does not hide the groups and falls back with the detail', async () => {
    mockPanel({
      lookupStatus: 500,
      lookupBody: { error: 'LOOKUPS DOWN' },
    })
    const { container } = render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'SWIFT POS MEMBER LOOKUPS UNAVAILABLE — LOOKUPS DOWN — ENTER MAPPING CODES MANUALLY',
      ),
    ).toBeInTheDocument()
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(5)
  })
})

describe('SwiftPosMembersPanel GROUP CODE scope (#599)', () => {
  function mockPanel(groupCode: number | null) {
    const savedGroup = {
      ...group,
      mapping: { ...group.mapping, groupCode },
    }
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/admin/swiftpos/members/lookups')) {
        return jsonResponse({ state: 'OK', types: [], statuses: [] })
      }
      if (url === '/api/admin/swiftpos/members' && init?.method === 'PUT') {
        return jsonResponse({ group: savedGroup })
      }
      return jsonResponse({ groups: [savedGroup] })
    })
    return savedGroup
  }

  function putCall() {
    const call = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
    )
    return JSON.parse(String(call?.[1]?.body))
  }

  it('renders the GROUP CODE field with its hint and shows a saved 0', async () => {
    mockPanel(0)
    render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    expect(screen.getByText('GROUP CODE')).toBeInTheDocument()
    const input = screen.getByLabelText('GROUP CODE') as HTMLInputElement
    expect(input.value).toBe('0')
    expect(screen.getByText(/GROUP CODE IS THE SWIFTPOS MEMBERSHIP_GROUP SCOPE/)).toBeInTheDocument()
  })

  it('saves group code 0 (never treated as blank/falsy)', async () => {
    mockPanel(null)
    render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('GROUP CODE'), { target: { value: '0' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall().swiftPosGroupCode).toBe(0)
  })

  it('saves a numeric group code', async () => {
    mockPanel(null)
    render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('GROUP CODE'), { target: { value: '1' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall().swiftPosGroupCode).toBe(1)
  })

  it('clears a saved group code to null when blank', async () => {
    mockPanel(0)
    render(<SwiftPosMembersPanel venueId="v1" />)
    expect(await screen.findByText('RAYC MEMBERS')).toBeInTheDocument()
    const input = screen.getByLabelText('GROUP CODE') as HTMLInputElement
    expect(input.value).toBe('0')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => url === '/api/admin/swiftpos/members' && init?.method === 'PUT',
        ),
      ).toBe(true)
    })
    expect(putCall().swiftPosGroupCode).toBeNull()
  })
})
