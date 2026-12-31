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
  buildFollowUpPostPairs,
  buildRegisterPostPairs,
  classifyRegisterResponse,
  extractRegisterForm,
  extractRegisterForms,
  findKeywordInputName,
  parentRegistrationNumber,
  parseRegisterResults,
  parseRegisterRowSiteLinks,
  parseRegistrationDetailExpiry,
  parseSiteDetailRegistrationLink,
  registerPostBody,
  type MpiDetailLink,
  type MpiRegisterDiagnostic,
  type MpiRegisterName,
  type MpiRegisterRow,
  type RegisterExpiry,
  type RegisterForm,
  type RegisterResponseStatus,
} from './mpi-register'

export const MPI_LOOKUP_TIMEOUT_MS = 12_000
export const MPI_DETAIL_TIMEOUT_MS = 5_000
const MPI_DETAIL_BUDGET_MS = 8_000
const MPI_DETAIL_CONCURRENCY = 3
const MPI_DETAIL_MAX_PARENTS = 15
const MPI_EXPIRY_CACHE_TTL_MS = 30 * 60 * 1000
const MPI_EXPIRY_CACHE_MAX = 200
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

interface ExpiryCacheEntry {
  at: number
  expiryDate: string
  expiresOn: string
}

// Per-process cache of resolved FCP/NP parent-registration expiry dates
// (successes only; failures are never cached).
const expiryCache = new Map<string, ExpiryCacheEntry>()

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
  expiryCache.clear()
  registerDiagnostics.clear()
}

function readCachedExpiry(parent: string, now: number): RegisterExpiry | null {
  const entry = expiryCache.get(parent)
  if (!entry) return null
  if (now - entry.at >= MPI_EXPIRY_CACHE_TTL_MS) {
    expiryCache.delete(parent)
    return null
  }
  return { expiryDate: entry.expiryDate, expiresOn: entry.expiresOn }
}

