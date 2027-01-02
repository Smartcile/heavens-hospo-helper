// Pure supplier-invoice line → new inventory product prefill (#717 slice 1).
// Prisma-free and fetch-free so the create-product form and its tests share
// one mapping. Every field stays editable in the form; this is only a
// starting point the user reviews before saving.

import { validateBarcode } from './inventory-barcodes'
import { buildAllergenSearchQuery, composeProductName, isLookupableBarcode } from './open-food-facts'
import { parsePackSize, type ParsedPackSize } from './pack-size'

export const STORAGE_TYPES = ['AMBIENT', 'CHILLED', 'FROZEN'] as const
export type InvoiceProductStorageType = (typeof STORAGE_TYPES)[number]

export interface InvoiceLinePrefillInput {
  description: string
  supplierSku?: string | null
  unit?: string | null
  unitPrice?: number | null
  brand?: string | null
}

export interface InvoiceProductPrefill {
  /** Uppercase description with an optional brand folded via composeProductName. */
  name: string
  brand: string
  /** Built-in category name hint (matches InventoryCategory.name), or null. */
  categoryHint: string | null
  unit: string
  storageType: InvoiceProductStorageType
  /** Line unit price ex-GST, formatted for the form input; '' when unknown. */
  costPrice: string
  /** GTIN barcode from the supplier SKU when the SKU is a GTIN (12-digit UPC → 13); else ''. */
  barcode: string
  /** Human pack hint parsed from the description (e.g. `24 × 330 ML`). */
  packHint: string | null
  /** Name-search query for Open Food Facts (pack tokens/codes stripped). */
  searchQuery: string
}

function formatPackNumber(value: number): string {
  return String(Number(value.toFixed(4)))
}

export function formatPackHint(pack: ParsedPackSize): string {
  const amount = `${formatPackNumber(pack.unitSize)} ${pack.unitLabel}`
  return pack.packCount > 1 ? `${pack.packCount} × ${amount}` : amount
}

export function packHintFromDescription(description: unknown): string | null {
  if (typeof description !== 'string') return null
  const pack = parsePackSize(description)
  return pack ? formatPackHint(pack) : null
}

const VOLUME_UNIT_BY_LABEL: Record<string, string> = {
  L: 'LITRE',
  ML: 'ML',
}

const MASS_UNIT_BY_LABEL: Record<string, string> = {
  KG: 'KILOGRAM',
  G: 'GRAM',
}

/**
 * Default stock unit from the description's pack size: a single-size item maps
 * to its measure unit (LITRE / ML / KILOGRAM / GRAM); multi-packs and lines
 * without a pack size count individual units (`EA`).
 */
export function suggestUnit(description: unknown): string {
  if (typeof description !== 'string') return 'EA'
  const pack = parsePackSize(description)
  if (!pack || pack.packCount !== 1) return 'EA'
  if (pack.dimension === 'VOLUME') return VOLUME_UNIT_BY_LABEL[pack.unitLabel] ?? 'LITRE'
  return MASS_UNIT_BY_LABEL[pack.unitLabel] ?? 'GRAM'
}

export function suggestStorageType(description: unknown): InvoiceProductStorageType {
  const text = String(description ?? '').toUpperCase()
  if (/\bFROZEN\b/.test(text)) return 'FROZEN'
  if (/\b(CHILLED|REFRIGERATED)\b/.test(text)) return 'CHILLED'
  return 'AMBIENT'
}

