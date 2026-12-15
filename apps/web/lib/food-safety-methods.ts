// Proven-method tracking for SSP record blanks (#398). Pure and Prisma-free.
//
// A proven method is attached to a dish and proved with 3 consecutive PASS
// proof runs (`FoodSafetyRecord.isProof = true`). A FAIL proof run resets the
// streak to 0. Once proven, one PASS batch check (`isProof = false`) is due
// every 7 days. Proof status is computed on read from linked records.

import type { FoodSafetyRecordType } from './food-safety-records'
import { formatDateDMY } from './date-nav'

export const FOOD_SAFETY_METHOD_TYPES = [
  'COOK_POULTRY_MINCE_LIVER',
  'REHEAT',
  'COOL_COOKED',
  'COOL_SUSHI_RICE',
  'ACIDIFY_RICE',
  'WATER_ACTIVITY',
  'ACID_CONTROL',
  'HOT_SMOKE_COOK',
  'HOT_SMOKE_FLAVOUR',
  'SOUS_VIDE',
  'ROAST_DUCK',
  'DONER',
  'CUSTOM',
] as const

export type FoodSafetyMethodType = (typeof FOOD_SAFETY_METHOD_TYPES)[number]

export interface FoodSafetyMethodTypeDef {
  type: FoodSafetyMethodType
  label: string
  /** Default record type for a batch check / proof run. */
  recordType: FoodSafetyRecordType
}

export const METHOD_TYPE_DEFS: Record<FoodSafetyMethodType, FoodSafetyMethodTypeDef> = {
  COOK_POULTRY_MINCE_LIVER: { type: 'COOK_POULTRY_MINCE_LIVER', label: 'COOKING POULTRY, MINCED MEAT & LIVER', recordType: 'COOK_CHECK' },
  REHEAT: { type: 'REHEAT', label: 'REHEATING', recordType: 'REHEAT_CHECK' },
  COOL_COOKED: { type: 'COOL_COOKED', label: 'COOLING COOKED FOOD', recordType: 'COOL_CHECK' },
  COOL_SUSHI_RICE: { type: 'COOL_SUSHI_RICE', label: 'COOLING ACIDIFIED SUSHI RICE', recordType: 'COOL_CHECK' },
  ACIDIFY_RICE: { type: 'ACIDIFY_RICE', label: 'ACIDIFYING RICE', recordType: 'RICE_ACIDIFY_CHECK' },
  WATER_ACTIVITY: { type: 'WATER_ACTIVITY', label: 'WATER ACTIVITY', recordType: 'WATER_ACTIVITY_CHECK' },
  ACID_CONTROL: { type: 'ACID_CONTROL', label: 'ACID CONTROL', recordType: 'ACID_CHECK' },
  HOT_SMOKE_COOK: { type: 'HOT_SMOKE_COOK', label: 'HOT SMOKING TO COOK', recordType: 'HOT_SMOKE_COOK_CHECK' },
  HOT_SMOKE_FLAVOUR: { type: 'HOT_SMOKE_FLAVOUR', label: 'HOT SMOKING FOR FLAVOUR', recordType: 'HOT_SMOKE_FLAVOUR_CHECK' },
  SOUS_VIDE: { type: 'SOUS_VIDE', label: 'SOUS VIDE', recordType: 'SOUS_VIDE_CHECK' },
  ROAST_DUCK: { type: 'ROAST_DUCK', label: 'ROAST DUCK', recordType: 'ROAST_DUCK_CHECK' },
  DONER: { type: 'DONER', label: 'DONER KEBABS', recordType: 'DONER_CHECK' },
  CUSTOM: { type: 'CUSTOM', label: 'CUSTOM', recordType: 'COOK_CHECK' },
}

export function isFoodSafetyMethodType(value: unknown): value is FoodSafetyMethodType {
  return typeof value === 'string' && (FOOD_SAFETY_METHOD_TYPES as readonly string[]).includes(value)
}

export function methodTypeLabel(value: string): string {
  return isFoodSafetyMethodType(value) ? METHOD_TYPE_DEFS[value].label : value
}

export function defaultRecordTypeForMethod(value: string): FoodSafetyRecordType {
  return isFoodSafetyMethodType(value) ? METHOD_TYPE_DEFS[value].recordType : 'COOK_CHECK'
}

export const FOOD_SAFETY_METHOD_NAME_MAX = 200
export const FOOD_SAFETY_METHOD_DESCRIPTION_MAX = 4000
export const PROOF_RUNS_REQUIRED = 3
export const BATCH_CHECK_INTERVAL_DAYS = 7

// ─── Input validation ────────────────────────────────────────────────────────

export interface FoodSafetyMethodInput {
  name?: unknown
  methodType?: unknown
  description?: unknown
  menuItemId?: unknown
  menuItemName?: unknown
  recipeId?: unknown
  isActive?: unknown
}

export interface FoodSafetyMethodValues {
  name: string
  methodType: FoodSafetyMethodType
  description: string | null
  menuItemId: string | null
  menuItemName: string | null
  recipeId: string | null
  isActive: boolean
}

export type MethodValidation =
  | { ok: true; value: FoodSafetyMethodValues }
  | { ok: false; error: string }

