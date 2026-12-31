// MPI public register lookup — pure HTML form/result parsers (#398).
//
// Both MPI registers are classic Salesforce Visualforce forms: GET the page,
// read the form inputs (including submit inputs + hidden ViewState), then POST
// the form URL-encoded with the keyword field and `AJAXREQUEST=_viewRoot`.
// Results are `<tr class="...dataRow...">` rows with `<td class="dataCell">`
// cells. Prisma-free and DOM-free so it runs server-side and in tests.

export const MPI_REGISTER_LINKS = {
  fcpRegister: 'https://mpi.my.salesforce-sites.com/publicregister/',
  importerRegister: 'https://mpi.my.salesforce-sites.com/publicregister/FoodImporterSearch',
  recalls: 'https://www.mpi.govt.nz/food-safety-home/food-recalls-and-complaints/recalled-food-products',
  foodStandardsCode: 'https://www.foodstandards.gov.au/food-standards-code',
} as const

export const MPI_RESOURCE_LINKS: { key: string; label: string; url: string }[] = [
  { key: 'fcp', label: 'MPI FCP / NP PUBLIC REGISTER', url: MPI_REGISTER_LINKS.fcpRegister },
  { key: 'importer', label: 'MPI FOOD IMPORTER PUBLIC REGISTER', url: MPI_REGISTER_LINKS.importerRegister },
  { key: 'recalls', label: 'MPI RECALLED FOOD PRODUCTS', url: MPI_REGISTER_LINKS.recalls },
  { key: 'code', label: 'AUSTRALIA NZ FOOD STANDARDS CODE', url: MPI_REGISTER_LINKS.foodStandardsCode },
]

export const MPI_REGISTER_NAMES = ['FOOD_IMPORTER', 'FOOD_CONTROL_PLAN'] as const
export type MpiRegisterName = (typeof MPI_REGISTER_NAMES)[number]

export type RegisterResponseStatus = 'OK' | 'EMPTY' | 'UNEXPECTED'

export const MPI_REGISTER_LAYOUT_ERROR =
  'MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY'

export function registerNameLabel(register: MpiRegisterName): string {
  return register === 'FOOD_IMPORTER' ? 'MPI FOOD IMPORTER REGISTER' : 'MPI FOOD CONTROL PLAN / NATIONAL PROGRAMME REGISTER'
}

export function normaliseRegisterKeyword(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (cleaned.length < 2 || cleaned.length > 100) return null
  if (!/[a-z0-9]/i.test(cleaned)) return null
  return cleaned
}

/** Strip the site suffix from a site registration number (`MPI000631/17` → `MPI000631`). */
export function parentRegistrationNumber(value: string): string {
  return String(value ?? '').trim().replace(/\/\d+$/, '')
}

// ─── HTML entities / tag stripping ───────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  hellip: '...',
  copy: '(c)',
  reg: '(R)',
  trade: '(TM)',
}

export function decodeHtmlEntities(input: string): string {
  if (!input) return ''
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
}

function cleanText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanRegistrationNumber(html: string): string {
  return cleanText(html).replace(/^[\s/]+/, '').trim()
}

// ─── Visualforce form extraction ─────────────────────────────────────────────

export interface RegisterFormInput {
  name: string
  value: string
}

export interface RegisterForm {
  action: string | null
  inputs: RegisterFormInput[]
}

export interface ExtractedRegisterForm {
  id: string | null
  action: string | null
  inputs: RegisterFormInput[]
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
  let match: RegExpExecArray | null
  while ((match = re.exec(tag))) {
    const name = match[1].toLowerCase()
    const raw = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[name] = decodeHtmlEntities(raw)
  }
  return attrs
}

