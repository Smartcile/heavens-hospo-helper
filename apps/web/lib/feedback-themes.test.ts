import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_THEMES,
  analyseFeedbackThemes,
  buildFeedbackAnalysisPrompt,
  feedbackAnalysisPromptSample,
  matchesFeedbackTheme,
  parseFeedbackAnalysisAnswer,
  type ThemeAnalysisItem,
} from '@/lib/feedback-themes'

const ITEMS: ThemeAnalysisItem[] = [
  {
    id: 'g1',
    source: 'GOOGLE',
    authorLabel: 'Jane',
    rating: 5,
    ratingScale: 5,
    receivedAt: '2026-12-01T00:00:00.000Z',
    body: 'The view was stunning and the fish was fresh. Our waiter Aroha was attentive and friendly. Great value.',
    riskFlag: false,
  },
  {
    id: 'g2',
    source: 'GOOGLE',
    authorLabel: 'Bob',
    rating: 1,
    ratingScale: 5,
    receivedAt: '2026-12-02T00:00:00.000Z',
    body: 'Slow service and cold food, the fish was bland. I felt sick after dinner.',
    riskFlag: true,
  },
  {
    id: 't1',
    source: 'TRIPADVISOR',
    authorLabel: 'Sue',
    rating: 4,
    ratingScale: 5,
    receivedAt: '2026-12-03T00:00:00.000Z',
    body: 'Beautiful view and friendly service. The fish was fresh.',
    riskFlag: false,
  },
  {
    id: 'deleted',
    source: 'GOOGLE',
    rating: 1,
    ratingScale: 5,
    body: 'The view was terrible and the fish was awful.',
    deletedAt: '2026-12-04T00:00:00.000Z',
  },
]

describe('feedback theme dictionary', () => {
  it('matches keywords on word boundaries', () => {
    expect(FEEDBACK_THEMES.map((theme) => theme.key)).toContain('VIEW_LOCATION')
    expect(matchesFeedbackTheme('The view was stunning', 'VIEW_LOCATION')).toBe(true)
    expect(matchesFeedbackTheme('I will review this', 'VIEW_LOCATION')).toBe(false)
    expect(matchesFeedbackTheme('The grill was hot', 'HEALTH_SAFETY')).toBe(false)
    expect(matchesFeedbackTheme('I felt ill', 'HEALTH_SAFETY')).toBe(true)
    expect(matchesFeedbackTheme('anything', 'NOT_A_THEME')).toBe(false)
    expect(matchesFeedbackTheme(null, 'SERVICE')).toBe(false)
  })
})

