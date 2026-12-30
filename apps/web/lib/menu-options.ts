// Product option groups — the pure, Prisma-free brain shared by the editor,
// the menu builder/preview and the server. Options live on the PRODUCT
// (`MenuItemOptionGroup` → `MenuItemOptionChoice`) so every menu the product is
// on shares the same choices. See MENUS.md.
//
// A choice ADDs a component by default (`action` omitted / 'ADD') or REMOVEs
// one (`action: 'REMOVE'`, which requires a component target). ADD upcharges
// are `priceDelta >= 0`; REMOVE choices may carry a negative delta (e.g. NO
// FRIES −$2). Selection is described with `minSelect`/`maxSelect` (0/1 =
// optional single, 1/1 = required single, 1/3 = choose up to three). At most
// one default choice is allowed when the group is single-select
// (`maxSelect === 1`).

export type OptionQuantityBasis = 'PER_ITEM' | 'PER_COVER'
export type OptionAction = 'ADD' | 'REMOVE'

export interface MenuOptionChoice {
  id?: string
  name: string
  priceDelta: number
  isDefault: boolean
  /** ADD (omitted = ADD) or REMOVE. */
  action?: OptionAction
  sortOrder?: number
  // Optional component target (#461/#467): one of menuItemId / recipeId /
  // inventoryItemId (at most one). `qty` + `uomId` are the stock-item drawdown;
  // `componentQty` multiplies a product/recipe target; `swiftPosCode` is the
  // $0 PLU / instruction key the component is rung through.
  menuItemId?: string
  recipeId?: string
  inventoryItemId?: string
  qty?: number
  uomId?: string
  componentQty?: number
  swiftPosCode?: string
}

export interface MenuOptionGroup {
  id?: string
  name: string
  minSelect: number
  maxSelect: number
  quantityBasis?: OptionQuantityBasis
  sortOrder?: number
  choices: MenuOptionChoice[]
}

function toNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^0-9.+-]/g, '')
    if (!cleaned) return null
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function toInteger(raw: unknown): number | null {
  const n = toNumber(raw)
  return n == null ? null : Math.trunc(n)
}

/** Trim, collapse whitespace and uppercase a group/choice name. */
export function normaliseOptionName(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
}

/** ADD (default) or REMOVE; null/blank/anything else falls back to ADD. */
export function normaliseOptionAction(raw: unknown): OptionAction {
  return String(raw ?? '').trim().toUpperCase() === 'REMOVE' ? 'REMOVE' : 'ADD'
}

function roundMoney(n: number): number {
  const rounded = Math.round(Math.abs(n) * 100) / 100
  if (rounded === 0) return 0
  return n < 0 ? -rounded : rounded
}

/** Round a price delta that may legitimately be negative (REMOVE / snapshot). */
export function normaliseSignedPriceDelta(raw: unknown): number {
  const n = toNumber(raw)
  return n == null ? 0 : roundMoney(n)
}

/**
 * Sanitise a choice's price delta. ADD (the default) is an upcharge only —
 * negative or invalid values become 0. REMOVE may be negative (a discount,
 * e.g. NO FRIES −$2) or zero/positive.
 */
export function normalisePriceDelta(
  raw: unknown,
  action?: OptionAction | string | null,
): number {
  const rounded = normaliseSignedPriceDelta(raw)
  if (normaliseOptionAction(action) === 'REMOVE') return rounded
  return rounded > 0 ? rounded : 0
}

/** PER_ITEM (default) or PER_COVER; anything else falls back to PER_ITEM. */
export function normaliseQuantityBasis(raw: unknown): OptionQuantityBasis {
  return String(raw ?? '').trim().toUpperCase() === 'PER_COVER' ? 'PER_COVER' : 'PER_ITEM'
}

/** Plain-English label for a group's quantity basis. */
export function describeQuantityBasis(raw: unknown): string {
  return normaliseQuantityBasis(raw) === 'PER_COVER'
    ? 'PER COVER — MULTIPLIES BY THE PARENT SOLD QTY (POS) / LINE QTY (LOCAL ORDERS)'
    : 'PER ITEM — ONE PER SET SALE'
}

function cleanId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  return s ? s : undefined
}

function cleanPosCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().toUpperCase()
  return s ? s : undefined
}

