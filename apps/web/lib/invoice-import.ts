// Deterministic, template-driven supplier-invoice text parser. No PDF library
// here — text is extracted elsewhere. No Prisma imports.

export type InvoiceDateFormat = 'DMY' | 'MDY' | 'ISO'

export type InvoiceTemplateConfig = {
  header: {
    invoiceNumber?: string[]
    invoiceDate?: string[]
    dueDate?: string[]
    subtotal?: string[]
    gst?: string[]
    total?: string[]
  }
  lineRegion?: {
    start?: string
    end?: string
  }
  columns: {
    description: number
    sku?: number
    qty: number
    unitPrice: number
    lineTotal: number
  }
  linePattern?: string
  blockPattern?: string
  dateFormat?: InvoiceDateFormat
  ignorePatterns?: string[]
}

export type ParsedInvoiceHeader = {
  invoiceNumber?: string
  invoiceDate?: string
  dueDate?: string
  subtotal?: number
  gst?: number
  total?: number
}

export type ParsedInvoiceLine = {
  description: string
  supplierSku?: string
  qty: number
  unitPrice: number
  lineTotal: number
  unit?: string
}

export type ParsedInvoice = {
  header: ParsedInvoiceHeader
  lines: ParsedInvoiceLine[]
  issues: string[]
}

const DATE_FORMATS: InvoiceDateFormat[] = ['DMY', 'MDY', 'ISO']

export const LINE_PATTERN_MAX_LENGTH = 500
export const LINE_PATTERN_REQUIRED_GROUPS = [
  'description',
  'qty',
  'unitPrice',
  'lineTotal',
] as const

function namedGroupsOf(pattern: string): Set<string> {
  const groups = new Set<string>()
  for (const match of pattern.matchAll(/\(\?<([A-Za-z][A-Za-z0-9]*)>/g)) {
    groups.add(match[1])
  }
  return groups
}

function compilePattern(pattern: unknown, flags: string): RegExp | null {
  if (typeof pattern !== 'string') return null
  const source = pattern.trim()
  if (!source || source.length > LINE_PATTERN_MAX_LENGTH) return null
  const groups = namedGroupsOf(source)
  if (LINE_PATTERN_REQUIRED_GROUPS.some((name) => !groups.has(name))) return null
  try {
    return new RegExp(source, flags)
  } catch {
    return null
  }
}

function compileLinePattern(pattern: unknown): RegExp | null {
  return compilePattern(pattern, '')
}

function compileBlockPattern(pattern: unknown): RegExp | null {
  return compilePattern(pattern, 'gm')
}

function validatePatternField(
  name: 'linePattern' | 'blockPattern',
  raw: unknown,
  flags: string,
  errors: string[],
): void {
  if (raw === undefined) return
  if (typeof raw !== 'string' || !raw.trim()) {
    errors.push(`${name} must be a non-empty string`)
    return
  }
  if (raw.length > LINE_PATTERN_MAX_LENGTH) {
    errors.push(`${name} must be ${LINE_PATTERN_MAX_LENGTH} characters or fewer`)
    return
  }
  let compiles = true
  try {
    new RegExp(raw, flags)
  } catch {
    compiles = false
  }
  if (!compiles) {
    errors.push(`${name} must be a valid regular expression`)
    return
  }
  const groups = namedGroupsOf(raw)
  const missing = LINE_PATTERN_REQUIRED_GROUPS.filter((group) => !groups.has(group))
  if (missing.length) {
    errors.push(`${name} must define named groups: ${missing.join(', ')}`)
  }
}

export function validateTemplateConfig(config: InvoiceTemplateConfig): string[] {
  const errors: string[] = []

  if (!config || typeof config !== 'object') {
    return ['config must be an object']
  }

  const hasLinePattern = typeof config.linePattern === 'string' && config.linePattern.trim() !== ''
  const hasBlockPattern = typeof config.blockPattern === 'string' && config.blockPattern.trim() !== ''

  const columns = config.columns
  if (!columns || typeof columns !== 'object') {
    if (!hasLinePattern && !hasBlockPattern) errors.push('columns is required')
  } else {
    const required: Array<keyof InvoiceTemplateConfig['columns']> = [
      'description',
      'qty',
      'unitPrice',
      'lineTotal',
    ]
    for (const key of required) {
      const value = columns[key]
      if (!Number.isInteger(value) || (value as number) < 0) {
        errors.push(`columns.${key} must be a non-negative integer`)
      }
    }
    if (columns.sku !== undefined) {
      if (!Number.isInteger(columns.sku) || columns.sku < 0) {
        errors.push('columns.sku must be a non-negative integer')
      }
    }
  }

  validatePatternField('linePattern', config.linePattern, '', errors)
  validatePatternField('blockPattern', config.blockPattern, 'gm', errors)

  if (config.dateFormat !== undefined && !DATE_FORMATS.includes(config.dateFormat)) {
    errors.push(`dateFormat must be one of ${DATE_FORMATS.join(', ')}`)
  }

  if (config.header && typeof config.header !== 'object') {
    errors.push('header must be an object')
  } else if (config.header) {
    for (const value of Object.values(config.header)) {
      if (value === undefined) continue
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        errors.push('header anchors must be arrays of strings')
        break
      }
    }
  }

  if (config.lineRegion !== undefined) {
    if (!config.lineRegion || typeof config.lineRegion !== 'object') {
      errors.push('lineRegion must be an object')
    } else {
      const { start, end } = config.lineRegion
      if (start !== undefined && typeof start !== 'string') {
        errors.push('lineRegion.start must be a string')
      }
      if (end !== undefined && typeof end !== 'string') {
        errors.push('lineRegion.end must be a string')
      }
    }
  }

  if (
    config.ignorePatterns !== undefined &&
    (!Array.isArray(config.ignorePatterns) ||
      config.ignorePatterns.some((entry) => typeof entry !== 'string'))
  ) {
    errors.push('ignorePatterns must be an array of strings')
  }

  return errors
}