function extractFormInputs(inner: string): RegisterFormInput[] {
  const inputs: RegisterFormInput[] = []

  const inputRe = /<input\b[^>]*>/gi
  let inputMatch: RegExpExecArray | null
  while ((inputMatch = inputRe.exec(inner))) {
    const attrs = parseAttributes(inputMatch[0])
    const name = (attrs.name ?? '').trim()
    if (!name) continue
    inputs.push({ name, value: attrs.value ?? '' })
  }

  const selectRe = /<select\b[^>]*>[\s\S]*?<\/select>/gi
  let selectMatch: RegExpExecArray | null
  while ((selectMatch = selectRe.exec(inner))) {
    const whole = selectMatch[0]
    const openEnd = whole.indexOf('>') + 1
    const selectAttrs = parseAttributes(whole.slice(0, openEnd))
    const name = (selectAttrs.name ?? '').trim()
    if (!name) continue
    const optionRe = /<option\b[^>]*>([\s\S]*?)<\/option>/gi
    let selectedValue: string | null = null
    let firstValue: string | null = null
    let optionMatch: RegExpExecArray | null
    while ((optionMatch = optionRe.exec(whole))) {
      const optionTag = optionMatch[0].slice(0, optionMatch[0].indexOf('>') + 1)
      const optionAttrs = parseAttributes(optionTag)
      const value = optionAttrs.value !== undefined ? optionAttrs.value : cleanText(optionMatch[1])
      if (firstValue === null) firstValue = value
      if (/\bselected\b/i.test(optionTag)) {
        selectedValue = value
        break
      }
    }
    inputs.push({ name, value: selectedValue ?? firstValue ?? '' })
  }

  return inputs
}

/**
 * Extract every `<form>` on a page with its id, action and inputs (no page-level
 * ViewState merged in). Visualforce pages can carry a search form plus a
 * separate navigation form whose id is referenced by `jsfcljs` links.
 */
export function extractRegisterForms(html: string): ExtractedRegisterForm[] {
  if (!html) return []
  const formRe = /<form\b[^>]*>[\s\S]*?<\/form>/gi
  const forms: ExtractedRegisterForm[] = []
  let match: RegExpExecArray | null
  while ((match = formRe.exec(html))) {
    const whole = match[0]
    const openEnd = whole.indexOf('>') + 1
    const openTag = whole.slice(0, openEnd)
    const inner = whole.slice(openEnd, whole.length - '</form>'.length)
    const attrs = parseAttributes(openTag)
    forms.push({
      id: (attrs.id ?? '').trim() || null,
      action: attrs.action ? attrs.action.trim() || null : null,
      inputs: extractFormInputs(inner),
    })
  }
  return forms
}

/**
 * Hidden `ViewState*` inputs anywhere on the page. Visualforce keeps them
 * outside the form (in `<span id="ajax-view-state">`) and refreshes them on
 * each response; a POST without them returns zero rows.
 */
export function extractPageViewStateInputs(html: string): RegisterFormInput[] {
  const inputs: RegisterFormInput[] = []
  if (!html) return inputs
  const seen = new Set<string>()
  const pageInputRe = /<input\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = pageInputRe.exec(html))) {
    const attrs = parseAttributes(match[0])
    const name = (attrs.name ?? '').trim()
    if (!name || !/viewstate/i.test(name)) continue
    if ((attrs.type ?? '').trim().toLowerCase() !== 'hidden') continue
    if (seen.has(name)) continue
    seen.add(name)
    inputs.push({ name, value: attrs.value ?? '' })
  }
  return inputs
}

/**
 * Extract the Visualforce form inputs from the register GET page. Prefers
 * `<form id="j_id0:j_id2">`, falling back to the first form that contains a
 * keyword field. Submit inputs are deliberately kept (they must be present by
 * name in the POST), and hidden ViewState* inputs outside the form are added
 * when the form doesn't already supply them.
 */
