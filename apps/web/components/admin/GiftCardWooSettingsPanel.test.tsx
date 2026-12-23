import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardWooSettingsPanel } from './GiftCardWooSettingsPanel'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

const PAYLOAD = {
  venueId: 'v1',
  giftCardCategoryId: '42',
  giftCardCategoryName: 'GIFT CARDS',
  canEdit: true,
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardWooSettingsPanel (#608)', () => {
  it('loads the venue category link and saves edited id + name via PUT', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        return Promise.resolve(
          response({
            venueId: 'v1',
            giftCardCategoryId: body.giftCardCategoryId,
            giftCardCategoryName: body.giftCardCategoryName,
            canEdit: true,
          }),
        )
      }
      return Promise.resolve(response(PAYLOAD))
    })

    render(<GiftCardWooSettingsPanel venueId="v1" />)

    expect(await screen.findByText('LINKED: GIFT CARDS')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/gift-cards/woo-settings?venueId=v1',
    )
    const idInput = screen.getByLabelText('GIFT CARD CATEGORY ID') as HTMLInputElement
    const nameInput = screen.getByLabelText('CATEGORY NAME') as HTMLInputElement
    expect(idInput.value).toBe('42')
    expect(nameInput.value).toBe('GIFT CARDS')

    fireEvent.change(idInput, { target: { value: ' 77 ' } })
    fireEvent.change(nameInput, { target: { value: '  VOUCHERS  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LINK' }))

    await waitFor(() => expect(screen.getByText('LINK SAVED')).toBeInTheDocument())
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(put).toBeTruthy()
    expect(String(put![0])).toBe('/api/admin/gift-cards/woo-settings?venueId=v1')
    expect(JSON.parse(String(put![1].body))).toEqual({
      venueId: 'v1',
      giftCardCategoryId: '77',
      giftCardCategoryName: 'VOUCHERS',
    })
    expect(screen.getByText('LINKED: VOUCHERS')).toBeInTheDocument()
  })

  it('unlinks when the category id is blank and shows UNLINKED', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return Promise.resolve(
          response({
            venueId: 'v1',
            giftCardCategoryId: null,
            giftCardCategoryName: null,
            canEdit: true,
          }),
        )
      }
      return Promise.resolve(response(PAYLOAD))
    })

    render(<GiftCardWooSettingsPanel venueId="v1" />)
    await screen.findByText('LINKED: GIFT CARDS')

    fireEvent.change(screen.getByLabelText('GIFT CARD CATEGORY ID'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LINK' }))

    await waitFor(() => expect(screen.getByText('CATEGORY UNLINKED')).toBeInTheDocument())
    expect(screen.getByText('UNLINKED')).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(put![1].body))).toEqual({
      venueId: 'v1',
      giftCardCategoryId: '',
      giftCardCategoryName: 'GIFT CARDS',
    })
    expect((screen.getByLabelText('GIFT CARD CATEGORY ID') as HTMLInputElement).value).toBe('')
  })

  it('renders an unlinked venue and allows linking', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return Promise.resolve(
          response({
            venueId: 'v1',
            giftCardCategoryId: '42',
            giftCardCategoryName: 'GIFT CARDS',
            canEdit: true,
          }),
        )
      }
      return Promise.resolve(
        response({ venueId: 'v1', giftCardCategoryId: null, giftCardCategoryName: null, canEdit: true }),
      )
    })

    render(<GiftCardWooSettingsPanel venueId="v1" />)
    expect(await screen.findByText('UNLINKED')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('GIFT CARD CATEGORY ID'), { target: { value: '42' } })
    fireEvent.change(screen.getByLabelText('CATEGORY NAME'), { target: { value: 'GIFT CARDS' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LINK' }))

    expect(await screen.findByText('LINKED: GIFT CARDS')).toBeInTheDocument()
  })

  it('is view-only without the issue grant', async () => {
    fetchMock.mockResolvedValue(response({ ...PAYLOAD, canEdit: false }))

    render(<GiftCardWooSettingsPanel venueId="v1" />)
    await screen.findByText('LINKED: GIFT CARDS')

    expect(
      (screen.getByLabelText('GIFT CARD CATEGORY ID') as HTMLInputElement).disabled,
    ).toBe(true)
    expect((screen.getByLabelText('CATEGORY NAME') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'SAVE LINK' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect(screen.getByText(/NEEDS THE GIFT CARDS ISSUE GRANT/)).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })

  it('shows server validation errors from PUT without losing edits', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return Promise.resolve(
          response({ error: 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER' }, 400),
        )
      }
      return Promise.resolve(response(PAYLOAD))
    })

    render(<GiftCardWooSettingsPanel venueId="v1" />)
    await screen.findByText('LINKED: GIFT CARDS')

    fireEvent.change(screen.getByLabelText('GIFT CARD CATEGORY ID'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE LINK' }))

    expect(
      await screen.findByText('GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'),
    ).toBeInTheDocument()
    expect((screen.getByLabelText('GIFT CARD CATEGORY ID') as HTMLInputElement).value).toBe('abc')
    expect(screen.queryByText('LINK SAVED')).toBeNull()
  })

  it('shows load errors and never hides the heading', async () => {
    fetchMock.mockResolvedValue(response({ error: 'Forbidden' }, 403))

    render(<GiftCardWooSettingsPanel venueId="v1" />)
    expect(await screen.findByText('Forbidden')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'WOOCOMMERCE' })).toBeInTheDocument()
    expect(screen.queryByLabelText('GIFT CARD CATEGORY ID')).toBeNull()
  })
})
