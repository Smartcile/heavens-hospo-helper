// Pure supplier ordering-account helpers (#679). Prisma-free and client-safe:
// shared by the account API routes, server half and the supplier screen panel.
// Passwords are never validated/returned here beyond length + presence; the
// server half encrypts them and list payloads expose `hasPassword` only.

import type { ParseResult } from '@/lib/supplier-terms'
import { parseGroupSortOrder } from '@/lib/supplier-groups'

export const SUPPLIER_ACCOUNT_LABEL_MAX = 120
export const SUPPLIER_ACCOUNT_URL_MAX = 2000
export const SUPPLIER_ACCOUNT_USERNAME_MAX = 255
export const SUPPLIER_ACCOUNT_NOTES_MAX = 2000
export const SUPPLIER_ACCOUNT_PASSWORD_MAX = 500

export interface SupplierOrderingAccountMetadata {
  id: string
  supplierId: string
  label: string
  sortOrder: number
  hasUsername: boolean
  hasPassword: boolean
}

export interface SupplierOrderingAccountDetail extends SupplierOrderingAccountMetadata {
  url: string | null
  username: string | null
  notes: string | null
}

export type SupplierOrderingAccountPayload =
  | SupplierOrderingAccountMetadata
  | SupplierOrderingAccountDetail

export interface SupplierOrderingAccountCreateInput {
  supplierId: string
  label: string
  url: string | null
  username: string | null
  password: string | null
  notes: string | null
  sortOrder: number | null
}

export interface SupplierOrderingAccountUpdateInput {
  label?: string
  url?: string | null
  username?: string | null
  notes?: string | null
  password?: string
  clearPassword: boolean
  sortOrder?: number
}

/** Required label: trimmed, uppercased, max 120 characters. */
export function parseSupplierAccountLabel(value: unknown): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: 'LABEL IS REQUIRED' }
  const label = value.trim().toUpperCase()
  if (!label) return { ok: false, error: 'LABEL IS REQUIRED' }
  if (label.length > SUPPLIER_ACCOUNT_LABEL_MAX) {
    return { ok: false, error: `LABEL MUST BE ${SUPPLIER_ACCOUNT_LABEL_MAX} CHARACTERS OR FEWER` }
  }
  return { ok: true, value: label }
}

/** Blank/null/undefined -> null; otherwise an absolute http(s) URL (max 2000). */
export function parseSupplierAccountUrl(value: unknown): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: 'URL MUST BE A VALID http(s) URL' }
  }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: null }
  if (trimmed.length > SUPPLIER_ACCOUNT_URL_MAX) {
    return { ok: false, error: `URL MUST BE ${SUPPLIER_ACCOUNT_URL_MAX} CHARACTERS OR FEWER` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'URL MUST BE A VALID http(s) URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL MUST BE A VALID http(s) URL' }
  }
  return { ok: true, value: trimmed }
}

function parseOptionalText(
  value: unknown,
  label: string,
  max: number,
): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: `${label} MUST BE TEXT` }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: null }
  if (trimmed.length > max) {
    return { ok: false, error: `${label} MUST BE ${max} CHARACTERS OR FEWER` }
  }
  return { ok: true, value: trimmed }
}

/** Blank/null/undefined -> null; otherwise trimmed username (max 255). */
export function parseSupplierAccountUsername(value: unknown): ParseResult<string | null> {
  return parseOptionalText(value, 'USERNAME', SUPPLIER_ACCOUNT_USERNAME_MAX)
}

/** Blank/null/undefined -> null; otherwise trimmed notes (max 2000). */
export function parseSupplierAccountNotes(value: unknown): ParseResult<string | null> {
  return parseOptionalText(value, 'NOTES', SUPPLIER_ACCOUNT_NOTES_MAX)
}

/**
 * Passwords are NOT trimmed. Blank/null/undefined -> null (write-only "keep /
 * unset"); otherwise the raw non-empty string, max 500 characters.
 */
