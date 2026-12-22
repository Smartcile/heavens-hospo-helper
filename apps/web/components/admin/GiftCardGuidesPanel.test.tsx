import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardGuidesPanel } from './GiftCardGuidesPanel'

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
  canEdit: true,
  guides: [
    {
      linkId: 'link-1',
      guideId: 'g1',
      title: 'SELLING GIFT CARDS',
      status: 'PUBLISHED',
      guideType: 'HOW_TO',
      description: null,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: null,
    },
  ],
  availableGuides: [
    { id: 'g2', title: 'GIFT CARD REFUNDS', status: 'DRAFT', guideType: 'FAQ' },
  ],
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/gift-cards/guides') && method === 'POST') {
      return Promise.resolve(response({ success: true }, 201))
    }
    if (url.startsWith('/api/admin/gift-cards/guides/') && method === 'DELETE') {
      return Promise.resolve(response({ success: true }))
    }
    if (url.startsWith('/api/admin/gift-cards/guides')) {
      return Promise.resolve(response(PAYLOAD))
    }
    if (url === '/api/admin/guides/g1') {
      return Promise.resolve(
        response({
          id: 'g1',
          title: 'SELLING GIFT CARDS',
          description: null,
          category: null,
          guideType: 'HOW_TO',
          bodyHtml: '<p>Steps</p>',
          isTracked: false,
          steps: [],
          tableRows: [],
        }),
      )
    }
    return Promise.resolve(response({}))
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardGuidesPanel (#568 Phase 1)', () => {
  it('lists attached guides and opens one in the GuidePopup', async () => {
    render(<GiftCardGuidesPanel venueId="v1" />)

    expect(await screen.findByText('GIFT CARD GUIDES')).toBeInTheDocument()
    expect(await screen.findByText('SELLING GIFT CARDS')).toBeInTheDocument()
    expect(screen.getByText('PUBLISHED')).toBeInTheDocument()
    expect(screen.getByText('MANAGE GUIDES')).toHaveAttribute(
      'href',
      '/admin/training?tab=playbook',
    )

    fireEvent.click(screen.getByText('OPEN'))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/admin/guides/g1'),
    )
    expect(await screen.findByText('Steps')).toBeInTheDocument()
  })

  it('attaches an available venue guide via POST and reloads', async () => {
    render(<GiftCardGuidesPanel venueId="v1" />)
    await screen.findByText('SELLING GIFT CARDS')

    fireEvent.click(screen.getByText('+ ATTACH GUIDE'))
    expect(await screen.findByText('GIFT CARD REFUNDS')).toBeInTheDocument()
    fireEvent.click(screen.getByText('ATTACH'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).startsWith('/api/admin/gift-cards/guides') && init?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post![1].body))).toEqual({ guideId: 'g2', venueId: 'v1' })
    })
    await waitFor(() => {
      const gets = fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).startsWith('/api/admin/gift-cards/guides?') &&
          (init?.method ?? 'GET') === 'GET',
      )
      expect(gets.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('detaches a guide via DELETE after confirmation', async () => {
    render(<GiftCardGuidesPanel venueId="v1" />)
    await screen.findByText('SELLING GIFT CARDS')

    fireEvent.click(screen.getByText('DETACH'))

    await waitFor(() => {
      const del = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).startsWith('/api/admin/gift-cards/guides/link-1') &&
          init?.method === 'DELETE',
      )
      expect(del).toBeTruthy()
      expect(String(del![0])).toContain('venueId=v1')
    })
  })

  it('renders nothing when the user lacks training.playbook.view (403)', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(response({ error: 'Forbidden' }, 403)))
    const { container } = render(<GiftCardGuidesPanel venueId="v1" />)

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText('GIFT CARD GUIDES')).toBeNull()
    expect(screen.queryByText('SELLING GIFT CARDS')).toBeNull()
  })

  it('hides attach/detach controls when canEdit is false', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(response({ ...PAYLOAD, canEdit: false })),
    )
    render(<GiftCardGuidesPanel venueId="v1" />)

    expect(await screen.findByText('SELLING GIFT CARDS')).toBeInTheDocument()
    expect(screen.getByText('OPEN')).toBeInTheDocument()
    expect(screen.queryByText('+ ATTACH GUIDE')).toBeNull()
    expect(screen.queryByText('DETACH')).toBeNull()
  })
})