/** Optional positive number; blank = unset, unusable input = NaN so validation catches it. */
function optionalQty(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const n = toNumber(raw)
  return n == null ? Number.NaN : n
}

function normaliseChoice(raw: unknown): MenuOptionChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as {
    id?: unknown
    name?: unknown
    priceDelta?: unknown
    delta?: unknown
    upcharge?: unknown
    action?: unknown
    isDefault?: unknown
    menuItemId?: unknown
    recipeId?: unknown
    inventoryItemId?: unknown
    qty?: unknown
    uomId?: unknown
    componentQty?: unknown
    swiftPosCode?: unknown
  }
  const name = normaliseOptionName(c.name)
  if (!name) return null
  const action = normaliseOptionAction(c.action)
  const menuItemId = cleanId(c.menuItemId)
  const recipeId = cleanId(c.recipeId)
  const inventoryItemId = cleanId(c.inventoryItemId)
  const uomId = cleanId(c.uomId)
  const qty = optionalQty(c.qty)
  const componentQty = optionalQty(c.componentQty)
  const swiftPosCode = cleanPosCode(c.swiftPosCode)
  return {
    ...(typeof c.id === 'string' && c.id ? { id: c.id } : {}),
    name,
    priceDelta: normalisePriceDelta(c.priceDelta ?? c.delta ?? c.upcharge, action),
    isDefault: c.isDefault === true,
    // Omit the default ADD action so legacy rows keep their exact shape.
    ...(action === 'REMOVE' ? { action } : {}),
    ...(menuItemId ? { menuItemId } : {}),
    ...(recipeId ? { recipeId } : {}),
    ...(inventoryItemId ? { inventoryItemId } : {}),
    ...(qty !== undefined ? { qty } : {}),
    ...(uomId ? { uomId } : {}),
    ...(componentQty !== undefined ? { componentQty } : {}),
    ...(swiftPosCode ? { swiftPosCode } : {}),
  }
}

/**
 * Sanitise an incoming option-group list. Names are uppercased, ADD price
 * deltas are clamped to non-negative money (REMOVE keeps its signed delta) and
 * sortOrder is the array order. Blank groups/choices and duplicate names (the
 * unique keys) are dropped.
 */
export function normaliseOptionGroups(raw: unknown): MenuOptionGroup[] {
  if (!Array.isArray(raw)) return []
  const groups: MenuOptionGroup[] = []
  const seenGroups = new Set<string>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const g = item as {
      id?: unknown
      name?: unknown
      minSelect?: unknown
      min?: unknown
      maxSelect?: unknown
      max?: unknown
      quantityBasis?: unknown
      choices?: unknown
    }
    const name = normaliseOptionName(g.name)
    if (!name || seenGroups.has(name)) continue
    seenGroups.add(name)

    const choices: MenuOptionChoice[] = []
    const seenChoices = new Set<string>()
    if (Array.isArray(g.choices)) {
      for (const rawChoice of g.choices) {
        const choice = normaliseChoice(rawChoice)
        if (!choice || seenChoices.has(choice.name)) continue
        seenChoices.add(choice.name)
        choices.push({ ...choice, sortOrder: choices.length })
      }
    }

    const min = toInteger(g.minSelect ?? g.min)
    const max = toInteger(g.maxSelect ?? g.max)
    const hasBasis = g.quantityBasis !== undefined && g.quantityBasis !== null && String(g.quantityBasis).trim() !== ''
    groups.push({
      ...(typeof g.id === 'string' && g.id ? { id: g.id } : {}),
      name,
      minSelect: min ?? 0,
      maxSelect: max ?? 1,
      ...(hasBasis ? { quantityBasis: normaliseQuantityBasis(g.quantityBasis) } : {}),
      sortOrder: groups.length,
      choices,
    })
  }

  return groups
}

