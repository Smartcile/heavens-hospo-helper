// Pure customer review-request domain helpers (#537). Prisma-free and
// client-safe so the admin panels, routes and tests share one brain.
//
// Compliance rules baked in here:
//  - recipients are selected by recency + a completed transaction/event — NEVER
//    by a rating, sentiment or "positive feedback" (there is no such input);
//  - merge fields are rendered/validated with a fixed allowlist;
//  - one request per recipient per venue per cooldown; opt-out blocks always;
//  - reminders stay at 0 (no reminder automation in this slice).

import { normaliseEmail, normalisePhone } from '@/lib/customer-match'
import { parseFeedbackDay } from '@/lib/feedback'

// ─── Channels, statuses & labels ────────────────────────────────────────────

export const REVIEW_REQUEST_CHANNELS = ['EMAIL', 'PRINT', 'LINK'] as const
export type ReviewRequestChannel = (typeof REVIEW_REQUEST_CHANNELS)[number]

export const REVIEW_REQUEST_CHANNEL_LABELS: Record<ReviewRequestChannel, string> = {
  EMAIL: 'EMAIL',
  PRINT: 'PRINT / COPY SHEET',
  LINK: 'SHARE LINK',
}

export const REVIEW_REQUEST_STATUSES = [
  'REQUESTED',
  'SENT',
  'OPENED',
  'REVIEWED',
  'DECLINED',
] as const
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number]

export const REVIEW_REQUEST_STATUS_LABELS: Record<ReviewRequestStatus, string> = {
  REQUESTED: 'REQUESTED',
  SENT: 'SENT',
  OPENED: 'OPENED',
  REVIEWED: 'REVIEWED',
  DECLINED: 'DECLINED',
}

export function isReviewRequestChannel(value: unknown): value is ReviewRequestChannel {
  return typeof value === 'string' && (REVIEW_REQUEST_CHANNELS as readonly string[]).includes(value)
}

export function isReviewRequestStatus(value: unknown): value is ReviewRequestStatus {
  return typeof value === 'string' && (REVIEW_REQUEST_STATUSES as readonly string[]).includes(value)
}

/**
 * Allowed workflow transitions. `OPENED` is a manual status for PRINT/LINK (no
 * tracked redirect); REVIEWED is where a manager marks that a review appeared.
 * DECLINED is terminal and auto-creates an opt-out. Self-transitions are a
 * no-op and handled by callers.
 */
export const REVIEW_REQUEST_TRANSITIONS: Record<ReviewRequestStatus, readonly ReviewRequestStatus[]> = {
  REQUESTED: ['SENT', 'OPENED', 'REVIEWED', 'DECLINED'],
  SENT: ['OPENED', 'REVIEWED', 'DECLINED'],
  OPENED: ['REVIEWED', 'DECLINED'],
  REVIEWED: [],
  DECLINED: [],
}

export function canTransitionReviewRequest(from: ReviewRequestStatus, to: ReviewRequestStatus): boolean {
  if (from === to) return true
  return REVIEW_REQUEST_TRANSITIONS[from]?.includes(to) ?? false
}

export function allowedReviewRequestTransitions(from: ReviewRequestStatus): ReviewRequestStatus[] {
  return [...new Set<ReviewRequestStatus>([from, ...(REVIEW_REQUEST_TRANSITIONS[from] ?? [])])]
}

// ─── Neutral default template (code constant — not seeded) ──────────────────

export const DEFAULT_REVIEW_REQUEST_SUBJECT = 'Thank you for visiting {{venue_name}}'
export const DEFAULT_REVIEW_REQUEST_BODY =
  'Hi {{customer_name}}, thank you for your recent visit to {{venue_name}} on {{visit_date}}. If you have a moment, we would appreciate hearing about your experience: {{review_url}}. Thank you, {{venue_name}}.'

export const DEFAULT_REVIEW_REQUEST_TEMPLATE = {
  name: 'NEUTRAL REVIEW REQUEST',
  subject: DEFAULT_REVIEW_REQUEST_SUBJECT,
  body: DEFAULT_REVIEW_REQUEST_BODY,
} as const