export function extractRegisterForm(html: string): RegisterForm {
  const forms = extractRegisterForms(html)
  if (forms.length === 0) return { action: null, inputs: [] }

  const chosen =
    forms.find((form) => (form.id ?? '').toLowerCase() === 'j_id0:j_id2')
    ?? forms.find((form) => form.inputs.some((input) => /keyword/i.test(input.name)))
    ?? forms[0]

  // Visualforce keeps the required ViewState hidden inputs outside the form
  // (in `<span id="ajax-view-state">`), and a POST without them returns zero
  // rows. Collect any page-level hidden ViewState* inputs that aren't already
  // present, keeping the in-form value on a name collision.
  const inputs = [...chosen.inputs]
  const seenNames = new Set(inputs.map((input) => input.name))
  for (const pageInput of extractPageViewStateInputs(html)) {
    if (seenNames.has(pageInput.name)) continue
    seenNames.add(pageInput.name)
    inputs.push(pageInput)
  }

  return { action: chosen.action, inputs }
}

export function findKeywordInputName(inputs: readonly RegisterFormInput[]): string | null {
  const match = inputs.find((input) => /keyword/i.test(input.name))
  if (match) return match.name
  const criteria = inputs.find((input) => /searchcriteria/i.test(input.name))
  return criteria ? criteria.name : null
}

/**
 * Build the URL-encoded POST pairs: every form input by name (keyword replaced
 * with the query, ViewState preserved) plus `AJAXREQUEST=_viewRoot`.
 */
export function buildRegisterPostPairs(
  inputs: readonly RegisterFormInput[],
  keywordInputName: string,
  keyword: string,
): [string, string][] {
  const pairs: [string, string][] = []
  for (const input of inputs) {
    if (input.name === 'AJAXREQUEST') continue
    if (input.name === keywordInputName) {
      pairs.push([input.name, keyword])
    } else {
      pairs.push([input.name, input.value])
    }
  }
  if (!pairs.some(([name]) => name === keywordInputName)) {
    pairs.push([keywordInputName, keyword])
  }
  pairs.push(['AJAXREQUEST', '_viewRoot'])
  return pairs
}

export function registerPostBody(pairs: readonly [string, string][]): string {
  return pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
}

// ─── Registration detail chain (#660) ────────────────────────────────────────

export interface MpiJsfcljsCall {
  formId: string
  params: [string, string][]
  target: string
}

export interface MpiDetailLink {
  formId: string
  params: [string, string][]
}

export interface RegisterExpiry {
  expiryDate: string
  expiresOn: string
}