const CATEGORY_HINT_RULES: { category: string; pattern: RegExp }[] = [
  { category: 'BEER', pattern: /\b(BEER|LAGER|ALE|STOUT|PILSNER|IPA|CIDER)\b/ },
  {
    category: 'WINE',
    pattern: /\b(WINE|PROSECCO|CHAMPAGNE|MERLOT|SAUVIGNON|SHIRAZ|PINOT|RIESLING|ROSE|ROS\u00c9|MIMOSA)\b/,
  },
  {
    category: 'LIQUOR',
    pattern:
      /\b(VODKA|GIN|WHISKY|WHISKEY|RUM|TEQUILA|LIQUEUR|BOURBON|SCOTCH|BRANDY|APEROL|CAMPARI)\b/,
  },
  { category: 'JUICE', pattern: /\b(JUICE|NECTAR)\b/ },
  { category: 'COFFEE', pattern: /\b(COFFEE|ESPRESSO|LATTE|ROAST)\b/ },
  {
    category: 'SOFT DRINK',
    pattern: /\b(COLA|LEMONADE|SODA|WATER|TONIC|SPRITE|FANTA|ENERGY|SPARKLING)\b/,
  },
  {
    category: 'BAKERY',
    pattern: /\b(BREAD|BUN|BUNS|ROLL|ROLLS|BAGUETTE|CAKE|PASTRY|CROISSANT|MUFFIN|TORTILLA|WRAP)\b/,
  },
  {
    category: 'DAIRY',
    pattern: /\b(MILK|CHEESE|BUTTER|CREAM|YOGHURT|YOGURT|CUSTARD)\b/,
  },
  {
    category: 'CONDIMENTS',
    pattern:
      /\b(SAUCE|KETCHUP|MAYO|MAYONNAISE|MUSTARD|RELISH|DRESSING|SPICE|SPICES|SEASONING|PEPPER|SALT|VINEGAR|OIL|STOCK|PASTE|JAM|HONEY|SYRUP)\b/,
  },
  {
    category: 'PRODUCE',
    pattern:
      /\b(LETTUCE|TOMATO|TOMATOES|POTATO|POTATOES|ONION|ONIONS|CARROT|CARROTS|APPLE|APPLES|BANANA|BANANAS|LEMON|LEMONS|LIME|GARLIC|AVOCADO|CUCUMBER|BROCCOLI|SPINACH|MUSHROOM|MUSHROOMS|HERB|HERBS|BERRIES|STRAWBERRY|ORANGE|ORANGES|CABBAGE|KUMARA|CAPSICUM|ZUCCHINI|PEAS)\b/,
  },
  {
    category: 'PROTEIN',
    pattern:
      /\b(CHICKEN|BEEF|PORK|LAMB|VEAL|BACON|HAM|SAUSAGE|MINCE|STEAK|FISH|SALMON|TUNA|SNAPPER|PRAWN|SHRIMP|EGG|EGGS|TOFU)\b/,
  },
  {
    category: 'DRY GOODS',
    pattern:
      /\b(FLOUR|RICE|PASTA|SUGAR|NOODLE|NOODLES|CEREAL|OAT|OATS|LENTIL|LENTILS|CHICKPEA|CHICKPEAS|CANNED|BEAN|BEANS|COUSCOUS|BAKING)\b/,
  },
  {
    category: 'CLEANING',
    pattern: /\b(CLEANER|DETERGENT|BLEACH|SANITISER|SANITIZER|SOAP|SPRAY|WIPES|DESCALER)\b/,
  },
]

/** Suggest a built-in category name from the invoice description, or null. */
export function suggestCategoryName(description: unknown): string | null {
  const text = String(description ?? '').toUpperCase()
  if (!text.trim()) return null
  for (const rule of CATEGORY_HINT_RULES) {
    if (rule.pattern.test(text)) return rule.category
  }
  return null
}

/**
 * A GTIN barcode from the supplier SKU, or '' when the SKU is not a GTIN
 * (e.g. Bidfood `29208`). A 12-digit UPC-A is normalised to GTIN-13.
 */
export function gtinFromSupplierSku(sku: unknown): string {
  if (typeof sku !== 'string') return ''
  const trimmed = sku.trim()
  if (!trimmed || !isLookupableBarcode(trimmed)) return ''
  const validated = validateBarcode(trimmed)
  return validated.ok ? validated.code : ''
}

export function formatCostPrice(unitPrice: unknown): string {
  if (unitPrice === null || unitPrice === undefined || unitPrice === '') return ''
  const value = typeof unitPrice === 'number' ? unitPrice : Number(unitPrice)
  if (!Number.isFinite(value) || value < 0) return ''
  return value.toFixed(2)
}

export function prefillInvoiceProduct(input: InvoiceLinePrefillInput): InvoiceProductPrefill {
  const description = String(input.description ?? '').replace(/\s+/g, ' ').trim()
  const brand = String(input.brand ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
  const pack = parsePackSize(description)
  return {
    name: composeProductName(description, brand),
    brand,
    categoryHint: suggestCategoryName(description),
    unit: suggestUnit(description),
    storageType: suggestStorageType(description),
    costPrice: formatCostPrice(input.unitPrice),
    barcode: gtinFromSupplierSku(input.supplierSku),
    packHint: pack ? formatPackHint(pack) : null,
    searchQuery: buildAllergenSearchQuery([description, brand].filter(Boolean).join(' ')),
  }
}