export function defaultReviewRequestCopy(): { subject: string; body: string } {
  return { subject: DEFAULT_REVIEW_REQUEST_SUBJECT, body: DEFAULT_REVIEW_REQUEST_BODY }
}

// ─── Review kit quick-share copy (#616) ────────────────────────────────────

export const REVIEW_KIT_EMAIL_SUBJECT = DEFAULT_REVIEW_REQUEST_SUBJECT
export const REVIEW_KIT_EMAIL_BODY =
  'Hi there, thank you for visiting {{venue_name}}. If you have a moment, we would appreciate hearing about your experience: {{review_url}}. Thank you, {{venue_name}}.'

/**
 * Neutral quick-share email copy for the read-only Review Kit panel (#616).
 * Uses the same allowlisted merge fields and compliance rules as templates —
 * no review gating or incentive-conditional wording.
 */
export function buildReviewKitEmailCopy(input: {
  venueName?: string | null
  reviewUrl?: string | null
}): { subject: string; body: string } {
  return renderReviewRequestCopy(
    { subject: REVIEW_KIT_EMAIL_SUBJECT, body: REVIEW_KIT_EMAIL_BODY },
    { venueName: input.venueName ?? '', reviewUrl: input.reviewUrl ?? '' },
  )
}

// ─── Merge fields ───────────────────────────────────────────────────────────

export const REVIEW_REQUEST_MERGE_FIELDS = [
  { key: 'customer_name', label: 'CUSTOMER NAME', description: 'Recipient name' },
  { key: 'venue_name', label: 'VENUE NAME', description: 'Venue name' },
  { key: 'visit_date', label: 'VISIT DATE', description: 'Visit / event date (YYYY-MM-DD)' },
  { key: 'review_url', label: 'REVIEW URL', description: 'Venue Google review URL from Settings' },
] as const

export type ReviewRequestMergeField = (typeof REVIEW_REQUEST_MERGE_FIELDS)[number]['key']
export const REVIEW_REQUEST_MERGE_FIELD_KEYS: readonly string[] = REVIEW_REQUEST_MERGE_FIELDS.map(
  (field) => field.key,
)

export interface ReviewRequestMergeContext {
  customerName?: string | null
  venueName?: string | null
  visitDate?: string | null
  reviewUrl?: string | null
}

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

/** Unique merge-field tokens referenced by the text, in order of appearance. */
export function extractReviewRequestMergeFields(text: string | null | undefined): string[] {
  if (!text) return []
  const found: string[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(TOKEN_RE)) {
    const key = match[1].toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    found.push(key)
  }
  return found
}

export interface ReviewRequestMergeValidation {
  ok: boolean
  unknownFields: string[]
}

/** Every `{{token}}` must be one of the allowlisted merge fields. */
export function validateReviewRequestMergeFields(copy: {
  subject?: string | null
  body?: string | null
}): ReviewRequestMergeValidation {
  const allowed = new Set(REVIEW_REQUEST_MERGE_FIELD_KEYS)
  const unknown = new Set<string>()
  for (const field of extractReviewRequestMergeFields(copy.subject)) {
    if (!allowed.has(field)) unknown.add(field)
  }
  for (const field of extractReviewRequestMergeFields(copy.body)) {
    if (!allowed.has(field)) unknown.add(field)
  }
  return { ok: unknown.size === 0, unknownFields: [...unknown] }
}

/** Substitute allowlisted tokens; unknown tokens are left untouched. */
export function renderReviewRequestTemplate(
  template: string | null | undefined,
  context: ReviewRequestMergeContext,
): string {
  if (!template) return ''
  const values: Record<string, string> = {
    customer_name: String(context.customerName ?? '').trim(),
    venue_name: String(context.venueName ?? '').trim(),
    visit_date: String(context.visitDate ?? '').trim(),
    review_url: String(context.reviewUrl ?? '').trim(),
  }
  return template.replace(TOKEN_RE, (token, rawKey: string) => {
    const key = rawKey.toLowerCase()
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : token
  })
}

