// Pure print-profile model for the A5 voucher / advert sheet (#538).
//
// Prisma-free and client-safe: the builder imports defaults/limits, the route
// handlers validate with the same parsers and the renderer reads geometry from
// `sheetGeometry`. No DB or PDF imports here.

import {
  normalisePrintBlocks,
  type PrintBlock,
} from '@/lib/print-blocks'

export type PrintPaper = 'A4' | 'A5'
export type PrintOrientation = 'LANDSCAPE' | 'PORTRAIT'
export type PrintStubSide = 'LEFT' | 'RIGHT'
export type PrintRemainderKind = 'ADVERT' | 'VOUCHER' | 'MESSAGE' | 'BLANK'

export interface PrintProfileSpec {
  name: string
  paper: PrintPaper
  orientation: PrintOrientation
  marginMm: number
  stubRatio: number
  stubSide: PrintStubSide
  remainderKind: PrintRemainderKind
  blocks: PrintBlock[]
  isDefault: boolean
}

export type PrintProfileFields = Omit<PrintProfileSpec, 'blocks'> & { blocks?: PrintBlock[] }

export const PRINT_PAPERS: { value: PrintPaper; label: string }[] = [
  { value: 'A5', label: 'A5 — 210 × 148 MM' },
  { value: 'A4', label: 'A4 — 297 × 210 MM' },
]

export const PRINT_ORIENTATIONS: { value: PrintOrientation; label: string }[] = [
  { value: 'LANDSCAPE', label: 'LANDSCAPE' },
  { value: 'PORTRAIT', label: 'PORTRAIT' },
]

export const PRINT_STUB_SIDES: { value: PrintStubSide; label: string }[] = [
  { value: 'LEFT', label: 'LEFT' },
  { value: 'RIGHT', label: 'RIGHT' },
]

export const PRINT_REMAINDER_KINDS: { value: PrintRemainderKind; label: string; description: string }[] = [
  { value: 'ADVERT', label: 'ADVERT', description: 'PAGE-BUILDER BLOCKS' },
  { value: 'VOUCHER', label: 'VOUCHER', description: 'DUPLICATE VOUCHER DETAILS' },
  { value: 'MESSAGE', label: 'MESSAGE', description: 'CARD MESSAGE' },
  { value: 'BLANK', label: 'BLANK', description: 'EMPTY REMAINDER' },
]

export const PRINT_PROFILE_LIMITS = {
  nameMax: 80,
  marginMin: 2,
  marginMax: 20,
  stubRatioMin: 0.15,
  stubRatioMax: 0.5,
  defaultMarginMm: 8,
  defaultStubRatio: 0.3,
} as const

/**
 * Explicit sentinel selecting the built-in A5 default regardless of any saved
 * venue default profile (used by the celebration-card modal's
 * "BUILT-IN A5 DEFAULT" option). Empty/omitted profileId still means "venue
 * default if one exists, else built-in".
 */
export const BUILTIN_PRINT_PROFILE_ID = 'builtin'

export const DEFAULT_PRINT_PROFILE: PrintProfileSpec = {
  name: 'A5 VOUCHER',
  paper: 'A5',
  orientation: 'LANDSCAPE',
  marginMm: PRINT_PROFILE_LIMITS.defaultMarginMm,
  stubRatio: PRINT_PROFILE_LIMITS.defaultStubRatio,
  stubSide: 'LEFT',
  remainderKind: 'ADVERT',
  blocks: [],
  isDefault: false,
}

/** Fixed sample card used for /print-profiles/preview renders. */
export const PRINT_PREVIEW_CARD = {
  number: '20260001',
  amount: 100,
  customerName: 'SAMPLE CUSTOMER',
  issueDate: '01-01-2026',
  message: 'Something special just for you - see you soon!',
}

// ── Geometry ──────────────────────────────────────────────────────────────

export const PAPER_MM: Record<PrintPaper, { width: number; height: number }> = {
  // Portrait base dimensions; landscape swaps them.
  A5: { width: 148, height: 210 },
  A4: { width: 210, height: 297 },
}

export interface PrintRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PrintGeometry {
  pageW: number
  pageH: number
  margin: number
  stubW: number
  stubX: number
  cutX: number
  remainderX: number
  remainderW: number
  stubInner: PrintRect
  remainderInner: PrintRect
}

export type PrintGeometryInput = Pick<
  PrintProfileSpec,
  'paper' | 'orientation' | 'marginMm' | 'stubRatio' | 'stubSide'
>

/**
 * Compute page, stub and remainder bounds in millimetres. Pure so geometry and
 * clipping are testable without generating a PDF. Values are clamped to the
 * supported ranges so panels can never go negative.
 */