/** Validate one normalised group. Returns an empty array when valid. */
export function validateOptionGroup(group: MenuOptionGroup): string[] {
  const errors: string[] = []
  const label = group.name ? group.name : 'OPTION GROUP'

  if (!group.name) errors.push('OPTION GROUP NAME IS REQUIRED')
  if (!Number.isInteger(group.minSelect) || group.minSelect < 0) {
    errors.push(`${label} — MIN SELECT MUST BE 0 OR MORE`)
  }
  if (!Number.isInteger(group.maxSelect) || group.maxSelect < 1) {
    errors.push(`${label} — MAX SELECT MUST BE AT LEAST 1`)
  }
  if (group.minSelect > group.maxSelect) {
    errors.push(`${label} — MIN SELECT CANNOT EXCEED MAX SELECT`)
  }
  if (group.choices.length === 0) {
    errors.push(`${label} — ADD AT LEAST ONE CHOICE`)
  } else if (group.maxSelect > group.choices.length) {
    errors.push(`${label} — MAX SELECT CANNOT EXCEED THE NUMBER OF CHOICES`)
  }
  if (
    group.quantityBasis !== undefined &&
    group.quantityBasis !== 'PER_ITEM' &&
    group.quantityBasis !== 'PER_COVER'
  ) {
    errors.push(`${label} — QUANTITY BASIS MUST BE PER ITEM OR PER COVER`)
  }
  for (const choice of group.choices) {
    if (!choice.name) errors.push(`${label} — EVERY CHOICE NEEDS A NAME`)
    const rawAction = choice.action as unknown
    if (rawAction !== undefined && rawAction !== 'ADD' && rawAction !== 'REMOVE') {
      errors.push(`${label} — ${choice.name || 'CHOICE'} ACTION MUST BE ADD OR REMOVE`)
    }
    const action = normaliseOptionAction(choice.action)
    if (!Number.isFinite(choice.priceDelta)) {
      errors.push(`${label} — ${choice.name || 'CHOICE'} PRICE DELTA MUST BE A NUMBER`)
    } else if (action === 'ADD' && choice.priceDelta < 0) {
      errors.push(`${label} — UPCHARGES CANNOT BE NEGATIVE`)
    }
    const targets = [choice.menuItemId, choice.recipeId, choice.inventoryItemId].filter(Boolean)
    if (targets.length > 1) {
      errors.push(`${label} — ${choice.name} CAN ONLY HAVE ONE COMPONENT TARGET (PRODUCT, RECIPE OR STOCK ITEM)`)
    }
    if (action === 'REMOVE' && targets.length === 0) {
      errors.push(
        `${label} — ${choice.name || 'CHOICE'} — REMOVE CHOICES NEED A COMPONENT TARGET (PRODUCT, RECIPE OR STOCK ITEM)`,
      )
    }
    if (choice.qty !== undefined && (!Number.isFinite(choice.qty) || choice.qty <= 0)) {
      errors.push(`${label} — ${choice.name} QTY MUST BE GREATER THAN 0`)
    }
    if (
      choice.componentQty !== undefined &&
      (!Number.isFinite(choice.componentQty) || choice.componentQty <= 0)
    ) {
      errors.push(`${label} — ${choice.name} COMPONENT QTY MUST BE GREATER THAN 0`)
    }
  }
  if (group.maxSelect === 1 && group.choices.filter((c) => c.isDefault).length > 1) {
    errors.push(`${label} — ONLY ONE DEFAULT CHOICE IS ALLOWED`)
  }

  return errors
}

/** Validate every group, flattened into one error list. */
export function validateOptionGroups(groups: MenuOptionGroup[]): string[] {
  return groups.flatMap(validateOptionGroup)
}

/** "OPTIONAL" / "CHOOSE 1" / "CHOOSE 1–2" / "UP TO 3" — the selection rule. */
export function describeOptionRule(group: { minSelect: number; maxSelect: number }): string {
  if (group.minSelect === 0 && group.maxSelect === 1) return 'OPTIONAL'
  if (group.minSelect === group.maxSelect) return `CHOOSE ${group.maxSelect}`
  if (group.minSelect === 0) return `UP TO ${group.maxSelect}`
  return `CHOOSE ${group.minSelect}–${group.maxSelect}`
}

/** "SIDE (CHOOSE 1)" — the group heading used in the preview/editor. */
export function describeOptionGroup(group: { name: string; minSelect: number; maxSelect: number }): string {
  return `${group.name || 'UNTITLED'} (${describeOptionRule(group)})`
}

