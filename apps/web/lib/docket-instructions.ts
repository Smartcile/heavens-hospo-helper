// Pure classification of SwiftPOS instruction / modifier text for the KVS (#464).
//
// SwiftPOS instruction buttons are venue-programmed free text: a venue might
// name one "2 PLATES", another "WHOLE DOCKET ON HOLD" and another "GLUTEN".
// HHH classifies the conservative common patterns (plate counts, hold phrases
// and allergen names from the ALLERGENS lexicon) into typed chips so the pass
// can pick them out at a glance — but the classification is strictly cosmetic
// and additive: the raw `description` is ALWAYS preserved verbatim and unknown
// text stays GENERIC and renders untouched. Nothing is ever rewritten, and
// "GLUTEN FREE" is deliberately NOT treated as an allergen.
//
// Client-safe (no Prisma, no network).

import { ALLERGENS } from './allergens'

export type DocketInstructionKind = 'PLATE_COUNT' | 'HOLD' | 'ALLERGEN' | 'GENERIC'
export type DocketInstructionHoldScope = 'LINE' | 'TICKET'

/** Highest plate count recognised from an instruction ("PLATES 99" max). */
export const DOCKET_PLATE_COUNT_MAX = 99

export interface ParsedDocketInstruction {
  /** Trimmed copy of the raw text; the caller still renders the raw description. */
  text: string
  kind: DocketInstructionKind
  /** 1–99 when kind is PLATE_COUNT, else null. */
  plateCount: number | null
  /** LINE for an item hold phrase, TICKET for a whole-docket / order / all hold. */
  holdScope: DocketInstructionHoldScope | null
  /** Canonical ALLERGENS names recognised exactly in the text (ALLERGEN kind only). */
  allergens: string[]
}

export interface DocketInstructionFields {
  instructionKind: DocketInstructionKind
  plateCount: number | null
  instructionHoldScope: DocketInstructionHoldScope | null
  instructionAllergens: string[]
}

function normaliseText(text: string | null | undefined): string {
  return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : ''
}

function validPlateCount(value: number): number | null {
  return Number.isInteger(value) && value >= 1 && value <= DOCKET_PLATE_COUNT_MAX ? value : null
}

/**
 * Plate-count instruction forms: a bare `N`, `N PLATES` / `N PLATE`,
 * `N X PLATES`, or the reversed `PLATES N`. Conservative — anything else
 * (e.g. "2 BOTTLES") stays generic.
 */