export function sheetGeometry(profile: PrintGeometryInput): PrintGeometry {
  const paper = PAPER_MM[profile.paper] ?? PAPER_MM.A5
  const landscape = profile.orientation !== 'PORTRAIT'
  const pageW = landscape ? Math.max(paper.width, paper.height) : Math.min(paper.width, paper.height)
  const pageH = landscape ? Math.min(paper.width, paper.height) : Math.max(paper.width, paper.height)
  const margin = clampNumber(
    Number(profile.marginMm),
    PRINT_PROFILE_LIMITS.marginMin,
    PRINT_PROFILE_LIMITS.marginMax,
    PRINT_PROFILE_LIMITS.defaultMarginMm,
  )
  const ratio = clampNumber(
    Number(profile.stubRatio),
    PRINT_PROFILE_LIMITS.stubRatioMin,
    PRINT_PROFILE_LIMITS.stubRatioMax,
    PRINT_PROFILE_LIMITS.defaultStubRatio,
  )
  const stubW = round3(pageW * ratio)
  const side = profile.stubSide === 'RIGHT' ? 'RIGHT' : 'LEFT'
  const stubX = side === 'LEFT' ? 0 : round3(pageW - stubW)
  const cutX = side === 'LEFT' ? stubW : round3(pageW - stubW)
  const remainderX = side === 'LEFT' ? stubW : 0
  const remainderW = round3(pageW - stubW)

  return {
    pageW,
    pageH,
    margin,
    stubW,
    stubX,
    cutX,
    remainderX,
    remainderW,
    stubInner: {
      x: round3(stubX + margin),
      y: margin,
      w: round3(Math.max(1, stubW - margin * 2)),
      h: round3(Math.max(1, pageH - margin * 2)),
    },
    remainderInner: {
      x: round3(remainderX + margin),
      y: margin,
      w: round3(Math.max(1, remainderW - margin * 2)),
      h: round3(Math.max(1, pageH - margin * 2)),
    },
  }
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

// ── Parsing / validation ──────────────────────────────────────────────────

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseName(value: unknown, required: boolean): ParseResult<string> {
  if (value === undefined || value === null) {
    return required
      ? { ok: false, error: 'NAME IS REQUIRED' }
      : { ok: true, value: DEFAULT_PRINT_PROFILE.name }
  }
  if (typeof value !== 'string') return { ok: false, error: 'NAME MUST BE TEXT' }
  const clean = value.trim()
  if (required && !clean) return { ok: false, error: 'NAME IS REQUIRED' }
  if (clean.length > PRINT_PROFILE_LIMITS.nameMax) {
    return {
      ok: false,
      error: `NAME MUST BE ${PRINT_PROFILE_LIMITS.nameMax} CHARACTERS OR FEWER`,
    }
  }
  return { ok: true, value: clean || DEFAULT_PRINT_PROFILE.name }
}

function parseEnum<T extends string>(
  value: unknown,
  label: string,
  allowed: readonly T[],
  fallback: T,
  required: boolean,
): ParseResult<T> {
  if (value === undefined || value === null) {
    if (required) return { ok: false, error: `${label} IS REQUIRED` }
    return { ok: true, value: fallback }
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    return { ok: false, error: `${label} MUST BE ONE OF ${allowed.join(', ')}` }
  }
  return { ok: true, value: value as T }
}

function parseNumberRange(
  value: unknown,
  label: string,
  min: number,
  max: number,
  fallback: number,
  required: boolean,
): ParseResult<number> {
  if (value === undefined || value === null) {
    if (required) return { ok: false, error: `${label} IS REQUIRED` }
    return { ok: true, value: fallback }
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: `${label} MUST BE A NUMBER` }
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label} MUST BE BETWEEN ${min} AND ${max}` }
  }
  return { ok: true, value }
}

function parseBoolean(value: unknown, label: string, fallback: boolean): ParseResult<boolean> {
  if (value === undefined || value === null) return { ok: true, value: fallback }
  if (typeof value !== 'boolean') return { ok: false, error: `${label} MUST BE TRUE OR FALSE` }
  return { ok: true, value }
}

const PAPERS: PrintPaper[] = ['A4', 'A5']
const ORIENTATIONS: PrintOrientation[] = ['LANDSCAPE', 'PORTRAIT']
const STUB_SIDES: PrintStubSide[] = ['LEFT', 'RIGHT']
const REMAINDER_KINDS: PrintRemainderKind[] = ['ADVERT', 'VOUCHER', 'MESSAGE', 'BLANK']

/**
 * Validate a partial profile payload (used by PUT). Only provided fields are
 * validated and returned; blocks are strictly normalised when present.
 */
export function parsePrintProfileUpdate(input: unknown): ParseResult<Partial<PrintProfileSpec>> {
  if (!isPlainObject(input)) return { ok: false, error: 'PROFILE MUST BE AN OBJECT' }
  const out: Partial<PrintProfileSpec> = {}

  if (input.name !== undefined) {
    const r = parseName(input.name, true)
    if (!r.ok) return r
    out.name = r.value
  }
  if (input.paper !== undefined) {
    const r = parseEnum(input.paper, 'PAPER', PAPERS, 'A5', true)
    if (!r.ok) return r
    out.paper = r.value
  }
  if (input.orientation !== undefined) {
    const r = parseEnum(input.orientation, 'ORIENTATION', ORIENTATIONS, 'LANDSCAPE', true)
    if (!r.ok) return r
    out.orientation = r.value
  }
  if (input.marginMm !== undefined) {
    const r = parseNumberRange(
      input.marginMm,
      'MARGIN MM',
      PRINT_PROFILE_LIMITS.marginMin,
      PRINT_PROFILE_LIMITS.marginMax,
      PRINT_PROFILE_LIMITS.defaultMarginMm,
      true,
    )
    if (!r.ok) return r
    out.marginMm = r.value
  }
  if (input.stubRatio !== undefined) {
    const r = parseNumberRange(
      input.stubRatio,
      'STUB RATIO',
      PRINT_PROFILE_LIMITS.stubRatioMin,
      PRINT_PROFILE_LIMITS.stubRatioMax,
      PRINT_PROFILE_LIMITS.defaultStubRatio,
      true,
    )
    if (!r.ok) return r
    out.stubRatio = r.value
  }
  if (input.stubSide !== undefined) {
    const r = parseEnum(input.stubSide, 'STUB SIDE', STUB_SIDES, 'LEFT', true)
    if (!r.ok) return r
    out.stubSide = r.value
  }
  if (input.remainderKind !== undefined) {
    const r = parseEnum(input.remainderKind, 'REMAINDER KIND', REMAINDER_KINDS, 'ADVERT', true)
    if (!r.ok) return r
    out.remainderKind = r.value
  }
  if (input.blocks !== undefined) {
    const blocks = normalisePrintBlocks(input.blocks)
    if (!blocks.ok) return { ok: false, error: blocks.error }
    out.blocks = blocks.value
  }
  if (input.isDefault !== undefined) {
    const r = parseBoolean(input.isDefault, 'IS DEFAULT', false)
    if (!r.ok) return r
    out.isDefault = r.value
  }
  return { ok: true, value: out }
}

function parseFullProfile(input: unknown, requireName: boolean): ParseResult<PrintProfileSpec> {
  if (!isPlainObject(input)) return { ok: false, error: 'PROFILE MUST BE AN OBJECT' }
  const name = parseName(input.name, requireName)
  if (!name.ok) return name
  const paper = parseEnum(input.paper, 'PAPER', PAPERS, DEFAULT_PRINT_PROFILE.paper, false)
  if (!paper.ok) return paper
  const orientation = parseEnum(
    input.orientation,
    'ORIENTATION',
    ORIENTATIONS,
    DEFAULT_PRINT_PROFILE.orientation,
    false,
  )
  if (!orientation.ok) return orientation
  const marginMm = parseNumberRange(
    input.marginMm,
    'MARGIN MM',
    PRINT_PROFILE_LIMITS.marginMin,
    PRINT_PROFILE_LIMITS.marginMax,
    PRINT_PROFILE_LIMITS.defaultMarginMm,
    false,
  )
  if (!marginMm.ok) return marginMm
  const stubRatio = parseNumberRange(
    input.stubRatio,
    'STUB RATIO',
    PRINT_PROFILE_LIMITS.stubRatioMin,
    PRINT_PROFILE_LIMITS.stubRatioMax,
    PRINT_PROFILE_LIMITS.defaultStubRatio,
    false,
  )
  if (!stubRatio.ok) return stubRatio
  const stubSide = parseEnum(input.stubSide, 'STUB SIDE', STUB_SIDES, DEFAULT_PRINT_PROFILE.stubSide, false)
  if (!stubSide.ok) return stubSide
  const remainderKind = parseEnum(
    input.remainderKind,
    'REMAINDER KIND',
    REMAINDER_KINDS,
    DEFAULT_PRINT_PROFILE.remainderKind,
    false,
  )
  if (!remainderKind.ok) return remainderKind
  const blocks = normalisePrintBlocks(input.blocks)
  if (!blocks.ok) return { ok: false, error: blocks.error }
  const isDefault = parseBoolean(input.isDefault, 'IS DEFAULT', false)
  if (!isDefault.ok) return isDefault

  return {
    ok: true,
    value: {
      name: name.value,
      paper: paper.value,
      orientation: orientation.value,
      marginMm: marginMm.value,
      stubRatio: stubRatio.value,
      stubSide: stubSide.value,
      remainderKind: remainderKind.value,
      blocks: blocks.value,
      isDefault: isDefault.value,
    },
  }
}

/** Validate a new profile payload (name required, other fields default). */
export function parsePrintProfileCreate(input: unknown): ParseResult<PrintProfileSpec> {
  return parseFullProfile(input, true)
}

/** Validate a draft profile for preview (name optional, other fields default). */
export function parsePrintProfileDraft(input: unknown): ParseResult<PrintProfileSpec> {
  return parseFullProfile(input, false)
}
