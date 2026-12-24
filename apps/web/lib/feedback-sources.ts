// Feedback CSV import presets + parser (#536). Pure and Prisma-free.
//
// Uses the shared two-phase import framework shapes (`ImportRow` etc.) and the
// repo CSV reader. Google, TripAdvisor and ResDiary presets map their real
// column names; a generic preset accepts common headers. Unknown ratings are
// left blank with a WARNING; unknown/missing dates skip the row with a WARNING
// rather than inventing a date. Re-importing the same file is idempotent via
// the deterministic `buildFeedbackIdempotencyKey`.

import { parseCsv, stripBom } from '@/lib/csv'
import { headerKey } from '@/lib/import/markdown-table'
import { normaliseImportKey } from '@/lib/import/similarity'
import type { ImportExisting, ImportIssue, ImportParseResult, ImportRow } from '@/lib/import/types'
import {
  FEEDBACK_MAX_BODY,
  FEEDBACK_RATING_ONLY_PLACEHOLDER,
  buildFeedbackImportIdempotencyKey,
  cleanFeedbackLine,
  cleanFeedbackText,
  parseFeedbackDay,
  parseFeedbackRatingsCell,
  type FeedbackSource,
} from '@/lib/feedback'

export type FeedbackCsvPreset = 'GOOGLE' | 'TRIPADVISOR' | 'RESDIARY' | 'GENERIC'

export interface FeedbackCsvPresetDef {
  key: FeedbackCsvPreset
  label: string
  source: FeedbackSource
  description: string
  defaultScale: number
  columns: {
    author: string[]
    email: string[]
    phone: string[]
    rating: string[]
    date: string[]
    body: string[]
    title: string[]
    sourceUrl: string[]
    externalId: string[]
    serviceDate: string[]
  }
  /** ResDiary's review endpoint spreads free text across Answer1..Answer10. */
  answerColumns?: boolean
}

const COMMON_BODY = [
  'reviewtext',
  'review',
  'text',
  'comment',
  'comments',
  'feedback',
  'body',
  'content',
  'reviewbody',
  'message',
]
const COMMON_AUTHOR = [
  'author',
  'authorlabel',
  'reviewer',
  'reviewername',
  'name',
  'customername',
  'guestname',
  'user',
  'username',
  'reviewer name',
  'reviewer_name',
]
const COMMON_RATING = ['rating', 'stars', 'score', 'overallrating', 'reviewrating', 'star rating', 'star_rating', 'review rating']
const COMMON_DATE = [
  'date',
  'reviewdate',
  'review date',
  'review_date',
  'published',
  'publishedat',
  'published at',
  'posted',
  'created',
  'createdat',
  'created at',
  'submitted',
  'submittedat',
  'time',
  'when',
]
const COMMON_URL = ['url', 'reviewurl', 'review url', 'review_url', 'link', 'sourceurl', 'source url']
const COMMON_EXTERNAL = ['id', 'reviewid', 'review id', 'review_id', 'externalid', 'external id']
const COMMON_SERVICE_DATE = ['visitdate', 'visit date', 'visit_date', 'servicedate', 'service date', 'service_date', 'dined', 'dinedate', 'bookingdate', 'dateofexperience', 'date of experience']

