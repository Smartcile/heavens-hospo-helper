// Pure Open Food Facts allergen tag mapping (#717 slice 1). Prisma-free and
// fetch-free so the admin lookup route and the invoice create-product form
// share one rule.
//
// Open Food Facts returns EU allergen tags (for example `en:soybeans`,
// `en:sulphur-dioxide-and-sulphites`, `en:celery`) while HOSPO stores a
// comma-separated `allergyInfo` string whose canonical entries come from the
// 24-item `ALLERGENS` list in lib/allergens.ts. Known tags map to the canonical
// name so recipe/dietary logic sees them; unknown tags (CELERY, MUSTARD,
// TREE NUTS, ...) are NEVER dropped — they stay in `allergyInfo` as free text.

import { ALLERGENS, type Allergen } from './allergens'

export const ALLERGY_INFO_MAX_LENGTH = 200

/**
 * Normalise one tag to the `ALLERGY_INFO` casing: strip the language prefix
 * (`en:`), turn `_` and `-` into spaces, collapse whitespace and uppercase.
 */
export function normaliseAllergenTag(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let tag = raw.trim()
  const colon = tag.lastIndexOf(':')
  if (colon >= 0) tag = tag.slice(colon + 1)
  return tag
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
}

const CANONICAL_TAG_MAP: Record<string, Allergen> = {
  'CEREALS CONTAINING GLUTEN': 'GLUTEN',
  'GLUTEN': 'GLUTEN',
  'WHEAT': 'WHEAT',
  'BARLEY': 'BARLEY',
  'OATS': 'OATS',
  'RYE': 'RYE',
  'CRUSTACEANS': 'CRUSTACEAN',
  'CRUSTACEAN': 'CRUSTACEAN',
  'EGGS': 'EGG',
  'EGG': 'EGG',
  'FISH': 'FISH',
  'PEANUTS': 'PEANUT',
  'PEANUT': 'PEANUT',
  'SOYBEANS': 'SOY',
  'SOYBEAN': 'SOY',
  'SOY': 'SOY',
  'SOYA': 'SOY',
  'MILK': 'MILK',
  'MILKS': 'MILK',
  'SULPHUR DIOXIDE AND SULPHITES': 'SULPHITES',
  'SULFUR DIOXIDE AND SULFITES': 'SULPHITES',
  'SULPHITES': 'SULPHITES',
  'SULFITES': 'SULPHITES',
  'SESAME SEEDS': 'SESAME',
  'SESAME': 'SESAME',
  'LUPIN': 'LUPIN',
  'MOLLUSCS': 'MOLLUSC',
  'MOLLUSKS': 'MOLLUSC',
  'MOLLUSC': 'MOLLUSC',
  'MOLLUSK': 'MOLLUSC',
  'ALMOND': 'ALMOND',
  'ALMONDS': 'ALMOND',
  'HAZELNUT': 'HAZELNUT',
  'HAZELNUTS': 'HAZELNUT',
  'WALNUT': 'WALNUT',
  'WALNUTS': 'WALNUT',
  'CASHEW': 'CASHEW',
  'CASHEWS': 'CASHEW',
  'PECAN': 'PECAN',
  'PECANS': 'PECAN',
  'BRAZIL NUT': 'BRAZIL NUT',
  'BRAZIL NUTS': 'BRAZIL NUT',
  'PISTACHIO': 'PISTACHIO',
  'PISTACHIOS': 'PISTACHIO',
  'MACADAMIA': 'MACADAMIA',
  'MACADAMIAS': 'MACADAMIA',
  'MACADAMIA NUTS': 'MACADAMIA',
  'PINE NUT': 'PINE NUT',
  'PINE NUTS': 'PINE NUT',
}

export interface MappedAllergens {
  /** Canonical HOSPO allergens (ready for `parseAllergens` / recipe logic). */
  canonical: Allergen[]
  /** Tags that do not map to the canonical list, kept verbatim as free text. */
  unmapped: string[]
  /** Comma-separated `allergyInfo` text: canonical first, then free text, <= 200 chars. */
  allergyInfo: string
}

function joinCapped(tokens: string[], max: number): string {
  let result = ''
  for (const token of tokens) {
    const next = result ? `${result}, ${token}` : token
    if (next.length > max) break
    result = next
  }
  if (!result && tokens.length > 0) result = tokens[0].slice(0, max).trim()
  return result
}

/**
 * Map Open Food Facts allergen tags to the canonical HOSPO allergen list and
 * keep unmapped tags as free text. Deduplicates, puts canonical allergens
 * first and caps the combined `allergyInfo` string at 200 characters without
 * cutting a token in half.
 */
export function mapOpenFoodFactsAllergens(
  tags: readonly unknown[] | null | undefined,
): MappedAllergens {
  const canonical: Allergen[] = []
  const unmapped: string[] = []
  const list = Array.isArray(tags) ? tags : []
  for (const raw of list) {
    const key = normaliseAllergenTag(raw)
    if (!key) continue
    const mapped = CANONICAL_TAG_MAP[key]
    if (mapped) {
      if (ALLERGENS.includes(mapped) && !canonical.includes(mapped)) canonical.push(mapped)
      continue
    }
    if (!unmapped.includes(key)) unmapped.push(key)
  }
  const tokens = [...canonical, ...unmapped]
  return {
    canonical,
    unmapped,
    allergyInfo: joinCapped(tokens, ALLERGY_INFO_MAX_LENGTH),
  }
}