const JSFCLJS_CALL_RE =
  /jsfcljs\s*\(\s*document\.getElementById\(\s*(['"])([^'"]+)\1\s*\)\s*,\s*(['"])([\s\S]*?)\3\s*,\s*(['"])([\s\S]*?)\5\s*\)/i

/**
 * Parse a Visualforce `jsfcljs(document.getElementById('<formId>'),'<pvp>','<target>')`
 * call into its form id, name/value pairs and target. Script function
 * definitions are ignored (they don't contain `document.getElementById`).
 */
export function parseJsfcljsCall(htmlOrOnclick: string): MpiJsfcljsCall | null {
  if (!htmlOrOnclick) return null
  const source = decodeHtmlEntities(htmlOrOnclick)
  const match = JSFCLJS_CALL_RE.exec(source)
  if (!match) return null
  const formId = match[2].trim()
  if (!formId) return null
  const tokens = match[4].split(',')
  const params: [string, string][] = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const name = tokens[i].trim()
    const value = tokens[i + 1].trim()
    if (name) params.push([name, value])
  }
  return { formId, params, target: match[6] }
}

function hasSiteIdParam(params: readonly [string, string][]): boolean {
  return params.some(([name, value]) => /paramsiteid/i.test(name) && value.trim() !== '')
}

function detailLinkFromAnchorTag(anchorTag: string): MpiDetailLink | null {
  const attrs = parseAttributes(anchorTag)
  const onclick = attrs.onclick ?? ''
  if (!onclick) return null
  const call = parseJsfcljsCall(onclick)
  if (!call || !hasSiteIdParam(call.params)) return null
  return { formId: call.formId, params: call.params }
}

/** Pull the site-detail link from a result row's first cell (`<a onclick="jsfcljs(...)">`). */
export function parseRowSiteLink(cellHtml: string): MpiDetailLink | null {
  if (!cellHtml) return null
  const anchor = /<a\b[^>]*>/i.exec(cellHtml)
  if (!anchor) return null
  return detailLinkFromAnchorTag(anchor[0])
}

/**
 * Find the parent `Registration Number` link on the site detail page. Prefers
 * the `Registration Number` label cell, falling back to any jsfcljs anchor
 * whose text equals the parent registration number.
 */
export function parseSiteDetailRegistrationLink(
  html: string,
  parentRegistration: string,
): MpiDetailLink | null {
  if (!html) return null
  const parent = parentRegistration.trim().toUpperCase()
  if (!parent) return null

  const thRe = /<th\b[^>]*>([\s\S]*?)<\/th>/gi
  const labels: { label: string; end: number }[] = []
  let thMatch: RegExpExecArray | null
  while ((thMatch = thRe.exec(html))) {
    labels.push({
      label: cleanText(thMatch[1]).toLowerCase(),
      end: thMatch.index + thMatch[0].length,
    })
  }
  const ordered = [
    ...labels.filter((item) => item.label === 'registration number'),
    ...labels.filter((item) => item.label !== 'registration number' && /registration\s*number/i.test(item.label)),
  ]
  for (const item of ordered) {
    const td = /^\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(html.slice(item.end))
    if (!td) continue
    const anchor = /<a\b[^>]*>/i.exec(td[1])
    if (!anchor) continue
    const link = detailLinkFromAnchorTag(anchor[0])
    if (link) return link
  }

  const anchorRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  let anchorMatch: RegExpExecArray | null
  while ((anchorMatch = anchorRe.exec(html))) {
    const openEnd = anchorMatch[0].indexOf('>') + 1
    const link = detailLinkFromAnchorTag(anchorMatch[0].slice(0, openEnd))
    if (!link) continue
    if (cleanText(anchorMatch[1]).trim().toUpperCase() === parent) return link
  }
  return null
}

function parseExpiryText(text: string): RegisterExpiry | null {
  const raw = text.trim()
  if (!raw) return null
  const direct = parseDmyDate(raw)
  if (direct) return { expiryDate: raw, expiresOn: direct }
  const token = /(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})/.exec(raw)
  if (!token) return null
  const iso = parseDmyDate(token[1])
  return iso ? { expiryDate: token[1], expiresOn: iso } : null
}

/** Read the `Expiry Date` cell from a registration detail page. */
export function parseRegistrationDetailExpiry(html: string): RegisterExpiry | null {
  if (!html) return null
  const thRe = /<th\b[^>]*>([\s\S]*?)<\/th>/gi
  let thMatch: RegExpExecArray | null
  while ((thMatch = thRe.exec(html))) {
    if (!/expiry\s*date/i.test(cleanText(thMatch[1]))) continue
    const td = /^\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(html.slice(thMatch.index + thMatch[0].length))
    if (!td) continue
    const parsed = parseExpiryText(cleanText(td[1]))
    if (parsed) return parsed
  }

  // Tolerant fallback for flattened layouts: "Expiry Date 7/08/2027".
  const flat = /\bexpiry\s*date\b\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})/i.exec(cleanText(html))
  if (!flat) return null
  const iso = parseDmyDate(flat[1])
  return iso ? { expiryDate: flat[1], expiresOn: iso } : null
}

/**
 * Build the follow-up POST pairs for a `jsfcljs` submit: form inputs (deduped)
 * + hidden ViewState* inputs from the current page not already present + the
 * jsfcljs pairs appended. Deliberately omits `AJAXREQUEST` (a classic form
 * submit returns the full page).
 */
