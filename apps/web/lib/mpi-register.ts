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

/**
 * Extract the Visualforce form inputs from the register GET page. Prefers
 * `<form id="j_id0:j_id2">`, falling back to the first form that contains a
 * keyword field. Submit inputs are deliberately kept (they must be present by
 * name in the POST), and hidden ViewState* inputs outside the form are added
 * when the form doesn't already supply them.
 */
export function extractRegisterForm(html: string): RegisterForm {
  const formRe = /<form\b[^>]*>[\s\S]*?<\/form>/gi
  const forms: { openTag: string; inner: string }[] = []
  let match: RegExpExecArray | null
  while ((match = formRe.exec(html))) {
    const whole = match[0]
    const openEnd = whole.indexOf('>') + 1
    forms.push({ openTag: whole.slice(0, openEnd), inner: whole.slice(openEnd, whole.length - '</form>'.length) })
  }
  if (forms.length === 0) return { action: null, inputs: [] }

  let chosen =
    forms.find((form) => /id\s*=\s*["']j_id0:j_id2["']/i.test(form.openTag))
    ?? forms.find((form) => /<input\b[^>]*name\s*=\s*["'][^"']*keyword[^"']*["']/i.test(form.inner))
    ?? forms[0]

  const openAttrs = parseAttributes(chosen.openTag)
  const action = openAttrs.action ? openAttrs.action.trim() || null : null
  const inputs: RegisterFormInput[] = []

  const inputRe = /<input\b[^>]*>/gi
  let inputMatch: RegExpExecArray | null
  while ((inputMatch = inputRe.exec(chosen.inner))) {
    const attrs = parseAttributes(inputMatch[0])
    const name = (attrs.name ?? '').trim()
    if (!name) continue
    inputs.push({ name, value: attrs.value ?? '' })
  }

  const selectRe = /<select\b[^>]*>[\s\S]*?<\/select>/gi
  let selectMatch: RegExpExecArray | null
  while ((selectMatch = selectRe.exec(chosen.inner))) {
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

  // Visualforce keeps the required ViewState hidden inputs outside the form
  // (in `<span id="ajax-view-state">`), and a POST without them returns zero
  // rows. Collect any page-level hidden ViewState* inputs that aren't already
  // present, keeping the in-form value on a name collision.
  const seenNames = new Set(inputs.map((input) => input.name))
  const pageInputRe = /<input\b[^>]*>/gi
  let pageInputMatch: RegExpExecArray | null
  while ((pageInputMatch = pageInputRe.exec(html))) {
    const attrs = parseAttributes(pageInputMatch[0])
    const name = (attrs.name ?? '').trim()
    if (!name || !/viewstate/i.test(name)) continue
    if ((attrs.type ?? '').trim().toLowerCase() !== 'hidden') continue
    if (seenNames.has(name)) continue
    seenNames.add(name)
    inputs.push({ name, value: attrs.value ?? '' })
  }

  return { action, inputs }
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

/**
 * Parse the `dataRow` table rows from a register response for the given
 * register's column layout.
 */
export function parseRegisterResults(html: string, register: MpiRegisterName): MpiRegisterRow[] {
  if (!html) return []
  const rows: MpiRegisterRow[] = []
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
    expiresOn: row.register === 'FOOD_IMPORTER' ? row.expiresOn : null,
    notes,
    sourceUrl:
      sourceUrl
      ?? (row.register === 'FOOD_IMPORTER' ? MPI_REGISTER_LINKS.importerRegister : MPI_REGISTER_LINKS.fcpRegister),
  }
}