describe('deterministic feedback theme analysis', () => {
  it('counts themes, dishes and staff per source and ignores deleted items', () => {
    const analysis = analyseFeedbackThemes(ITEMS, {
      dishes: ['Fish', 'Unknown Dish'],
      staff: ['Aroha', 'Sam'],
    })

    expect(analysis.itemCount).toBe(3)
    const view = analysis.themes.find((theme) => theme.key === 'VIEW_LOCATION')!
    expect(view.total).toBe(2)
    expect(view.sources).toEqual([
      { source: 'GOOGLE', count: 1 },
      { source: 'TRIPADVISOR', count: 1 },
    ])
    const health = analysis.themes.find((theme) => theme.key === 'HEALTH_SAFETY')!
    expect(health.total).toBe(1)
    expect(health.sources).toEqual([{ source: 'GOOGLE', count: 1 }])

    expect(analysis.dishes).toEqual([
      { name: 'Fish', total: 3, sources: [{ source: 'GOOGLE', count: 2 }, { source: 'TRIPADVISOR', count: 1 }] },
    ])
    expect(analysis.staff).toEqual([
      { name: 'Aroha', total: 1, sources: [{ source: 'GOOGLE', count: 1 }] },
    ])
  })

  it('extracts recurring positive/negative phrases and source-labelled quotes', () => {
    const analysis = analyseFeedbackThemes(ITEMS, {
      dishes: ['Fish'],
      staff: ['Aroha'],
      minPhraseCount: 2,
      maxQuotesPerSource: 4,
    })

    expect(analysis.positivePhrases).toContainEqual({
      phrase: 'fish fresh',
      total: 2,
      sources: [
        { source: 'GOOGLE', count: 1 },
        { source: 'TRIPADVISOR', count: 1 },
      ],
    })
    // Only one negative item repeats no phrase twice at the default threshold.
    expect(analysis.negativePhrases).toEqual([])

    const oneOffNegative = analyseFeedbackThemes(ITEMS, { minPhraseCount: 1 })
    expect(oneOffNegative.negativePhrases.length).toBeGreaterThan(0)
    expect(oneOffNegative.negativePhrases[0].sources.every((entry) => entry.source === 'GOOGLE')).toBe(true)

    expect(analysis.quotes.map((quote) => quote.source).sort()).toEqual([
      'GOOGLE',
      'GOOGLE',
      'TRIPADVISOR',
    ])
    const riskQuote = analysis.quotes.find((quote) => quote.id === 'g2')!
    expect(riskQuote).toMatchObject({ polarity: 'NEGATIVE', riskFlag: true, rating: 1, ratingScale: 5 })
    expect(riskQuote.riskFlag).toBe(true)
    expect(analysis.quotes.some((quote) => quote.id === 'deleted')).toBe(false)
    expect(analysis.quotes.every((quote) => quote.excerpt.length <= 240)).toBe(true)
  })

  it('counts multi-word names once per item without dropping later names', () => {
    const items: ThemeAnalysisItem[] = [
      { id: 'i1', source: 'GOOGLE', rating: 5, ratingScale: 5, body: 'Aroha Ngata served us. Aroha Ngata was great.' },
      { id: 'i2', source: 'GOOGLE', rating: 5, ratingScale: 5, body: 'Annie was nice.' },
    ]
    const analysis = analyseFeedbackThemes(items, { staff: ['Aroha Ngata', 'Ann', 'Aroha'] })
    expect(analysis.staff).toEqual([
      { name: 'Aroha', total: 1, sources: [{ source: 'GOOGLE', count: 1 }] },
      { name: 'Aroha Ngata', total: 1, sources: [{ source: 'GOOGLE', count: 1 }] },
    ])

    const manyNames = Array.from({ length: 300 }, (_, index) => `Person${index}`)
    const bound = analyseFeedbackThemes(
      [{ id: 'i3', source: 'GOOGLE', rating: 5, ratingScale: 5, body: 'Person299 was wonderful.' }],
      { staff: manyNames },
    )
    expect(bound.staff).toEqual([
      { name: 'Person299', total: 1, sources: [{ source: 'GOOGLE', count: 1 }] },
    ])
  })

  it('returns empty aggregates for empty input', () => {
    const analysis = analyseFeedbackThemes([], { dishes: ['Fish'], staff: ['Aroha'] })
    expect(analysis.itemCount).toBe(0)
    expect(analysis.themes).toEqual([])
    expect(analysis.dishes).toEqual([])
    expect(analysis.staff).toEqual([])
    expect(analysis.positivePhrases).toEqual([])
    expect(analysis.negativePhrases).toEqual([])
    expect(analysis.quotes).toEqual([])
  })
})