export function parseSupplierAccountPassword(value: unknown): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'PASSWORD MUST BE TEXT' }
  if (value === '') return { ok: true, value: null }
  if (value.length > SUPPLIER_ACCOUNT_PASSWORD_MAX) {
    return { ok: false, error: `PASSWORD MUST BE ${SUPPLIER_ACCOUNT_PASSWORD_MAX} CHARACTERS OR FEWER` }
  }
  return { ok: true, value }
}

export function parseSupplierAccountClearPassword(value: unknown): ParseResult<boolean> {
  if (value === undefined || value === null) return { ok: true, value: false }
  if (typeof value !== 'boolean') {
    return { ok: false, error: 'CLEAR PASSWORD MUST BE TRUE OR FALSE' }
  }
  return { ok: true, value }
}

export function parseSupplierAccountSortOrder(value: unknown): ParseResult<number | null> {
  return parseGroupSortOrder(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normaliseSupplierAccountCreateInput(
  raw: unknown,
): ParseResult<SupplierOrderingAccountCreateInput> {
  if (!isRecord(raw)) return { ok: false, error: 'INVALID REQUEST' }

  const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId.trim() : ''
  if (!supplierId) return { ok: false, error: 'SUPPLIER IS REQUIRED' }

  const label = parseSupplierAccountLabel(raw.label)
  if (!label.ok) return label
  const url = parseSupplierAccountUrl(raw.url)
  if (!url.ok) return url
  const username = parseSupplierAccountUsername(raw.username)
  if (!username.ok) return username
  const password = parseSupplierAccountPassword(raw.password)
  if (!password.ok) return password
  const notes = parseSupplierAccountNotes(raw.notes)
  if (!notes.ok) return notes
  const sortOrder = parseSupplierAccountSortOrder(raw.sortOrder)
  if (!sortOrder.ok) return sortOrder

  return {
    ok: true,
    value: {
      supplierId,
      label: label.value,
      url: url.value,
      username: username.value,
      password: password.value,
      notes: notes.value,
      sortOrder: sortOrder.value,
    },
  }
}

export function normaliseSupplierAccountUpdateInput(
  raw: unknown,
): ParseResult<SupplierOrderingAccountUpdateInput> {
  if (!isRecord(raw)) return { ok: false, error: 'INVALID REQUEST' }

  const value: SupplierOrderingAccountUpdateInput = { clearPassword: false }

  if (raw.label !== undefined) {
    const label = parseSupplierAccountLabel(raw.label)
    if (!label.ok) return label
    value.label = label.value
  }
  if (raw.url !== undefined) {
    const url = parseSupplierAccountUrl(raw.url)
    if (!url.ok) return url
    value.url = url.value
  }
  if (raw.username !== undefined) {
    const username = parseSupplierAccountUsername(raw.username)
    if (!username.ok) return username
    value.username = username.value
  }
  if (raw.notes !== undefined) {
    const notes = parseSupplierAccountNotes(raw.notes)
    if (!notes.ok) return notes
    value.notes = notes.value
  }
  if (raw.sortOrder !== undefined) {
    const sortOrder = parseSupplierAccountSortOrder(raw.sortOrder)
    if (!sortOrder.ok) return sortOrder
    if (sortOrder.value !== null) value.sortOrder = sortOrder.value
  }

  const password = parseSupplierAccountPassword(raw.password)
  if (!password.ok) return password
  const clearPassword = parseSupplierAccountClearPassword(raw.clearPassword)
  if (!clearPassword.ok) return clearPassword
  if (clearPassword.value && password.value) {
    return {
      ok: false,
      error: 'CANNOT SET AND CLEAR THE PASSWORD AT THE SAME TIME',
    }
  }
  value.clearPassword = clearPassword.value
  if (password.value) value.password = password.value

  return { ok: true, value }
}
