import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('@/lib/active-venue', () => ({ getActiveVenueId: () => 'v1' }))
vi.mock('@/components/GuidePopup', () => ({
  GuidePopup: ({ guideId }: { guideId: string | null }) =>
    guideId ? <div data-testid="guide-popup">{guideId}</div> : null,
}))

import { GuideTemplatesIndex } from './GuideTemplatesIndex'

const GUIDES = [
  {
    id: 'g1',
    title: 'COLLECTION EMAILS',
    category: 'SUPPLIER',
    status: 'PUBLISHED',
    venueId: 'v1',
    folder: { id: 'f1', name: 'DELIVERIES' },
    templateContext: {
      venue: { name: 'HARBOUR KITCHEN', address: '1 QUAY ST', email: null, hours: null },
      suppliers: [],
      today: '2026-12-30',
    },
    steps: [
      {
        id: 's1',
        order: 0,
        heading: 'AKARANA',
        content: 'Collect {{item_qty}} from {{venue.name}}.',
        isTemplate: true,
        templateSubject: 'AKARANA COLLECTION',
      },
      {
        id: 's2',
        order: 1,
        heading: 'NORMAL',
        content: 'Plain instruction that is not a template',
        isTemplate: false,
      },
    ],
  },
  {
    id: 'g2',
    title: 'DRAFT TEMPLATE GUIDE',
    category: 'BAR',
    status: 'DRAFT',
    venueId: 'v1',
    folder: null,
    templateContext: null,
    steps: [
      {
        id: 's3',
        order: 0,
        heading: null,
        content: 'Draft body with {{item}}',
        isTemplate: true,
        templateSubject: null,
      },
    ],
  },
]

function mockFetch(guides: unknown = GUIDES) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => guides,
  })) as unknown as typeof fetch
}

function mockClipboard(writeText: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

describe('GuideTemplatesIndex', () => {
  beforeEach(() => {
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists template steps only, includes drafts with a badge, and shows guide/folder metadata', async () => {
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('COLLECTION EMAILS')).toBeTruthy()
    expect(screen.getByText('DRAFT TEMPLATE GUIDE')).toBeTruthy()
    expect(screen.getByText('PUBLISHED')).toBeTruthy()
    expect(screen.getByText('DRAFT')).toBeTruthy()
    expect(screen.getByText('DELIVERIES')).toBeTruthy()
    expect(screen.getByText('AKARANA COLLECTION')).toBeTruthy()
    expect(screen.getByText('Draft body with {{item}}')).toBeTruthy()
    expect(screen.queryByText('Plain instruction that is not a template')).toBeNull()
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/guides?venueId=v1')
  })

  it('searches guide templates and built-in templates', async () => {
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('COLLECTION EMAILS')

    const search = screen.getByLabelText('Search templates')
    fireEvent.change(search, { target: { value: 'draft' } })
    expect(screen.getAllByTestId('guide-template-card')).toHaveLength(1)
    expect(screen.getByText('DRAFT TEMPLATE GUIDE')).toBeTruthy()
    expect(screen.queryByText('COLLECTION EMAILS')).toBeNull()

    fireEvent.change(search, { target: { value: 'supplier' } })
    expect(screen.getAllByTestId('guide-template-card')).toHaveLength(1)
    expect(screen.getByText('COLLECTION EMAILS')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'licence' } })
    expect(screen.queryAllByTestId('guide-template-card')).toHaveLength(0)
    expect(screen.getByText('NO GUIDE TEMPLATES MATCH THIS SEARCH. MARK A PLAYBOOK STEP AS A TEMPLATE TO ADD ONE.')).toBeTruthy()
    expect(screen.getByText('LICENCE NOTIFICATION EMAIL')).toBeTruthy()
    expect(screen.queryByText('REVIEW REQUEST EMAIL')).toBeNull()
  })

  it('copies a resolved template subject with COPIED feedback', async () => {
    const writeText = mockClipboard()
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('COLLECTION EMAILS')

    fireEvent.click(screen.getByRole('button', { name: 'COPY SUBJECT' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('AKARANA COLLECTION'))
    expect(screen.getByRole('button', { name: 'COPIED' })).toBeTruthy()
  })

  it('opens a guide in the existing admin GuidePopup', async () => {
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('COLLECTION EMAILS')

    const card = screen.getAllByTestId('guide-template-card')[0]
    fireEvent.click(within(card).getByRole('button', { name: 'OPEN GUIDE' }))
    expect(screen.getByTestId('guide-popup').textContent).toBe('g1')
  })

  it('renders built-in link-only cards and the planned collection card', async () => {
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)
    await screen.findByText('COLLECTION EMAILS')

    const cards = screen.getAllByTestId('builtin-template-card')
    const byTitle = (title: string) =>
      cards.find((card) => within(card).queryByText(title)) as HTMLElement

    const licence = byTitle('LICENCE NOTIFICATION EMAIL')
    expect(within(licence).getByRole('link', { name: 'OPEN ↗' }).getAttribute('href')).toBe('/admin/team?tab=licences')

    const review = byTitle('REVIEW REQUEST EMAIL')
    expect(within(review).getByRole('link', { name: 'OPEN ↗' }).getAttribute('href')).toBe('/admin/feedback?tab=requests')

    const collection = byTitle('COLLECTION REQUEST EMAIL')
    expect(within(collection).queryByRole('link')).toBeNull()
    expect(within(collection).getByText('PLANNED (#662)')).toBeTruthy()
  })

  it('shows the empty-state when the venue has no template steps but still lists built-ins', async () => {
    globalThis.fetch = mockFetch([{ ...GUIDES[1], steps: [{ id: 's9', order: 0, heading: null, content: 'Plain', isTemplate: false }] }])
    render(<GuideTemplatesIndex role="ADMIN" sessionVenueId="v1" />)

    expect(await screen.findByText('GUIDE TEMPLATES (0)')).toBeTruthy()
    expect(screen.getByText('NO GUIDE TEMPLATES MATCH THIS SEARCH. MARK A PLAYBOOK STEP AS A TEMPLATE TO ADD ONE.')).toBeTruthy()
    expect(screen.getAllByTestId('builtin-template-card').length).toBeGreaterThan(0)
  })
})
