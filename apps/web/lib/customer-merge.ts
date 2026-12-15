// Pure customer merge planning (#119). A manager-triggered merge keeps the
// winner intact and fills only its BLANK contact fields from the loser — the
// winner's existing details are never overwritten. The loser's match keys are
// always cleared (the unique [venueId, emailKey] spans soft-deleted rows, and
// transferring an email key to the winner must not collide with the loser's).

import { normaliseEmail, normalisePhone } from './customer-match'

export interface MergeCustomerLike {
  id: string
  venueId?: string
  name: string
  email: string | null
  phone: string | null
  emailKey: string | null
  phoneKey: string | null
  notes?: string | null
}

export interface CustomerMergeWinnerPatch {
  email?: string
  emailKey?: string
  phone?: string
  phoneKey?: string
  notes?: string
}

export interface CustomerMergePlan {
  winnerPatch: CustomerMergeWinnerPatch
  loserPatch: { emailKey: null; phoneKey: null }
  transferred: { email: boolean; phone: boolean; notes: boolean }
}

export function planCustomerMerge(winner: MergeCustomerLike, loser: MergeCustomerLike): CustomerMergePlan {
  const winnerPatch: CustomerMergeWinnerPatch = {}
  const transferred = { email: false, phone: false, notes: false }

  if (!winner.email && !winner.emailKey) {
    const email = loser.email?.trim() || null
    const emailKey = loser.emailKey ?? normaliseEmail(email)
    if (email && emailKey) {
      winnerPatch.email = email
      winnerPatch.emailKey = emailKey
      transferred.email = true
    }
  }

  if (!winner.phone && !winner.phoneKey) {
    const phone = loser.phone?.trim() || null
    const phoneKey = loser.phoneKey ?? normalisePhone(phone)
    if (phone && phoneKey) {
      winnerPatch.phone = phone
      winnerPatch.phoneKey = phoneKey
      transferred.phone = true
    }
  }

  if (!winner.notes?.trim() && loser.notes?.trim()) {
    winnerPatch.notes = loser.notes.trim()
    transferred.notes = true
  }

  return {
    winnerPatch,
    // Always clear the loser's keys — hidden rows must not hold the unique email.
    loserPatch: { emailKey: null, phoneKey: null },
    transferred,
  }
}

/** Snapshot stored on the CustomerMergeEvent audit row. */
export function customerMergeSnapshot(customer: MergeCustomerLike) {
  return {
    id: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    emailKey: customer.emailKey,
    phoneKey: customer.phoneKey,
    notes: customer.notes ?? null,
  }
}