/** "+$3.00" for an upcharge, "-$2.00" for a discount, "$0.00" when included. */
export function formatPriceDelta(delta: number): string {
  const n = Number(delta)
  const value = Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
  if (value < 0) return `-$${Math.abs(value).toFixed(2)}`
  const sign = value > 0 ? '+' : ''
  return `${sign}$${value.toFixed(2)}`
}

/** "FRIES $0.00 · SALAD $0.00 · FRIES + SALAD +$3.00" for a preview row. */
export function summariseOptionChoices(group: { choices: MenuOptionChoice[] }): string {
  return group.choices.map((c) => `${c.name} ${formatPriceDelta(c.priceDelta)}`).join(' · ')
}

/** The pre-selected choice in a group, if the author marked one. */
export function defaultOptionChoice<T extends { choices: MenuOptionChoice[] }>(group: T): MenuOptionChoice | null {
  return group.choices.find((c) => c.isDefault) ?? null
}

// ── Parent-context option code resolution (#666 Phase 3) ─────────────────

export interface OptionCodeChoiceInput {
  id?: string | null
  name: string
  swiftPosCode?: string | null
  action?: string | null
  priceDelta?: number | null
  deletedAt?: Date | string | null
}

export interface OptionCodeGroupInput {
  id?: string | null
  name: string
  deletedAt?: Date | string | null
  choices?: readonly OptionCodeChoiceInput[] | null
}

/** The parent product context a SwiftPOS code is interpreted against. */
export interface OptionCodeParent {
  id: string
  name?: string | null
  swiftPosId?: string | null
  optionGroups?: readonly OptionCodeGroupInput[] | null
}

export interface OptionCodeMatch {
  parentId: string
  parentName?: string
  code: string
  groupId?: string
  groupName: string
  choiceId?: string
  choiceName: string
  action: OptionAction
  priceDelta: number
}

export type OptionCodeResolution =
  | { kind: 'PARENT'; parentId: string; parentName?: string; code: string }
  | ({ kind: 'OPTION' } & OptionCodeMatch)
  | { kind: 'AMBIGUOUS'; parentId: string; code: string; matches: OptionCodeMatch[] }
  | { kind: 'NONE'; parentId: string; code: string }

function normaliseCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase()
}

/**
 * Resolve a SwiftPOS code in the context of one parent product (#666 Phase 3).
 *
 * Option codes (`MenuItemOptionChoice.swiftPosCode`) and the parent's own
 * `swiftPosId` are interpreted per parent: the same code under another
 * product resolves independently. Precedence:
 *  - one live choice under the parent matches → `OPTION` (carrying `action`),
 *  - several live choices share the code → `AMBIGUOUS` (never guessed),
 *  - the parent's own `swiftPosId` matches → `PARENT`,
 *  - otherwise → `NONE`.
 */
export function resolveOptionCode(parent: OptionCodeParent, rawCode: unknown): OptionCodeResolution {
  const code = normaliseCode(rawCode)
  const parentId = parent.id
  const parentName =
    typeof parent.name === 'string' && parent.name.trim() ? normaliseOptionName(parent.name) : undefined
  if (!code) return { kind: 'NONE', parentId, code }

  const matches: OptionCodeMatch[] = []
  for (const group of parent.optionGroups ?? []) {
    if (group.deletedAt) continue
    for (const choice of group.choices ?? []) {
      if (choice.deletedAt) continue
      if (normaliseCode(choice.swiftPosCode) !== code) continue
      const action = normaliseOptionAction(choice.action)
      matches.push({
        parentId,
        ...(parentName ? { parentName } : {}),
        code,
        ...(typeof group.id === 'string' && group.id ? { groupId: group.id } : {}),
        groupName: normaliseOptionName(group.name),
        ...(typeof choice.id === 'string' && choice.id ? { choiceId: choice.id } : {}),
        choiceName: normaliseOptionName(choice.name),
        action,
        priceDelta: normalisePriceDelta(choice.priceDelta, action),
      })
    }
  }

  if (matches.length === 1) return { kind: 'OPTION', ...matches[0] }
  if (matches.length > 1) return { kind: 'AMBIGUOUS', parentId, code, matches }

  if (normaliseCode(parent.swiftPosId) === code) {
    return { kind: 'PARENT', parentId, ...(parentName ? { parentName } : {}), code }
  }
  return { kind: 'NONE', parentId, code }
}