function optText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function optId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function normaliseMethodInput(input: FoodSafetyMethodInput): MethodValidation {
  const name = optText(input.name, FOOD_SAFETY_METHOD_NAME_MAX)
  if (!name) return { ok: false, error: 'ADD A METHOD NAME' }
  const rawType = typeof input.methodType === 'string' ? input.methodType.trim().toUpperCase() : ''
  if (!isFoodSafetyMethodType(rawType)) return { ok: false, error: 'CHOOSE A METHOD TYPE' }
  return {
    ok: true,
    value: {
      name,
      methodType: rawType,
      description: optText(input.description, FOOD_SAFETY_METHOD_DESCRIPTION_MAX),
      menuItemId: optId(input.menuItemId),
      menuItemName: optText(input.menuItemName, 200),
      recipeId: optId(input.recipeId),
      isActive: typeof input.isActive === 'boolean' ? input.isActive : true,
    },
  }
}

// ─── Proof status ────────────────────────────────────────────────────────────

export interface MethodRecordLike {
  result: string
  isProof: boolean
  recordDate: string | Date
  recordTime?: string | null
  createdAt?: string | Date | null
}

export type MethodProofStatus = 'UNPROVEN' | 'PROVEN' | 'DUE_WEEKLY'

export interface MethodProofState {
  /** True once 3 consecutive PASS proof runs are recorded (no later proof FAIL). */
  proven: boolean
  /** 0..3 consecutive PASS proof runs (3 once proven). */
  progress: number
  streak: number
  status: MethodProofStatus
  /** Badge label: "0/3", "PROVEN" or "DUE WEEKLY". */
  label: string
  lastProofOn: string | null
  /** Latest linked record (proof run or batch check). */
  lastCheckOn: string | null
  lastBatchOn: string | null
  lastBatchPassed: boolean | null
  /** Date the next weekly batch check is due (PROVEN only). */
  batchDueOn: string | null
  /** Proven but overdue, or the latest batch check failed. */
  attention: boolean
  proofRuns: number
  batchChecks: number
}

export function dayKeyOf(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  if (typeof value === 'string') {
    const key = value.slice(0, 10)
    return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null
  }
  return value.toISOString().slice(0, 10)
}

export function addDaysToKey(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function daysBetweenKeys(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000,
  )
}

function compareRecords(a: MethodRecordLike, b: MethodRecordLike): number {
  const da = dayKeyOf(a.recordDate) ?? ''
  const db = dayKeyOf(b.recordDate) ?? ''
  if (da !== db) return da < db ? -1 : 1
  const ta = a.recordTime ?? ''
  const tb = b.recordTime ?? ''
  if (ta !== tb) return ta < tb ? -1 : 1
  const ca = a.createdAt ? new Date(a.createdAt).getTime() : 0
  const cb = b.createdAt ? new Date(b.createdAt).getTime() : 0
  return ca - cb
}

export function resolveMethodProofState(
  records: readonly MethodRecordLike[],
  today: string,
): MethodProofState {
  const ordered = [...records].sort(compareRecords)
  const proofRuns = ordered.filter((r) => r.isProof)
  const batchChecks = ordered.filter((r) => !r.isProof)

  let streak = 0
  let proven = false
  let provenOn: string | null = null
  for (const run of proofRuns) {
    if (run.result === 'PASS') {
      streak += 1
      if (streak >= PROOF_RUNS_REQUIRED && !proven) {
        proven = true
        provenOn = dayKeyOf(run.recordDate)
      }
    } else if (run.result === 'FAIL') {
      streak = 0
      proven = false
      provenOn = null
    }
  }
  const progress = proven ? PROOF_RUNS_REQUIRED : Math.min(streak, PROOF_RUNS_REQUIRED - 1)
  const lastProofOn = proofRuns.length ? dayKeyOf(proofRuns[proofRuns.length - 1].recordDate) : null
  const lastCheckOn = ordered.length ? dayKeyOf(ordered[ordered.length - 1].recordDate) : null
  const lastBatch = batchChecks.length ? batchChecks[batchChecks.length - 1] : null
  const lastBatchOn = lastBatch ? dayKeyOf(lastBatch.recordDate) : null
  const lastBatchPassed = lastBatch ? lastBatch.result === 'PASS' : null

  let status: MethodProofStatus = 'UNPROVEN'
  let batchDueOn: string | null = null
  let attention = false

  if (proven) {
    const base = lastBatchOn && (!provenOn || lastBatchOn >= provenOn) ? lastBatchOn : provenOn
    if (base) batchDueOn = addDaysToKey(base, BATCH_CHECK_INTERVAL_DAYS)
    const overdue = batchDueOn ? daysBetweenKeys(batchDueOn, today) > 0 : false
    attention = overdue || lastBatchPassed === false
    status = overdue ? 'DUE_WEEKLY' : 'PROVEN'
  }

  const label = !proven
    ? `${progress}/${PROOF_RUNS_REQUIRED}`
    : status === 'DUE_WEEKLY'
      ? 'DUE WEEKLY'
      : 'PROVEN'

  return {
    proven,
    progress,
    streak,
    status,
    label,
    lastProofOn,
    lastCheckOn,
    lastBatchOn,
    lastBatchPassed,
    batchDueOn,
    attention,
    proofRuns: proofRuns.length,
    batchChecks: batchChecks.length,
  }
}

export function describeMethodProof(state: Pick<MethodProofState, 'status' | 'batchDueOn' | 'lastCheckOn'>): string {
  if (state.status === 'DUE_WEEKLY') {
    return state.batchDueOn ? `WEEKLY CHECK DUE ${formatDateDMY(state.batchDueOn)}` : 'WEEKLY CHECK DUE'
  }
  if (state.status === 'PROVEN') {
    return state.batchDueOn ? `NEXT WEEKLY CHECK ${formatDateDMY(state.batchDueOn)}` : 'PROVEN'
  }
  return state.lastCheckOn ? `LAST CHECK ${formatDateDMY(state.lastCheckOn)}` : 'NOT YET PROVEN - RECORD 3 PASS PROOF RUNS'
}
