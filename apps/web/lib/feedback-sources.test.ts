import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_CSV_PRESETS,
  countFeedbackCsvRows,
  emptyFeedbackImportValues,
  feedbackCsvPreset,
  feedbackImportExistingIds,
  feedbackImportRefsToExisting,
  feedbackImportRowSummary,
  feedbackImportWarning,
  parseFeedbackCsv,
  type FeedbackImportValues,
} from '@/lib/feedback-sources'
import { buildFeedbackIdempotencyKey } from '@/lib/feedback'
import type { ImportRow } from '@/lib/import/types'

function parseRows(
  csv: string,
  preset: Parameters<typeof parseFeedbackCsv>[1]['preset'] = 'GENERIC',
  existing: Parameters<typeof parseFeedbackCsv>[1]['existing'] = [],
): ImportRow<FeedbackImportValues>[] {
  const result = parseFeedbackCsv(csv, { preset, existing })
  if ('error' in result) throw new Error(result.error)
  return result.rows
}

describe('feedback CSV presets', () => {
  it('ships Google, TripAdvisor, ResDiary and generic presets', () => {
    expect(FEEDBACK_CSV_PRESETS.map((preset) => preset.key)).toEqual([
      'GOOGLE',
      'TRIPADVISOR',
      'RESDIARY',
      'GENERIC',
    ])
    expect(feedbackCsvPreset('google').source).toBe('GOOGLE')
    expect(feedbackCsvPreset('TRIPADVISOR').source).toBe('TRIPADVISOR')
    expect(feedbackCsvPreset('resdiary').source).toBe('RESDIARY')
    expect(feedbackCsvPreset('nope').key).toBe('GENERIC')
  })
})

