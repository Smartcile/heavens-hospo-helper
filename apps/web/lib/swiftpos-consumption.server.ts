// Stock drawdown from SwiftPOS sales — the consumption step.
//
// A sale code matches either the product (`MenuItem.swiftPosId`) or one of its
// serving options (`MenuItemServe.swiftPosId`, #666 Phase 5). A product-code
// match expands every serve of the product; a serve-code match draws **only
// that serve**. A code claimed by more than one product/serve is reported and
// never drawn.
//
// Each matched serve is drawn as: a MADE serve explodes its recipe via the
// made-stock-aware `explodeRecipeForDrawdown` (lib/inventory-engine.ts — a
// stocked recipe draws its backing stock item in yield units and reports
// short/unknown on-hand warnings instead of exploding); a POURED / DRAUGHT /
// BOTTLED / WINE serve draws `qty × serve.qty` of its stock item. Everything is
// canonicalised the same way explodeRecipe is (grams when the item has density /
// unit weight, else base units) so the totals agree with recipe costing.
//
// Modifier / instruction rows (#667): an unmatched sale code owned by exactly
// one live option choice draws that choice through the shared
// `loadChoiceDrawdowns` + `choiceDrawdownMap` helpers (stock, recipe and
// child-product targets coherently with local orders, including signed REMOVE
// choices). A code claimed by more than one choice or colliding with a product
// code is reported, never guessed. A parent sale never expands its option
// groups (no double draw).
//
// Prisma-backed — never import from a client component. See MENUS.md §8.

import { prisma } from '@hospo-ops/db'
import { explodeRecipeForDrawdown } from '@/lib/inventory-engine'
import { canonicalQty, type ItemLike, type UomLike } from '@/lib/unit-convert'
import { matchSalesToItems, type SwiftPosSale } from '@/lib/swiftpos'
import {
  buildOptionCodeOwnership,
  resolveOptionCode,
  type OptionCodeParent,
} from '@/lib/menu-options'
import { choiceDrawdownMap } from '@/lib/order-drawdown'
import { loadChoiceDrawdowns } from '@/lib/order-drawdown.server'

export interface DrawdownRow {
  inventoryItemId: string
  name: string
  /** Required quantity in `unit`. */
  qty: number
  unit: 'G' | 'KG' | 'BASE'
  /** On-hand (physical count). */
  currentQty: number
  /** currentQty − qty (negative = would go short). BASE-unit items only. */
  variance: number | null
}

export interface ConsumptionResult {
  matchedQty: number
  totalQty: number
  unmatched: SwiftPosSale[]
  drawdown: DrawdownRow[]
  /** Products/serves/options that could not be expanded or attributed. */
  errors: string[]
}

function normaliseCode(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toUpperCase()
}

