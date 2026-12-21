// Confirmable feedback → record link suggestions (#536). Pure, client-safe.
//
// Match on normalised contact keys only (`Customer.emailKey/phoneKey`, and the
// contact email/phone captured on a booking, event or order). The author label
// / name is NEVER a matching key: "JOHN" must not attach a review to every
// John in the customer list. A suggestion is advisory; the route only links
// after a manager confirms it and the target is re-validated in the venue.

import { normaliseEmail, normalisePhone } from '@/lib/customer-match'
import { feedbackDayKey } from '@/lib/feedback'

export type FeedbackLinkKind = 'CUSTOMER' | 'BOOKING' | 'EVENT' | 'WOO_ORDER'
export type FeedbackLinkMethod = 'EMAIL' | 'PHONE' | 'MANUAL'

export const FEEDBACK_LINK_METHODS: readonly FeedbackLinkMethod[] = ['EMAIL', 'PHONE', 'MANUAL']
export const FEEDBACK_LINK_FIELDS = {
  CUSTOMER: 'customerId',
  BOOKING: 'bookingId',
  EVENT: 'eventId',
  WOO_ORDER: 'wooOrderId',
} as const

export function isFeedbackLinkMethod(value: unknown): value is FeedbackLinkMethod {
  return typeof value === 'string' && (FEEDBACK_LINK_METHODS as readonly string[]).includes(value)
}

export interface LinkSuggestion {
  kind: FeedbackLinkKind
  id: string
  label: string
  meta: string | null
  method: 'EMAIL' | 'PHONE'
  /** Email is a stronger identity than a shared household landline. */
  confidence: 'HIGH' | 'MEDIUM'
}

interface ContactCandidate {
  id: string
  email?: string | null
  phone?: string | null
  emailKey?: string | null
  phoneKey?: string | null
}

export interface LinkCandidateCustomer extends ContactCandidate {
  name: string
}

export interface LinkCandidateBooking extends ContactCandidate {
  contactName?: string | null
  date?: Date | string | null
}

export interface LinkCandidateEvent extends ContactCandidate {
  name: string
  contactName?: string | null
  eventDate?: Date | string | null
}

export interface LinkCandidateOrder extends ContactCandidate {
  orderNumber?: string | null
  customerName?: string | null
  serviceDate?: Date | string | null
  createdAt?: Date | string | null
}

export interface LinkSuggestionInput {
  current: {
    authorEmail?: string | null
    authorPhone?: string | null
    customerId?: string | null
    bookingId?: string | null
    eventId?: string | null
    wooOrderId?: string | null
  }
  customers?: LinkCandidateCustomer[]
  bookings?: LinkCandidateBooking[]
  events?: LinkCandidateEvent[]
  orders?: LinkCandidateOrder[]
  limit?: number
}

interface ScoredSuggestion {
  suggestion: LinkSuggestion
  score: number
  day: string
}

function compareCandidates(a: ScoredSuggestion, b: ScoredSuggestion): number {
  return b.score - a.score || b.day.localeCompare(a.day) || a.suggestion.label.localeCompare(b.suggestion.label)
}

function matchMethod(
  emailKey: string | null,
  phoneKey: string | null,
  candidate: ContactCandidate,
): 'EMAIL' | 'PHONE' | null {
  const candidateEmail = candidate.emailKey ?? normaliseEmail(candidate.email)
  if (emailKey && candidateEmail && candidateEmail === emailKey) return 'EMAIL'
  const candidatePhone = candidate.phoneKey ?? normalisePhone(candidate.phone)
  if (phoneKey && candidatePhone && candidatePhone === phoneKey) return 'PHONE'
  return null
}

/**
 * Build candidate links from known contact keys. Already-linked ids are
 * skipped; duplicate kinds/ids collapse to the strongest method. Returns at
 * most `limit` suggestions (default 12), customer first.
 */
export function suggestFeedbackLinks(input: LinkSuggestionInput): LinkSuggestion[] {
  const emailKey = normaliseEmail(input.current.authorEmail)
  const phoneKey = normalisePhone(input.current.authorPhone)
  if (!emailKey && !phoneKey) return []

  const limit = input.limit ?? 12
  const out: LinkSuggestion[] = []
  const seen = new Set<string>()

  const collect = (
    kind: FeedbackLinkKind,
    meta: string,
    rows: { candidate: ContactCandidate; label: string; day: string }[],
    linkedId: string | null | undefined,
  ) => {
    const scored: ScoredSuggestion[] = []
    for (const { candidate, label, day } of rows) {
      if (linkedId && candidate.id === linkedId) continue
      const method = matchMethod(emailKey, phoneKey, candidate)
      if (!method) continue
      scored.push({
        suggestion: {
          kind,
          id: candidate.id,
          label,
          meta,
          method,
          confidence: method === 'EMAIL' ? 'HIGH' : 'MEDIUM',
        },
        score: method === 'EMAIL' ? 2 : 1,
        day,
      })
    }
    scored.sort(compareCandidates)
    for (const { suggestion } of scored) {
      const key = `${suggestion.kind}:${suggestion.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(suggestion)
    }
  }

  collect(
    'CUSTOMER',
    'CUSTOMER',
    (input.customers ?? []).map((c) => ({
      candidate: c,
      label: c.name || 'CUSTOMER',
      day: '',
    })),
    input.current.customerId,
  )
  collect(
    'BOOKING',
    'BOOKING',
    (input.bookings ?? []).map((b) => {
      const day = feedbackDayKey(b.date)
      return {
        candidate: b,
        label: `${day || 'BOOKING'} · ${b.contactName ?? 'GUEST'}`,
        day,
      }
    }),
    input.current.bookingId,
  )
  collect(
    'EVENT',
    'EVENT',
    (input.events ?? []).map((e) => {
      const day = feedbackDayKey(e.eventDate)
      return {
        candidate: e,
        label: `${e.name || 'EVENT'} · ${day || 'NO DATE'}`,
        day,
      }
    }),
    input.current.eventId,
  )
  collect(
    'WOO_ORDER',
    'WOO ORDER',
    (input.orders ?? []).map((o) => {
      const day = feedbackDayKey(o.serviceDate ?? o.createdAt)
      return {
        candidate: o,
        label: `${o.orderNumber ? `#${o.orderNumber}` : 'ORDER'} · ${o.customerName ?? 'GUEST'}`,
        day,
      }
    }),
    input.current.wooOrderId,
  )

  return out.slice(0, limit)
}

/** Human label for a confirmed link in the detail view. */
export function linkKindLabel(kind: FeedbackLinkKind): string {
  switch (kind) {
    case 'CUSTOMER':
      return 'CUSTOMER'
    case 'BOOKING':
      return 'BOOKING'
    case 'EVENT':
      return 'EVENT'
    case 'WOO_ORDER':
      return 'WOO ORDER'
  }
}