export function renderReviewRequestCopy(
  copy: { subject?: string | null; body?: string | null },
  context: ReviewRequestMergeContext,
): { subject: string; body: string } {
  return {
    subject: renderReviewRequestTemplate(copy.subject ?? '', context),
    body: renderReviewRequestTemplate(copy.body ?? '', context),
  }
}

// ─── History (append-only JSON) ─────────────────────────────────────────────

export const REVIEW_REQUEST_HISTORY_TYPES = [
  'CREATED',
  'UPDATED',
  'SENT',
  'EMAIL_FAILED',
  'STATUS',
  'NOTE',
  'VOUCHER_LINKED',
  'VOUCHER_ISSUED',
  'VOUCHER_FAILED',
  'OPT_OUT',
  'DELETED',
  'RESTORED',
] as const

export type ReviewRequestHistoryType = (typeof REVIEW_REQUEST_HISTORY_TYPES)[number]

export interface ReviewRequestHistoryEntry {
  at: string
  type: ReviewRequestHistoryType
  by?: string | null
  byName?: string | null
  note?: string | null
  from?: string | null
  to?: string | null
  voucherGiftCardId?: string | null
}

function cleanHistoryEntry(raw: unknown): ReviewRequestHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const type = String(o.type ?? '').toUpperCase()
  if (!(REVIEW_REQUEST_HISTORY_TYPES as readonly string[]).includes(type)) return null
  const at = typeof o.at === 'string' && o.at ? o.at : new Date(0).toISOString()
  const entry: ReviewRequestHistoryEntry = { at, type: type as ReviewRequestHistoryType }
  if (typeof o.by === 'string' && o.by) entry.by = o.by
  if (typeof o.byName === 'string' && o.byName) entry.byName = o.byName
  if (typeof o.note === 'string' && o.note) entry.note = o.note
  if (typeof o.from === 'string' && o.from) entry.from = o.from
  if (typeof o.to === 'string' && o.to) entry.to = o.to
  if (typeof o.voucherGiftCardId === 'string' && o.voucherGiftCardId) {
    entry.voucherGiftCardId = o.voucherGiftCardId
  }
  return entry
}

export function parseReviewRequestHistory(value: unknown): ReviewRequestHistoryEntry[] {
  if (!Array.isArray(value)) return []
  return value.map(cleanHistoryEntry).filter((entry): entry is ReviewRequestHistoryEntry => entry !== null)
}

export function appendReviewRequestHistory(
  existing: unknown,
  entry: ReviewRequestHistoryEntry,
): ReviewRequestHistoryEntry[] {
  return [...parseReviewRequestHistory(existing), entry]
}

// ─── Recipient keys, cooldown & opt-out suppression ─────────────────────────

/**
 * Normalised keys for a recipient at a venue. Email wins as the primary key;
 * phone is kept as an alternate so an opt-out/cooldown on either contact
 * method matches.
 */
export function reviewRecipientKeys(input: {
  email?: string | null
  phone?: string | null
}): string[] {
  const keys: string[] = []
  const email = normaliseEmail(input.email)
  if (email) keys.push(`email:${email}`)
  const phone = normalisePhone(input.phone)
  if (phone) keys.push(`phone:${phone}`)
  return keys
}

export function normaliseReviewRecipientKey(input: {
  email?: string | null
  phone?: string | null
}): string | null {
  return reviewRecipientKeys(input)[0] ?? null
}

export const REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS = 30
export const REVIEW_REQUEST_COOLDOWN_MIN_DAYS = 1
export const REVIEW_REQUEST_COOLDOWN_MAX_DAYS = 365

/** Clamp a stored value for read paths; garbage falls back to 30 days. */
export function clampReviewRequestCooldownDays(value: unknown): number {
  if (value === null || value === undefined || value === '') {
    return REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS
  }
  const n = Number(value)
  if (!Number.isFinite(n)) return REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS
  return Math.min(
    REVIEW_REQUEST_COOLDOWN_MAX_DAYS,
    Math.max(REVIEW_REQUEST_COOLDOWN_MIN_DAYS, Math.round(n)),
  )
}

/**
 * Validate + clamp a write-path cooldown input. Blank / null resets to the
 * 30-day default; finite numbers are clamped 1-365; non-numeric is rejected.
 */
