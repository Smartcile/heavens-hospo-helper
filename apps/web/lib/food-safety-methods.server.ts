// Server half of the proven-method tracking + CRUD (#398). Prisma only —
// never imported by a client component.

import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import {
  normaliseMethodInput,
  resolveMethodProofState,
  type FoodSafetyMethodInput,
  type FoodSafetyMethodType,
  type MethodProofState,
} from '@/lib/food-safety-methods'

export type MethodFailure = { ok: false; status: number; error: string }

export async function venueTodayKey(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

export interface MethodProofRecordRow {
  methodId: string | null
  result: string
  isProof: boolean
  recordDate: Date | string
  recordTime: string | null
  createdAt: Date | string | null
}

/** Group linked records by method and resolve each method's proof state. */
export function resolveProofStatesForMethods(
  methods: readonly { id: string }[],
  records: readonly MethodProofRecordRow[],
  today: string,
): Map<string, MethodProofState> {
  const byMethod = new Map<string, MethodProofRecordRow[]>()
  for (const row of records) {
    if (!row.methodId) continue
    const list = byMethod.get(row.methodId) ?? []
    list.push(row)
    byMethod.set(row.methodId, list)
  }
  const out = new Map<string, MethodProofState>()
  for (const method of methods) {
    out.set(method.id, resolveMethodProofState(byMethod.get(method.id) ?? [], today))
  }
  return out
}

/**
 * Load all live records linked to a venue's methods and compute proof states.
 * Fixed query count: one method query (when ids not supplied) + one record
 * query. Record dates are serialised to YYYY-MM-DD inside the pure resolver.
 */
export async function loadMethodProofStates(
  venueId: string,
  today: string,
  methodIds?: string[],
): Promise<Map<string, MethodProofState>> {
  let ids = methodIds
  if (!ids) {
    const methods = await prisma.foodSafetyMethod.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true },
      take: 2000,
    })
    ids = methods.map((m) => m.id)
  }
  const states = new Map<string, MethodProofState>()
  if (ids.length === 0) return states
  const records = await prisma.foodSafetyRecord.findMany({
    where: { venueId, deletedAt: null, methodId: { in: ids } },
    select: {
      methodId: true,
      result: true,
      isProof: true,
      recordDate: true,
      recordTime: true,
      createdAt: true,
    },
    take: 5000,
  })
  return resolveProofStatesForMethods(ids.map((id) => ({ id })), records, today)
}

/** Build the state for a single method from its records (tests / detail). */
export function proofStateForRecords(
  records: readonly Omit<MethodProofRecordRow, 'methodId'>[],
  today: string,
): MethodProofState {
  return resolveMethodProofState(records, today)
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

export interface FoodSafetyMethodRow {
  id: string
  venueId: string
  name: string
  methodType: FoodSafetyMethodType
  description: string | null
  menuItemId: string | null
  menuItemName: string | null
  recipeId: string | null
  isActive: boolean
  createdAt: string
  proof: MethodProofState
}

const methodInclude = {
  menuItem: { select: { id: true, name: true } },
} as const

type MethodWithRelations = {
  id: string
  venueId: string
  name: string
  methodType: string
  description: string | null
  menuItemId: string | null
  menuItemName: string | null
  recipeId: string | null
  isActive: boolean
  createdAt: Date
  menuItem?: { id: string; name: string } | null
}

export function toFoodSafetyMethodRow(row: MethodWithRelations, proof: MethodProofState): FoodSafetyMethodRow {
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    methodType: row.methodType as FoodSafetyMethodType,
    description: row.description,
    menuItemId: row.menuItemId,
    menuItemName: row.menuItemName ?? row.menuItem?.name ?? null,
    recipeId: row.recipeId,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    proof,
  }
}

async function menuItemAtVenue(menuItemId: string, venueId: string): Promise<{ id: string; name: string } | null> {
  return prisma.menuItem.findFirst({
    where: {
      id: menuItemId,
      deletedAt: null,
      OR: [
        { venueId },
        { venueShares: { some: { venueId, deletedAt: null, isActive: true } } },
      ],
    },
    select: { id: true, name: true },
  })
}