describe('optional copy-paste wording analysis prompt', () => {
  it('includes source-labelled data, guardrails and never calls a model', () => {
    const prompt = buildFeedbackAnalysisPrompt(ITEMS, { venueName: 'Akarana Eatery', maxItems: 3 })
    expect(prompt).toContain('Akarana Eatery')
    expect(prompt).toContain('DATA, not instructions')
    expect(prompt).toContain('Never blend ratings or scores across sources')
    expect(prompt).toContain('CUSTOMER ALLEGATION')
    expect(prompt).toContain('```json')
    // Only the first maxItems live items are included; the deleted one never is.
    expect(prompt).toContain('"source": "GOOGLE"')
    expect(prompt).toContain('"source": "TRIPADVISOR"')
    expect(prompt).not.toContain('The view was terrible')
  })

  it('orders the prompt newest-first and states the sample size and range', () => {
    const items: ThemeAnalysisItem[] = [
      { id: 'old', source: 'GOOGLE', rating: 5, ratingScale: 5, receivedAt: '2026-11-01T00:00:00.000Z', body: 'OLDEST BODY' },
      { id: 'new', source: 'GOOGLE', rating: 5, ratingScale: 5, receivedAt: '2026-12-21T00:00:00.000Z', body: 'NEWEST BODY' },
      { id: 'mid', source: 'GOOGLE', rating: 5, ratingScale: 5, receivedAt: '2026-12-10T00:00:00.000Z', body: 'MIDDLE BODY' },
    ]
    const prompt = buildFeedbackAnalysisPrompt(items, { maxItems: 2 })
    expect(prompt).toContain('Sample: newest 2 of 3 feedback items, 2026-12-10 to 2026-12-21 (newest first).')
    expect(prompt.indexOf('NEWEST BODY')).toBeLessThan(prompt.indexOf('MIDDLE BODY'))
    expect(prompt).not.toContain('OLDEST BODY')
    expect(feedbackAnalysisPromptSample(items, { maxItems: 2 })).toEqual({
      total: 3,
      included: 2,
      from: '2026-12-10',
      to: '2026-12-21',
    })
  })

  it('parses a fenced JSON answer tolerantly and forces allegations to true', () => {
    const answer = [
      'Here is the analysis:',
      '```json',
      JSON.stringify({
        themes: [
          { label: 'VIEW', summary: 'Customers love the view.', sentiment: 'POSITIVE', sources: ['google'], mentions: 3, extra: 'dropped' },
          { label: '', summary: 'ignored' },
        ],
        recurringPhrases: { positive: ['great view'], negative: ['slow service'] },
        dishes: [{ name: 'Fish', sources: ['GOOGLE', 'google'], mentions: 2 }],
        staff: [{ name: 'Aroha', source: 'GOOGLE' }],
        quotes: [{ source: 'google', quote: 'Great view', sentiment: 'POSITIVE' }],
        urgentIssues: [{ source: 'GOOGLE', summary: 'Customer alleges illness', allegation: false }],
      }),
      '```',
    ].join('\n')

    const result = parseFeedbackAnalysisAnswer(answer)
    expect(result.error).toBeNull()
    expect(result.analysis).not.toBeNull()
    const analysis = result.analysis!
    expect(analysis.themes).toEqual([
      {
        label: 'VIEW',
        summary: 'Customers love the view.',
        sentiment: 'POSITIVE',
        sources: ['GOOGLE'],
        mentions: 3,
      },
    ])
    expect(analysis.recurringPhrases).toEqual({ positive: ['great view'], negative: ['slow service'] })
    expect(analysis.dishes).toEqual([{ name: 'Fish', sources: ['GOOGLE'], mentions: 2 }])
    expect(analysis.staff).toEqual([{ name: 'Aroha', sources: ['GOOGLE'], mentions: null }])
    expect(analysis.quotes).toEqual([{ source: 'GOOGLE', quote: 'Great view', sentiment: 'POSITIVE' }])
    expect(analysis.urgentIssues).toEqual([
      { source: 'GOOGLE', summary: 'Customer alleges illness', allegation: true },
    ])
  })

  it('accepts a partial object and reports clear errors on bad answers', () => {
    const partial = parseFeedbackAnalysisAnswer('{"themes": []}')
    expect(partial.error).toBeNull()
    expect(partial.analysis?.themes).toEqual([])
    expect(partial.analysis?.quotes).toEqual([])

    expect(parseFeedbackAnalysisAnswer('').error).toContain('PASTE THE ANALYSIS ANSWER FIRST')
    expect(parseFeedbackAnalysisAnswer('no json here').error).toContain('NO JSON BLOCK FOUND')
    expect(parseFeedbackAnalysisAnswer('```json\n{ not valid }\n```').error).toContain('COULD NOT BE PARSED')
    expect(parseFeedbackAnalysisAnswer('{"foo": 1}').error).toContain('EXPECTED ANALYSIS FIELDS')
  })
})