export function parseReviewRequestCooldownDaysInput(
  value: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return { ok: true, value: REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS }
  }
  if (typeof value === 'boolean') {
    return { ok: false, error: 'COOLDOWN MUST BE A WHOLE NUMBER OF DAYS (1-365)' }
  }
  const n = Number(value)
  if (!Number.isFinite(n)) {
    return { ok: false, error: 'COOLDOWN MUST BE A WHOLE NUMBER OF DAYS (1-365)' }
  }
  return {
    ok: true,
    value: Math.min(
      REVIEW_REQUEST_COOLDOWN_MAX_DAYS,
      Math.max(REVIEW_REQUEST_COOLDOWN_MIN_DAYS, Math.round(n)),
    ),
  }
}

export function reviewRequestCooldownUntil(
  from: Date | string,
  cooldownDays: number,
  now: Date = new Date(),
): Date {
  const base = from instanceof Date ? from : new Date(from)
  const start = Number.isNaN(base.getTime()) ? now : base
  const days = clampReviewRequestCooldownDays(cooldownDays)
  return new Date(start.getTime() + days * 86_400_000)
}

/**
 * Validate + normalise a Google review URL. Only http(s) is accepted; blank
 * clears to null.
 */
export function normaliseGoogleReviewUrl(
  value: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'GOOGLE REVIEW URL MUST BE TEXT' }
  const raw = value.trim()
  if (!raw) return { ok: true, value: null }
  if (raw.length > 2000) return { ok: false, error: 'GOOGLE REVIEW URL IS TOO LONG' }
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: 'GOOGLE REVIEW URL MUST START WITH HTTP:// OR HTTPS://' }
    }
    return { ok: true, value: url.toString() }
  } catch {
    return { ok: false, error: 'GOOGLE REVIEW URL MUST START WITH HTTP:// OR HTTPS://' }
  }
}

export interface ReviewRequestSuppressionRow {
  status?: string | null
  createdAt: Date | string
  cooldownUntil?: Date | string | null
  deletedAt?: Date | string | null
}

export interface ReviewRequestSuppressionResult {
  allowed: boolean
  reason: 'OPT_OUT' | 'COOLDOWN' | null
  cooldownUntil: string | null
}

/** The instant a prior request stops blocking the recipient (null if deleted). */
export function reviewRequestBlocksUntil(
  request: ReviewRequestSuppressionRow,
  cooldownDays: number,
): Date | null {
  if (request.deletedAt) return null
  if (request.cooldownUntil) {
    const until = request.cooldownUntil instanceof Date ? request.cooldownUntil : new Date(request.cooldownUntil)
    if (!Number.isNaN(until.getTime())) return until
  }
  const created = request.createdAt instanceof Date ? request.createdAt : new Date(request.createdAt)
  if (Number.isNaN(created.getTime())) return null
  return reviewRequestCooldownUntil(created, cooldownDays)
}

/**
 * Suppression check: an opt-out always blocks; otherwise any live request
 * (any status, including DECLINED — which also creates an opt-out) inside the
 * cooldown window blocks. One request per customer per venue per cooldown.
 */
export function checkReviewRequestSuppression(input: {
  now?: Date | string
  cooldownDays?: number | null
  optedOut?: boolean
  existingRequests?: readonly ReviewRequestSuppressionRow[]
}): ReviewRequestSuppressionResult {
  const now = input.now ? new Date(input.now) : new Date()
  if (input.optedOut) {
    return { allowed: false, reason: 'OPT_OUT', cooldownUntil: null }
  }
  const days = clampReviewRequestCooldownDays(
    input.cooldownDays ?? REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS,
  )
  let latest: Date | null = null
  for (const req of input.existingRequests ?? []) {
    const until = reviewRequestBlocksUntil(req, days)
    if (!until) continue
    if (until.getTime() > now.getTime() && (!latest || until.getTime() > latest.getTime())) {
      latest = until
    }
  }
  if (latest) {
    return { allowed: false, reason: 'COOLDOWN', cooldownUntil: latest.toISOString() }
  }
  return { allowed: true, reason: null, cooldownUntil: null }
}