export const FEEDBACK_CSV_PRESETS: FeedbackCsvPresetDef[] = [
  {
    key: 'GOOGLE',
    label: 'GOOGLE REVIEWS',
    source: 'GOOGLE',
    description: 'Google Maps / Business Profile review export: reviewer, star rating, review text, date, review URL.',
    defaultScale: 5,
    columns: {
      author: [...COMMON_AUTHOR, 'reviewer name'],
      email: ['email', 'emailaddress', 'revieweremail', 'author email'],
      phone: ['phone', 'phonenumber', 'phone number'],
      rating: [...COMMON_RATING],
      date: [...COMMON_DATE],
      body: [...COMMON_BODY],
      title: ['title', 'reviewtitle', 'review title', 'headline'],
      sourceUrl: [...COMMON_URL],
      externalId: [...COMMON_EXTERNAL],
      serviceDate: [...COMMON_SERVICE_DATE],
    },
  },
  {
    key: 'TRIPADVISOR',
    label: 'TRIPADVISOR',
    source: 'TRIPADVISOR',
    description: 'TripAdvisor review export: reviewer, bubble rating, title + review text, date of experience, URL.',
    defaultScale: 5,
    columns: {
      author: [...COMMON_AUTHOR, 'reviewer'],
      email: ['email', 'emailaddress', 'author email'],
      phone: ['phone', 'phonenumber', 'phone number'],
      rating: [...COMMON_RATING, 'bubblerating', 'bubble rating', 'rating (out of 5)', 'ratingoutof5'],
      date: [...COMMON_DATE, 'dateofexperience', 'date of experience', 'written', 'writtendate', 'written date'],
      body: [...COMMON_BODY, 'reviewbody', 'review body'],
      title: ['title', 'reviewtitle', 'review title', 'headline'],
      sourceUrl: [...COMMON_URL],
      externalId: [...COMMON_EXTERNAL, 'reviewid'],
      serviceDate: [...COMMON_SERVICE_DATE],
    },
  },
  {
    key: 'RESDIARY',
    label: 'RESDIARY',
    source: 'RESDIARY',
    description:
      'ResDiary review and feedback report exports: rating (including the composite Ratings cell), review date, visit date, customer, and free text in Review or Answer1-Answer10.',
    defaultScale: 5,
    columns: {
      author: [...COMMON_AUTHOR, 'customer', 'guest', 'bookername', 'booker'],
      email: ['email', 'customeremail', 'guestemail', 'bookeremail'],
      phone: ['phone', 'customerphone', 'guestphone', 'mobile'],
      rating: [...COMMON_RATING, 'overall', 'reviewscore', 'ratings'],
      date: [...COMMON_DATE, 'reviewdate', 'reviewdatetime', 'dateadded', 'date added'],
      body: [...COMMON_BODY, 'reviewcomments', 'dietarynotes'],
      title: ['title', 'heading', 'subject'],
      sourceUrl: [...COMMON_URL],
      externalId: [...COMMON_EXTERNAL, 'reviewid'],
      serviceDate: [...COMMON_SERVICE_DATE, 'bookingdate', 'visitdatetime'],
    },
    answerColumns: true,
  },
  {
    key: 'GENERIC',
    label: 'GENERIC CSV',
    source: 'CSV',
    description: 'Any spreadsheet with author, rating, review text and date columns. Imported under source CSV.',
    defaultScale: 5,
    columns: {
      author: [...COMMON_AUTHOR],
      email: ['email', 'emailaddress', 'email address'],
      phone: ['phone', 'phonenumber', 'phone number', 'mobile'],
      rating: [...COMMON_RATING],
      date: [...COMMON_DATE],
      body: [...COMMON_BODY],
      title: ['title', 'heading', 'subject'],
      sourceUrl: [...COMMON_URL],
      externalId: [...COMMON_EXTERNAL],
      serviceDate: [...COMMON_SERVICE_DATE],
    },
  },
]

export function feedbackCsvPreset(key: string | null | undefined): FeedbackCsvPresetDef {
  return FEEDBACK_CSV_PRESETS.find((p) => p.key === String(key ?? '').toUpperCase()) ?? FEEDBACK_CSV_PRESETS[FEEDBACK_CSV_PRESETS.length - 1]
}