function parseMoney(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let text = String(raw).trim()
  if (!text) return null
  text = text.replace(/[^0-9.,\-]/g, '')
  if (!text) return null

  const hasDot = text.includes('.')
  const hasComma = text.includes(',')

  if (hasDot && hasComma) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
      text = text.replace(/\./g, '').replace(',', '.')
    } else {
      text = text.replace(/,/g, '')
    }
  } else if (hasComma) {
    if (/,\d{2}$/.test(text)) {
      text = text.replace(/\./g, '').replace(',', '.')
    } else {
      text = text.replace(/,/g, '')
    }
  }

  const value = Number.parseFloat(text)
  return Number.isFinite(value) ? value : null
}

function parseQty(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const text = String(raw)
    .trim()
    .replace(/[^0-9.\-]/g, '')
  if (!text) return null
  const value = Number.parseFloat(text)
  return Number.isFinite(value) ? value : null
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function normaliseDate(raw: string, format: InvoiceDateFormat): string | null {
  const match = raw.match(/(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{1,4})/)
  if (!match) return null
  const first = Number.parseInt(match[1], 10)
  const second = Number.parseInt(match[2], 10)
  const third = Number.parseInt(match[3], 10)

  let year: number
  let month: number
  let day: number

  if (format === 'ISO' || match[1].length === 4) {
    year = first
    month = second
    day = third
  } else if (format === 'MDY') {
    month = first
    day = second
    year = third
  } else {
    day = first
    month = second
    year = third
  }

  if (year < 100) year += 2000
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${year}-${pad2(month)}-${pad2(day)}`
}

function getLines(text: string): string[] {
  return text.split(/\r?\n/)
}

type AnchorMatcher = {
  lineStart: RegExp
  anywhere: RegExp
}

const ANCHOR_GAP = '[^a-z0-9]*'

/**
 * Anchors ignore punctuation and connectors (including inside a word) and match
 * on word boundaries, so `Sub-Total` and `SubTotal` match each other,
 * `Tax Invoice` matches `Tax Invoice ......:` and `GST` does not match `GSTNO`.
 * Line-start matches are tried first.
 */
function compileAnchor(anchor: string): AnchorMatcher | null {
  const chars = anchor.toLowerCase().match(/[a-z0-9]/g)
  if (!chars) return null
  const body = chars.join(ANCHOR_GAP)
  return {
    lineStart: new RegExp(`^${body}(?![a-z0-9])`, 'i'),
    anywhere: new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'i'),
  }
}

function normaliseAnchors(anchors: string[] | undefined): AnchorMatcher[] {
  if (!anchors || anchors.length === 0) return []
  const matchers: AnchorMatcher[] = []
  for (const anchor of anchors) {
    const matcher = compileAnchor(anchor)
    if (matcher) matchers.push(matcher)
  }
  return matchers
}

/**
 * Header anchors match the start of a trimmed line (word boundary after the
 * anchor) first, in line order. This keeps `GST` off `GST no. ...` and `TOTAL`
 * off `SUB TOTAL`. Legacy mid-line substring hits are only used when no
 * line-start candidate exists.
 */
function lineStartRests(lines: string[], matchers: AnchorMatcher[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    for (const matcher of matchers) {
      const match = matcher.lineStart.exec(trimmed)
      if (match) out.push(trimmed.slice(match[0].length))
    }
  }
  return out
}

function substringRests(lines: string[], matchers: AnchorMatcher[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    for (const matcher of matchers) {
      const match = matcher.anywhere.exec(line)
      if (match) out.push(line.slice(match.index + match[0].length))
    }
  }
  return out
}

function firstSubstringRest(lines: string[], matchers: AnchorMatcher[]): string | null {
  for (const line of lines) {
    for (const matcher of matchers) {
      const match = matcher.anywhere.exec(line)
      if (match) return line.slice(match.index + match[0].length)
    }
  }
  return null
}

function findHeaderValue<T>(
  lines: string[],
  anchors: string[] | undefined,
  parse: (rest: string) => T | undefined,
  strict: (rest: string) => boolean,
  prefer?: (rest: string) => boolean,
): T | undefined {
  const matchers = normaliseAnchors(anchors)
  if (!matchers.length) return undefined

  const starts = lineStartRests(lines, matchers)
  const candidates = [...starts, ...substringRests(lines, matchers)]

  if (prefer) {
    for (const rest of starts) {
      if (!prefer(rest)) continue
      const value = parse(rest)
      if (value !== undefined) return value
    }
  }

  for (const rest of candidates) {
    if (!strict(rest)) continue
    const value = parse(rest)
    if (value !== undefined) return value
  }

  // Legacy fallback: the old first-substring hit, parsed with the old rules.
  const fallback = firstSubstringRest(lines, matchers)
  return fallback === null ? undefined : parse(fallback)
}

function moneyStrict(rest: string): boolean {
  const cleaned = rest.replace(/^[\s:#=]+/, '')
  return /^[\d$\-+]/.test(cleaned)
}

function isMoneyLike(rest: string): boolean {
  const cleaned = rest.replace(/^[\s:#=]+/, '')
  const match = cleaned.match(/(?:[$£€¥]\s*)?-?\d[\d,]*(?:\.\d+)?/)
  if (!match) return false
  const token = match[0]
  if (/[$£€¥]/.test(token)) return true
  if (/\.\d+$/.test(token)) return true
  return /^\d{1,3}(?:,\d{3})+$/.test(token)
}

function firstMoney(rest: string | null): number | undefined {
  if (rest === null) return undefined
  const cleaned = rest.replace(/[^0-9.,\-]/g, ' ')
  const token = cleaned.split(/\s+/).find((part) => /\d/.test(part))
  if (!token) return undefined
  const value = parseMoney(token)
  return value === null ? undefined : value
}

function firstDate(rest: string | null, format: InvoiceDateFormat): string | undefined {
  if (rest === null) return undefined
  const match = rest.match(/\d{1,4}[/\-.]\d{1,2}[/\-.]\d{1,4}/)
  if (!match) return undefined
  const value = normaliseDate(match[0], format)
  return value ?? undefined
}

function firstToken(rest: string | null): string | undefined {
  if (rest === null) return undefined
  const trimmed = rest.replace(/^[\s:#\-._=\\/…]+/, '')
  if (!trimmed) return undefined
  const cell = (trimmed.split(/\t+| {2,}/)[0] ?? '').trim()
  let token = cell.replace(/(?:\s*\*[^*\s]+\*)+\s*$/, '').trim()
  if (!token) {
    token = (trimmed.split(/\s+/)[0] ?? '').replace(/\*[^*\s]*\*/g, '').trim()
  }
  return token || undefined
}

function splitColumns(line: string): string[] {
  return line
    .trim()
    .split(/\t+| {2,}/)
    .map((part) => part.trim())
}

function findRegionAnchorIndex(lines: string[], anchor: string): number {
  const matcher = compileAnchor(anchor)
  if (!matcher) return -1
  const startMatch = lines.findIndex((line) => matcher.lineStart.test(line.trim()))
  if (startMatch >= 0) return startMatch
  return lines.findIndex((line) => matcher.anywhere.test(line))
}

const MAX_BLOCK_MATCHES = 500

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function parseBlockRegion(
  region: string[],
  blockRegex: RegExp,
  skipLine: (line: string) => boolean,
  issues: string[],
  parsedLines: ParsedInvoiceLine[],
): void {
  const parts: string[] = []
  const offsets: Array<{ offset: number; lineNumber: number }> = []
  let offset = 0
  region.forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || skipLine(line)) return
    offsets.push({ offset, lineNumber: index + 1 })
    parts.push(trimmed)
    offset += trimmed.length + 1
  })
  const blockText = parts.join('\n')

  let blockCount = 0
  for (
    let match = blockRegex.exec(blockText);
    match !== null;
    match = blockRegex.exec(blockText)
  ) {
    if (match[0].length === 0) {
      blockRegex.lastIndex += 1
      continue
    }
    if (blockCount >= MAX_BLOCK_MATCHES) {
      issues.push(`blockPattern matched more than ${MAX_BLOCK_MATCHES} blocks — extra blocks skipped`)
      break
    }
    blockCount += 1

    let lineNumber = 1
    for (const entry of offsets) {
      if (entry.offset <= match.index) lineNumber = entry.lineNumber
      else break
    }

    const groups = match.groups ?? {}
    const description = (groups.description ?? '').trim()
    if (!description) {
      issues.push(`line ${lineNumber}: missing description`)
      continue
    }
    const qty = parseQty(groups.qty)
    const unitPrice = parseMoney(groups.unitPrice)
    if (qty === null || unitPrice === null) {
      issues.push(`line ${lineNumber}: could not parse numbers`)
      continue
    }
    const rawTotal = groups.lineTotal
    const lineTotal =
      rawTotal === undefined || rawTotal.trim() === '' ? round2(qty * unitPrice) : parseMoney(rawTotal)
    if (lineTotal === null) {
      issues.push(`line ${lineNumber}: could not parse numbers`)
      continue
    }

    const parsed: ParsedInvoiceLine = { description, qty, unitPrice, lineTotal }
    const sku = (groups.sku ?? '').trim() || (groups.skuLine ?? '').trim()
    if (sku) parsed.supplierSku = sku
    const unit = (groups.unit ?? '').trim().toUpperCase()
    if (unit) parsed.unit = unit
    parsedLines.push(parsed)
  }

  if (blockCount === 0) {
    issues.push('blockPattern matched no item blocks')
  }
}

export function parseInvoiceText(text: string, config: InvoiceTemplateConfig): ParsedInvoice {
  const lines = getLines(text ?? '')
  const issues: string[] = []

  const ignored = (config.ignorePatterns ?? [])
    .map((pattern) => pattern.trim().replace(/^\^+/, '').toLowerCase())
    .filter(Boolean)
  const skipLine = (line: string): boolean => {
    const lower = line.toLowerCase()
    return ignored.some((pattern) => lower.includes(pattern))
  }

  const dateFormat: InvoiceDateFormat = config.dateFormat ?? 'DMY'

  const header: ParsedInvoiceHeader = {}
  const invoiceNumber = findHeaderValue(
    lines,
    config.header?.invoiceNumber,
    firstToken,
    (rest) => firstToken(rest) !== undefined,
  )
  if (invoiceNumber) header.invoiceNumber = invoiceNumber
  const invoiceDate = findHeaderValue(
    lines,
    config.header?.invoiceDate,
    (rest) => firstDate(rest, dateFormat),
    (rest) => firstDate(rest, dateFormat) !== undefined,
  )
  if (invoiceDate) header.invoiceDate = invoiceDate
  const dueDate = findHeaderValue(
    lines,
    config.header?.dueDate,
    (rest) => firstDate(rest, dateFormat),
    (rest) => firstDate(rest, dateFormat) !== undefined,
  )
  if (dueDate) header.dueDate = dueDate
  const subtotal = findHeaderValue(lines, config.header?.subtotal, firstMoney, moneyStrict, isMoneyLike)
  if (subtotal !== undefined) header.subtotal = subtotal
  const gst = findHeaderValue(lines, config.header?.gst, firstMoney, moneyStrict, isMoneyLike)
  if (gst !== undefined) header.gst = gst
  const total = findHeaderValue(lines, config.header?.total, firstMoney, moneyStrict, isMoneyLike)
  if (total !== undefined) header.total = total

  let region = lines
  if (config.lineRegion?.start) {
    const index = findRegionAnchorIndex(region, config.lineRegion.start)
    if (index >= 0) {
      region = region.slice(index + 1)
    } else {
      issues.push(`lineRegion.start "${config.lineRegion.start}" not found — parsing from the top`)
    }
  }
  if (config.lineRegion?.end) {
    const index = findRegionAnchorIndex(region, config.lineRegion.end)
    if (index >= 0) {
      region = region.slice(0, index)
    } else {
      issues.push(`lineRegion.end "${config.lineRegion.end}" not found — no lines parsed`)
      return { header, lines: [], issues }
    }
  }

  const parsedLines: ParsedInvoiceLine[] = []

  if (config.blockPattern !== undefined) {
    const blockRegex = compileBlockPattern(config.blockPattern)
    if (blockRegex) {
      parseBlockRegion(region, blockRegex, skipLine, issues, parsedLines)
      return { header, lines: parsedLines, issues }
    }
    issues.push('blockPattern is invalid — falling back to linePattern/columns')
  }

  const columns = config.columns ?? { description: 0, qty: 1, unitPrice: 2, lineTotal: 3 }

  let lineRegex: RegExp | null = null
  if (config.linePattern !== undefined) {
    lineRegex = compileLinePattern(config.linePattern)
    if (!lineRegex) issues.push('linePattern is invalid — falling back to columns')
  }

  region.forEach((line, index) => {
    if (!line.trim()) return
    if (skipLine(line)) return

    if (lineRegex) {
      const match = lineRegex.exec(line.trim())
      if (!match) {
        if (/^\s*\d/.test(line)) issues.push(`line ${index + 1}: did not match linePattern`)
        return
      }
      const groups = match.groups ?? {}
      const sku = (groups.sku ?? '').trim()
      const description = (groups.description ?? '')
        .trim()
        .replace(/\s+\.$/, '')
        .trim()
      if (!description) {
        issues.push(`line ${index + 1}: missing description`)
        return
      }
      const qty = parseQty(groups.qty)
      const unitPrice = parseMoney(groups.unitPrice)
      const lineTotal = parseMoney(groups.lineTotal)
      if (qty === null || unitPrice === null || lineTotal === null) {
        issues.push(`line ${index + 1}: could not parse numbers`)
        return
      }
      const parsed: ParsedInvoiceLine = { description, qty, unitPrice, lineTotal }
      if (sku) parsed.supplierSku = sku
      const unit = (groups.unit ?? '').trim().toUpperCase()
      if (unit) parsed.unit = unit
      parsedLines.push(parsed)
      return
    }

    const cells = splitColumns(line)
    const maxIndex = Math.max(
      columns.description,
      columns.qty,
      columns.unitPrice,
      columns.lineTotal,
      columns.sku ?? 0,
    )
    if (cells.length <= maxIndex) {
      issues.push(`line ${index + 1}: not enough columns`)
      return
    }

    const description = (cells[columns.description] ?? '').trim()
    if (!description) {
      issues.push(`line ${index + 1}: missing description`)
      return
    }

    const qty = parseQty(cells[columns.qty])
    const unitPrice = parseMoney(cells[columns.unitPrice])
    const lineTotal = parseMoney(cells[columns.lineTotal])
    if (qty === null || unitPrice === null || lineTotal === null) {
      issues.push(`line ${index + 1}: could not parse numbers`)
      return
    }

    const parsed: ParsedInvoiceLine = { description, qty, unitPrice, lineTotal }
    if (columns.sku !== undefined) {
      const sku = (cells[columns.sku] ?? '').trim()
      if (sku) parsed.supplierSku = sku
    }
    parsedLines.push(parsed)
  })

  return { header, lines: parsedLines, issues }
}

export function buildInvoiceLearnPrompt(supplierName: string, sampleText: string): string {
  const name = String(supplierName ?? '').trim() || 'the supplier'
  return [
    `# LEARN INVOICE TEMPLATE — ${name}`,
    '',
    'You are configuring a deterministic invoice parser. Study the sample invoice',
    'text below and return **ONLY** a JSON object that matches the template shape.',
    'Do not add commentary, markdown fences, or extra keys.',
    '',
    '## Template shape',
    '```json',
    '{',
    '  "header": {',
    '    "invoiceNumber": ["INVOICE NO"],',
    '    "invoiceDate": ["INVOICE DATE"],',
    '    "dueDate": ["DUE DATE"],',
    '    "subtotal": ["SUBTOTAL"],',
    '    "gst": ["GST"],',
    '    "total": ["TOTAL"]',
    '  },',
    '  "lineRegion": { "start": "DESCRIPTION", "end": "TOTAL" },',
    '  "columns": { "description": 0, "sku": 1, "qty": 2, "unitPrice": 3, "lineTotal": 4 },',
    '  "dateFormat": "DMY",',
    '  "ignorePatterns": ["PAGE", "CONTINUED"]',
    '}',
    '```',
    '',
    'Notes:',
    '- `columns` indexes are zero-based positions when a line is split on 2+ spaces or tabs. Used when no pattern is set.',
    '- `lineRegion.start` / `end` are case-insensitive anchors matched with punctuation tolerance (`Sub-Total` matches `SubTotal :`); rows between them are parsed. If `end` is not found, no lines are parsed and an issue is reported; a missing `start` reports an issue and parses from the top.',
    '- `linePattern` (optional) is a regex string for invoices whose columns are separated by single spaces. It needs named groups `description`, `qty`, `unitPrice` and `lineTotal`; `sku` and `unit` are optional. Anchor it with `^` and ignore any trailing repeated block with `(?:\\s+.*)?$`. When set, `columns` is ignored. Example:',
    '  `^(?<sku>\\d+)\\s+(?<description>.+?)\\s+(?<qty>\\d+(?:\\.\\d+)?)\\.?\\s+(?<unit>[A-Z]{2,4})\\s+\\.?\\s*(?<unitPrice>\\d+\\.\\d{2})\\s+(?<lineTotal>\\d+\\.\\d{2})(?:\\s+.*)?$`',
    '- `blockPattern` (optional) is a regex string for invoices that print each item across several lines (for example a code line, a description line, an optional second code line, then a `qty unitPrice [lineTotal]` line). It is compiled with the `gm` flags and matched repeatedly over the item region (one block per match): non-blank lines are trimmed and joined with `\\n`, so put `\\n` between the lines of one block and use `[ \\t]+` between values on the same line. It needs named groups `description`, `qty`, `unitPrice` and `lineTotal`; `sku`, `skuLine` and `unit` are optional, and `lineTotal` may be an optional group. `sku` (falling back to `skuLine`) becomes the supplier SKU; if `lineTotal` does not participate in a match it is calculated as `qty × unitPrice`. Example:',
    '  `^(?<sku>[A-Z0-9]+)\\n(?<description>[^\\n]+)(?:\\n(?<skuLine>(?:IPL[ \\t]+)?\\d+))?\\n(?<qty>\\d+(?:\\.\\d+)?)[ \\t]+(?<unitPrice>\\d[\\d,]*(?:\\.\\d+)?)(?:[ \\t]+(?<lineTotal>\\d[\\d,]*(?:\\.\\d+)?))?`',
    '- Precedence: a valid `blockPattern` wins over `linePattern` and `columns`; otherwise a valid `linePattern` wins over `columns`. An invalid pattern reports an issue and falls back to the next option; a valid `blockPattern` that matches no blocks reports an issue instead of falling back.',
    '- Header anchors match the start of a line first (case-insensitive, word boundary) and ignore punctuation between words, so `GST` does not match `GST no. ...`, `TOTAL` does not match `SUB TOTAL` and `Sub-Total` matches `SubTotal :`. Among line-start matches, a money-like value (currency symbol, decimal fraction or thousands separator) is preferred, so a GST registration number does not beat `GST: 1,709.00`.',
    '- `dateFormat` is one of `DMY`, `MDY`, `ISO`.',
    '- `ignorePatterns` are case-insensitive substrings for rows to skip (headers, footers, page numbers); they are not regexes, so do not use `^` or `$`.',
    '- Use the smallest set of anchors that uniquely identify each value.',
    '',
    '## Sample invoice text',
    '```',
    sampleText,
    '```',
    '',
    `Return ONLY the JSON object describing ${name}'s invoice layout.`,
  ].join('\n')
}