export function buildFollowUpPostPairs(
  formInputs: readonly RegisterFormInput[],
  pageHtml: string,
  params: readonly [string, string][],
): [string, string][] {
  const pairs: [string, string][] = []
  const seen = new Set<string>()
  for (const input of formInputs) {
    const name = input.name.trim()
    if (!name || name === 'AJAXREQUEST' || seen.has(name)) continue
    seen.add(name)
    pairs.push([name, input.value])
  }
  for (const pageInput of extractPageViewStateInputs(pageHtml)) {
    if (seen.has(pageInput.name)) continue
    seen.add(pageInput.name)
    pairs.push([pageInput.name, pageInput.value])
  }
  for (const [name, value] of params) {
    if (!name) continue
    pairs.push([name, value])
  }
  return pairs
}

// ─── Result-row parsing ──────────────────────────────────────────────────────

export interface MpiRegisterRow {
  register: MpiRegisterName
  registrationNumber: string
  status: string | null
  expiryDate: string | null
  /** DD/MM/YYYY parsed to YYYY-MM-DD (null when absent or unparseable). */
  expiresOn: string | null
  legalName: string | null
  tradingName: string | null
  nzbn: string | null
  physicalLocation: string | null
  townCity: string | null
  suspensionType: string | null
  registrationType: string | null
  fcpTemplateType: string | null
}

/** Per-register last-attempt metadata (in memory only, per app process). */
export interface MpiRegisterDiagnostic {
  register: MpiRegisterName
  lastSuccessAt: string | null
  lastErrorAt: string | null
  lastStatus: RegisterResponseStatus | null
  lastError: string | null
  resultCount: number | null
}

function isEmptyCell(value: string | undefined): boolean {
  return value == null || value.trim() === '' || value.trim() === '-'
}

function cellAt(cells: string[], index: number): string | null {
  const value = cells[index]
  if (isEmptyCell(value)) return null
  return value.trim()
}

