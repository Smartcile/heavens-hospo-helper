// Pure prefill + validation helpers for creating a local product or recipe
// from a SwiftPOS menu-links row. No Prisma, no network — shared by the two
// create modals and the create routes. See MENUS.md §8.

import { normaliseImportKey } from '@/lib/import/similarity'
import {
  normaliseImportPrice,
  suggestLocalName,
} from '@/lib/swiftpos-import-planner'
import {
  codeConflictMessage,
  findCodeHolder,
} from '@/lib/swiftpos-link-planner'
import type { MenuItemRef } from '@/lib/swiftpos-products'

export const MENU_ITEM_NAME_EXISTS_MESSAGE =
  'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD'
export const RECIPE_NAME_EXISTS_MESSAGE = 'A RECIPE WITH THIS NAME ALREADY EXISTS'

export interface SwiftPosCreateSourceRow {
  inventoryCode: string
  description?: string | null
  price?: number | string | null
}

export interface ProductCreatePrefill {
  swiftPosId: string
  name: string
  price: number
  description: string
  shortDescription: string
  dietaryInfo: string
  recipeId: string
  imageUrl: string | null
  isVariable: boolean
  variations: { name: string; price: string }[]
}

export interface RecipeCreatePrefill {
  swiftPosId: string
  name: string
  price: number
  yieldQty: number
  instructions: string
  prepTime: number | null
  shortDescription: string
}

/** Local name / price prefilled from a SwiftPOS product row. */
export function prefillProductFromSwiftPosRow(
  row: SwiftPosCreateSourceRow,
): ProductCreatePrefill {
  return {
    swiftPosId: String(row.inventoryCode ?? '').trim(),
    name: suggestLocalName(row),
    price: normaliseImportPrice(row.price),
    description: '',
    shortDescription: '',
    dietaryInfo: '',
    recipeId: '',
    imageUrl: null,
    isVariable: false,
    variations: [],
  }
}

/** Recipe form prefilled from a SwiftPOS product row (yield defaults to 1). */
export function prefillRecipeFromSwiftPosRow(
  row: SwiftPosCreateSourceRow,
): RecipeCreatePrefill {
  return {
    swiftPosId: String(row.inventoryCode ?? '').trim(),
    name: suggestLocalName(row),
    price: normaliseImportPrice(row.price),
    yieldQty: 1,
    instructions: '',
    prepTime: null,
    shortDescription: '',
  }
}

export interface SwiftPosCreateUomRef {
  id: string
  name: string
  baseUnit: string
  conversionRatio: number
  kind?: string | null
}

export interface SwiftPosCreatePantryRef {
  id: string
  name: string
  densityGramsPerMl?: number | null
  weightPerUnitGrams?: number | null
  notes?: string | null
}

export interface SwiftPosCreateRecipeRef {
  id: string
  name: string
  yieldUnit?: { kind: string | null } | null
}

export interface ProductCreateInput {
  name?: unknown
  price?: unknown
  swiftPosId?: unknown
}

export interface ProductCreateValidationContext {
  menuItems: Pick<MenuItemRef, 'id' | 'name' | 'swiftPosId'>[]
}

export interface RecipeCreateLineInput {
  qty?: unknown
  uomId?: unknown
  inventoryItemId?: string | null
  childRecipeId?: string | null
  ingredientReferenceId?: string | null
}

export interface RecipeCreateInput extends ProductCreateInput {
  yieldQty?: unknown
  yieldUnitId?: unknown
  prepTime?: unknown
  lineItems?: RecipeCreateLineInput[]
}

export interface RecipeCreateValidationContext extends ProductCreateValidationContext {
  recipes: { id: string; name: string }[]
  uoms?: SwiftPosCreateUomRef[]
  /** True in the create modal — a blank yield unit is not allowed there. */
  requireYieldUnit?: boolean
}

export type CreateValidationCode =
  | 'NAME_REQUIRED'
  | 'INVALID_PRICE'
  | 'CODE_REQUIRED'
  | 'CODE_TAKEN'
  | 'MENU_ITEM_NAME_EXISTS'
  | 'RECIPE_NAME_EXISTS'
  | 'INVALID_YIELD_QTY'
  | 'YIELD_UNIT_REQUIRED'
  | 'INVALID_YIELD_UNIT'
  | 'INVALID_PREP_TIME'
  | 'LINE_QTY'
  | 'LINE_UOM'
  | 'LINE_TARGET'

export interface CreateValidationIssue {
  code: CreateValidationCode
  message: string
  lineIndex?: number
}