export async function computeSwiftPosConsumption(
  venueId: string,
  sales: SwiftPosSale[],
): Promise<ConsumptionResult> {
  const items = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      swiftPosId: true,
      serves: {
        where: { deletedAt: null },
        select: {
          id: true,
          label: true,
          swiftPosId: true,
          recipeId: true,
          inventoryItemId: true,
          qty: true,
          uom: { select: { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true } },
          inventoryItem: { select: { id: true, densityGramsPerMl: true, weightPerUnitGrams: true } },
        },
      },
      // Option choices resolve modifier/instruction rows to their parent
      // product; drawdown details are loaded only for the matched choice ids.
      optionGroups: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          name: true,
          choices: {
            where: { deletedAt: null },
            orderBy: { sortOrder: 'asc' },
            select: { id: true, name: true, swiftPosCode: true },
          },
        },
      },
    },
  })

  const optionParents: OptionCodeParent[] = items.map((item) => ({
    id: item.id,
    name: item.name,
    swiftPosId: item.swiftPosId,
    optionGroups: (item.optionGroups ?? []).map((group) => ({
      id: group.id,
      name: group.name,
      choices: (group.choices ?? []).map((choice) => ({
        id: choice.id,
        name: choice.name,
        swiftPosCode: choice.swiftPosCode,
      })),
    })),
  }))
  const ownershipByCode = buildOptionCodeOwnership(optionParents)

  const match = matchSalesToItems(sales, items)
  const byId = new Map(items.map((i) => [i.id, i]))
  const tally = new Map<string, number>()
  const errors: string[] = []
  const reportedCollisions = new Set<string>()

  // A code carried by several products/serves is never guessed: the sale stays
  // out of the drawdown and is reported so the mapping can be fixed.
  for (const ambiguous of match.ambiguous) {
    const serveCount = ambiguous.candidates.filter((candidate) => candidate.serveId).length
    const productCount = ambiguous.candidates.length - serveCount
    const message =
      productCount > 0 && serveCount > 0
        ? `${productCount} PRODUCT${productCount === 1 ? '' : 'S'} AND ${serveCount} SERVE${
            serveCount === 1 ? '' : 'S'
          } SHARE THIS SWIFTPOS CODE`
        : serveCount > 0
          ? `${serveCount} SERVES SHARE THIS SWIFTPOS CODE`
          : `${productCount} PRODUCTS SHARE THIS SWIFTPOS CODE`
    errors.push(`${ambiguous.sale.inventoryCode} — ${message} (NOT DRAWN DOWN)`)
  }

  for (const sale of match.matched) {
    const item = sale.itemId ? byId.get(sale.itemId) : null
    if (!item) continue
    // An exact product/serve match keeps its drawdown path. If an option choice
    // also claims the same code, report the collision (the option is never drawn).
    const owners = ownershipByCode.get(normaliseCode(sale.inventoryCode))
    if (owners && owners.owners.some((owner) => owner.kind === 'CHOICE')) {
      const key = normaliseCode(sale.inventoryCode)
      if (!reportedCollisions.has(key)) {
        reportedCollisions.add(key)
        errors.push(
          `${sale.inventoryCode} — OPTION CODE COLLIDES WITH A PRODUCT SWIFTPOS CODE (OPTION NOT DRAWN DOWN)`,
        )
      }
    }
    const allServes = item.serves ?? []
    if (allServes.length === 0) {
      errors.push(`${item.name} — NO SERVES (nothing to consume)`)
      continue
    }
    // A serve-code match draws only that serve; a product-code match expands
    // every serve (the pre-Phase-5 behaviour).
    let serves = allServes
    if (sale.serveId) {
      const matchedServe = allServes.filter((s) => s.id === sale.serveId)
      if (matchedServe.length === 0) {
        errors.push(`${item.name} — MATCHED SERVE NOT FOUND (NOTHING TO CONSUME)`)
        continue
      }
      serves = matchedServe
    }
    for (const s of serves) {
      const draws = sale.qty * (s.qty || 1)
      if (s.inventoryItemId && s.uom) {
        const add = canonicalQty(draws, s.uom as unknown as UomLike, s.inventoryItem as ItemLike | null)
        tally.set(s.inventoryItemId, (tally.get(s.inventoryItemId) ?? 0) + add)
      } else if (s.recipeId) {
        try {
          const sub = await explodeRecipeForDrawdown(s.recipeId, draws, prisma)
          for (const [id, q] of sub.quantities) tally.set(id, (tally.get(id) ?? 0) + q)
          for (const warning of sub.warnings) errors.push(`${item.name} — ${warning.message}`)
        } catch (e) {
          errors.push(`${item.name} — ${(e as Error).message}`)
        }
      } else {
        errors.push(`${item.name} — A SERVE HAS NO TARGET`)
      }
    }
  }

  // Unmatched rows: resolve the code to exactly one live option choice.
  const optionSales = new Map<string, SwiftPosSale[]>()
  const unmatchedSales: SwiftPosSale[] = []
  for (const sale of match.unmatched) {
    const code = normaliseCode(sale.inventoryCode)
    let choiceId: string | null = null
    let conflict: string | null = null
    let parentResolved = false

    // SwiftDOSnet #109 parent context (when the feed exposes it): resolve the
    // option code inside the actual parent product instead of guessing.
    const parentCode = normaliseCode(sale.parentInventoryCode)
    if (parentCode) {
      const parents = optionParents.filter((parent) => normaliseCode(parent.swiftPosId) === parentCode)
      if (parents.length === 1) {
        parentResolved = true
        const resolution = resolveOptionCode(parents[0], sale.inventoryCode)
        if (resolution.kind === 'OPTION' && resolution.choiceId) {
          choiceId = resolution.choiceId
        } else if (resolution.kind === 'AMBIGUOUS') {
          conflict = `${sale.inventoryCode} — ${resolution.matches.length} OPTION CHOICES SHARE THIS SWIFTPOS CODE ON ${parentCode} (NOT DRAWN DOWN)`
        }
      } else if (parents.length > 1) {
        parentResolved = true
        conflict = `${sale.inventoryCode} — ${parents.length} PRODUCTS SHARE THE PARENT CODE ${parentCode} (NOT DRAWN DOWN)`
      }
    }

    if (!choiceId && !conflict && !parentResolved) {
      const ownership = ownershipByCode.get(code)
      if (ownership && ownership.owners.length > 1) {
        const productOwners = ownership.owners.filter((owner) => owner.kind === 'PRODUCT')
        const choiceOwners = ownership.owners.filter((owner) => owner.kind === 'CHOICE')
        if (productOwners.length > 0 && choiceOwners.length > 0) {
          conflict = `${sale.inventoryCode} — OPTION CODE COLLIDES WITH A PRODUCT SWIFTPOS CODE (NOT DRAWN DOWN)`
        } else if (choiceOwners.length > 1 && productOwners.length === 0) {
          conflict = `${sale.inventoryCode} — ${choiceOwners.length} OPTION CHOICES SHARE THIS SWIFTPOS CODE (NOT DRAWN DOWN)`
        } else {
          conflict = `${sale.inventoryCode} — ${ownership.owners.length} PRODUCTS OR OPTIONS SHARE THIS SWIFTPOS CODE (NOT DRAWN DOWN)`
        }
      } else if (
        ownership &&
        ownership.owners.length === 1 &&
        ownership.owners[0].kind === 'CHOICE' &&
        ownership.owners[0].choiceId
      ) {
        choiceId = ownership.owners[0].choiceId
      }
    }

    if (choiceId) {
      const list = optionSales.get(choiceId) ?? []
      list.push(sale)
      optionSales.set(choiceId, list)
      continue
    }
    if (conflict) {
      errors.push(conflict)
      continue
    }
    if (sale.instruction) {
      errors.push(
        `${sale.inventoryCode} — INSTRUCTION LINE HAS NO MATCHED OPTION CHOICE (NOT DRAWN DOWN)`,
      )
      continue
    }
    unmatchedSales.push(sale)
  }

  if (optionSales.size > 0) {
    const drawdowns = await loadChoiceDrawdowns([...optionSales.keys()])
    for (const [choiceId, salesForChoice] of optionSales) {
      const choice = drawdowns.get(choiceId)
      if (!choice) {
        for (const sale of salesForChoice) {
          errors.push(`${sale.inventoryCode} — OPTION CHOICE NO LONGER EXISTS (NOT DRAWN DOWN)`)
        }
        continue
      }
      const choiceName = choice.name?.trim() ? choice.name.trim().toUpperCase() : choiceId
      for (const sale of salesForChoice) {
        const drawn = choiceDrawdownMap(choice, sale.qty)
        if (choice.warning) {
          errors.push(`${sale.inventoryCode} — ${choice.warning}`)
        } else if (drawn.size === 0) {
          errors.push(
            `${sale.inventoryCode} — OPTION ${choiceName} HAS NO STOCK TARGET (NOTHING TO CONSUME)`,
          )
        }
        // choiceDrawdownMap is signed (ADD adds, REMOVE subtracts). It composes
        // with the parent product's own drawdown in the shared tally.
        for (const [id, qty] of drawn) tally.set(id, (tally.get(id) ?? 0) + qty)
      }
    }
  }

  const drawdown: DrawdownRow[] = []
  for (const [id, qty] of tally) {
    if (!(qty > 0)) continue
    const it = await prisma.inventoryItem.findUnique({
      where: { id },
      select: { name: true, totalQty: true, densityGramsPerMl: true, weightPerUnitGrams: true },
    })
    const bridged = it?.densityGramsPerMl != null || it?.weightPerUnitGrams != null
    drawdown.push({
      inventoryItemId: id,
      name: it?.name ?? 'Unknown',
      qty,
      unit: bridged ? (qty >= 1000 ? 'KG' : 'G') : 'BASE',
      currentQty: it?.totalQty ?? 0,
      // On-hand is a COUNT (physical units); only comparable to BASE (ea) items.
      variance: bridged ? null : (it?.totalQty ?? 0) - qty,
    })
  }
  drawdown.sort((a, b) => a.name.localeCompare(b.name))

  return {
    matchedQty: match.matchedQty,
    totalQty: match.totalQty,
    unmatched: unmatchedSales,
    drawdown,
    errors,
  }
}
