// Copyable guide template tokens (#664). Pure and Prisma-free so the reader,
// the guide editors and the test suite all share one parser.
//
// Syntax is `{{token}}` only:
//   auto    dotted allowlisted tokens filled from venue / supplier / date
//           records: {{venue.name}}, {{venue.hours}}, {{supplier.rep_name}},
//           {{date.today}}, ...
//   manual  bare tokens filled in by the copier: {{item_qty}}
//   unknown dotted tokens (e.g. {{venu.name}}) warn at authoring time and stay
//           literal when copied — never guessed or invented.
//
// Bracket text like `[INSERT ITEM & QTY]` is ordinary plain text.

import { formatDateDMY } from '@/lib/date-nav'

export type GuideTemplateTokenKind = 'AUTO' | 'MANUAL' | 'UNKNOWN'
export type GuideTemplateAutoGroup = 'venue' | 'supplier' | 'date'

interface AutoTokenDef {
  group: GuideTemplateAutoGroup
  label: string
}

const AUTO_TOKENS: Record<string, AutoTokenDef> = {
  'venue.name': { group: 'venue', label: 'VENUE NAME' },
  'venue.address': { group: 'venue', label: 'VENUE ADDRESS' },
  'venue.email': { group: 'venue', label: 'VENUE EMAIL' },
  'venue.hours': { group: 'venue', label: 'VENUE HOURS' },
  'supplier.name': { group: 'supplier', label: 'SUPPLIER NAME' },
  'supplier.contact': { group: 'supplier', label: 'SUPPLIER CONTACT' },
  'supplier.email': { group: 'supplier', label: 'SUPPLIER EMAIL' },
  'supplier.phone': { group: 'supplier', label: 'SUPPLIER PHONE' },
  'supplier.rep_name': { group: 'supplier', label: 'SUPPLIER REP NAME' },
  'supplier.rep_role': { group: 'supplier', label: 'SUPPLIER REP ROLE' },
  'supplier.rep_email': { group: 'supplier', label: 'SUPPLIER REP EMAIL' },
  'supplier.rep_phone': { group: 'supplier', label: 'SUPPLIER REP PHONE' },
  'date.today': { group: 'date', label: "TODAY'S DATE" },
}

export const AUTO_TOKEN_KEYS = Object.keys(AUTO_TOKENS)

/** Hint shown in the guide editors under the template subject/body field. */
export const TEMPLATE_TOKEN_HINT =
  'TOKENS: {{venue.name}}, {{venue.address}}, {{venue.email}}, {{venue.hours}}, {{date.today}}, ' +
  '{{supplier.name}}, {{supplier.contact}}, {{supplier.email}}, {{supplier.phone}}, ' +
  '{{supplier.rep_name}}, {{supplier.rep_role}}, {{supplier.rep_email}}, {{supplier.rep_phone}}. ' +
  'MANUAL FILL-INS: {{item_qty}}. UNKNOWN DOTTED TOKENS STAY AS TYPED.'

export interface GuideTemplateVenueContext {
  name: string | null
  address: string | null
  email: string | null
  hours: string | null
}

export interface GuideTemplateSupplierContext {
  id: string
  name: string
  contact: string | null
  email: string | null
  phone: string | null
  repName: string | null
  repRole: string | null
  repEmail: string | null
  repPhone: string | null
}

export interface GuideTemplateContext {
  venue: GuideTemplateVenueContext
  suppliers: GuideTemplateSupplierContext[]
  /** Venue-local calendar day as YYYY-MM-DD. */
  today: string | null
}

export interface GuideTemplateToken {
  key: string
  raw: string
  kind: GuideTemplateTokenKind
  group: GuideTemplateAutoGroup | null
  label: string
}

export interface TemplateField {
  key: string
  raw: string
  label: string
  kind: 'MANUAL' | 'AUTO'
  /** Why a missing auto value needs a fill-in (never invented). */
  missingNote: string | null
  /** True for any supplier.* token. */
  supplierDependent: boolean
}

export interface TemplateSubstitution {
  text: string
  /** Every token left literal (blank fill-in, missing record value, unknown). */
  unresolved: { key: string; raw: string }[]
}

export const TOKEN_PATTERN = /\{\{\s*([^{}\s]+)\s*\}\}/g
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function manualTokenLabel(key: string): string {
  return key.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase()
}