function writeCachedExpiry(parent: string, expiry: RegisterExpiry, now: number): void {
  if (expiryCache.has(parent)) expiryCache.delete(parent)
  if (expiryCache.size >= MPI_EXPIRY_CACHE_MAX) {
    const oldest = expiryCache.keys().next().value
    if (oldest !== undefined) expiryCache.delete(oldest)
  }
  expiryCache.set(parent, { at: now, expiryDate: expiry.expiryDate, expiresOn: expiry.expiresOn })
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

function collectCookieList(res: Response): string[] {
  const headers = res.headers as (Headers & { getSetCookie?: () => string[] }) | undefined
  if (!headers) return []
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
}

function collectCookies(res: Response): string {
  return collectCookieList(res).join('; ')
}

function mergeCookieHeader(existing: string, res: Response): string {
  const jar = new Map<string, string>()
  const put = (pair: string) => {
    const trimmed = pair.trim()
    const eq = trimmed.indexOf('=')
    if (eq <= 0) return
    jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
  }
  for (const part of (existing ?? '').split(';')) put(part)
  for (const part of collectCookieList(res)) put(part)
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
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

interface MpiDetailContext {
  registerUrl: string
  origin: string
  getHtml: string
  resultHtml: string
  cookie: string
  deadline: number
}

interface DetailPostResult {
  html: string
  cookie: string
  url: string
}

function resolveSameOriginAction(action: string | null | undefined, baseUrl: string): string | null {
  let base: URL
  try {
    base = new URL(baseUrl)
  } catch {
    return null
  }
  const raw = (action ?? '').trim()
  if (!raw) return base.toString()
  try {
    const resolved = new URL(raw, baseUrl)
    return resolved.origin === base.origin ? resolved.toString() : null
  } catch {
    return null
  }
}

async function postDetailForm(
  form: Pick<RegisterForm, 'action' | 'inputs'>,
  pageHtml: string,
  params: readonly [string, string][],
  context: { baseUrl: string; referer: string; origin: string; cookie: string; deadline: number },
): Promise<DetailPostResult | null> {
  const url = resolveSameOriginAction(form.action, context.baseUrl)
  if (!url) return null
  const remaining = context.deadline - Date.now()
  if (remaining <= 0) return null
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.8,*/*;q=0.7',
    Referer: context.referer,
    Origin: context.origin,
    'User-Agent': MPI_BROWSER_UA,
  }
  if (context.cookie) headers.Cookie = context.cookie
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: registerPostBody(buildFollowUpPostPairs(form.inputs, pageHtml, params)),
      },
      Math.min(MPI_DETAIL_TIMEOUT_MS, remaining),
    )
    if (!res.ok) return null
    const html = await res.text()
    return { html, cookie: mergeCookieHeader(context.cookie, res), url }
  } catch {
    return null
  }
}

async function resolveParentExpiry(
  parent: string,
  link: MpiDetailLink,
  context: MpiDetailContext,
): Promise<RegisterExpiry | null> {
  const siteForm =
    extractRegisterForms(context.getHtml).find((form) => form.id === link.formId)
    ?? extractRegisterForms(context.resultHtml).find((form) => form.id === link.formId)
  if (!siteForm) return null
  const siteRes = await postDetailForm(siteForm, context.resultHtml, link.params, {
    baseUrl: context.registerUrl,
    referer: context.registerUrl,
    origin: context.origin,
    cookie: context.cookie,
    deadline: context.deadline,
  })
  if (!siteRes) return null

  const registrationLink = parseSiteDetailRegistrationLink(siteRes.html, parent)
  if (!registrationLink) return null
  const registrationForm = extractRegisterForms(siteRes.html).find(
    (form) => form.id === registrationLink.formId,
  )
  if (!registrationForm) return null
  const registrationRes = await postDetailForm(registrationForm, siteRes.html, registrationLink.params, {
    baseUrl: context.registerUrl,
    referer: siteRes.url,
    origin: context.origin,
    cookie: siteRes.cookie,
    deadline: context.deadline,
  })
  if (!registrationRes) return null
  return parseRegistrationDetailExpiry(registrationRes.html)
}

async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      await worker(item)
    }
  })
  await Promise.all(runners)
}

async function enrichFoodControlPlanRows(
  rows: MpiRegisterRow[],
  context: Omit<MpiDetailContext, 'deadline'>,
): Promise<void> {
  if (rows.length === 0) return
  const links = parseRegisterRowSiteLinks(context.resultHtml)
  const parentsByIndex: string[] = []
  const representative = new Map<string, MpiDetailLink>()
  rows.forEach((row, index) => {
    const parent = parentRegistrationNumber(row.registrationNumber)
    parentsByIndex.push(parent)
    if (!parent) return
    const link = links[index]
    if (!link) return
    if (!representative.has(parent)) representative.set(parent, link)
  })
  const parents = [...representative.keys()].slice(0, MPI_DETAIL_MAX_PARENTS)
  if (parents.length === 0) return

  const deadline = Date.now() + MPI_DETAIL_BUDGET_MS
  const detailContext: MpiDetailContext = { ...context, deadline }
  const resolved = new Map<string, RegisterExpiry>()

  const tasks = parents.map((parent) => async () => {
    const cached = readCachedExpiry(parent, Date.now())
    if (cached) {
      resolved.set(parent, cached)
      return
    }
    if (Date.now() >= deadline) return
    const link = representative.get(parent)
    if (!link) return
    try {
      const expiry = await resolveParentExpiry(parent, link, detailContext)
      if (!expiry) return
      resolved.set(parent, expiry)
      writeCachedExpiry(parent, expiry, Date.now())
    } catch {
      // Detail lookups are best-effort; a failure leaves this parent's expiry null.
    }
  })
  await runBounded(tasks, MPI_DETAIL_CONCURRENCY, (task) => task())

  rows.forEach((row, index) => {
    const expiry = resolved.get(parentsByIndex[index])
    if (!expiry) return
    row.expiryDate = expiry.expiryDate
    row.expiresOn = expiry.expiresOn
  })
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
    let cookie = collectCookies(getRes)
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
    cookie = mergeCookieHeader(cookie, postRes)
    const rows = parseRegisterResults(resultHtml, register)
    const status = classifyRegisterResponse(resultHtml, rows)
    if (status === 'UNEXPECTED') {
      return registerFailure(register, MPI_REGISTER_LAYOUT_ERROR, fetchedAt)
    }
    if (register === 'FOOD_CONTROL_PLAN' && rows.length > 0) {
      try {
        await enrichFoodControlPlanRows(rows, {
          registerUrl,
          origin,
          getHtml: html,
          resultHtml,
          cookie,
        })
      } catch {
        // Detail enrichment is best-effort; the search results stay valid with
        // no expiry when MPI detail pages fail or change.
      }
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
