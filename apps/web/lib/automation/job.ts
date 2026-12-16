// Pure job-scope validation for supplier-document automation (#231 Phase A).
// A job stores only the allow-listed `{ from, to }` date window — never a
// credential, token or arbitrary JSON blob.

export interface JobScope {
  from: string | null
  to: string | null
}

export type JobScopeParse =
  | { ok: true; scope: JobScope | null }
  | { ok: false; error: string }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function normaliseDate(value: unknown, field: 'FROM' | 'TO'): string | null | { error: string } {
  if (value === undefined || value === null || value === '') return null
  if (!isIsoDate(value)) return { error: `SCOPE ${field} MUST BE A VALID YYYY-MM-DD DATE` }
  return value
}

/**
 * Accepts null / an empty object / `{ from?, to? }` only. Dates are real
 * calendar dates. Any extra or nested key (e.g. `credential`, `password`) is
 * rejected rather than persisted and redacted later.
 */
export function parseJobScope(value: unknown): JobScopeParse {
  if (value === undefined || value === null || value === '') return { ok: true, scope: null }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'SCOPE MUST BE AN OBJECT' }
  }

  const record = value as Record<string, unknown>
  const unknown = Object.keys(record).filter((key) => key !== 'from' && key !== 'to')
  if (unknown.length > 0) {
    return { ok: false, error: 'SCOPE ONLY ALLOWS FROM AND TO' }
  }

  const from = normaliseDate(record.from, 'FROM')
  if (from && typeof from === 'object') return { ok: false, error: from.error }
  const to = normaliseDate(record.to, 'TO')
  if (to && typeof to === 'object') return { ok: false, error: to.error }

  const fromValue = from as string | null
  const toValue = to as string | null
  if (fromValue && toValue && fromValue > toValue) {
    return { ok: false, error: 'SCOPE FROM MUST BE ON OR BEFORE TO' }
  }

  return {
    ok: true,
    scope: fromValue || toValue ? { from: fromValue, to: toValue } : null,
  }
}