function classifyToken(key: string, raw: string): GuideTemplateToken {
  const def = AUTO_TOKENS[key]
  if (def) {
    return { key, raw, kind: 'AUTO', group: def.group, label: def.label }
  }
  if (key.includes('.')) {
    return { key, raw, kind: 'UNKNOWN', group: null, label: manualTokenLabel(key) }
  }
  return { key, raw, kind: 'MANUAL', group: null, label: manualTokenLabel(key) }
}

/** Unique tokens in first-appearance order. Malformed braces are ignored. */
export function extractTemplateTokens(text: string): GuideTemplateToken[] {
  const seen = new Set<string>()
  const tokens: GuideTemplateToken[] = []
  for (const match of String(text ?? '').matchAll(TOKEN_PATTERN)) {
    const key = match[1]
    if (seen.has(key)) continue
    seen.add(key)
    tokens.push(classifyToken(key, match[0]))
  }
  return tokens
}

/** Non-blocking authoring warnings: dotted tokens outside the allowlist. */
export function templateWarnings(text: string): string[] {
  return extractTemplateTokens(text)
    .filter((t) => t.kind === 'UNKNOWN')
    .map((t) => `UNKNOWN TOKEN ${t.raw} — IT WILL STAY AS TYPED WHEN COPIED`)
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function selectSupplier(
  context: GuideTemplateContext | null | undefined,
  supplierId: string | null | undefined,
): GuideTemplateSupplierContext | null {
  const suppliers = context?.suppliers ?? []
  if (supplierId) return suppliers.find((s) => s.id === supplierId) ?? null
  return suppliers.length === 1 ? suppliers[0] : null
}

interface AutoResolution {
  value: string | null
  missingNote: string | null
  supplierDependent: boolean
}

function resolveAutoToken(
  key: string,
  context: GuideTemplateContext | null | undefined,
  supplierId: string | null | undefined,
): AutoResolution {
  const def = AUTO_TOKENS[key]
  if (!def) return { value: null, missingNote: null, supplierDependent: false }

  if (def.group === 'supplier') {
    const suppliers = context?.suppliers ?? []
    if (suppliers.length === 0) {
      return { value: null, missingNote: 'NO SUPPLIER LINKED TO THIS GUIDE', supplierDependent: true }
    }
    const supplier = selectSupplier(context, supplierId)
    if (!supplier) {
      return { value: null, missingNote: 'SELECT A SUPPLIER', supplierDependent: true }
    }
    const raw =
      key === 'supplier.name' ? supplier.name
      : key === 'supplier.contact' ? supplier.contact
      : key === 'supplier.email' ? supplier.email
      : key === 'supplier.phone' ? supplier.phone
      : key === 'supplier.rep_name' ? supplier.repName
      : key === 'supplier.rep_role' ? supplier.repRole
      : key === 'supplier.rep_email' ? supplier.repEmail
      : key === 'supplier.rep_phone' ? supplier.repPhone
      : null
    const value = clean(raw)
    return { value, missingNote: value ? null : 'NOT SET IN SUPPLIER RECORD', supplierDependent: true }
  }

  if (def.group === 'date') {
    const today = clean(context?.today)
    if (!today || !DATE_KEY_PATTERN.test(today)) {
      return { value: null, missingNote: 'NOT SET IN VENUE RECORD', supplierDependent: false }
    }
    return { value: formatDateDMY(today), missingNote: null, supplierDependent: false }
  }

  // Venue group.
  const venue = context?.venue
  const raw =
    key === 'venue.name' ? venue?.name
    : key === 'venue.address' ? venue?.address
    : key === 'venue.email' ? venue?.email
    : key === 'venue.hours' ? venue?.hours
    : null
  const value = clean(raw)
  return { value, missingNote: value ? null : 'NOT SET IN VENUE RECORD', supplierDependent: false }
}

/** Current record value for a known auto token, or null when missing/manual/unknown. */
export function templateTokenValue(
  key: string,
  context: GuideTemplateContext | null | undefined,
  supplierId?: string | null,
): string | null {
  return resolveAutoToken(key, context, supplierId).value
}

/**
 * Fields the copy popover must ask for: every manual token plus every auto
 * token whose record value is blank/missing (or whose supplier isn't chosen).
 * Fully resolved auto tokens need no field.
 */
export function templateFields(
  text: string,
  context: GuideTemplateContext | null | undefined,
  supplierId?: string | null,
): TemplateField[] {
  const fields: TemplateField[] = []
  for (const token of extractTemplateTokens(text)) {
    if (token.kind === 'UNKNOWN') continue
    if (token.kind === 'MANUAL') {
      fields.push({
        key: token.key,
        raw: token.raw,
        label: token.label,
        kind: 'MANUAL',
        missingNote: null,
        supplierDependent: false,
      })
      continue
    }
    const resolved = resolveAutoToken(token.key, context, supplierId)
    if (resolved.value) continue
    fields.push({
      key: token.key,
      raw: token.raw,
      label: token.label,
      kind: 'AUTO',
      missingNote: resolved.missingNote,
      supplierDependent: resolved.supplierDependent,
    })
  }
  return fields
}

/** True when this text references any supplier.* token. */
export function usesSupplierTokens(text: string): boolean {
  return extractTemplateTokens(text).some((t) => t.group === 'supplier')
}

/**
 * Substitute `{{token}}` placeholders. Resolved auto tokens come from the
 * server-built context; manual tokens and blank auto tokens come from `fills`.
 * A blank fill-in leaves the literal token in the text — never an empty string.
 */
export function substituteTemplate(
  text: string,
  context: GuideTemplateContext | null | undefined,
  fills: Readonly<Record<string, string | null | undefined>> = {},
  options: { supplierId?: string | null } = {},
): TemplateSubstitution {
  const supplierId = options.supplierId ?? null
  const unresolved: { key: string; raw: string }[] = []
  const seenUnresolved = new Set<string>()
  const output = String(text ?? '').replace(TOKEN_PATTERN, (raw, key: string) => {
    const token = classifyToken(key, raw)
    if (token.kind === 'UNKNOWN') {
      if (!seenUnresolved.has(key)) {
        seenUnresolved.add(key)
        unresolved.push({ key, raw })
      }
      return raw
    }
    let value: string | null = null
    if (token.kind === 'AUTO') {
      value = resolveAutoToken(key, context, supplierId).value
    }
    if (!value) value = clean(fills[key])
    if (value) return value
    if (!seenUnresolved.has(key)) {
      seenUnresolved.add(key)
      unresolved.push({ key, raw })
    }
    return raw
  })
  return { text: output, unresolved }
}

/** True when any step in the list is flagged as a copyable template block. */
export function hasTemplateSteps(
  steps: readonly { isTemplate?: boolean | null }[] | null | undefined,
): boolean {
  return !!steps?.some((s) => !!s.isTemplate)
}

// ── Built-in template registry (link-only cards in the TEMPLATES index) ────
// These need per-record data from their own screens, so the index links to
// them instead of duplicating their copy. Guide templates remain editable in
// the Playbook.

export interface BuiltInTemplate {
  id: string
  title: string
  description: string
  /** Destination screen, or null while the feature is still planned. */
  href: string | null
  /** Issue number when the destination is not live yet. */
  plannedIssue?: string
  disabled?: boolean
  keywords: readonly string[]
}

export const BUILT_IN_GUIDE_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    id: 'licence-email',
    title: 'LICENCE NOTIFICATION EMAIL',
    description: 'DLC / POLICE subject and body built from a staff licence record.',
    href: '/admin/team?tab=licences',
    keywords: ['licence', 'license', 'dlc', 'police', 'email', 'notification', 'user'],
  },
  {
    id: 'duty-manager-notice',
    title: 'DUTY MANAGER CHANGE NOTICE',
    description: 'DLC / POLICE notice for a duty manager appointment or change.',
    href: '/admin/team?tab=licences',
    keywords: ['duty manager', 'manager change', 'dlc', 'police', 'notice', 'email'],
  },
  {
    id: 'review-request',
    title: 'REVIEW REQUEST EMAIL',
    description: 'Review request copy and templates from the feedback requests tab.',
    href: '/admin/feedback?tab=requests',
    keywords: ['review', 'google', 'feedback', 'request', 'email', 'template'],
  },
  {
    id: 'collection-request',
    title: 'COLLECTION REQUEST EMAIL',
    description: 'Keg collection request email — arrives with the collection workflow.',
    href: null,
    plannedIssue: '#662',
    disabled: true,
    keywords: ['collection', 'keg', 'pickup', 'request', 'email', 'akaran'],
  },
]
