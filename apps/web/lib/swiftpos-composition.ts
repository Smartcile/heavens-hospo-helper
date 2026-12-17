// SwiftPOS sales composition rollup (#461, PR 2) — pure and Prisma-free.
//
// Groups matched product-sales rows under a parent set-menu product: the
// parent's own qty/gross/net are left exactly as sold, and a component choice
// (child product by item id, or a choice's $0 POS code) is nested under it as
// attributed vs standalone quantity. Nothing is summed into the parent, so a
// $0 component row can never be double-counted; component qty beyond what the
// parent sales explain is flagged as STANDALONE. Computed on request from the
// product sales report — never persisted.

import type { MatchedSale } from './swiftpos'

export type CompositionQuantityBasis = 'PER_ITEM' | 'PER_COVER'

export interface CompositionChoiceInput {
  id: string
  name: string
  menuItemId: string | null
  swiftPosCode: string | null
  componentQty: number | null
}

export interface CompositionGroupInput {
  id: string
  name: string
  minSelect: number
  maxSelect: number
  quantityBasis: string | null
  choices: readonly CompositionChoiceInput[]
}

export interface CompositionProductInput {
  id: string
  name: string
  swiftPosId: string | null
  optionGroups?: readonly CompositionGroupInput[] | null
}

export interface CompositionComponentRollup {
  choiceId: string
  choiceName: string
  targetItemId: string | null
  targetName: string | null
  targetCode: string | null
  basis: CompositionQuantityBasis
  componentQty: number
  /** Matched sales units of the component for the range. */
  rungQty: number
  gross: number
  net: number
  /** Parent sold qty × componentQty (per `basis`). */
  expectedQty: number
  /** Nested under the parent — never added to the parent's totals. */
  attributedQty: number
  /** Rung beyond the parent's expected quantity (sold standalone / shared). */
  standaloneQty: number
  standalone: boolean
  /** The same component target appears under more than one parent product. */
  shared: boolean
  /** Several local products carry the component's SwiftPOS code. */
  ambiguous: boolean
}

export interface CompositionChoiceGroupRollup {
  groupId: string
  groupName: string
  basis: CompositionQuantityBasis
  minSelect: number
  maxSelect: number
  choices: CompositionComponentRollup[]
}

export interface CompositionGroupRollup {
  parentItemId: string
  parentName: string
  parentSwiftPosId: string | null
  parentQty: number
  parentGross: number
  parentNet: number
  groups: CompositionChoiceGroupRollup[]
  caveats: string[]
}

export interface CompositionUnmatchedComponent {
  parentName: string
  choiceName: string
  code: string | null
}

export interface SalesCompositionRollup {
  groups: CompositionGroupRollup[]
  unmatchedComponents: CompositionUnmatchedComponent[]
  caveats: string[]
  complete: boolean
}

export interface CompositionRollupFlags {
  partial?: boolean
  truncated?: boolean
  ambiguousCodes?: readonly string[]
}

interface SaleTotals {
  qty: number
  gross: number
  net: number
}

function emptyTotals(): SaleTotals {
  return { qty: 0, gross: 0, net: 0 }
}

function addTotals(target: SaleTotals, qty: number, gross: number, net: number): void {
  target.qty += Number(qty) || 0
  target.gross += Number(gross) || 0
  target.net += Number(net) || 0
}