export interface CreateValidationResult {
  ok: boolean
  errors: string[]
  issues: CreateValidationIssue[]
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Strict numeric parse — null for blank, non-numeric or non-finite input. */
export function parseCreateNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** A price must be a finite number ≥ 0 (blank / NaN / negative is invalid). */
export function parseCreatePrice(value: unknown): number | null {
  const n = parseCreateNumber(value)
  return n != null && n >= 0 ? n : null
}

function result(issues: CreateValidationIssue[]): CreateValidationResult {
  return {
    ok: issues.length === 0,
    errors: issues.map((issue) => issue.message),
    issues,
  }
}

/**
 * Validate a create-product request: name, non-negative price, SwiftPOS code
 * taken check and duplicate local product name (import parity).
 */
export function validateProductCreate(
  input: ProductCreateInput,
  ctx: ProductCreateValidationContext,
): CreateValidationResult {
  const issues: CreateValidationIssue[] = []
  const menuItems = ctx.menuItems ?? []

  const nameKey = normaliseImportKey(input.name)
  if (!nameKey) {
    issues.push({ code: 'NAME_REQUIRED', message: 'LOCAL NAME REQUIRED' })
  }

  if (parseCreatePrice(input.price) === null) {
    issues.push({
      code: 'INVALID_PRICE',
      message: 'PRICE MUST BE A NUMBER 0 OR MORE',
    })
  }

  const code = trimString(input.swiftPosId)
  if (!code) {
    issues.push({ code: 'CODE_REQUIRED', message: 'SWIFTPOS CODE REQUIRED' })
  } else {
    const holder = findCodeHolder(menuItems, null, code)
    if (holder) {
      issues.push({ code: 'CODE_TAKEN', message: codeConflictMessage(holder.name, code) })
    }
  }

  if (nameKey) {
    const duplicate = menuItems.find((item) => normaliseImportKey(item.name) === nameKey)
    if (duplicate) {
      issues.push({ code: 'MENU_ITEM_NAME_EXISTS', message: MENU_ITEM_NAME_EXISTS_MESSAGE })
    }
  }

  return result(issues)
}

/**
 * Validate a create-recipe request: everything a product needs plus yield,
 * recipe-name uniqueness, prep time and ingredient line completeness.
 */
export function validateRecipeCreate(
  input: RecipeCreateInput,
  ctx: RecipeCreateValidationContext,
): CreateValidationResult {
  const issues: CreateValidationIssue[] = [...validateProductCreate(input, ctx).issues]
  const nameKey = normaliseImportKey(input.name)

  if (nameKey && ctx.recipes) {
    const duplicateRecipe = ctx.recipes.find((r) => normaliseImportKey(r.name) === nameKey)
    if (duplicateRecipe) {
      issues.push({ code: 'RECIPE_NAME_EXISTS', message: RECIPE_NAME_EXISTS_MESSAGE })
    }
  }

  const yieldQty = parseCreateNumber(input.yieldQty)
  if (yieldQty === null || yieldQty <= 0) {
    issues.push({ code: 'INVALID_YIELD_QTY', message: 'YIELD QTY MUST BE GREATER THAN 0' })
  }

  const yieldUnitId = trimString(input.yieldUnitId)
  if (!yieldUnitId) {
    if (ctx.requireYieldUnit === true) {
      issues.push({ code: 'YIELD_UNIT_REQUIRED', message: 'YIELD UNIT REQUIRED' })
    }
  } else if (ctx.uoms && !ctx.uoms.some((u) => u.id === yieldUnitId)) {
    issues.push({ code: 'INVALID_YIELD_UNIT', message: 'INVALID YIELD UNIT' })
  }

  if (
    input.prepTime !== undefined &&
    input.prepTime !== null &&
    String(input.prepTime).trim() !== ''
  ) {
    const prep = parseCreateNumber(input.prepTime)
    if (prep === null || !Number.isInteger(prep) || prep < 0) {
      issues.push({
        code: 'INVALID_PREP_TIME',
        message: 'PREP TIME MUST BE A WHOLE NUMBER OF MINUTES',
      })
    }
  }

  const lines = Array.isArray(input.lineItems) ? input.lineItems : []
  lines.forEach((line, index) => {
    const label = `LINE ${index + 1}`
    const qty = parseCreateNumber(line?.qty)
    if (qty === null || qty <= 0) {
      issues.push({
        code: 'LINE_QTY',
        message: `${label}: QTY MUST BE GREATER THAN 0`,
        lineIndex: index,
      })
    }
    const uomId = trimString(line?.uomId)
    if (!uomId) {
      issues.push({
        code: 'LINE_UOM',
        message: `${label}: UNIT REQUIRED`,
        lineIndex: index,
      })
    } else if (ctx.uoms && !ctx.uoms.some((u) => u.id === uomId)) {
      issues.push({
        code: 'LINE_UOM',
        message: `${label}: INVALID UNIT`,
        lineIndex: index,
      })
    }
    const targets = [line?.inventoryItemId, line?.childRecipeId, line?.ingredientReferenceId].filter(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    )
    if (targets.length !== 1) {
      issues.push({
        code: 'LINE_TARGET',
        message: `${label}: CHOOSE ONE INGREDIENT, RECIPE OR PANTRY ITEM`,
        lineIndex: index,
      })
    }
  })

  return result(issues)
}