// ─── Eligibility (recency + completed transaction; NEVER rating/sentiment) ─

export const REVIEW_REQUEST_RECENCY_WINDOW_DAYS = 30

export const REVIEW_REQUEST_VOUCHER_MODES = ['NONE', 'EXISTING', 'ISSUE_NEW'] as const
export type ReviewRequestVoucherMode = (typeof REVIEW_REQUEST_VOUCHER_MODES)[number]

export function isReviewRequestVoucherMode(value: unknown): value is ReviewRequestVoucherMode {
  return typeof value === 'string' && (REVIEW_REQUEST_VOUCHER_MODES as readonly string[]).includes(value)
}

export type ReviewRequestSourceKind = 'BOOKING' | 'EVENT' | 'WOO_ORDER'

export interface ReviewRequestCandidate {
  sourceKind: ReviewRequestSourceKind
  sourceId: string
  customerId: string | null
  name: string
  email: string | null
  phone: string | null
  visitDay: string | null
  recipientKey: string
}

export interface ReviewRequestBookingRecord {
  id: string
  customerId?: string | null
  contactName?: string | null
  contactEmail?: string | null
  contactPhone?: string | null
  date: Date | string
  status: string
}

export interface ReviewRequestEventRecord {
  id: string
  customerId?: string | null
  name?: string | null
  contactName?: string | null
  contactEmail?: string | null
  contactPhone?: string | null
  eventDate: Date | string
  status: string
}

export interface ReviewRequestOrderRecord {
  id: string
  customerId?: string | null
  customerName?: string | null
  customerEmail?: string | null
  customerPhone?: string | null
  serviceDate?: Date | string | null
  createdAt: Date | string
  status: string
  opStatus?: string | null
}

/**
 * Qualifying records: completed bookings, COMPLETED events (attendance is the
 * event guest list — there are no per-attendee rows), completed/fulfilled
 * WooOrders. Status only — never a rating or sentiment.
 */
export function isQualifyingBookingStatus(status: string | null | undefined): boolean {
  return status === 'COMPLETED'
}

export function isQualifyingEventStatus(status: string | null | undefined): boolean {
  return status === 'COMPLETED'
}

export function isQualifyingOrderStatus(
  status: string | null | undefined,
  opStatus?: string | null,
): boolean {
  return status === 'COMPLETED' || opStatus === 'FINALISED'
}

function dayOf(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return value.toISOString().slice(0, 10)
  }
  return parseFeedbackDay(value)
}

/** True when the visit day falls within the recency window ending at `now`. */
export function isRecentReviewVisit(
  visitDay: string | null | undefined,
  now: Date | string = new Date(),
  windowDays: number = REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
): boolean {
  if (!visitDay) return false
  const visit = new Date(`${visitDay}T00:00:00.000Z`)
  if (Number.isNaN(visit.getTime())) return false
  const nowDate = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(nowDate.getTime())) return false
  // Tolerate a timezone edge where the local visit day is "tomorrow" in UTC.
  if (visit.getTime() > nowDate.getTime() + 86_400_000) return false
  const window = Math.max(1, Math.round(windowDays))
  return nowDate.getTime() - visit.getTime() <= window * 86_400_000
}

function candidateFrom(
  sourceKind: ReviewRequestSourceKind,
  sourceId: string,
  customerId: string | null,
  rawName: string | null | undefined,
  email: string | null | undefined,
  phone: string | null | undefined,
  visitDay: string | null,
): ReviewRequestCandidate | null {
  const recipientKey = normaliseReviewRecipientKey({ email, phone })
  if (!recipientKey) return null
  const cleanedEmail = email?.trim() || null
  const cleanedPhone = phone?.trim() || null
  const name =
    String(rawName ?? '').trim() || cleanedEmail || cleanedPhone || 'CUSTOMER'
  return { sourceKind, sourceId, customerId, name, email: cleanedEmail, phone: cleanedPhone, visitDay, recipientKey }
}

/**
 * Build eligible recipients from qualifying completed records within the
 * recency window. Deliberately accepts only contact + recency + status — no
 * rating, sentiment or feedback score input exists (review gating is banned).
 * Deduped per recipient key keeping the most recent visit.
 */
