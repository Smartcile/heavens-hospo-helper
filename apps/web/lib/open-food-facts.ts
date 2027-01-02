// Pure Open Food Facts mapping (#704). Prisma-free and fetch-free so the
// worker create form, the worker lookup route and the server helper share one
// draft shape and one parsing rule.
//
// Open Food Facts is free and needs no API key. Coverage is strongest for
// food/drink; non-food and some NZ grocery barcodes return no match, and the
// worker always falls back to a blank form with the scanned code pre-linked.
// Lookup never saves anything — the worker reviews every field before SAVE.

export interface OpenFoodFactsDraft {
  name: string
  brand: string | null
  quantity: string | null
  imageUrl: string | null
  ingredients: string | null
  allergens: string[]
  categories: string[]
}

export type OpenFoodFactsParsed =
  | { status: 'found'; draft: OpenFoodFactsDraft }
  | { status: 'no_match' }

export type OpenFoodFactsLookupResult =
  | { status: 'found'; draft: OpenFoodFactsDraft }
  | { status: 'no_match'; draft: null }
  | { status: 'unavailable'; draft: null }

/**
 * Numeric GTIN-ish codes only (8/12/13/14 digits). Internal Code 128 / QR codes
 * cannot be looked up on Open Food Facts, so they skip the network entirely.
 */
export function isLookupableBarcode(code: unknown): boolean {
  if (typeof code !== 'string') return false
  return /^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code.trim())
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    }
    return HTML_ENTITIES[entity.toLowerCase()] ?? match
  })
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim()
}

function cleanNullableText(value: unknown): string | null {
  const cleaned = cleanText(value)
  return cleaned || null
}

/** Collapse whitespace, strip HTML tags and decode entities. */
function cleanHtmlText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const stripped = decodeHtmlEntities(value.replace(/<[^>]*>/g, ' '))
  const cleaned = stripped.replace(/\s+/g, ' ').trim()
  return cleaned || null
}

function readName(product: Record<string, unknown>): string | null {
  for (const key of ['product_name', 'generic_name', 'abbreviated_product_name']) {
    const value = cleanHtmlText(product[key])
    if (value) return value
  }
  return null
}

function readBrands(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const brands = value
    .split(',')
    .map((part) => cleanText(part))
    .filter(Boolean)
  return brands.length > 0 ? brands.join(', ') : null
}

function readQuantity(product: Record<string, unknown>): string | null {
  const quantity = cleanNullableText(product.quantity)
  if (quantity) return quantity
  const raw = product.product_quantity
  const amount =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : Number.NaN
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = cleanNullableText(product.product_quantity_unit)
  return unit ? `${amount} ${unit}` : String(amount)
}

function readImageUrl(product: Record<string, unknown>): string | null {
  for (const key of ['image_front_url', 'image_url']) {
    const raw = product[key]
    if (typeof raw !== 'string') continue
    const url = raw.trim()
    if (!url || url.length > 2048) continue
    if (!/^https?:\/\//i.test(url)) continue
    return url
  }
  return null
}

function readAllergens(product: Record<string, unknown>): string[] {
  const result: string[] = []
  const add = (raw: string) => {
    const cleaned = raw
      .replace(/[_\-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase()
    if (cleaned && !result.includes(cleaned)) result.push(cleaned)
  }

  const tags = product.allergens_tags
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (typeof tag !== 'string') continue
      const value = tag.trim()
      if (!value) continue
      const colon = value.indexOf(':')
      add(colon >= 0 ? value.slice(colon + 1) : value)
    }
  }
  if (result.length === 0 && typeof product.allergens === 'string') {
    for (const part of product.allergens.split(/[,;]/)) add(part)
  }
  return result
}

function readCategories(value: unknown): string[] {
  if (typeof value !== 'string') return []
  const result: string[] = []
  for (const part of value.split(',')) {
    const cleaned = cleanText(part.replace(/[_\-]+/g, ' '))
    if (!cleaned) continue
    if (result.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) continue
    result.push(cleaned)
  }
  return result
}

/**
 * Parse an Open Food Facts v2 product response. Tolerant of `status: 0`, a
 * missing `product` and non-string fields; a product with no usable name is
 * treated as `no_match` so the worker gets the blank form with the code.
 */
export function parseOpenFoodFactsResponse(json: unknown): OpenFoodFactsParsed {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { status: 'no_match' }
  const record = json as Record<string, unknown>
  if (record.status === 0 || record.status === '0') return { status: 'no_match' }
  const rawProduct = record.product
  if (!rawProduct || typeof rawProduct !== 'object' || Array.isArray(rawProduct)) {
    return { status: 'no_match' }
  }
  const product = rawProduct as Record<string, unknown>
  const name = readName(product)
  if (!name) return { status: 'no_match' }
  return {
    status: 'found',
    draft: {
      name,
      brand: readBrands(product.brands),
      quantity: readQuantity(product),
      imageUrl: readImageUrl(product),
      ingredients: cleanHtmlText(product.ingredients_text),
      allergens: readAllergens(product),
      categories: readCategories(product.categories),
    },
  }
}

/**
 * Fold the (unstored) BRAND into the saved NAME. No brand column exists, so the
 * worker form composes the product name right before POST; a brand already
 * present in the name is not duplicated.
 */
export function composeProductName(name: string, brand: string): string {
  const cleanName = cleanText(name).toUpperCase()
  const cleanBrand = cleanText(brand).toUpperCase()
  if (!cleanBrand) return cleanName
  if (!cleanName) return cleanBrand
  if (cleanName.includes(cleanBrand)) return cleanName
  return `${cleanBrand} ${cleanName}`
}
