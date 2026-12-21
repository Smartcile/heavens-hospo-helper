import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FeedbackReportsPanel } from '@/components/admin/FeedbackReportsPanel'
import { buildFeedbackReports } from '@/lib/feedback-reports'
import { analyseFeedbackThemes } from '@/lib/feedback-themes'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

const ITEMS = [
  {
    id: 'g1',
    source: 'GOOGLE',
    status: 'RESPONDED',
    rating: 5,
    ratingScale: 5,
    subscores: { Food: 4 },
    body: 'Lovely view and the fish was fresh. Aroha was lovely.',
    receivedAt: '2026-12-01T00:00:00.000Z',
    riskFlag: false,
    authorLabel: 'Jane',
    history: [{ at: '2026-12-02T00:00:00.000Z', type: 'RESPONSE', note: 'Replied' }],
  },
  {
    id: 'g2',
    source: 'GOOGLE',
    status: 'NEW',
    rating: 1,
    ratingScale: 5,
    subscores: {},
    body: 'Cold food and I felt ill.',
    receivedAt: '2026-12-02T00:00:00.000Z',
    riskFlag: true,
    authorLabel: 'Bob',
    history: [],
  },
  {
    id: 't1',
    source: 'TRIPADVISOR',
    status: 'NEW',
    rating: 8,
    ratingScale: 10,
    subscores: {},
    body: 'Lovely view and the fish was fresh. Aroha was lovely.',
    receivedAt: '2026-12-03T00:00:00.000Z',
    riskFlag: false,
    authorLabel: 'Sue',
    history: [],
  },
]

function reportsPayload() {
  const reports = buildFeedbackReports(ITEMS)
  const analysis = analyseFeedbackThemes(ITEMS, { dishes: ['Fish'], staff: ['Aroha'], maxQuotesPerSource: 2 })
  return {
    venueId: 'v1',
    venueIds: ['v1'],
    venues: [{ id: 'v1', name: 'Demo' }],
    reports,
    analysis,
    prompt: 'COPY THIS PROMPT\n```json\n[]\n```',
    generatedAt: '2026-12-21T10:30:00.000Z',
  }
}