export function parseDmyDate(value: string | null | undefined): string | null {
  if (!value) return null
  const raw = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date = new Date(`${raw}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null
  }
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const date = new Date(`${iso}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return null
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return iso
}

interface ParsedDataRow {
  cells: string[]
  registrationNumber: string
}

function extractDataRows(html: string): ParsedDataRow[] {
  const rows: ParsedDataRow[] = []
  if (!html) return rows
  const trRe = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi
  let trMatch: RegExpExecArray | null
  while ((trMatch = trRe.exec(html))) {
    const rowHtml = trMatch[0]
    const openTag = rowHtml.slice(0, rowHtml.indexOf('>') + 1)
    if (!/dataRow/i.test(openTag) && !/class\s*=\s*["'][^"']*dataRow/i.test(openTag)) continue
    const cells: string[] = []
    const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
    let tdMatch: RegExpExecArray | null
    while ((tdMatch = tdRe.exec(rowHtml))) cells.push(tdMatch[1])
    if (cells.length === 0) continue

    const firstCell = cells[0]
    const anchor = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(firstCell)
    const registrationNumber = cleanRegistrationNumber(anchor ? anchor[1] : firstCell)
    if (!registrationNumber) continue
    rows.push({ cells, registrationNumber })
  }
  return rows
}

/**
 * Parse the `dataRow` table rows from a register response for the given
 * register's column layout.
 */
export function parseRegisterResults(html: string, register: MpiRegisterName): MpiRegisterRow[] {
  const rows: MpiRegisterRow[] = []
  for (const { cells, registrationNumber } of extractDataRows(html)) {
    const rest = cells.map((cell) => cleanText(cell))

    if (register === 'FOOD_IMPORTER') {
      const expiryDate = cellAt(rest, 2)
      rows.push({
        register,
        registrationNumber,
        status: cellAt(rest, 1),
        expiryDate,
        expiresOn: parseDmyDate(expiryDate),
        legalName: cellAt(rest, 3),
        tradingName: cellAt(rest, 4),
        nzbn: cellAt(rest, 5),
        physicalLocation: cellAt(rest, 6),
        townCity: cellAt(rest, 7),
        suspensionType: cellAt(rest, 8),
        registrationType: null,
        fcpTemplateType: null,
      })
    } else {
      rows.push({
        register,
        registrationNumber,
        status: cellAt(rest, 3),
        expiryDate: null,
        expiresOn: null,
        legalName: cellAt(rest, 4),
        tradingName: cellAt(rest, 5),
        nzbn: null,
        physicalLocation: cellAt(rest, 6),
        townCity: cellAt(rest, 7),
        suspensionType: null,
        registrationType: cellAt(rest, 1),
        fcpTemplateType: cellAt(rest, 2),
      })
    }
  }
  return rows
}

/** Per-row site links aligned with `parseRegisterResults` (null for rows without one). */
export function parseRegisterRowSiteLinks(html: string): (MpiDetailLink | null)[] {
  return extractDataRows(html).map(({ cells }) => parseRowSiteLink(cells[0] ?? ''))
}

function hasRegisterResultsMarker(html: string): boolean {
  if (/searchResultsTable/i.test(html)) return true
  return /data2Col/i.test(html) && /<h3[^>]*>\s*Search Results\s*<\/h3>/i.test(html)
}

/**
 * Classify a register POST response so a changed Visualforce layout is never
 * mistaken for a genuine "no matches" result. `OK` has parsed rows, `EMPTY` is
 * the real Search Results table with an empty tbody, and `UNEXPECTED` is
 * anything else (changed markup, login/maintenance page, empty body).
 */
export function classifyRegisterResponse(html: string, rows: readonly MpiRegisterRow[]): RegisterResponseStatus {
  if (rows.length > 0) return 'OK'
  const body = String(html ?? '').trim()
  if (!body) return 'UNEXPECTED'
  return hasRegisterResultsMarker(body) ? 'EMPTY' : 'UNEXPECTED'
}

export function mpiCertificateTitle(register: MpiRegisterName): string {
  return register === 'FOOD_IMPORTER'
    ? 'MPI FOOD IMPORTER REGISTRATION'
    : 'MPI FOOD CONTROL PLAN / NATIONAL PROGRAMME REGISTRATION'
}

export interface MpiCertificateInput {
  title: string
  kind: 'FOOD_REGISTRATION'
  reference: string
  expiresOn: string | null
  notes: string
  sourceUrl: string
}

/** Build the supplier-certificate fields for one selected register result. */
export function registerResultToCertificate(row: MpiRegisterRow, sourceUrl?: string): MpiCertificateInput {
  const typeBits = [
    row.registrationType ? `REGISTRATION TYPE: ${row.registrationType}` : '',
    row.fcpTemplateType ? `FCP TEMPLATE TYPE: ${row.fcpTemplateType}` : '',
  ].filter(Boolean)
  const location = [row.physicalLocation, row.townCity].filter(Boolean).join(', ')
  const notes = [
    row.legalName ? `LEGAL NAME: ${row.legalName}` : '',
    row.tradingName ? `TRADING NAME: ${row.tradingName}` : '',
    row.status ? `STATUS: ${row.status}` : '',
    ...typeBits,
    location ? `LOCATION: ${location}` : '',
    row.nzbn ? `NZBN: ${row.nzbn}` : '',
    row.suspensionType ? `SUSPENSION: ${row.suspensionType}` : '',
  ].filter(Boolean).join(' | ').slice(0, 4000)

  return {
    title: mpiCertificateTitle(row.register),
    kind: 'FOOD_REGISTRATION',
    reference: row.registrationNumber,
    expiresOn: row.expiresOn,
    notes,
    sourceUrl:
      sourceUrl
      ?? (row.register === 'FOOD_IMPORTER' ? MPI_REGISTER_LINKS.importerRegister : MPI_REGISTER_LINKS.fcpRegister),
  }
}