export interface FeedbackImportValues {
  source: FeedbackSource
  preset: FeedbackCsvPreset
  externalId: string | null
  authorLabel: string | null
  authorEmail: string | null
  authorPhone: string | null
  rating: number | null
  ratingScale: number | null
  /** Optional per-dimension scores (ResDiary Ratings cell), cleaned labels. */
  subscores: Record<string, number> | null
  /** YYYY-MM-DD venue-local received day. */
  receivedAt: string
  /** YYYY-MM-DD venue-local service/visit day. */
  serviceDate: string | null
  sourceUrl: string | null
  body: string
  /** The original CSV cells, stored as the raw payload for audit. */
  raw?: Record<string, string>
}

export function emptyFeedbackImportValues(): FeedbackImportValues {
  return {
    source: 'CSV',
    preset: 'GENERIC',
    externalId: null,
    authorLabel: null,
    authorEmail: null,
    authorPhone: null,
    rating: null,
    ratingScale: 5,
    subscores: null,
    receivedAt: '',
    serviceDate: null,
    sourceUrl: null,
    body: '',
  }
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const trimmed = String(value).trim()
  return trimmed ? trimmed : null
}

function columnIndex(headers: string[], aliases: string[]): number {
  const keys = headers.map(headerKey)
  const wanted = new Set(aliases.map(headerKey))
  return keys.findIndex((key) => wanted.has(key))
}

function cellAt(row: string[], index: number): string {
  return index >= 0 ? (row[index] ?? '').trim() : ''
}

function rowIssue(
  rowId: string,
  field: string,
  message: string,
  severity: ImportIssue['severity'],
  code: string,
): ImportIssue {
  return { code, severity, rowId, field, message }
}

/** Existing feedback rows → the `ImportExisting[]` shape the preview consumes. */
export function feedbackImportRefsToExisting(
  items: readonly { id: string; idempotencyKey: string }[],
): ImportExisting[] {
  return items.map((item) => ({ id: `feedback:${item.id}`, name: item.idempotencyKey }))
}

export function feedbackImportExistingIds(existing: readonly ImportExisting[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of existing) {
    if (!item.id.startsWith('feedback:')) continue
    map.set(normaliseImportKey(item.name), item.id.slice('feedback:'.length))
  }
  return map
}

export function feedbackImportRowSummary(values: FeedbackImportValues): { title: string; meta?: string | null } {
  const title =
    (values.authorLabel ? `${values.authorLabel}` : 'UNKNOWN AUTHOR') +
    (values.rating != null ? ` · ${values.rating}/${values.ratingScale ?? 5}` : ' · NO RATING')
  const excerpt = values.body.replace(/\s+/g, ' ').trim().slice(0, 70)
  const placeholder = values.rating != null ? FEEDBACK_RATING_ONLY_PLACEHOLDER : 'EMPTY REVIEW'
  const meta = [values.source, values.receivedAt || 'NO DATE', excerpt || placeholder].filter(Boolean).join(' · ')
  return { title, meta }
}

/**
 * Parse a pasted/uploaded CSV using one of the presets. Two phases share this:
 * the preview (`matchFeedbackImportRows`) runs in the browser against existing
 * keys, and the commit route re-derives the same key server-side.
 */
