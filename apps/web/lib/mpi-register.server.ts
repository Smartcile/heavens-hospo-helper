// Server lookup for the two MPI public registers (#398, hardened #410). Plain
// fetch (no browser): GET the Visualforce page, extract the form + cookies,
// POST the search keyword form-encoded, parse the dataRow results. Each
// register is isolated — a timeout or network failure returns an error for
// that register only and never throws. Short in-memory cache to avoid
// hammering the site; only healthy parses (OK/EMPTY) are cached. A per-register
// in-memory diagnostic (last success/failure, last status, count) is returned
// with every lookup.

import {
  MPI_REGISTER_LINKS,
  MPI_REGISTER_LAYOUT_ERROR,
  buildRegisterPostPairs,
  classifyRegisterResponse,
  extractRegisterForm,
  findKeywordInputName,
  parseRegisterResults,
  registerPostBody,
  type MpiRegisterDiagnostic,
  type MpiRegisterName,
  type MpiRegisterRow,
  type RegisterResponseStatus,
} from './mpi-register'

export const MPI_LOOKUP_TIMEOUT_MS = 12_000
const MPI_CACHE_TTL_MS = 5 * 60 * 1000
const MPI_CACHE_MAX = 100
const MPI_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export interface MpiRegisterLookupResult {
  register: MpiRegisterName
  results: MpiRegisterRow[]
  error?: string
  status: RegisterResponseStatus
  fetchedAt: string
  cached: boolean
}

export interface MpiLookupResult {
  query: string
  registers: MpiRegisterLookupResult[]
  diagnostics: MpiRegisterDiagnostic[]
  links: { fcpRegister: string; importerRegister: string }
}

interface CacheEntry {
  at: number
  value: MpiRegisterLookupResult
}

const registerCache = new Map<string, CacheEntry>()

interface DiagnosticState {
  lastSuccessAt: string | null
  lastErrorAt: string | null
  lastStatus: RegisterResponseStatus | null
  lastError: string | null
  resultCount: number | null
}

const registerDiagnostics = new Map<MpiRegisterName, DiagnosticState>()

export function resetMpiRegisterCache(): void {
  registerCache.clear()
  registerDiagnostics.clear()
}

function diagnosticsFor(register: MpiRegisterName): DiagnosticState {
  return (
    registerDiagnostics.get(register) ?? {
      lastSuccessAt: null,
      lastErrorAt: null,
      lastStatus: null,
      lastError: null,
      resultCount: null,
    }
  )
}

function recordDiagnostic(register: MpiRegisterName, patch: Partial<DiagnosticState>): void {
  registerDiagnostics.set(register, { ...diagnosticsFor(register), ...patch })
}

function allDiagnostics(): MpiRegisterDiagnostic[] {
  return (['FOOD_IMPORTER', 'FOOD_CONTROL_PLAN'] as const).map((register) => ({
    register,
    ...diagnosticsFor(register),
  }))
}

function cacheKeyFor(register: MpiRegisterName, keyword: string): string {
  return `${register}|${keyword.toLowerCase()}`
}

function remember(key: string, value: MpiRegisterLookupResult, now: number): void {
  if (registerCache.size >= MPI_CACHE_MAX) {
    const oldest = registerCache.keys().next().value
    if (oldest !== undefined) registerCache.delete(oldest)
  }
  registerCache.set(key, { at: now, value })
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = MPI_LOOKUP_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function collectCookies(res: Response): string {
  const headers = res.headers as (Headers & { getSetCookie?: () => string[] }) | undefined
  if (!headers) return ''
  let raw: string[] = []
  try {
    if (typeof headers.getSetCookie === 'function') raw = headers.getSetCookie() ?? []
  } catch {
    raw = []
  }
  if (raw.length === 0 && typeof headers.get === 'function') {
    const single = headers.get('set-cookie')
    if (single) raw = [single]
  }
  return raw
    .map((cookie) => cookie.split(';')[0]?.trim() ?? '')
    .filter(Boolean)
    .join('; ')
}

function errorMessage(err: unknown): string {
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
    return 'THE MPI REGISTER TIMED OUT - TRY AGAIN'
  }
  const message = err instanceof Error ? err.message : String(err)
  if (/timeout|abort/i.test(message)) return 'THE MPI REGISTER TIMED OUT - TRY AGAIN'
  return 'COULD NOT CONTACT THE MPI REGISTER - TRY AGAIN'
}