function parsePlateCount(upper: string): number | null {
  const bare = /^(\d{1,2})$/.exec(upper)
  if (bare) return validPlateCount(Number(bare[1]))
  const labelled = /^(?:PLATES?\s*[:#=-]?\s*)?(\d{1,2})\s*(?:X\s*)?PLATES?$/.exec(upper)
  if (labelled) return validPlateCount(Number(labelled[1]))
  const reversed = /^PLATES?\s*[:#=-]?\s*(\d{1,2})$/.exec(upper)
  if (reversed) return validPlateCount(Number(reversed[1]))
  return null
}

// HOLD as a whole word — covers HOLD, ON HOLD, ITEM ON HOLD, HOLD ALL,
// WHOLE DOCKET ON HOLD, DOCKET ON HOLD. Case-insensitive via the upper text.
const HOLD_WORD = /\bHOLD\b/
const TICKET_HOLD_SCOPE_WORD = /\b(?:WHOLE|ALL|DOCKET|ORDER|TABLE|EVERYTHING|ENTIRE|TICKET)\b/

function parseHoldScope(upper: string): DocketInstructionHoldScope | null {
  if (!HOLD_WORD.test(upper)) return null
  return TICKET_HOLD_SCOPE_WORD.test(upper) ? 'TICKET' : 'LINE'
}

function isAllergenName(value: string): boolean {
  return (ALLERGENS as readonly string[]).includes(value)
}

/**
 * Allergen-name detection against the shared ALLERGENS lexicon. Exact names
 * only (optionally an `ALLERGEN` prefix or `ALLERGY` suffix, or a delimited
 * list where EVERY part is an allergen name such as `GLUTEN / MILK`). Phrases
 * like "GLUTEN FREE" or "NUTS" are deliberately left generic.
 */
function parseAllergenNames(upper: string): string[] {
  if (!upper) return []
  let body = upper
  const prefixed = /^ALLERGENS?\s*[:=-]?\s*(.+)$/.exec(body)
  if (prefixed) body = prefixed[1].trim()
  const suffixed = /^(.+?)\s+ALLERG(?:Y|IES)$/.exec(body)
  if (suffixed) body = suffixed[1].trim()
  if (!body) return []
  if (isAllergenName(body)) return [body]
  const parts = body
    .split(/\s*(?:,|\/|&|\+|\bAND\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length < 2 || parts.some((part) => !isAllergenName(part))) return []
  const wanted = new Set(parts)
  return ALLERGENS.filter((allergen) => wanted.has(allergen))
}

/** Classify one SwiftPOS instruction/modifier description. Never throws. */
export function parseDocketInstruction(text: string | null | undefined): ParsedDocketInstruction {
  const raw = typeof text === 'string' ? text : ''
  const trimmed = raw.trim()
  const upper = normaliseText(raw).toUpperCase()
  if (!upper) {
    return { text: trimmed, kind: 'GENERIC', plateCount: null, holdScope: null, allergens: [] }
  }

  const plateCount = parsePlateCount(upper)
  if (plateCount !== null) {
    return { text: trimmed, kind: 'PLATE_COUNT', plateCount, holdScope: null, allergens: [] }
  }

  const holdScope = parseHoldScope(upper)
  if (holdScope) {
    return { text: trimmed, kind: 'HOLD', plateCount: null, holdScope, allergens: [] }
  }

  const allergens = parseAllergenNames(upper)
  if (allergens.length > 0) {
    return { text: trimmed, kind: 'ALLERGEN', plateCount: null, holdScope: null, allergens }
  }

  return { text: trimmed, kind: 'GENERIC', plateCount: null, holdScope: null, allergens: [] }
}

/** Derived fields stamped on a docket instruction line (raw description kept). */
export function deriveDocketInstructionFields(
  text: string | null | undefined,
): DocketInstructionFields {
  const parsed = parseDocketInstruction(text)
  return {
    instructionKind: parsed.kind,
    plateCount: parsed.plateCount,
    instructionHoldScope: parsed.holdScope,
    instructionAllergens: parsed.allergens,
  }
}

export type DocketAllergenChipSource = 'MENU' | 'POS_INSTRUCTION'

export interface DocketAllergenChip {
  allergen: string
  /** MENU = local MenuItem/recipe allergen; POS_INSTRUCTION = recognised SwiftPOS instruction text. */
  source: DocketAllergenChipSource
}

/**
 * Union the local menu allergens with allergen names recognised from SwiftPOS
 * instruction lines. Local allergens keep their order and win on duplicates;
 * instruction-only allergens follow in canonical ALLERGENS order so the two
 * sources can carry distinct chip styling.
 */
export function mergeDocketAllergenChips(
  menuAllergens: readonly string[] | null | undefined,
  instructionAllergens: readonly string[] | null | undefined,
): DocketAllergenChip[] {
  const chips: DocketAllergenChip[] = []
  const seen = new Set<string>()
  for (const allergen of menuAllergens ?? []) {
    const name = allergen.trim().toUpperCase()
    if (!name || seen.has(name)) continue
    seen.add(name)
    chips.push({ allergen: name, source: 'MENU' })
  }
  const instructed = new Set(
    (instructionAllergens ?? []).map((allergen) => allergen.trim().toUpperCase()),
  )
  for (const allergen of ALLERGENS) {
    if (seen.has(allergen) || !instructed.has(allergen)) continue
    chips.push({ allergen, source: 'POS_INSTRUCTION' })
  }
  return chips
}