describe('parseFeedbackCsv', () => {
  it('parses a Google export and maps every supported column', () => {
    const csv = [
      'Reviewer Name,Star Rating,Review Text,Review Date,Review URL,Review ID',
      'Jane Doe,5,"Lovely meal, great view",2026-12-01,https://maps.example/r/1,g-1',
      'Bob,4,Slow service,21/11/2026,,',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GOOGLE' })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows).toHaveLength(2)
    expect(result.issues).toEqual([])
    expect(result.rows[0].action).toBe('CREATE')
    expect(result.rows[0].values).toMatchObject({
      source: 'GOOGLE',
      preset: 'GOOGLE',
      authorLabel: 'Jane Doe',
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      sourceUrl: 'https://maps.example/r/1',
      externalId: 'g-1',
      body: 'Lovely meal, great view',
    })
    expect(result.rows[1].values).toMatchObject({
      authorLabel: 'Bob',
      rating: 4,
      receivedAt: '2026-11-21',
      body: 'Slow service',
    })
  })

  it('uses the TripAdvisor preset column names', () => {
    const csv = [
      'Reviewer,Bubble Rating,Title,Review Body,Date of Experience,URL',
      'Sue,5,Wonderful,"Beautiful view, friendly service",2026-12-03,https://trip.example/1',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'TRIPADVISOR' })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({
      source: 'TRIPADVISOR',
      preset: 'TRIPADVISOR',
      authorLabel: 'Sue',
      rating: 5,
      receivedAt: '2026-12-03',
      body: 'Wonderful\nBeautiful view, friendly service',
    })
  })

  it('combines ResDiary Answer1..Answer10 free text and skips N/A cells', () => {
    const csv = [
      'Customer,Rating,Review Date,Review,Answer1,Answer2,Answer3',
      'Jane,5,2026-12-01,,Great food,N/A,Lovely staff',
      'Bob,4,2026-12-02,Short note,Extra detail,,Another line',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'RESDIARY' })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({
      source: 'RESDIARY',
      authorLabel: 'Jane',
      body: 'Great food\nLovely staff',
    })
    expect(result.rows[1].values.body).toBe('Short note\nExtra detail\nAnother line')
  })

  it('leaves unknown ratings blank with a warning instead of inventing one', () => {
    const csv = [
      'Author,Rating,Review,Date',
      'Jane,five stars,Great meal,2026-12-01',
      'Bob,9,Too many stars,2026-12-01',
      'Sue,,No rating given,2026-12-01',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GENERIC' })
    if ('error' in result) throw new Error(result.error)

    expect(result.rows[0].values.rating).toBeNull()
    expect(result.rows[0].action).toBe('CREATE')
    expect(result.rows[0].include).toBe(true)
    expect(result.rows[0].issues).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_RATING', severity: 'WARNING', field: 'rating' }),
    ])
    expect(result.rows[0].issues[0].message).toContain('NOT NUMERIC')

    expect(result.rows[1].values.rating).toBeNull()
    expect(result.rows[1].issues[0].message).toContain('OUTSIDE 1-5')

    // A blank rating is allowed silently (text-only feedback).
    expect(result.rows[2].values.rating).toBeNull()
    expect(result.rows[2].issues).toEqual([])
  })

  it('skips rows with a missing or unrecognised date and says so', () => {
    const csv = [
      'Author,Rating,Review,Date',
      'Jane,5,No date,',
      'Bob,4,Bad date,sometime last week',
      'Sue,3,Good date,2026-12-01',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GENERIC' })
    if ('error' in result) throw new Error(result.error)

    expect(result.rows[0].action).toBe('SKIP')
    expect(result.rows[0].include).toBe(false)
    expect(result.rows[0].values.receivedAt).toBe('')
    expect(result.rows[0].issues[0]).toMatchObject({ code: 'MISSING_DATE', severity: 'WARNING' })
    expect(result.rows[0].issues[0].message).toContain('NO DATE INVENTED')

    expect(result.rows[1].action).toBe('SKIP')
    expect(result.rows[1].values.receivedAt).toBe('')
    expect(result.rows[1].issues[0]).toMatchObject({ code: 'UNKNOWN_DATE', severity: 'WARNING' })
    expect(result.rows[1].issues[0].message).toContain('NOT A RECOGNISED DATE')

    expect(result.rows[2].action).toBe('CREATE')
    expect(result.rows[2].values.receivedAt).toBe('2026-12-01')
  })

  it('skips empty review text as an error and warns on an unknown visit date', () => {
    const csv = [
      'Author,Rating,Review,Date,Visit Date',
      'Jane,5,,2026-12-01,',
      'Bob,4,Great meal,2026-12-01,not a date',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GENERIC' })
    if ('error' in result) throw new Error(result.error)

    expect(result.rows[0].action).toBe('SKIP')
    expect(result.rows[0].issues[0]).toMatchObject({ code: 'EMPTY_BODY', severity: 'ERROR' })

    expect(result.rows[1].action).toBe('CREATE')
    expect(result.rows[1].values.serviceDate).toBeNull()
    expect(result.rows[1].issues[0]).toMatchObject({ code: 'UNKNOWN_SERVICE_DATE', severity: 'WARNING' })
  })

  it('marks a duplicate row within the same file', () => {
    const csv = [
      'Author,Rating,Review,Date',
      'Jane,5,Same review,2026-12-01',
      'Jane,5,Same review,2026-12-01',
    ].join('\n')
    const rows = parseRows(csv)
    expect(rows[0].action).toBe('CREATE')
    expect(rows[1].action).toBe('SKIP')
    expect(rows[1].match?.status).toBe('DUPLICATE_IN_FILE')
    expect(rows[1].issues[0].code).toBe('DUPLICATE_IN_FILE')
  })

  it('normalises preview rows so the key matches the cleaned commit key', () => {
    const csv = [
      'Author,Email,Rating,Review,Date,URL',
      '  Jane\tDoe  ,JANE@EXAMPLE.COM,5,"  Lovely   meal  ",2026-12-01,https://Example.com/review/1',
    ].join('\n')
    const cleanKey = buildFeedbackIdempotencyKey({
      source: 'CSV',
      externalId: null,
      authorLabel: 'Jane Doe',
      authorEmail: 'jane@example.com',
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      body: 'Lovely meal',
      sourceUrl: 'https://example.com/review/1',
    })
    const existing = feedbackImportRefsToExisting([{ id: 'f-clean', idempotencyKey: cleanKey }])
    const rows = parseRows(csv, 'GENERIC', existing)
    expect(rows[0].match).toMatchObject({ status: 'MATCH', targetId: 'f-clean' })
    expect(rows[0].action).toBe('SKIP')
    expect(rows[0].issues[0].message).toContain('ALREADY IMPORTED')
  })

  it('is idempotent against existing keys from a previous import', () => {
    const csv = ['Author,Rating,Review,Date', 'Jane,5,Lovely meal,2026-12-01'].join('\n')
    const first = parseRows(csv)
    const values = first[0].values
    const key = buildFeedbackIdempotencyKey({
      source: values.source,
      externalId: values.externalId,
      authorLabel: values.authorLabel,
      authorEmail: values.authorEmail,
      rating: values.rating,
      ratingScale: values.ratingScale,
      receivedAt: values.receivedAt,
      body: values.body,
      sourceUrl: values.sourceUrl,
    })
    const existing = feedbackImportRefsToExisting([{ id: 'f1', idempotencyKey: key }])
    expect(feedbackImportExistingIds(existing).get(key.toUpperCase())).toBe('f1')

    const second = parseRows(csv, 'GENERIC', existing)
    expect(second[0].action).toBe('SKIP')
    expect(second[0].include).toBe(false)
    expect(second[0].match).toMatchObject({ status: 'MATCH', targetId: 'f1' })
    expect(second[0].issues[0]).toMatchObject({ code: 'DUPLICATE', severity: 'WARNING' })
  })

  it('rejects empty files, header-only files and CSVs without a text column', () => {
    expect(parseFeedbackCsv('', { preset: 'GOOGLE' })).toEqual({ error: 'PASTE A CSV OR LOAD A .CSV FILE FIRST' })
    expect(parseFeedbackCsv('Author,Rating,Date\n', { preset: 'GOOGLE' })).toEqual({
      error: 'NO ROWS FOUND IN THE CSV - NEED A HEADER ROW AND AT LEAST ONE REVIEW',
    })
    const noText = parseFeedbackCsv('Author,Rating,Date\nJane,5,2026-12-01', { preset: 'RESDIARY' })
    expect('error' in noText && noText.error).toContain('NO REVIEW TEXT COLUMN OR ANSWER COLUMNS FOR THE RESDIARY PRESET')
  })

  it('caps preview rows with a truncation warning', () => {
    const lines = ['Author,Rating,Review,Date']
    for (let i = 1; i <= 3; i += 1) lines.push(`Person ${i},5,Review ${i},2026-12-0${i}`)
    const result = parseFeedbackCsv(lines.join('\n'), { preset: 'GENERIC', maxRows: 2 })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows).toHaveLength(2)
    expect(result.issues.some((issue) => issue.code === 'TRUNCATED' && issue.severity === 'WARNING')).toBe(true)
    expect(countFeedbackCsvRows(lines.join('\n'))).toBe(3)
  })

  it('handles a UTF-8 BOM and produces row summaries/warnings', () => {
    const csv = `\ufeffAuthor,Rating,Review,Date\r\nJane,5,Lovely meal,2026-12-01\r\n`
    const rows = parseRows(csv)
    expect(rows[0].values.authorLabel).toBe('Jane')
    expect(feedbackImportRowSummary(rows[0].values)).toEqual({
      title: 'Jane · 5/5',
      meta: 'CSV · 2026-12-01 · Lovely meal',
    })
    const noRating = feedbackImportRowSummary({
      ...emptyFeedbackImportValues(),
      authorLabel: null,
      body: '',
      receivedAt: '',
    })
    expect(noRating.title).toBe('UNKNOWN AUTHOR · NO RATING')
    expect(noRating.meta).toContain('NO DATE')
    expect(noRating.meta).toContain('EMPTY REVIEW')
    expect(feedbackImportWarning(rows[0])).toBeNull()
    const withIssue: ImportRow<FeedbackImportValues> = {
      ...rows[0],
      issues: [{ code: 'X', severity: 'WARNING', message: 'Something to check' }],
    }
    expect(feedbackImportWarning(withIssue)).toBe('Something to check')
  })
})