function registerFailure(
  register: MpiRegisterName,
  error: string,
  fetchedAt: string,
): MpiRegisterLookupResult {
  recordDiagnostic(register, { lastErrorAt: fetchedAt, lastStatus: 'UNEXPECTED', lastError: error })
  return { register, results: [], error, status: 'UNEXPECTED', fetchedAt, cached: false }
}

async function lookupOneRegister(
  register: MpiRegisterName,
  keyword: string,
  now: number,
): Promise<MpiRegisterLookupResult> {
  const key = cacheKeyFor(register, keyword)
  const cached = registerCache.get(key)
  if (cached && now - cached.at < MPI_CACHE_TTL_MS) return { ...cached.value, cached: true }

  const fetchedAt = new Date(now).toISOString()
  const registerUrl: string = register === 'FOOD_IMPORTER' ? MPI_REGISTER_LINKS.importerRegister : MPI_REGISTER_LINKS.fcpRegister
  try {
    const getRes = await fetchWithTimeout(registerUrl, {
      method: 'GET',
      headers: {
        'User-Agent': MPI_BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    })
    if (!getRes.ok) {
      return registerFailure(register, `THE REGISTER RETURNED HTTP ${getRes.status}`, fetchedAt)
    }
    const html = await getRes.text()
    const form = extractRegisterForm(html)
    const keywordInputName = findKeywordInputName(form.inputs)
    if (!keywordInputName) {
      return registerFailure(register, 'COULD NOT FIND THE REGISTER SEARCH FORM', fetchedAt)
    }

    let actionUrl = registerUrl
    let origin = 'https://mpi.my.salesforce-sites.com'
    try {
      const parsedRegisterUrl = new URL(registerUrl)
      origin = parsedRegisterUrl.origin
      if (form.action) {
        try {
          const resolved = new URL(form.action, registerUrl)
          // Never POST credentials/keyword to another origin — fall back to the
          // register URL itself when a form action points off-site.
          actionUrl = resolved.origin === parsedRegisterUrl.origin ? resolved.toString() : registerUrl
        } catch {
          actionUrl = registerUrl
        }
      }
    } catch {
      // keep default origin
    }

    const pairs = buildRegisterPostPairs(form.inputs, keywordInputName, keyword)
    const cookie = collectCookies(getRes)
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.8,*/*;q=0.7',
      Referer: registerUrl,
      Origin: origin,
      'User-Agent': MPI_BROWSER_UA,
    }
    if (cookie) headers.Cookie = cookie

    const postRes = await fetchWithTimeout(actionUrl, {
      method: 'POST',
      headers,
      body: registerPostBody(pairs),
    })
    if (!postRes.ok) {
      return registerFailure(register, `THE REGISTER RETURNED HTTP ${postRes.status}`, fetchedAt)
    }
    const resultHtml = await postRes.text()
    const rows = parseRegisterResults(resultHtml, register)
    const status = classifyRegisterResponse(resultHtml, rows)
    if (status === 'UNEXPECTED') {
      return registerFailure(register, MPI_REGISTER_LAYOUT_ERROR, fetchedAt)
    }
    const value: MpiRegisterLookupResult = {
      register,
      results: rows,
      status,
      fetchedAt,
      cached: false,
    }
    recordDiagnostic(register, {
      lastSuccessAt: fetchedAt,
      lastStatus: status,
      resultCount: rows.length,
    })
    remember(key, value, now)
    return value
  } catch (err) {
    return registerFailure(register, errorMessage(err), fetchedAt)
  }
}

/** Query both registers in parallel. Never throws on a register failure. */
export async function lookupMpiRegister(keyword: string): Promise<MpiLookupResult> {
  const now = Date.now()
  const [foodImporter, foodControlPlan] = await Promise.all([
    lookupOneRegister('FOOD_IMPORTER', keyword, now),
    lookupOneRegister('FOOD_CONTROL_PLAN', keyword, now),
  ])
  return {
    query: keyword,
    registers: [foodImporter, foodControlPlan],
    diagnostics: allDiagnostics(),
    links: {
      fcpRegister: MPI_REGISTER_LINKS.fcpRegister,
      importerRegister: MPI_REGISTER_LINKS.importerRegister,
    },
  }
}
