// Gift card numbering helpers (pure — safe for the browser).
//
// Cards are PREMADE rows numbered by calendar year: `${year}` + a zero-padded
// 4-digit sequence, e.g. 20260001..20269999 for 2026. The year defaults to the
// CURRENT venue-year at premake time; managers may also pre-create future years
// (current + the next 3). Issuing never invents a number — it consumes the
// lowest-numbered DRAFT row (any year, so leftovers are used first) and only
// premakes more when none remain. Deleted numbers stay retired (the sequence
// continues after the highest row, soft-deleted included). The pool scheme
// (0001..0100) is retired.

export const GIFT_CARD_YEAR_MAX_SEQUENCE = 9999
export const GIFT_CARD_CREATE_YEARS_AHEAD = 3

/** The years the create flow offers: the current venue year + the next 3. */
export function giftCardCreateYears(currentYear: number): number[] {
  return Array.from(
    { length: GIFT_CARD_CREATE_YEARS_AHEAD + 1 },
    (_, i) => currentYear + i,
  )
}

/** True when `year` is a whole year in current..current+3. */
export function isAllowedGiftCardCreateYear(year: unknown, currentYear: number): year is number {
  return (
    typeof year === 'number' &&
    Number.isInteger(year) &&
    year >= currentYear &&
    year <= currentYear + GIFT_CARD_CREATE_YEARS_AHEAD
  )
}

/** Format a sequence for a year: (2026, 1) → '20260001'. */
export function giftCardNumberForYear(year: number, sequence: number): string {
  return `${year}${String(sequence).padStart(4, '0')}`
}

/** Parse a year-series number ('20260042') → { year, sequence }, else null. */
export function parseGiftCardNumber(number: string): { year: number; sequence: number } | null {
  const m = number.match(/^(\d{4})(\d{4})$/)
  if (!m) return null
  const year = parseInt(m[1], 10)
  const sequence = parseInt(m[2], 10)
  if (sequence < 1 || sequence > GIFT_CARD_YEAR_MAX_SEQUENCE) return null
  return { year, sequence }
}

/**
 * Numeric ordering for lists: year-series sort as their integer value. Legacy
 * pool rows (`0001`..`0100`) and any other plain-numeric SwiftPOS member number
 * (e.g. non-`YYYY####` card numbers created from SwiftPOS discovery) sort by
 * their numeric value; non-numeric rows sort as 0. Existing year-series order
 * is unchanged.
 */
export function giftCardSortValue(number: string): number {
  const text = String(number ?? '').trim()
  const parsed = parseGiftCardNumber(text)
  if (parsed) return parsed.year * 10000 + parsed.sequence
  // Legacy rows from the retired pool scheme ('0001'..'0100') and plain-numeric
  // SwiftPOS member numbers (e.g. '123456') stay sortable.
  if (/^\d+$/.test(text)) {
    const value = Number(text)
    return Number.isFinite(value) ? value : 0
  }
  return 0
}