export function parseFeedbackCsv(
  rawText: string,
  options: { preset: FeedbackCsvPreset | FeedbackCsvPresetDef; existing?: readonly ImportExisting[]; maxRows?: number },
): ImportParseResult<FeedbackImportValues> & { preset: FeedbackCsvPresetDef } | { error: string } {
  const def = typeof options.preset === 'string' ? feedbackCsvPreset(options.preset) : options.preset
  const text = stripBom(rawText ?? '').trim()
  if (!text) return { error: 'PASTE A CSV OR LOAD A .CSV FILE FIRST' }

  const parsed = parseCsv(text)
  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return { error: 'NO ROWS FOUND IN THE CSV - NEED A HEADER ROW AND AT LEAST ONE REVIEW' }
  }

  const cols = def.columns
  const indexes = {
    author: columnIndex(parsed.headers, cols.author),
    email: columnIndex(parsed.headers, cols.email),
    phone: columnIndex(parsed.headers, cols.phone),
    rating: columnIndex(parsed.headers, cols.rating),
    date: columnIndex(parsed.headers, cols.date),
    body: columnIndex(parsed.headers, cols.body),
    title: columnIndex(parsed.headers, cols.title),
    sourceUrl: columnIndex(parsed.headers, cols.sourceUrl),
    externalId: columnIndex(parsed.headers, cols.externalId),
    serviceDate: columnIndex(parsed.headers, cols.serviceDate),
  }
  const answerIndexes: number[] = []
  if (def.answerColumns) {
    parsed.headers.forEach((header, index) => {
      if (/^answer\s*\d{1,2}$/i.test(header.trim())) answerIndexes.push(index)
    })
  }

  if (indexes.body < 0 && answerIndexes.length === 0 && indexes.title < 0) {
    return {
      error: `THIS CSV HAS NO REVIEW TEXT COLUMN${def.key === 'RESDIARY' ? ' OR ANSWER COLUMNS' : ''} FOR THE ${def.label} PRESET`,
    }
  }

  const limit = options.maxRows ?? 500
  const existingByKey = feedbackImportExistingIds(options.existing ?? [])
  const seenKeys = new Set<string>()
  const rows: ImportRow<FeedbackImportValues>[] = []
  const rowRecords = parsed.rows.slice(0, limit)
  const truncationWarning =
    parsed.rows.length > limit
      ? `CSV HAS ${parsed.rows.length} ROWS - ONLY THE FIRST ${limit} ARE SHOWN; SPLIT THE FILE TO IMPORT THE REST`
      : null

  rowRecords.forEach((record, index) => {
    const id = `feedback-${index + 1}`
    const cellsInOrder = parsed.headers.map((header) => record[header] ?? '')
    const rawRecord: Record<string, string> = {}
    for (const header of parsed.headers) {
      if (header) rawRecord[header] = record[header] ?? ''
    }
    const values = emptyFeedbackImportValues()
    values.source = def.source
    values.preset = def.key
    values.ratingScale = def.defaultScale
    values.raw = rawRecord

    values.authorLabel = cleanFeedbackLine(cellAt(cellsInOrder, indexes.author), 200) || null
    values.authorEmail = cleanFeedbackLine(cellAt(cellsInOrder, indexes.email), 254).toLowerCase() || null
    values.authorPhone = cleanFeedbackLine(cellAt(cellsInOrder, indexes.phone), 40) || null
    values.sourceUrl = textOrNull(cellAt(cellsInOrder, indexes.sourceUrl))
    values.externalId = cleanFeedbackLine(cellAt(cellsInOrder, indexes.externalId), 200) || null

    let body = textOrNull(cellAt(cellsInOrder, indexes.body)) ?? ''
    const title = textOrNull(cellAt(cellsInOrder, indexes.title))
    if (def.answerColumns && answerIndexes.length > 0) {
      const answers = answerIndexes
        .map((idx) => cellAt(cellsInOrder, idx))
        .filter((answer) => answer && answer.toLowerCase() !== 'n/a')
        .filter((answer) => !body.toLowerCase().includes(answer.toLowerCase()))
      if (answers.length > 0) body = body ? `${body}\n${answers.join('\n')}` : answers.join('\n')
    }
    if (title && !body.toLowerCase().includes(title.toLowerCase())) {
      body = body ? `${title}\n${body}` : title
    }
    values.body = cleanFeedbackText(body, FEEDBACK_MAX_BODY * 2)

    const row: ImportRow<FeedbackImportValues> = {
      id,
      values,
      include: true,
      action: 'CREATE',
      match: { status: 'NEW' },
      issues: [],
    }

    // Rating: unknown values become a warning and a blank rating, never invented.
    // A composite `Label: value, ...` cell (ResDiary feedback report) also
    // yields subscores; the overall is the average of the five dimensions.
    const ratingRaw = cellAt(cellsInOrder, indexes.rating)
    const ratingParsed = parseFeedbackRatingsCell(ratingRaw, def.defaultScale)
    values.rating = ratingParsed.rating
    values.ratingScale = ratingParsed.scale ?? def.defaultScale
    values.subscores = ratingParsed.subscores
    for (const warning of ratingParsed.warnings) {
      row.issues.push(rowIssue(id, 'rating', warning, 'WARNING', 'UNKNOWN_RATING'))
    }

    // Received date: unknown/missing skips the row with a warning (never today).
    const dateRaw = cellAt(cellsInOrder, indexes.date)
    const day = parseFeedbackDay(dateRaw)
    if (!dateRaw) {
      values.receivedAt = ''
      row.issues.push(rowIssue(id, 'receivedAt', 'REVIEW DATE IS MISSING - ROW SKIPPED (NO DATE INVENTED)', 'WARNING', 'MISSING_DATE'))
      row.action = 'SKIP'
      row.include = false
    } else if (!day) {
      values.receivedAt = ''
      row.issues.push(
        rowIssue(id, 'receivedAt', `REVIEW DATE "${dateRaw.slice(0, 40)}" IS NOT A RECOGNISED DATE - ROW SKIPPED`, 'WARNING', 'UNKNOWN_DATE'),
      )
      row.action = 'SKIP'
      row.include = false
    } else {
      values.receivedAt = day
    }

    const serviceRaw = cellAt(cellsInOrder, indexes.serviceDate)
    if (serviceRaw) {
      const serviceDay = parseFeedbackDay(serviceRaw)
      if (serviceDay) values.serviceDate = serviceDay
      else row.issues.push(rowIssue(id, 'serviceDate', `VISIT DATE "${serviceRaw.slice(0, 40)}" IS NOT RECOGNISED - LEFT BLANK`, 'WARNING', 'UNKNOWN_SERVICE_DATE'))
    }

    if (!values.body && values.rating == null) {
      row.issues.push(rowIssue(id, 'body', 'NO REVIEW TEXT OR RATING - ROW SKIPPED', 'ERROR', 'EMPTY_BODY'))
      row.action = 'SKIP'
      row.include = false
    }

    if (row.action === 'SKIP') {
      rows.push(row)
      return
    }

    const key = buildFeedbackImportIdempotencyKey({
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

    const existingId = existingByKey.get(normaliseImportKey(key))
    if (existingId) {
      row.match = { status: 'MATCH', targetId: existingId, label: values.body.slice(0, 60) }
      row.action = 'SKIP'
      row.include = false
      row.issues.push(rowIssue(id, 'body', 'ALREADY IMPORTED - SKIPPED', 'WARNING', 'DUPLICATE'))
      rows.push(row)
      return
    }
    if (seenKeys.has(key)) {
      row.match = { status: 'DUPLICATE_IN_FILE', label: values.body.slice(0, 60) }
      row.action = 'SKIP'
      row.include = false
      row.issues.push(rowIssue(id, 'body', 'DUPLICATE IN THIS IMPORT - SKIPPED', 'WARNING', 'DUPLICATE_IN_FILE'))
      rows.push(row)
      return
    }
    seenKeys.add(key)
    row.match = { status: 'NEW' }
    rows.push(row)
  })

  const issues: ImportIssue[] = rows.flatMap((row) => row.issues)
  if (truncationWarning) {
    issues.push({ code: 'TRUNCATED', severity: 'WARNING', message: truncationWarning })
  }
  return { rows, issues, preset: def }
}

/** Total row count in a CSV, for the truncation note. */
export function countFeedbackCsvRows(rawText: string): number {
  const parsed = parseCsv(stripBom(rawText ?? ''))
  return parsed.rows.length
}

/** Shared summary for the commit route warnings. */
export function feedbackImportWarning(row: ImportRow<FeedbackImportValues>): string | null {
  const first = row.issues.find((issue) => issue.severity !== 'INFO')
  return first ? first.message : null
}