export function selectReviewRequestCandidates(input: {
  bookings?: readonly ReviewRequestBookingRecord[]
  events?: readonly ReviewRequestEventRecord[]
  orders?: readonly ReviewRequestOrderRecord[]
  now?: Date | string
  windowDays?: number
}): ReviewRequestCandidate[] {
  const now = input.now ?? new Date()
  const windowDays = input.windowDays ?? REVIEW_REQUEST_RECENCY_WINDOW_DAYS
  const candidates: ReviewRequestCandidate[] = []

  for (const booking of input.bookings ?? []) {
    if (!isQualifyingBookingStatus(booking.status)) continue
    const visitDay = dayOf(booking.date)
    if (!isRecentReviewVisit(visitDay, now, windowDays)) continue
    const candidate = candidateFrom(
      'BOOKING',
      booking.id,
      booking.customerId ?? null,
      booking.contactName,
      booking.contactEmail,
      booking.contactPhone,
      visitDay,
    )
    if (candidate) candidates.push(candidate)
  }
  for (const event of input.events ?? []) {
    if (!isQualifyingEventStatus(event.status)) continue
    const visitDay = dayOf(event.eventDate)
    if (!isRecentReviewVisit(visitDay, now, windowDays)) continue
    const candidate = candidateFrom(
      'EVENT',
      event.id,
      event.customerId ?? null,
      event.contactName ?? event.name,
      event.contactEmail,
      event.contactPhone,
      visitDay,
    )
    if (candidate) candidates.push(candidate)
  }
  for (const order of input.orders ?? []) {
    if (!isQualifyingOrderStatus(order.status, order.opStatus)) continue
    const visitDay = dayOf(order.serviceDate ?? order.createdAt)
    if (!isRecentReviewVisit(visitDay, now, windowDays)) continue
    const candidate = candidateFrom(
      'WOO_ORDER',
      order.id,
      order.customerId ?? null,
      order.customerName,
      order.customerEmail,
      order.customerPhone,
      visitDay,
    )
    if (candidate) candidates.push(candidate)
  }

  candidates.sort((a, b) => (b.visitDay ?? '').localeCompare(a.visitDay ?? ''))
  const byKey = new Map<string, ReviewRequestCandidate>()
  for (const candidate of candidates) {
    if (!byKey.has(candidate.recipientKey)) byKey.set(candidate.recipientKey, candidate)
  }
  return [...byKey.values()]
}

// ─── Client-safe view types ─────────────────────────────────────────────────

export interface ReviewRequestTemplateView {
  id: string
  venueId: string
  name: string
  channel: ReviewRequestChannel
  subject: string | null
  body: string
  isActive: boolean
  history: ReviewRequestHistoryEntry[]
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface ReviewRequestVoucherView {
  id: string
  number: string
  amount: number
  status: string
  customerName: string | null
}

export interface ReviewRequestView {
  id: string
  venueId: string
  customerId: string | null
  eventId: string | null
  bookingId: string | null
  feedbackItemId: string | null
  templateId: string | null
  templateName: string | null
  recipientName: string | null
  recipientEmail: string | null
  recipientPhone: string | null
  recipientKey: string
  subject: string | null
  renderedSubject: string | null
  renderedBody: string | null
  channel: ReviewRequestChannel
  status: ReviewRequestStatus
  suppressionKey: string
  cooldownUntil: string | null
  sentAt: string | null
  openedAt: string | null
  reviewedAt: string | null
  declinedAt: string | null
  voucherGiftCardId: string | null
  voucher: ReviewRequestVoucherView | null
  remindersSent: number
  createdById: string | null
  createdByName: string | null
  history: ReviewRequestHistoryEntry[]
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  links: {
    customer: { id: string; label: string } | null
    event: { id: string; label: string } | null
    booking: { id: string; label: string } | null
    feedbackItem: { id: string; label: string } | null
  }
}

export interface ReviewRequestOptOutView {
  id: string
  venueId: string
  recipientKey: string
  customerId: string | null
  customerName: string | null
  reason: string | null
  createdById: string | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
}