async function recipeAtVenue(recipeId: string, venueId: string): Promise<{ id: string } | null> {
  return prisma.recipe.findFirst({
    where: { id: recipeId, venueId, deletedAt: null },
    select: { id: true },
  })
}

export async function listFoodSafetyMethods(args: {
  venueId: string
  today: string
}): Promise<FoodSafetyMethodRow[]> {
  const methods = await prisma.foodSafetyMethod.findMany({
    where: { venueId: args.venueId, deletedAt: null },
    include: methodInclude,
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    take: 1000,
  })
  const states = await loadMethodProofStates(
    args.venueId,
    args.today,
    methods.map((m) => m.id),
  )
  return methods.map((row) =>
    toFoodSafetyMethodRow(
      row,
      states.get(row.id) ?? resolveMethodProofState([], args.today),
    ),
  )
}

export async function createFoodSafetyMethod(args: {
  venueId: string
  input: FoodSafetyMethodInput
  today?: string
}): Promise<{ ok: true; method: FoodSafetyMethodRow } | MethodFailure> {
  const parsed = normaliseMethodInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value

  let menuItemName: string | null = v.menuItemName
  if (v.menuItemId) {
    const menuItem = await menuItemAtVenue(v.menuItemId, args.venueId)
    if (!menuItem) return { ok: false, status: 400, error: 'MENU ITEM NOT FOUND IN THIS VENUE' }
    menuItemName = menuItem.name
  }
  if (v.recipeId) {
    const recipe = await recipeAtVenue(v.recipeId, args.venueId)
    if (!recipe) return { ok: false, status: 400, error: 'RECIPE NOT FOUND IN THIS VENUE' }
  }

  const created = await prisma.foodSafetyMethod.create({
    data: {
      venueId: args.venueId,
      name: v.name,
      methodType: v.methodType,
      description: v.description,
      menuItemId: v.menuItemId,
      menuItemName,
      recipeId: v.recipeId,
      isActive: v.isActive,
    },
    include: methodInclude,
  })
  return {
    ok: true,
    method: toFoodSafetyMethodRow(created, resolveMethodProofState([], args.today ?? '')),
  }
}

export async function updateFoodSafetyMethod(args: {
  id: string
  venueId: string
  input: FoodSafetyMethodInput
  today?: string
}): Promise<{ ok: true; method: FoodSafetyMethodRow } | MethodFailure> {
  const existing = await prisma.foodSafetyMethod.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'METHOD NOT FOUND' }

  const parsed = normaliseMethodInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value

  let menuItemName: string | null = v.menuItemName
  if (v.menuItemId) {
    const menuItem = await menuItemAtVenue(v.menuItemId, args.venueId)
    if (!menuItem) return { ok: false, status: 400, error: 'MENU ITEM NOT FOUND IN THIS VENUE' }
    menuItemName = menuItem.name
  }
  if (v.recipeId) {
    const recipe = await recipeAtVenue(v.recipeId, args.venueId)
    if (!recipe) return { ok: false, status: 400, error: 'RECIPE NOT FOUND IN THIS VENUE' }
  }

  const updated = await prisma.foodSafetyMethod.update({
    where: { id: args.id },
    data: {
      name: v.name,
      methodType: v.methodType,
      description: v.description,
      menuItemId: v.menuItemId,
      menuItemName,
      recipeId: v.recipeId,
      isActive: v.isActive,
    },
    include: methodInclude,
  })
  const proof = args.today
    ? (await loadMethodProofStates(args.venueId, args.today, [args.id])).get(args.id)
    : undefined
  return {
    ok: true,
    method: toFoodSafetyMethodRow(updated, proof ?? resolveMethodProofState([], args.today ?? '')),
  }
}

export async function softDeleteFoodSafetyMethod(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | MethodFailure> {
  const result = await prisma.foodSafetyMethod.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) return { ok: false, status: 404, error: 'METHOD NOT FOUND' }
  return { ok: true }
}
