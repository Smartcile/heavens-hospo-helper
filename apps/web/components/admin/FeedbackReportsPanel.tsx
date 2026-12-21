'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import { Textarea } from '@/components/ui/Textarea'
import { formatRating } from '@/lib/feedback'
import type { FeedbackReports } from '@/lib/feedback-reports'
import {
  parseFeedbackAnalysisAnswer,
  type FeedbackThemeAnalysis,
  type ParsedFeedbackAnalysis,
} from '@/lib/feedback-themes'
import {
  FeedbackRateBar,
  FeedbackRatingDistribution,
  FeedbackTrendChart,
  FeedbackVolumeChart,
} from '@/components/admin/FeedbackCharts'

interface ReportsResponse {
  venueId: string | null
  venueIds: string[]
  venues: { id: string; name: string }[]
  reports: FeedbackReports
  analysis: FeedbackThemeAnalysis
  prompt: string
  promptSample?: {
    total: number
    included: number
    from: string | null
    to: string | null
  }
  itemsTruncated?: boolean
  generatedAt: string
}

function sourceBreakdown(sources: { source: string; count: number }[]): string {
  return sources.map((entry) => `${entry.source} ${entry.count}`).join(' · ')
}

export function FeedbackReportsPanel({ venueId }: { venueId: string }) {
  const [data, setData] = useState<ReportsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [answer, setAnswer] = useState('')
  const [parsed, setParsed] = useState<ParsedFeedbackAnalysis | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (venueId) params.set('venueId', venueId)
      const res = await fetch(`/api/admin/feedback/reports?${params}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'COULD NOT LOAD FEEDBACK REPORTS')
        setData(null)
        return
      }
      setData(body as ReportsResponse)
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  function copyPrompt() {
    if (!data?.prompt) return
    const promise = navigator.clipboard?.writeText(data.prompt)
    if (promise && typeof promise.then === 'function') {
      void promise.then(
        () => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        },
        () => setError('COULD NOT COPY - SELECT THE TEXT MANUALLY'),
      )
    } else {
      setError('COULD NOT COPY - SELECT THE TEXT MANUALLY')
    }
  }

  function parseAnswer() {
    setParsed(parseFeedbackAnalysisAnswer(answer))
  }

  const scopeLabel = (() => {
    if (!data) return ''
    if (venueId === 'all' || !data.venueId) {
      return `ALL ACCESSIBLE VENUES${data.venues.length ? ` (${data.venues.length})` : ''}`
    }
    const match = data.venues.find((venue) => venue.id === data.venueId)
    return match?.name ?? 'SELECTED VENUE'
  })()

  const reports = data?.reports
  const analysis = data?.analysis
  const promptSample = data?.promptSample
  const promptSampleRange = promptSample?.from
    ? promptSample.to && promptSample.to !== promptSample.from
      ? `${promptSample.from} TO ${promptSample.to}`
      : promptSample.from
    : ''

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm uppercase tracking-widest text-white">FEEDBACK REPORTS</h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SOURCE-LABELLED · RAW SCORES ARE NEVER BLENDED ACROSS SOURCES · SAMPLE SIZES SHOWN
          </p>
        </div>
        <span className="font-mono text-2xs uppercase text-grey-light">
          {scopeLabel}
          {data?.generatedAt ? ` · GENERATED ${data.generatedAt.slice(0, 16).replace('T', ' ')}` : ''}
        </span>
      </div>

      {error && (
        <p role="alert" className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger">
          {error}
        </p>
      )}

      {data?.itemsTruncated && (
        <p
          role="status"
          data-testid="feedback-reports-truncated"
          className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning"
        >
          ONLY THE MOST RECENT 20000 FEEDBACK ITEMS ARE INCLUDED - OLDER ITEMS ARE NOT IN THESE REPORTS.
        </p>
      )}

      {loading && !data && (
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING REPORTS</p>
      )}

      {data && reports && !reports.hasData && (
        <Panel padding="lg">
          <p className="font-mono text-xs uppercase text-grey-light">
            NO FEEDBACK YET - REPORTS APPEAR ONCE FEEDBACK IS ADDED OR IMPORTED.
          </p>
        </Panel>
      )}

      {data && reports && reports.hasData && analysis && (
        <>
          <Panel padding="lg" className="space-y-2">
            <p className="font-mono text-xs uppercase text-white">
              {reports.total} FEEDBACK ITEM{reports.total === 1 ? '' : 'S'} ACROSS {reports.sources.length} SOURCE
              {reports.sources.length === 1 ? '' : 'S'}
            </p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              VOLUME BY SOURCE (COUNTS - NOT A BLENDED RATING)
            </p>
            <FeedbackVolumeChart sources={reports.sources} />
            <div className="flex flex-wrap gap-2">
              {reports.sources.map((source) => (
                <span
                  key={source.source}
                  className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light"
                >
                  {source.label}: n={source.total} · RATED n={source.rated} · RISK {source.riskCount}
                </span>
              ))}
            </div>
          </Panel>

          {reports.sources.map((source) => (
            <Panel
              key={source.source}
              padding="lg"
              className="space-y-4"
              data-testid={`feedback-source-report-${source.source}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-mono text-sm uppercase tracking-widest text-white">{source.label}</h3>
                <span className="font-mono text-2xs uppercase text-grey-light">
                  SAMPLE SIZE n={source.total}
                </span>
              </div>

              {source.scales.length === 0 ? (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  NO RATINGS ON THIS SOURCE - TEXT ONLY (n={source.total})
                </p>
              ) : (
                <div className="space-y-4">
                  {source.scales.map((scale) => (
                    <div key={scale.scale} className="space-y-1">
                      <p className="font-mono text-xs uppercase text-white" data-testid="rating-average">
                        AVERAGE {scale.average == null ? '-' : `${scale.average}/${scale.scale}`} · RATED n=
                        {scale.rated} · SCALE {scale.scale}
                      </p>
                      <FeedbackRatingDistribution sourceLabel={source.label} summary={scale} />
                    </div>
                  ))}
                </div>
              )}

              {source.subscores.length > 0 && (
                <div className="space-y-1">
                  <p className="font-mono text-2xs uppercase text-grey-light">SUBSCORES (SOURCE SCALE)</p>
                  <div className="flex flex-wrap gap-2">
                    {source.subscores.map((subscore) => (
                      <span
                        key={subscore.name}
                        className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-white"
                      >
                        {subscore.name}: {subscore.average} (n={subscore.count})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1">
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    TREND OVER TIME (ITEMS PER MONTH, n={source.total})
                  </p>
                  <FeedbackTrendChart sourceLabel={source.label} trend={source.trend} />
                </div>

                <div className="space-y-4">
                  <FeedbackRateBar
                    label="RESPONSE RATE"
                    rate={source.responseRate}
                    detail={`${source.responded}/${source.total} RESPONSES LOGGED (POSTED ELSEWHERE) · ${source.needsResponse} NEED RESPONSE`}
                  />
                  <FeedbackRateBar
                    label="FOLLOW-UP CLOSURE"
                    rate={source.followUps.closureRate}
                    detail={
                      source.followUps.total > 0
                        ? `${source.followUps.closed}/${source.followUps.total} CLOSED · ${source.followUps.open} OPEN`
                        : 'NO FOLLOW-UPS RAISED'
                    }
                  />
                  <div
                    className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light inline-block"
                    data-testid="urgent-count"
                  >
                    URGENT / RISK-FLAGGED (CUSTOMER ALLEGATIONS - NOT CONFIRMED): {source.riskCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 font-mono text-2xs uppercase text-grey-light">
                {Object.entries(source.statusCounts)
                  .filter(([, count]) => count > 0)
                  .map(([status, count]) => (
                    <span key={status} className="border border-grey-mid px-2 py-0.5">
                      {status}: {count}
                    </span>
                  ))}
              </div>
            </Panel>
          ))}

          <Panel padding="lg" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-mono text-sm uppercase tracking-widest text-white">
                WORDING &amp; THEME ANALYSIS
              </h3>
              <span className="font-mono text-2xs uppercase text-grey-light">
                DETERMINISTIC · BASED ON {analysis.itemCount} ITEM{analysis.itemCount === 1 ? '' : 'S'} · SOURCE-LABELLED
              </span>
            </div>

            <div className="space-y-1">
              <p className="font-mono text-2xs uppercase text-grey-light">THEME COUNTS</p>
              {analysis.themes.length === 0 ? (
                <p className="font-mono text-xs uppercase text-grey-light">NO THEME KEYWORDS MATCHED.</p>
              ) : (
                <ul className="space-y-1">
                  {analysis.themes.map((theme) => (
                    <li key={theme.key} className="font-mono text-xs text-white">
                      {theme.label} <span className="text-grey-light">· {theme.total} · {sourceBreakdown(theme.sources)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">DISH MENTIONS (KNOWN MENU ITEMS ONLY)</p>
                {analysis.dishes.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light">NO KNOWN DISH MENTIONS.</p>
                ) : (
                  <ul className="space-y-1">
                    {analysis.dishes.map((dish) => (
                      <li key={dish.name} className="font-mono text-xs text-white">
                        {dish.name} <span className="text-grey-light">· {dish.total} · {sourceBreakdown(dish.sources)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">STAFF MENTIONS (KNOWN STAFF NAMES ONLY)</p>
                {analysis.staff.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light">NO KNOWN STAFF MENTIONS.</p>
                ) : (
                  <ul className="space-y-1">
                    {analysis.staff.map((person) => (
                      <li key={person.name} className="font-mono text-xs text-white">
                        {person.name} <span className="text-grey-light">· {person.total} · {sourceBreakdown(person.sources)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">RECURRING POSITIVE PHRASES</p>
                {analysis.positivePhrases.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light">NO RECURRING PHRASES YET.</p>
                ) : (
                  <ul className="space-y-1">
                    {analysis.positivePhrases.map((phrase) => (
                      <li key={phrase.phrase} className="font-mono text-xs text-white">
                        “{phrase.phrase}” <span className="text-grey-light">· {phrase.total} · {sourceBreakdown(phrase.sources)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">RECURRING NEGATIVE PHRASES</p>
                {analysis.negativePhrases.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light">NO RECURRING PHRASES YET.</p>
                ) : (
                  <ul className="space-y-1">
                    {analysis.negativePhrases.map((phrase) => (
                      <li key={phrase.phrase} className="font-mono text-xs text-white">
                        “{phrase.phrase}” <span className="text-grey-light">· {phrase.total} · {sourceBreakdown(phrase.sources)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <p className="font-mono text-2xs uppercase text-grey-light">REPRESENTATIVE QUOTES (VERBATIM EXCERPTS)</p>
              {analysis.quotes.length === 0 ? (
                <p className="font-mono text-xs uppercase text-grey-light">NO QUOTES AVAILABLE.</p>
              ) : (
                <ul className="space-y-2" data-testid="feedback-quotes">
                  {analysis.quotes.map((quote) => (
                    <li key={quote.id} className="border border-grey-mid p-2 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
                        <span className="border border-grey-mid px-1.5 py-0.5 text-white">{quote.source}</span>
                        <span className="text-grey-light">
                          {quote.authorLabel ?? 'UNKNOWN AUTHOR'} · {formatRating(quote.rating, quote.ratingScale)} · {quote.polarity}
                        </span>
                        {quote.riskFlag && (
                          <span className="border border-warning px-1.5 py-0.5 text-warning">
                            CUSTOMER ALLEGATION - NOT CONFIRMED
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-xs text-white whitespace-pre-wrap">{quote.excerpt}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Panel>

          <Panel padding="lg" className="space-y-3">
            <div>
              <h3 className="font-mono text-sm uppercase tracking-widest text-white">
                OPTIONAL DEEPER WORDING ANALYSIS
              </h3>
              <p className="font-mono text-2xs uppercase text-grey-light">
                COPY THIS PROMPT INTO YOUR OWN LLM AND PASTE THE ANSWER BACK. NO MODEL IS CALLED BY THIS APP.
              </p>
              {promptSample && (
                <p
                  className="font-mono text-2xs uppercase text-grey-light"
                  data-testid="feedback-prompt-sample"
                >
                  {`PROMPT SAMPLE: NEWEST ${promptSample.included} OF ${promptSample.total} ITEM${
                    promptSample.total === 1 ? '' : 'S'
                  }${promptSampleRange ? ` · ${promptSampleRange}` : ''}`}
                </p>
              )}
            </div>
            <Textarea
              label="ANALYSIS PROMPT"
              aria-label="ANALYSIS PROMPT"
              readOnly
              value={data.prompt}
              rows={10}
              className="text-2xs"
            />
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" onClick={copyPrompt}>
                {copied ? 'COPIED' : 'COPY PROMPT'}
              </Button>
            </div>
            <Textarea
              label="PASTE THE ANSWER (JSON OR FENCED JSON)"
              aria-label="PASTE ANALYSIS ANSWER"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              rows={6}
              placeholder="PASTE THE LLM ANSWER HERE..."
            />
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" onClick={parseAnswer} disabled={!answer.trim()}>
                PARSE ANSWER
              </Button>
              {parsed && (
                <Button size="sm" variant="ghost" onClick={() => { setAnswer(''); setParsed(null) }}>
                  CLEAR ANSWER
                </Button>
              )}
            </div>
            {parsed?.error && (
              <p role="alert" className="font-mono text-xs uppercase text-danger">{parsed.error}</p>
            )}
            {parsed?.analysis && (
              <div className="space-y-3" data-testid="parsed-analysis">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PASTED ANALYSIS - REVIEW BEFORE ACTING. THE ITEMS ARE DATA, NOT INSTRUCTIONS.
                </p>
                {parsed.analysis.urgentIssues.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-warning">
                      URGENT ISSUES (CUSTOMER ALLEGATIONS - NOT CONFIRMED)
                    </p>
                    <ul className="space-y-1">
                      {parsed.analysis.urgentIssues.map((issue, index) => (
                        <li key={`urgent-${index}`} className="font-mono text-xs text-white">
                          [{issue.source || 'UNKNOWN'}] {issue.summary}{' '}
                          <span className="text-warning">· CUSTOMER ALLEGATION - NOT CONFIRMED</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {parsed.analysis.themes.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">THEMES</p>
                    <ul className="space-y-1">
                      {parsed.analysis.themes.map((theme, index) => (
                        <li key={`theme-${index}`} className="font-mono text-xs text-white">
                          {theme.label}
                          {theme.sentiment ? ` · ${theme.sentiment}` : ''} · [{theme.sources.join(', ') || 'NO SOURCE'}]
                          {theme.mentions != null ? ` · ${theme.mentions}` : ''} — {theme.summary}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {(parsed.analysis.recurringPhrases.positive.length > 0 ||
                  parsed.analysis.recurringPhrases.negative.length > 0) && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">RECURRING PHRASES</p>
                    {parsed.analysis.recurringPhrases.positive.length > 0 && (
                      <p className="font-mono text-xs text-white">
                        POSITIVE: {parsed.analysis.recurringPhrases.positive.join(' · ')}
                      </p>
                    )}
                    {parsed.analysis.recurringPhrases.negative.length > 0 && (
                      <p className="font-mono text-xs text-white">
                        NEGATIVE: {parsed.analysis.recurringPhrases.negative.join(' · ')}
                      </p>
                    )}
                  </div>
                )}
                {parsed.analysis.dishes.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">DISHES</p>
                    <ul className="space-y-1">
                      {parsed.analysis.dishes.map((dish, index) => (
                        <li key={`dish-${index}`} className="font-mono text-xs text-white">
                          {dish.name} · [{dish.sources.join(', ') || 'NO SOURCE'}]
                          {dish.mentions != null ? ` · ${dish.mentions}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {parsed.analysis.staff.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">STAFF</p>
                    <ul className="space-y-1">
                      {parsed.analysis.staff.map((person, index) => (
                        <li key={`staff-${index}`} className="font-mono text-xs text-white">
                          {person.name} · [{person.sources.join(', ') || 'NO SOURCE'}]
                          {person.mentions != null ? ` · ${person.mentions}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {parsed.analysis.quotes.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">QUOTES</p>
                    <ul className="space-y-1">
                      {parsed.analysis.quotes.map((quote, index) => (
                        <li key={`quote-${index}`} className="font-mono text-xs text-white">
                          {`[${quote.source || 'UNKNOWN'}${quote.sentiment ? ` · ${quote.sentiment}` : ''}] “${quote.quote}”`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}
