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
import { buildFeedbackIdempotencyKey, buildFeedbackImportIdempotencyKey } from '@/lib/feedback'
import { RESDIARY_REPORT_FIXTURE } from '@/lib/__fixtures__/feedback-resdiary-report'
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

  it('keeps a Google rating-only row, labels it and keeps its external-id key', () => {
    const csv = [
      'Reviewer Name,Star Rating,Review Text,Review Date,Review URL,Review ID',
      'Star Only,4,,2026-12-02,https://maps.example/r/2,g-star',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GOOGLE' })
    if ('error' in result) throw new Error(result.error)
    expect(result.issues).toEqual([])
    expect(result.rows[0]).toMatchObject({ action: 'CREATE', include: true, issues: [] })
    expect(result.rows[0].values).toMatchObject({
      source: 'GOOGLE',
      preset: 'GOOGLE',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      receivedAt: '2026-12-02',
      externalId: 'g-star',
      body: '',
    })
    expect(feedbackImportRowSummary(result.rows[0].values)).toEqual({
      title: 'Star Only · 4/5',
      meta: 'GOOGLE · 2026-12-02 · RATING ONLY - NO REVIEW TEXT',
    })
    expect(buildFeedbackImportIdempotencyKey(result.rows[0].values)).toBe('GOOGLE:ext:g-star')

    const existing = feedbackImportRefsToExisting([{ id: 'f-star', idempotencyKey: 'GOOGLE:ext:g-star' }])
    const reimport = parseRows(csv, 'GOOGLE', existing)
    expect(reimport[0]).toMatchObject({
      action: 'SKIP',
      include: false,
      match: { status: 'MATCH', targetId: 'f-star' },
    })
    expect(reimport[0].issues[0]).toMatchObject({ code: 'DUPLICATE', severity: 'WARNING' })

    const duplicateInFile = parseRows(
      [
        'Reviewer Name,Star Rating,Review Text,Review Date',
        'Star Only,4,,2026-12-02',
        'Star Only,4,,2026-12-02',
      ].join('\n'),
      'GOOGLE',
    )
    expect(duplicateInFile[0].action).toBe('CREATE')
    expect(duplicateInFile[1]).toMatchObject({
      action: 'SKIP',
      include: false,
      match: { status: 'DUPLICATE_IN_FILE' },
    })
    expect(duplicateInFile[1].issues[0].code).toBe('DUPLICATE_IN_FILE')
  })

  it('uses the TripAdvisor preset column names', () => {
    const csv = [
      'Reviewer,Bubble Rating,Title,Review Body,Date of Experience,URL',
      'Sue,5,Wonderful,"Beautiful view, friendly service",2026-12-03,https://trip.example/1',
      'Star,4,,,2026-12-04,https://trip.example/2',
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
    expect(result.rows[1]).toMatchObject({ action: 'CREATE', issues: [] })
    expect(result.rows[1].values).toMatchObject({
      source: 'TRIPADVISOR',
      authorLabel: 'Star',
      rating: 4,
      receivedAt: '2026-12-04',
      body: '',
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

  it('parses the real ResDiary feedback report export (dates, averaged rating, subscores)', () => {
    const result = parseFeedbackCsv(RESDIARY_REPORT_FIXTURE, { preset: 'RESDIARY' })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows).toHaveLength(10)
    expect(result.issues).toEqual([])
    expect(result.rows.every((row) => row.action === 'CREATE' && row.include && row.issues.length === 0)).toBe(true)

    // Review Date/Time -> receivedAt, Visit Date/Time -> serviceDate; author
    // stays the Customer Name even when Display Name is Anonymous.
    expect(result.rows[0].values).toMatchObject({
      source: 'RESDIARY',
      preset: 'RESDIARY',
      authorLabel: 'Joy Diamond',
      rating: 5,
      ratingScale: 5,
      subscores: { 'Food And Drink': 5, Atmosphere: 5, Service: 5, 'Value For Money': 5 },
      receivedAt: '2026-01-03',
      serviceDate: '2026-01-03',
      body: 'Love coming to Akarana Eatery, great food, great service, great views, will definitely be back again and recommend to my friends.',
    })
    expect(result.rows[0].values.raw).toMatchObject({
      'Venue Name': 'Akarana Eatery',
      'Display Name': 'Anonymous',
      'Customer Name': 'Joy Diamond',
      Ratings:
        'Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5',
    })
    expect(result.rows[0].values.externalId).toBeNull()

    // Review datetime is 2026-01-07T23:03:47 but visit is 2026-01-06; the
    // calendar day must not shift or swap columns.
    expect(result.rows[1].values).toMatchObject({
      authorLabel: 'Estelle Swan',
      receivedAt: '2026-01-07',
      serviceDate: '2026-01-06',
      rating: 5,
    })

    // Overall = average of the five dimensions (1 dp); the other four are subscores.
    expect(result.rows[2].values).toMatchObject({
      authorLabel: 'Rowena Dunn',
      rating: 4.8,
      ratingScale: 5,
      subscores: { 'Food And Drink': 5, Atmosphere: 5, Service: 5, 'Value For Money': 4 },
    })
    expect(result.rows[3].values.body).toBe('Excellent site and service\nHappy to recommend to all')
    expect(result.rows[4].values).toMatchObject({
      authorLabel: 'Christine Scott',
      rating: 3.4,
      subscores: { 'Food And Drink': 3, Atmosphere: 5, Service: 3, 'Value For Money': 3 },
    })
    expect(result.rows[5].values.body).toContain('(Too much oil on top of risotto')
    expect(result.rows[5].values.rating).toBe(4.8)
    expect(result.rows[6].values).toMatchObject({
      authorLabel: 'jacki richardson',
      rating: 2.6,
      receivedAt: '2026-01-28',
      serviceDate: '2026-01-26',
    })
    expect(result.rows[7].values.rating).toBe(3.4)
    expect(result.rows[8].values).toMatchObject({ authorLabel: 'David Smith', rating: 5 })
    expect(result.rows[8].values.raw).toMatchObject({ 'Display Name': 'FullName' })
    expect(result.rows[9].values).toMatchObject({
      authorLabel: 'Lynette McManemin',
      rating: 3.2,
      receivedAt: '2026-03-31',
      serviceDate: '2026-03-28',
    })
  })

  it('marks every row of the real ResDiary report as already imported on re-import', () => {
    const first = parseRows(RESDIARY_REPORT_FIXTURE, 'RESDIARY')
    const existing = feedbackImportRefsToExisting(
      first.map((row, index) => ({
        id: `f${index}`,
        idempotencyKey: buildFeedbackImportIdempotencyKey({
          source: row.values.source,
          externalId: row.values.externalId,
          authorLabel: row.values.authorLabel,
          authorEmail: row.values.authorEmail,
          rating: row.values.rating,
          ratingScale: row.values.ratingScale,
          receivedAt: row.values.receivedAt,
          body: row.values.body,
          sourceUrl: row.values.sourceUrl,
        }),
      })),
    )

    const second = parseRows(RESDIARY_REPORT_FIXTURE, 'RESDIARY', existing)
    expect(second).toHaveLength(10)
    for (const row of second) {
      expect(row.action).toBe('SKIP')
      expect(row.include).toBe(false)
      expect(row.match?.status).toBe('MATCH')
      expect(row.issues[0]).toMatchObject({ code: 'DUPLICATE', severity: 'WARNING' })
      expect(row.issues[0].message).toContain('ALREADY IMPORTED')
    }
  })

  it('handles ResDiary ratings cells that are plain or have invalid dimensions', () => {
    const header = 'Venue Name,Visit Date/Time,Customer Name,Review Date/Time,Review Comments,Ratings,Display Name'
    const plain = parseFeedbackCsv(
      [
        header,
        'Akarana Eatery,2026-12-01T12:00:00,Jane Doe,2026-12-02T09:00:00,Great meal,5,FirstName',
      ].join('\n'),
      { preset: 'RESDIARY' },
    )
    if ('error' in plain) throw new Error(plain.error)
    expect(plain.rows[0].values).toMatchObject({
      authorLabel: 'Jane Doe',
      rating: 5,
      ratingScale: 5,
      subscores: null,
      receivedAt: '2026-12-02',
      serviceDate: '2026-12-01',
    })

    const ratingOnly = parseFeedbackCsv(
      [
        header,
        'Akarana Eatery,2026-12-01T12:00:00,Star Guest,2026-12-02T09:00:00,,"Likely To Recommend Rating: 5, Food And Drink Rating: 4, Atmosphere Rating: 5, Service Rating: 4, Value For Money Rating: 4",FirstName',
      ].join('\n'),
      { preset: 'RESDIARY' },
    )
    if ('error' in ratingOnly) throw new Error(ratingOnly.error)
    expect(ratingOnly.rows[0]).toMatchObject({ action: 'CREATE', issues: [] })
    expect(ratingOnly.rows[0].values).toMatchObject({
      authorLabel: 'Star Guest',
      rating: 4.4,
      ratingScale: 5,
      subscores: { 'Food And Drink': 4, Atmosphere: 5, Service: 4, 'Value For Money': 4 },
      receivedAt: '2026-12-02',
      body: '',
    })

    const malformed = parseFeedbackCsv(
      [
        header,
        'Akarana Eatery,2026-12-01T12:00:00,Jane Doe,2026-12-02T09:00:00,Great meal,"Likely To Recommend Rating: 5, Food And Drink Rating: 9, Atmosphere Rating: 5, Service Rating: 5, Value For Money Rating: 4",Anonymous',
      ].join('\n'),
      { preset: 'RESDIARY' },
    )
    if ('error' in malformed) throw new Error(malformed.error)
    expect(malformed.rows[0].action).toBe('CREATE')
    expect(malformed.rows[0].values.rating).toBeNull()
    expect(malformed.rows[0].values.subscores).toEqual({ Atmosphere: 5, Service: 5, 'Value For Money': 4 })
    expect(malformed.rows[0].issues).toHaveLength(2)
    expect(malformed.rows[0].issues[0]).toMatchObject({
      code: 'UNKNOWN_RATING',
      severity: 'WARNING',
      field: 'rating',
    })
    expect(malformed.rows[0].issues[0].message).toContain('Food And Drink')
    expect(malformed.rows[0].issues[0].message).toContain('OUTSIDE 1-5')
    expect(malformed.rows[0].issues[1].message).toContain('RATING DIMENSIONS MISSING (Food And Drink)')
  })

  it('keeps colon-containing plain rating cells on the plain path outside ResDiary', () => {
    const csv = ['Author,Rating,Review,Date', 'Jane,5: Excellent,Great meal,2026-12-01'].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GENERIC' })
    if ('error' in result) throw new Error(result.error)
    expect(result.rows[0].values).toMatchObject({
      rating: 5,
      ratingScale: 5,
      subscores: null,
      receivedAt: '2026-12-01',
    })
    expect(result.rows[0].issues).toEqual([])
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

  it('keeps rating-only text rows, skips rows with neither text nor a valid rating, and warns on an unknown visit date', () => {
    const csv = [
      'Author,Rating,Review,Date,Visit Date',
      'Jane,5,,2026-12-01,',
      'Bob,4,Great meal,2026-12-01,not a date',
      'Nobody,,   ,2026-12-01,',
      'Invalid,nine,,2026-12-01,',
      'TooHigh,9,,2026-12-01,',
    ].join('\n')
    const result = parseFeedbackCsv(csv, { preset: 'GENERIC' })
    if ('error' in result) throw new Error(result.error)

    expect(result.rows[0]).toMatchObject({ action: 'CREATE', include: true, issues: [] })
    expect(result.rows[0].values).toMatchObject({ authorLabel: 'Jane', rating: 5, body: '', receivedAt: '2026-12-01' })

    expect(result.rows[1].action).toBe('CREATE')
    expect(result.rows[1].values.serviceDate).toBeNull()
    expect(result.rows[1].issues[0]).toMatchObject({ code: 'UNKNOWN_SERVICE_DATE', severity: 'WARNING' })

    expect(result.rows[2].action).toBe('SKIP')
    expect(result.rows[2].include).toBe(false)
    expect(result.rows[2].issues[0]).toMatchObject({ code: 'EMPTY_BODY', severity: 'ERROR' })
    expect(result.rows[2].issues[0].message).toContain('NO REVIEW TEXT OR RATING')

    for (const [index, message] of [
      [3, 'IS NOT NUMERIC'],
      [4, 'IS OUTSIDE 1-5'],
    ] as const) {
      expect(result.rows[index]).toMatchObject({ action: 'SKIP', include: false })
      expect(result.rows[index].values).toMatchObject({ rating: null, body: '' })
      expect(result.rows[index].issues).toEqual([
        expect.objectContaining({ code: 'UNKNOWN_RATING', severity: 'WARNING', field: 'rating' }),
        expect.objectContaining({ code: 'EMPTY_BODY', severity: 'ERROR', field: 'body' }),
      ])
      expect(result.rows[index].issues[0].message).toContain(message)
    }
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
    const ratingOnly = feedbackImportRowSummary({
      ...emptyFeedbackImportValues(),
      source: 'GOOGLE',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      body: '',
      receivedAt: '2026-12-02',
    })
    expect(ratingOnly).toEqual({
      title: 'Star Only · 4/5',
      meta: 'GOOGLE · 2026-12-02 · RATING ONLY - NO REVIEW TEXT',
    })
    expect(feedbackImportWarning(rows[0])).toBeNull()
    const withIssue: ImportRow<FeedbackImportValues> = {
      ...rows[0],
      issues: [{ code: 'X', severity: 'WARNING', message: 'Something to check' }],
    }
    expect(feedbackImportWarning(withIssue)).toBe('Something to check')
  })
})
