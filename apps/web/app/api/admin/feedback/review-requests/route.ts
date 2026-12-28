import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveFeedbackReadVenueIds } from '@/lib/feedback.server'
import { cleanFeedbackLine, cleanFeedbackText, parseFeedbackDay } from '@/lib/feedback'
import {
  DEFAULT_REVIEW_REQUEST_BODY,
  DEFAULT_REVIEW_REQUEST_SUBJECT,
  REVIEW_REQUEST_RECENCY_WINDOW_DAYS,
  extractReviewRequestMergeFields,
  isRecentReviewVisit,
  isReviewRequestChannel,
  isReviewRequestStatus,
  isReviewRequestVoucherMode,
  normaliseReviewRecipientKey,
  parseReviewRequestHistory,
  renderReviewRequestCopy,
  reviewRecipientKeys,
  reviewRequestCooldownUntil,
  type ReviewRequestVoucherMode,
} from '@/lib/review-requests'
import { buildReviewRequestReport } from '@/lib/review-requests-report'
import {
  REVIEW_REQUEST_INCLUDE,
  evaluateBookingReviewEligibility,
  evaluateCustomerReviewEligibility,
  evaluateEventReviewEligibility,
  evaluateOrderReviewEligibility,
  issueVoucherForReviewRequest,
  loadReviewRequestSuppression,
  loadReviewRequestVenueSettings,
  loadVoucherForReviewRequest,
  loadVoucherOptionsForVenue,
  reviewRequestActor,
  reviewRequestHistoryEntry,
  serialiseReviewRequest,
  validateReviewRequestTemplateCopy,
  type ReviewRequestVoucherLink,
  type ReviewVisitEligibility,
} from '@/lib/review-requests.server'

function hasValue(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined
}