function round3(n: number): number {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

function basisOf(raw: string | null | undefined): CompositionQuantityBasis {
  return String(raw ?? '').trim().toUpperCase() === 'PER_COVER' ? 'PER_COVER' : 'PER_ITEM'
}

function componentScale(raw: number | null | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 1
}

function codeKey(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim().toUpperCase()
  return s || null
}

/**
 * Roll up matched product-sales rows under each parent product's composition
 * choices. Pure: pass local product definitions (with option groups/choices)
 * and the matched sale rows from the same report.
 */
export function rollupSalesComposition(
  matched: readonly MatchedSale[],
  products: readonly CompositionProductInput[],
  flags: CompositionRollupFlags = {},
): SalesCompositionRollup {
  const byItem = new Map<string, SaleTotals>()
  const byCode = new Map<string, SaleTotals>()
  const itemNameByCode = new Map<string, string | null>()

  for (const sale of matched) {
    if (sale.itemId) {
      const totals = byItem.get(sale.itemId) ?? emptyTotals()
      addTotals(totals, sale.qty, sale.gross, sale.net)
      byItem.set(sale.itemId, totals)
    }
    const key = codeKey(sale.inventoryCode)
    if (key) {
      const totals = byCode.get(key) ?? emptyTotals()
      addTotals(totals, sale.qty, sale.gross, sale.net)
      byCode.set(key, totals)
      if (!itemNameByCode.has(key)) itemNameByCode.set(key, sale.itemName ?? null)
    }
  }

  const productById = new Map(products.map((p) => [p.id, p]))
  const ambiguousCodes = new Set(
    (flags.ambiguousCodes ?? []).map((code) => codeKey(code)).filter((code): code is string => !!code),
  )

  // Count which distinct parents reference each component target so a shared
  // component is flagged rather than silently split.
  const parentsByTarget = new Map<string, Set<string>>()
  const targetKeyOf = (choice: CompositionChoiceInput): string | null => {
    if (choice.menuItemId) return `item:${choice.menuItemId}`
    const code = codeKey(choice.swiftPosCode)
    return code ? `code:${code}` : null
  }
  for (const parent of products) {
    for (const group of parent.optionGroups ?? []) {
      for (const choice of group.choices) {
        if (!choice.menuItemId && !codeKey(choice.swiftPosCode)) continue
        const key = targetKeyOf(choice)
        if (!key) continue
        const set = parentsByTarget.get(key) ?? new Set<string>()
        set.add(parent.id)
        parentsByTarget.set(key, set)
      }
    }
  }

  const groups: CompositionGroupRollup[] = []
  const unmatchedComponents: CompositionUnmatchedComponent[] = []
  const globalCaveats: string[] = []
  if (flags.partial) {
    globalCaveats.push('SWIFTPOS REPORT IS PARTIAL — COMPONENT QUANTITIES MAY BE INCOMPLETE')
  }
  if (flags.truncated) {
    globalCaveats.push('SWIFTPOS REPORT IS TRUNCATED — COMPONENT QUANTITIES MAY BE CUT SHORT')
  }

  for (const parent of products) {
    const parentGroups: CompositionChoiceGroupRollup[] = []
    const groupCaveats: string[] = []
    const parentTotals = byItem.get(parent.id) ?? emptyTotals()

    for (const group of parent.optionGroups ?? []) {
      const basis = basisOf(group.quantityBasis)
      const choiceRows: CompositionComponentRollup[] = []

      for (const choice of group.choices) {
        const hasCode = !!codeKey(choice.swiftPosCode)
        if (!choice.menuItemId && !hasCode) continue

        const componentQty = componentScale(choice.componentQty)
        const targetKey = targetKeyOf(choice)
        const shared = targetKey ? (parentsByTarget.get(targetKey)?.size ?? 0) > 1 : false

        let targetItemId: string | null = null
        let targetName: string | null = null
        let targetCode: string | null = null
        let totals = emptyTotals()

        if (choice.menuItemId) {
          targetItemId = choice.menuItemId
          const child = productById.get(choice.menuItemId)
          targetName = child?.name ?? null
          targetCode = codeKey(child?.swiftPosId) ?? codeKey(choice.swiftPosCode)
          totals = byItem.get(choice.menuItemId) ?? emptyTotals()
        } else {
          targetCode = codeKey(choice.swiftPosCode)
          targetName = targetCode ? itemNameByCode.get(targetCode) ?? null : null
          totals = targetCode ? byCode.get(targetCode) ?? emptyTotals() : emptyTotals()
        }

        if (!targetCode) {
          unmatchedComponents.push({
            parentName: parent.name,
            choiceName: choice.name,
            code: null,
          })
        }

        const ambiguous = !!targetCode && ambiguousCodes.has(targetCode)
        const rungQty = round3(totals.qty)
        const expectedQty = round3((parentTotals.qty || 0) * componentQty)
        const attributedQty = parentTotals.qty > 0 ? round3(Math.min(rungQty, expectedQty)) : 0
        const standaloneQty = round3(Math.max(0, rungQty - attributedQty))
        const standalone = standaloneQty > 0

        choiceRows.push({
          choiceId: choice.id,
          choiceName: choice.name,
          targetItemId,
          targetName,
          targetCode,
          basis,
          componentQty,
          rungQty,
          gross: round3(totals.gross),
          net: round3(totals.net),
          expectedQty,
          attributedQty,
          standaloneQty,
          standalone,
          shared,
          ambiguous,
        })

        if (ambiguous && targetCode) {
          groupCaveats.push(
            `CODE ${targetCode} IS SHARED BY SEVERAL PRODUCTS — COMPONENT ATTRIBUTION IS AMBIGUOUS`,
          )
        }
        if (shared) {
          groupCaveats.push(
            `${choice.name} APPEARS UNDER MULTIPLE SET MENUS — ITS RUNG QTY IS NOT SPLIT BETWEEN THEM`,
          )
        }
        if (standalone) {
          groupCaveats.push(
            `${choice.name}${targetName ? ` (${targetName})` : ''} RUNG ${rungQty} VS ${expectedQty} EXPECTED — ${standaloneQty} SOLD STANDALONE`,
          )
        }
      }

      if (choiceRows.length > 0) {
        parentGroups.push({
          groupId: group.id,
          groupName: group.name,
          basis,
          minSelect: group.minSelect,
          maxSelect: group.maxSelect,
          choices: choiceRows,
        })
      }
    }

    if (parentGroups.length === 0) continue
    const anyComponentSales = parentGroups.some((g) => g.choices.some((c) => c.rungQty > 0))
    if (!(parentTotals.qty > 0) && !anyComponentSales) continue

    groups.push({
      parentItemId: parent.id,
      parentName: parent.name,
      parentSwiftPosId: codeKey(parent.swiftPosId),
      parentQty: round3(parentTotals.qty),
      parentGross: round3(parentTotals.gross),
      parentNet: round3(parentTotals.net),
      groups: parentGroups,
      caveats: [...new Set(groupCaveats)],
    })
  }

  return {
    groups,
    unmatchedComponents,
    caveats: globalCaveats,
    complete: !flags.partial && !flags.truncated,
  }
}