function mockReports(payload: unknown = reportsPayload()) {
  return vi.spyOn(global, 'fetch').mockImplementation(async () => json(payload))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FeedbackReportsPanel', () => {
  it('renders per-source average, distribution, trend, rates, urgent count and quotes', async () => {
    const fetchMock = mockReports()
    render(<FeedbackReportsPanel venueId="v1" />)
    expect(await screen.findByText('FEEDBACK REPORTS')).toBeTruthy()
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/admin/feedback/reports?venueId=v1')
    expect(await screen.findByTestId('feedback-source-report-GOOGLE')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'FEEDBACK VOLUME BY SOURCE' })).toBeTruthy()

    const google = screen.getByTestId('feedback-source-report-GOOGLE')
    expect(google.textContent).toContain('SAMPLE SIZE n=2')
    expect(google.textContent).toContain('AVERAGE 3/5')
    expect(google.textContent).toContain('RATED n=2')
    expect(google.textContent).toContain('Food: 4 (n=1)')
    expect(google.textContent).toContain('URGENT / RISK-FLAGGED (CUSTOMER ALLEGATIONS - NOT CONFIRMED): 1')
    expect(google.textContent).toContain('1/2 RESPONSES LOGGED (POSTED ELSEWHERE)')
    expect(google.textContent).toContain('NO FOLLOW-UPS RAISED')
    expect(within(google).getByRole('img', { name: 'GOOGLE RATING DISTRIBUTION 5-POINT' })).toBeTruthy()
    expect(within(google).getByRole('img', { name: 'GOOGLE FEEDBACK TREND OVER TIME' })).toBeTruthy()
    expect(within(google).getByRole('img', { name: 'RESPONSE RATE 50%' })).toBeTruthy()
    expect(within(google).getByRole('img', { name: 'FOLLOW-UP CLOSURE N/A' })).toBeTruthy()

    // TripAdvisor keeps its own 10-point scale — no blended average across sources.
    const trip = screen.getByTestId('feedback-source-report-TRIPADVISOR')
    expect(trip.textContent).toContain('SAMPLE SIZE n=1')
    expect(trip.textContent).toContain('AVERAGE 8/10')
    expect(trip.textContent).not.toContain('AVERAGE 3/5')
    expect(within(trip).getByRole('img', { name: 'TRIPADVISOR RATING DISTRIBUTION 10-POINT' })).toBeTruthy()

    expect(screen.getByText('WORDING & THEME ANALYSIS')).toBeTruthy()
    expect(screen.getByText(/DETERMINISTIC · BASED ON 3 ITEMS · SOURCE-LABELLED/)).toBeTruthy()
    expect(screen.getByText(/VIEW \/ LOCATION/)).toBeTruthy()
    // Dish and staff mentions carry their per-source breakdown.
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'LI' &&
          Boolean(
            element.textContent?.includes('Fish') &&
              element.textContent?.includes('GOOGLE 1') &&
              element.textContent?.includes('TRIPADVISOR 1'),
          ),
      ),
    ).toBeTruthy()
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'LI' &&
          Boolean(
            element.textContent?.includes('Aroha') &&
              element.textContent?.includes('GOOGLE 1') &&
              element.textContent?.includes('TRIPADVISOR 1'),
          ),
      ),
    ).toBeTruthy()

    const quotes = screen.getByTestId('feedback-quotes')
    expect(quotes.textContent).toContain('GOOGLE')
    expect(quotes.textContent).toContain('TRIPADVISOR')
    expect(quotes.textContent).toContain('CUSTOMER ALLEGATION - NOT CONFIRMED')
  })

  it('shows the prompt sample caption and a truncation notice when reports are capped', async () => {
    mockReports({
      ...reportsPayload(),
      itemsTruncated: true,
      promptSample: { total: 20000, included: 60, from: '2026-01-01', to: '2026-12-21' },
    })
    render(<FeedbackReportsPanel venueId="v1" />)
    const truncated = await screen.findByTestId('feedback-reports-truncated')
    expect(truncated.textContent).toContain('ONLY THE MOST RECENT 20000 FEEDBACK ITEMS ARE INCLUDED')
    expect(screen.getByTestId('feedback-prompt-sample').textContent).toContain(
      'PROMPT SAMPLE: NEWEST 60 OF 20000 ITEMS · 2026-01-01 TO 2026-12-21',
    )
  })

  it('renders empty and single-source report states cleanly', async () => {
    const empty = {
      venueId: null,
      venueIds: ['v1', 'v2'],
      venues: [
        { id: 'v1', name: 'Demo' },
        { id: 'v2', name: 'Other' },
      ],
      reports: buildFeedbackReports([]),
      analysis: analyseFeedbackThemes([]),
      prompt: 'PROMPT',
      generatedAt: '2026-12-21T00:00:00.000Z',
    }
    const fetchMock = mockReports(empty)
    const { unmount } = render(<FeedbackReportsPanel venueId="all" />)
    expect(
      await screen.findByText('NO FEEDBACK YET - REPORTS APPEAR ONCE FEEDBACK IS ADDED OR IMPORTED.'),
    ).toBeTruthy()
    expect(screen.getByText(/ALL ACCESSIBLE VENUES \(2\)/)).toBeTruthy()
    unmount()

    const single = reportsPayload()
    single.venueId = 'v1'
    single.reports = buildFeedbackReports([ITEMS[0]])
    single.analysis = analyseFeedbackThemes([ITEMS[0]], { dishes: ['Fish'], staff: ['Aroha'] })
    fetchMock.mockImplementation(async () => json(single))
    render(<FeedbackReportsPanel venueId="v1" />)
    const google = await screen.findByTestId('feedback-source-report-GOOGLE')
    expect(google.textContent).toContain('SAMPLE SIZE n=1')
    expect(google.textContent).toContain('AVERAGE 5/5')
    expect(screen.queryByTestId('feedback-source-report-TRIPADVISOR')).toBeNull()
  })

  it('copies the prompt and parses a pasted LLM answer with visible allegation wording', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    mockReports()
    render(<FeedbackReportsPanel venueId="v1" />)
    await screen.findByText('FEEDBACK REPORTS')
    await waitFor(() => expect(screen.getByRole('button', { name: 'COPY PROMPT' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'COPY PROMPT' }))
    expect(writeText).toHaveBeenCalledWith('COPY THIS PROMPT\n```json\n[]\n```')

    const answer = [
      '```json',
      JSON.stringify({
        themes: [{ label: 'FOOD', summary: 'Mixed', sentiment: 'MIXED', sources: ['GOOGLE'], mentions: 2 }],
        recurringPhrases: { positive: ['great view'], negative: [] },
        dishes: [{ name: 'Fish', sources: ['GOOGLE'], mentions: 2 }],
        staff: [{ name: 'Aroha', sources: ['GOOGLE'], mentions: 1 }],
        quotes: [{ source: 'GOOGLE', quote: 'Lovely view', sentiment: 'POSITIVE' }],
        urgentIssues: [{ source: 'GOOGLE', summary: 'Customer alleges illness', allegation: true }],
      }),
      '```',
    ].join('\n')

    fireEvent.change(screen.getByLabelText('PASTE ANALYSIS ANSWER'), { target: { value: answer } })
    fireEvent.click(screen.getByRole('button', { name: 'PARSE ANSWER' }))
    const parsed = await screen.findByTestId('parsed-analysis')
    expect(parsed.textContent).toContain('URGENT ISSUES (CUSTOMER ALLEGATIONS - NOT CONFIRMED)')
    expect(parsed.textContent).toContain('[GOOGLE] Customer alleges illness')
    expect(parsed.textContent).toContain('FOOD · MIXED · [GOOGLE] · 2')
    expect(parsed.textContent).toContain('great view')

    fireEvent.change(screen.getByLabelText('PASTE ANALYSIS ANSWER'), { target: { value: 'not json' } })
    fireEvent.click(screen.getByRole('button', { name: 'PARSE ANSWER' }))
    expect(await screen.findByText('NO JSON BLOCK FOUND IN THE ANSWER')).toBeTruthy()
  })
})