/**
 * GET /api/admin/feedback/review-requests?venueId=&status=&channel=&customerId=
 *     =&eventId=&feedbackItemId=&include=vouchers
 *
 * Request history + progress summary. MANAGER is locked to the active venue;
 * ADMIN may pick one accessible venue or aggregate every accessible venue.
 * `include=vouchers` adds same-venue ISSUED/SENT voucher options when the
 * caller has `performance.giftcards.view`. Guard: `feedback.requests.view`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.view')
  if (denied) return denied

  const scope = resolveFeedbackReadVenueIds(session, req)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'feedback.requests.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const { searchParams } = new URL(req.url)
  const statusRaw = (searchParams.get('status') ?? '').trim().toUpperCase()
  if (statusRaw && !isReviewRequestStatus(statusRaw)) {
    return NextResponse.json({ error: 'UNKNOWN REVIEW REQUEST STATUS' }, { status: 400 })
  }
  const channelRaw = (searchParams.get('channel') ?? '').trim().toUpperCase()
  if (channelRaw && !isReviewRequestChannel(channelRaw)) {
    return NextResponse.json({ error: 'UNKNOWN REVIEW REQUEST CHANNEL' }, { status: 400 })
  }
  const customerId = (searchParams.get('customerId') ?? '').trim() || null
  const eventId = (searchParams.get('eventId') ?? '').trim() || null
  const feedbackItemId = (searchParams.get('feedbackItemId') ?? '').trim() || null
  const includeVouchers = (searchParams.get('include') ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .includes('vouchers')

  const where: Prisma.ReviewRequestWhereInput = {
    venueId: { in: scope.venueIds },
    deletedAt: null,
  }
  if (statusRaw) where.status = statusRaw as Prisma.ReviewRequestWhereInput['status']
  if (channelRaw) where.channel = channelRaw as Prisma.ReviewRequestWhereInput['channel']
  if (customerId) where.customerId = customerId
  if (eventId) where.eventId = eventId
  if (feedbackItemId) where.feedbackItemId = feedbackItemId

  const [rows, canManage, canViewGiftCards, canIssueGiftCards] = await Promise.all([
    prisma.reviewRequest.findMany({
      where,
      include: REVIEW_REQUEST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
      take: 1000,
    }),
    canAccess(session, req, 'feedback.requests.manage'),
    canAccess(session, req, 'performance.giftcards.view'),
    canAccess(session, req, 'performance.giftcards.issue'),
  ])

  const report = buildReviewRequestReport(rows)
  const venue = scope.venueId ? await loadReviewRequestVenueSettings(scope.venueId) : null
  const vouchers =
    includeVouchers && canViewGiftCards
      ? await loadVoucherOptionsForVenue(scope.venueIds)
      : includeVouchers
        ? []
        : undefined

  return NextResponse.json({
    venueId: scope.venueId,
    venueIds: scope.venueIds,
    venue,
    requests: rows.map(serialiseReviewRequest),
    report,
    ...(vouchers !== undefined ? { vouchers } : {}),
    permissions: { canManage, canViewGiftCards, canIssueGiftCards },
  })
}

/**
 * POST /api/admin/feedback/review-requests
 *
 * Log (and optionally send later) a review request for a customer / event /
 * booking / feedback contact. Compliance:
 *  - recipient selection is explicit or record-derived (never rating/sentiment);
 *  - copy is merge-validated and hard-blocked (422) on gating/incentive copy;
 *  - opt-out (409 OPT_OUT) and cooldown (409 COOLDOWN) are enforced;
 *  - voucher mode defaults to NONE (nothing issued/written); EXISTING links a
 *    same-venue ISSUED/SENT card read-only; ISSUE_NEW requires the explicit
 *    confirm flag and calls the existing premade-card issue flow once.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.requests.manage')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const channelRaw = String(body.channel ?? '').trim().toUpperCase()
  if (channelRaw === 'SMS') {
    return NextResponse.json({ error: 'SMS IS NOT SUPPORTED IN THIS SLICE' }, { status: 422 })
  }
  if (!isReviewRequestChannel(channelRaw)) {
    return NextResponse.json({ error: 'UNKNOWN REVIEW REQUEST CHANNEL' }, { status: 422 })
  }
  const channel = channelRaw

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'feedback.requests.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const settings = await loadReviewRequestVenueSettings(venueId)
  if (!settings) return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404 })

  const idempotencyKey =
    typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
      ? body.idempotencyKey.trim().slice(0, 120)
      : null
  if (idempotencyKey) {
    const existing = await prisma.reviewRequest.findFirst({
      where: { venueId, idempotencyKey, deletedAt: null },
      include: REVIEW_REQUEST_INCLUDE,
    })
    if (existing) {
      return NextResponse.json({ request: serialiseReviewRequest(existing), idempotent: true })
    }
  }

  // ── Resolve the linked records (all same-venue, live) ────────────────────
  const now = new Date()
  const explicitCustomerId =
    typeof body.customerId === 'string' && body.customerId.trim() ? body.customerId.trim() : null
  let customerId = explicitCustomerId
  const eventId = typeof body.eventId === 'string' && body.eventId.trim() ? body.eventId.trim() : null
  const bookingId =
    typeof body.bookingId === 'string' && body.bookingId.trim() ? body.bookingId.trim() : null
  const feedbackItemId =
    typeof body.feedbackItemId === 'string' && body.feedbackItemId.trim()
      ? body.feedbackItemId.trim()
      : null

  let customer: { id: string; name: string; email: string | null; phone: string | null } | null = null
  if (customerId) {
    customer = await prisma.customer.findFirst({
      where: { id: customerId, venueId, deletedAt: null },
      select: { id: true, name: true, email: true, phone: true },
    })
    if (!customer) return NextResponse.json({ error: 'CUSTOMER NOT FOUND' }, { status: 404 })
  }

  let event: {
    id: string
    name: string
    status: string
    contactName: string | null
    contactEmail: string | null
    contactPhone: string | null
    eventDate: Date
    customerId: string | null
  } | null = null
  if (eventId) {
    event = await prisma.event.findFirst({
      where: { id: eventId, venueId, deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        eventDate: true,
        customerId: true,
      },
    })
    if (!event) return NextResponse.json({ error: 'EVENT NOT FOUND' }, { status: 404 })
    if (!customerId && event.customerId) customerId = event.customerId
  }

  let booking: {
    id: string
    status: string
    date: Date
    contactName: string
    contactEmail: string | null
    contactPhone: string | null
    customerId: string | null
  } | null = null
  if (bookingId) {
    booking = await prisma.booking.findFirst({
      where: { id: bookingId, venueId, deletedAt: null },
      select: {
        id: true,
        status: true,
        date: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        customerId: true,
      },
    })
    if (!booking) return NextResponse.json({ error: 'BOOKING NOT FOUND' }, { status: 404 })
    if (!customerId && booking.customerId) customerId = booking.customerId
  }

  // Feedback is used ONLY for contact + linked-record eligibility — its rating
  // and sentiment are never selected and never affect eligibility.
  let feedbackItem: {
    id: string
    authorLabel: string | null
    authorEmail: string | null
    authorPhone: string | null
    customerId: string | null
    bookingId: string | null
    eventId: string | null
    wooOrderId: string | null
  } | null = null
  if (feedbackItemId) {
    feedbackItem = await prisma.feedbackItem.findFirst({
      where: { id: feedbackItemId, venueId, deletedAt: null },
      select: {
        id: true,
        authorLabel: true,
        authorEmail: true,
        authorPhone: true,
        customerId: true,
        bookingId: true,
        eventId: true,
        wooOrderId: true,
      },
    })
    if (!feedbackItem) return NextResponse.json({ error: 'FEEDBACK ITEM NOT FOUND' }, { status: 404 })
    if (!customerId && feedbackItem.customerId) customerId = feedbackItem.customerId
  }

  // A derived customer link may be stale; fail soft to unlinked rather than FK error.
  if (customerId && !customer) {
    customer = await prisma.customer.findFirst({
      where: { id: customerId, venueId, deletedAt: null },
      select: { id: true, name: true, email: true, phone: true },
    })
    if (!customer) customerId = null
  }

  // ── Eligibility (completed record + recency window; NEVER rating/sentiment) ─
  const recencyWindow = REVIEW_REQUEST_RECENCY_WINDOW_DAYS
  const eligibilityFailure = (
    code: 'NOT_ELIGIBLE' | 'OUT_OF_WINDOW' | 'VISIT_DATE_REQUIRED',
    message: string,
  ) => NextResponse.json({ error: message, code }, { status: 422 })

  let resolvedVisitDay: string | null = null
  let explicitRecordValidated = false

  if (eventId && event) {
    const result = evaluateEventReviewEligibility(event, now, recencyWindow)
    if (!result.eligible) {
      if (result.code === 'OUT_OF_WINDOW') {
        return eligibilityFailure(
          result.code,
          `THIS EVENT IS OUTSIDE THE ${recencyWindow}-DAY RECENCY WINDOW`,
        )
      }
      if (result.code === 'VISIT_DATE_REQUIRED') {
        return eligibilityFailure(
          result.code,
          'THIS EVENT HAS NO VISIT DATE - A REAL VISIT DATE IS REQUIRED',
        )
      }
      return eligibilityFailure(
        result.code,
        `THIS EVENT IS ${event.status} - ONLY COMPLETED EVENTS ARE ELIGIBLE FOR A REVIEW REQUEST`,
      )
    }
    resolvedVisitDay = result.visitDay
    explicitRecordValidated = true
  }

  if (bookingId && booking) {
    const result = evaluateBookingReviewEligibility(booking, now, recencyWindow)
    if (!result.eligible) {
      if (result.code === 'OUT_OF_WINDOW') {
        return eligibilityFailure(
          result.code,
          `THIS BOOKING IS OUTSIDE THE ${recencyWindow}-DAY RECENCY WINDOW`,
        )
      }
      if (result.code === 'VISIT_DATE_REQUIRED') {
        return eligibilityFailure(
          result.code,
          'THIS BOOKING HAS NO VISIT DATE - A REAL VISIT DATE IS REQUIRED',
        )
      }
      return eligibilityFailure(
        result.code,
        `THIS BOOKING IS ${booking.status} - ONLY COMPLETED BOOKINGS ARE ELIGIBLE FOR A REVIEW REQUEST`,
      )
    }
    if (!resolvedVisitDay) resolvedVisitDay = result.visitDay
    explicitRecordValidated = true
  }

  if (feedbackItemId && feedbackItem) {
    // A feedback item is only contact context; eligibility comes from its
    // linked completed booking / event / order / customer — never its rating.
    let feedbackEligible: ReviewVisitEligibility | null = null
    let feedbackSourceLabel = ''
    if (feedbackItem.bookingId) {
      const linkedBooking = await prisma.booking.findFirst({
        where: { id: feedbackItem.bookingId, venueId, deletedAt: null },
        select: { id: true, date: true, status: true },
      })
      if (linkedBooking) {
        feedbackEligible = evaluateBookingReviewEligibility(linkedBooking, now, recencyWindow)
        feedbackSourceLabel = 'LINKED BOOKING'
      }
    }
    if (!feedbackEligible && feedbackItem.eventId) {
      const linkedEvent = await prisma.event.findFirst({
        where: { id: feedbackItem.eventId, venueId, deletedAt: null },
        select: { id: true, eventDate: true, status: true },
      })
      if (linkedEvent) {
        feedbackEligible = evaluateEventReviewEligibility(linkedEvent, now, recencyWindow)
        feedbackSourceLabel = 'LINKED EVENT'
      }
    }
    if (!feedbackEligible && feedbackItem.wooOrderId) {
      const linkedOrder = await prisma.wooOrder.findFirst({
        where: { id: feedbackItem.wooOrderId, venueId, deletedAt: null },
        select: { id: true, status: true, opStatus: true, serviceDate: true, createdAt: true },
      })
      if (linkedOrder) {
        feedbackEligible = evaluateOrderReviewEligibility(linkedOrder, now, recencyWindow)
        feedbackSourceLabel = 'LINKED ORDER'
      }
    }
    if (!feedbackEligible) {
      const targetCustomer = feedbackItem.customerId || explicitCustomerId
      if (targetCustomer) {
        feedbackEligible = await evaluateCustomerReviewEligibility(
          venueId,
          targetCustomer,
          now,
          recencyWindow,
        )
        feedbackSourceLabel = 'CUSTOMER'
      }
    }
    if (!feedbackEligible) {
      return eligibilityFailure(
        'NOT_ELIGIBLE',
        `THIS FEEDBACK ITEM HAS NO COMPLETED BOOKING, COMPLETED EVENT OR COMPLETED/FULFILLED ORDER WITHIN THE LAST ${recencyWindow} DAYS`,
      )
    }
    if (!feedbackEligible.eligible) {
      if (feedbackEligible.code === 'OUT_OF_WINDOW') {
        return eligibilityFailure(
          feedbackEligible.code,
          `THE ${feedbackSourceLabel || 'LINKED VISIT'} FOR THIS FEEDBACK ITEM IS OUTSIDE THE ${recencyWindow}-DAY RECENCY WINDOW`,
        )
      }
      if (feedbackEligible.code === 'VISIT_DATE_REQUIRED') {
        return eligibilityFailure(
          feedbackEligible.code,
          `THE ${feedbackSourceLabel || 'LINKED RECORD'} FOR THIS FEEDBACK ITEM HAS NO VISIT DATE - A REAL VISIT DATE IS REQUIRED`,
        )
      }
      return eligibilityFailure(
        feedbackEligible.code,
        `THE ${feedbackSourceLabel || 'LINKED RECORD'} FOR THIS FEEDBACK ITEM IS NOT A COMPLETED VISIT`,
      )
    }
    if (!resolvedVisitDay) resolvedVisitDay = feedbackEligible.visitDay
    explicitRecordValidated = true
  }

  if (!explicitRecordValidated) {
    if (!explicitCustomerId) {
      return eligibilityFailure(
        'NOT_ELIGIBLE',
        `A COMPLETED BOOKING, COMPLETED EVENT OR COMPLETED/FULFILLED ORDER WITHIN THE LAST ${recencyWindow} DAYS IS REQUIRED FOR A REVIEW REQUEST`,
      )
    }
    const customerEligible = await evaluateCustomerReviewEligibility(
      venueId,
      explicitCustomerId,
      now,
      recencyWindow,
    )
    if (!customerEligible.eligible) {
      if (customerEligible.code === 'OUT_OF_WINDOW') {
        return eligibilityFailure(
          customerEligible.code,
          `THIS CUSTOMER'S LAST COMPLETED VISIT IS OUTSIDE THE ${recencyWindow}-DAY RECENCY WINDOW`,
        )
      }
      if (customerEligible.code === 'VISIT_DATE_REQUIRED') {
        return eligibilityFailure(
          customerEligible.code,
          'A COMPLETED RECORD FOR THIS CUSTOMER HAS NO VISIT DATE - A REAL VISIT DATE IS REQUIRED',
        )
      }
      return eligibilityFailure(
        customerEligible.code,
        'NO COMPLETED BOOKING, COMPLETED EVENT OR COMPLETED/FULFILLED ORDER WAS FOUND FOR THIS CUSTOMER',
      )
    }
    resolvedVisitDay = customerEligible.visitDay
  }

  // ── Recipient contact (explicit overrides the linked record) ─────────────
  const explicitName = cleanFeedbackLine(body.recipientName ?? body.name, 200)
  const explicitEmail = cleanFeedbackLine(body.recipientEmail ?? body.email, 254).toLowerCase()
  const explicitPhone = cleanFeedbackLine(body.recipientPhone ?? body.phone, 40)
  const derivedName =
    customer?.name ||
    event?.contactName ||
    event?.name ||
    booking?.contactName ||
    feedbackItem?.authorLabel ||
    ''
  const derivedEmail =
    customer?.email ||
    event?.contactEmail ||
    booking?.contactEmail ||
    feedbackItem?.authorEmail ||
    ''
  const derivedPhone =
    customer?.phone ||
    event?.contactPhone ||
    booking?.contactPhone ||
    feedbackItem?.authorPhone ||
    ''

  const emailRaw = explicitEmail || String(derivedEmail ?? '').trim().toLowerCase()
  const phoneRaw = explicitPhone || String(derivedPhone ?? '').trim()
  const emailKey = emailRaw ? normaliseReviewRecipientKey({ email: emailRaw }) : null
  if (emailRaw && !emailKey) {
    return NextResponse.json(
      { error: 'RECIPIENT EMAIL IS NOT A VALID EMAIL ADDRESS' },
      { status: 422 },
    )
  }
  const recipientEmail = emailKey ? emailRaw : null
  const recipientPhone = phoneRaw || null
  const keys = reviewRecipientKeys({ email: recipientEmail, phone: recipientPhone })
  if (keys.length === 0) {
    return NextResponse.json(
      { error: 'RECIPIENT EMAIL OR PHONE IS REQUIRED' },
      { status: 422 },
    )
  }
  const recipientKey = keys[0]
  const recipientName =
    explicitName || String(derivedName ?? '').trim() || recipientEmail || recipientPhone || 'CUSTOMER'

  if (channel === 'EMAIL' && !recipientEmail) {
    return NextResponse.json(
      { error: 'RECIPIENT EMAIL IS REQUIRED FOR THE EMAIL CHANNEL' },
      { status: 422 },
    )
  }

  // ── Template + copy selection ─────────────────────────────────────────────
  let template: { id: string; name: string; channel: string; subject: string | null; body: string } | null =
    null
  if (typeof body.templateId === 'string' && body.templateId.trim()) {
    template = await prisma.reviewRequestTemplate.findFirst({
      where: { id: body.templateId.trim(), venueId, deletedAt: null },
      select: { id: true, name: true, channel: true, subject: true, body: true },
    })
    if (!template) return NextResponse.json({ error: 'TEMPLATE NOT FOUND' }, { status: 404 })
    if (template.channel !== channel) {
      return NextResponse.json(
        { error: 'TEMPLATE CHANNEL DOES NOT MATCH THE REQUEST CHANNEL' },
        { status: 422 },
      )
    }
  }

  let rawSubject: string | null
  if (hasValue(body, 'subject')) {
    if (body.subject != null && typeof body.subject !== 'string') {
      return NextResponse.json({ error: 'SUBJECT MUST BE TEXT' }, { status: 422 })
    }
    rawSubject = cleanFeedbackLine(body.subject, 200) || null
  } else {
    rawSubject = template ? template.subject : DEFAULT_REVIEW_REQUEST_SUBJECT
  }

  let rawBody: string
  if (hasValue(body, 'body')) {
    if (typeof body.body !== 'string') {
      return NextResponse.json({ error: 'MESSAGE BODY IS REQUIRED' }, { status: 422 })
    }
    const text = cleanFeedbackText(body.body, 16_000)
    if (!text) return NextResponse.json({ error: 'MESSAGE BODY IS REQUIRED' }, { status: 422 })
    if (text.length > 8000) {
      return NextResponse.json(
        { error: 'MESSAGE BODY IS LIMITED TO 8000 CHARACTERS' },
        { status: 422 },
      )
    }
    rawBody = text
  } else {
    rawBody = template ? template.body : DEFAULT_REVIEW_REQUEST_BODY
  }

  const copyChecked = validateReviewRequestTemplateCopy({ subject: rawSubject, body: rawBody })
  if (!copyChecked.ok) {
    return NextResponse.json({ error: copyChecked.error }, { status: copyChecked.status })
  }
  if (channel === 'EMAIL' && !(rawSubject ?? '').trim()) {
    return NextResponse.json({ error: 'EMAIL SUBJECT IS REQUIRED' }, { status: 422 })
  }

  const needsReviewUrl =
    channel === 'LINK' ||
    extractReviewRequestMergeFields(rawSubject).includes('review_url') ||
    extractReviewRequestMergeFields(rawBody).includes('review_url')
  if (needsReviewUrl && !settings.googleReviewUrl) {
    return NextResponse.json(
      { error: 'SET THE GOOGLE REVIEW URL IN SETTINGS BEFORE SENDING A REVIEW REQUEST' },
      { status: 422 },
    )
  }

  // ── Visit date (explicit input > qualifying record date; never fabricated) ─
  let visitDay: string | null = null
  if (hasValue(body, 'visitDate') && body.visitDate != null && String(body.visitDate).trim() !== '') {
    visitDay = parseFeedbackDay(body.visitDate)
    if (!visitDay) {
      return NextResponse.json(
        { error: 'VISIT DATE MUST BE A VALID YYYY-MM-DD DAY' },
        { status: 422 },
      )
    }
    if (!isRecentReviewVisit(visitDay, now, recencyWindow)) {
      return eligibilityFailure(
        'OUT_OF_WINDOW',
        `VISIT DATE IS OUTSIDE THE ${recencyWindow}-DAY RECENCY WINDOW`,
      )
    }
  }
  if (!visitDay) visitDay = resolvedVisitDay
  if (!visitDay) {
    return eligibilityFailure(
      'VISIT_DATE_REQUIRED',
      'VISIT DATE IS REQUIRED - NO QUALIFYING VISIT DATE WAS FOUND',
    )
  }

  const rendered = renderReviewRequestCopy(
    { subject: rawSubject, body: rawBody },
    {
      customerName: recipientName,
      venueName: settings.name,
      visitDate: visitDay,
      reviewUrl: settings.googleReviewUrl ?? '',
    },
  )
  // Re-check the rendered copy: merge values must not smuggle blocked wording.
  const renderedChecked = validateReviewRequestTemplateCopy(rendered)
  if (!renderedChecked.ok) {
    return NextResponse.json({ error: renderedChecked.error }, { status: renderedChecked.status })
  }

  // ── Opt-out + cooldown suppression ────────────────────────────────────────
  const suppression = await loadReviewRequestSuppression({
    venueId,
    customerId,
    email: recipientEmail,
    phone: recipientPhone,
    cooldownDays: settings.cooldownDays,
    now,
  })
  if (!suppression.allowed) {
    if (suppression.reason === 'OPT_OUT') {
      return NextResponse.json(
        { error: 'RECIPIENT HAS OPTED OUT OF REVIEW REQUESTS', code: 'OPT_OUT' },
        { status: 409 },
      )
    }
    return NextResponse.json(
      {
        error: 'A REVIEW REQUEST WAS ALREADY SENT WITHIN THE COOLDOWN WINDOW',
        code: 'COOLDOWN',
        cooldownUntil: suppression.cooldownUntil,
      },
      { status: 409 },
    )
  }

  // ── Optional voucher (default NONE — never auto-issues) ──────────────────
  const voucherRaw = body.voucher
  let voucherMode: ReviewRequestVoucherMode = 'NONE'
  let voucherInput: Record<string, unknown> = {}
  if (voucherRaw !== undefined && voucherRaw !== null) {
    if (typeof voucherRaw !== 'object' || Array.isArray(voucherRaw)) {
      return NextResponse.json({ error: 'VOUCHER CHOICE MUST BE AN OBJECT' }, { status: 400 })
    }
    voucherInput = voucherRaw as Record<string, unknown>
    const modeRaw = String(voucherInput.mode ?? 'NONE').trim().toUpperCase()
    if (!isReviewRequestVoucherMode(modeRaw)) {
      return NextResponse.json({ error: 'UNKNOWN VOUCHER MODE' }, { status: 400 })
    }
    voucherMode = modeRaw
  }

  let linkedVoucher: ReviewRequestVoucherLink | null = null
  if (voucherMode === 'EXISTING') {
    const voucherDenied = await guardAccess(session, req, 'performance.giftcards.view')
    if (voucherDenied) return voucherDenied
    if (
      !(await staffHasPermission(session.user.id, venueId, 'performance.giftcards.view'))
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const loaded = await loadVoucherForReviewRequest(venueId, voucherInput.giftCardId)
    if (!loaded.ok) return NextResponse.json({ error: loaded.error }, { status: loaded.status })
    linkedVoucher = loaded.card
  } else if (voucherMode === 'ISSUE_NEW') {
    const issueDenied = await guardAccess(session, req, 'performance.giftcards.issue')
    if (issueDenied) return issueDenied
    if (
      !(await staffHasPermission(session.user.id, venueId, 'performance.giftcards.issue'))
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (voucherInput.confirmIssue !== true) {
      return NextResponse.json(
        { error: 'EXPLICIT CONFIRMATION IS REQUIRED TO ISSUE A NEW VOUCHER' },
        { status: 400 },
      )
    }
    const amount = Number(voucherInput.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'VOUCHER AMOUNT IS REQUIRED' }, { status: 400 })
    }
  }

  const actor = reviewRequestActor(session)
  const cooldownUntil = reviewRequestCooldownUntil(now, settings.cooldownDays)
  const createdHistory = [
    reviewRequestHistoryEntry('CREATED', actor, {
      note: `REQUEST LOGGED (${channel})${template ? ` - TEMPLATE: ${template.name}` : ''}`,
    }),
  ]

  let created: Awaited<ReturnType<typeof prisma.reviewRequest.create>>
  try {
    created = await prisma.reviewRequest.create({
      data: {
        venueId,
        customerId,
        eventId,
        bookingId,
        feedbackItemId,
        templateId: template?.id ?? null,
        templateName: template?.name ?? 'NEUTRAL DEFAULT',
        recipientName,
        recipientEmail,
        recipientPhone,
        recipientKey,
        subject: rendered.subject || null,
        body: rendered.body,
        channel,
        status: 'REQUESTED',
        suppressionKey: recipientKey,
        cooldownUntil,
        remindersSent: 0,
        createdById: actor.id,
        idempotencyKey,
        history: createdHistory as unknown as Prisma.InputJsonValue,
      },
    })
  } catch (error) {
    if (idempotencyKey && (error as { code?: string })?.code === 'P2002') {
      const existing = await prisma.reviewRequest.findFirst({
        where: { venueId, idempotencyKey, deletedAt: null },
        include: REVIEW_REQUEST_INCLUDE,
      })
      if (existing) {
        return NextResponse.json({ request: serialiseReviewRequest(existing), idempotent: true })
      }
    }
    return NextResponse.json({ error: 'COULD NOT SAVE REVIEW REQUEST' }, { status: 500 })
  }

  const history = [...parseReviewRequestHistory(created.history)]
  let voucherGiftCardId: string | null = null

  if (voucherMode === 'EXISTING' && linkedVoucher) {
    voucherGiftCardId = linkedVoucher.id
    history.push(
      reviewRequestHistoryEntry('VOUCHER_LINKED', actor, {
        note: `VOUCHER #${linkedVoucher.number} LINKED - UNCONDITIONAL THANK-YOU (CARD NOT MODIFIED)`,
        voucherGiftCardId: linkedVoucher.id,
      }),
    )
  } else if (voucherMode === 'ISSUE_NEW') {
    const issued = await issueVoucherForReviewRequest({
      venueId,
      amount: voucherInput.amount,
      customerName: recipientName,
      customerEmail: recipientEmail,
      message:
        typeof voucherInput.message === 'string' ? cleanFeedbackText(voucherInput.message, 500) : null,
    })
    if (!issued.ok) {
      // No card was issued/linked: retire the placeholder request and fail.
      history.push(reviewRequestHistoryEntry('VOUCHER_FAILED', actor, { note: issued.error }))
      history.push(reviewRequestHistoryEntry('DELETED', actor, { note: 'AUTO-DELETED AFTER VOUCHER FAILURE' }))
      await prisma.reviewRequest.update({
        where: { id: created.id },
        data: {
          deletedAt: new Date(),
          // Free the client idempotency key so a corrected retry can save.
          idempotencyKey: null,
          history: history as unknown as Prisma.InputJsonValue,
        },
      })
      return NextResponse.json({ error: issued.error }, { status: issued.status })
    }
    linkedVoucher = issued.card
    voucherGiftCardId = issued.card.id
    history.push(
      reviewRequestHistoryEntry('VOUCHER_ISSUED', actor, {
        note: `VOUCHER #${issued.card.number} ISSUED - UNCONDITIONAL THANK-YOU`,
        voucherGiftCardId: issued.card.id,
      }),
    )
  }

  let final = created
  if (voucherGiftCardId && linkedVoucher) {
    try {
      final = await prisma.reviewRequest.update({
        where: { id: created.id },
        data: {
          voucherGiftCardId,
          history: history as unknown as Prisma.InputJsonValue,
        },
        include: REVIEW_REQUEST_INCLUDE,
      })
    } catch {
      // The card was issued/linked; report the saved request without failing the
      // whole call, but keep the history note visible.
      final = { ...created, voucherGiftCardId }
    }
  }

  const serialised = serialiseReviewRequest({
    ...final,
    ...(linkedVoucher && !('voucherGiftCard' in final && final.voucherGiftCard)
      ? {
          voucherGiftCard: {
            id: linkedVoucher.id,
            number: linkedVoucher.number,
            amount: linkedVoucher.amount,
            status: linkedVoucher.status,
            customerName: linkedVoucher.customerName,
          },
        }
      : {}),
    history,
  })

  return NextResponse.json({ request: serialised }, { status: 201 })
}
