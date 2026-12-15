// MPI recalled food products cross-check (#398). Pure parser + conservative
// matcher. The MPI list is the authority — the app only points at possible
// matches for a manager to verify; nothing is written.

import { MPI_REGISTER_LINKS, decodeHtmlEntities } from './mpi-register'

export const MPI_RECALLS_URL = MPI_REGISTER_LINKS.recalls

export interface RecallEntry {
  title: string
  url: string
  year: string | null
}

function clean(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function attrValue(attrs: string, name: string): string | null {
  const doubleQuoted = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs)
  if (doubleQuoted) return decodeHtmlEntities(doubleQuoted[1])
  const singleQuoted = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i').exec(attrs)
  if (singleQuoted) return decodeHtmlEntities(singleQuoted[1])
  const bare = new RegExp(`\\b${name}\\s*=\\s*([^\\s>]+)`, 'i').exec(attrs)
  return bare ? decodeHtmlEntities(bare[1]) : null
}

const GENERIC_LINK_TEXT =
  /^(read more|learn more|view|view all|see all|see more|next|previous|back to top|skip to|food recalls|recalled food products|recalls|home|contact us|share|print|email|facebook|twitter|linkedin)/i

function isRecallHref(href: string): boolean {
  const lower = href.toLowerCase()
  if (!/^https?:\/\//i.test(lower)) return false
  if (lower.includes('#') && !lower.includes('recalled-food-products/')) return false
  if (/[?&](page|p)=/.test(lower)) return false
  if (/\/(search|tag|author|category)\b/.test(lower)) return false
  if (lower.includes('/recalled-food-products/')) {
    const trimmed = lower.replace(/\/+$/, '')
    if (trimmed === MPI_RECALLS_URL.toLowerCase().replace(/\/+$/, '')) return false
    return true
  }
  return lower.includes('/food-recalls-and-complaints/') && lower.includes('/recall')
}

/**
 * Tolerantly parse recall entries from the MPI recalled-food-products page.
 * Anchors are walked together with headings so a year heading ("2026") carries
 * onto the entries beneath it. Generic nav links are dropped.
 */
export function parseRecallEntries(html: string): RecallEntry[] {
  if (!html) return []
  const out: RecallEntry[] = []
  const seen = new Set<string>()
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let currentYear: string | null = null
  let match: RegExpExecArray | null

  while ((match = re.exec(html))) {
    if (match[1]) {
      const heading = clean(match[2])
      const year = /\b(20\d{2})\b/.exec(heading)
      if (year) currentYear = year[1]
      continue
    }
    const attrs = match[3] ?? ''
    const hrefRaw = attrValue(attrs, 'href')
    if (!hrefRaw) continue
    let url: string
    try {
      url = new URL(hrefRaw, MPI_RECALLS_URL).toString()
    } catch {
      continue
    }
    if (!isRecallHref(url)) continue
    const title = clean(match[4] ?? '').replace(/\s*[-|]\s*(Ministry for Primary Industries|MPI).*$/i, '').trim()
    if (title.length < 4) continue
    if (GENERIC_LINK_TEXT.test(title)) continue
    const dedupeKey = `${url.toLowerCase()}|${title.toLowerCase()}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const year = currentYear
      ?? /\b(20\d{2})\b/.exec(title)?.[1]
      ?? /\/(20\d{2})\//.exec(url)?.[1]
      ?? null
    out.push({ title, url, year })
    if (out.length >= 400) break
  }
  return out
}

// ─── Conservative matching ───────────────────────────────────────────────────

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'new', 'fresh', 'frozen', 'chilled',
  'food', 'foods', 'product', 'products', 'ltd', 'limited', 'company', 'group', 'nz',
  'zealand', 'brand', 'pack', 'packed', 'bag', 'bags', 'ready', 'eat', 'due', 'recall',
  'recalled', 'recalls', 'warning', 'consumer', 'level', 'batch', 'date', 'best', 'before',
  'use', 'all', 'may', 'contains', 'undeclared', 'possible', 'presence', 'range', 'mix',
  'made', 'sold', 'store', 'stores', 'purchase', 'return', 'refund', 'selected', 'some',
])

export function recallTokens(name: string): string[] {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((token) => (token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token))
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token))
}

export function recallNameMatches(entityName: string, recallTitle: string): boolean {
  const entityTokens = [...new Set(recallTokens(entityName))]
  if (entityTokens.length === 0) return false
  const recallTokenSet = new Set(recallTokens(recallTitle))
  if (recallTokenSet.size === 0) return false

  const shared = entityTokens.filter((token) => recallTokenSet.has(token))
  if (shared.length === 0) return false

  if (entityTokens.length === 1) {
    const token = entityTokens[0]
    return token.length >= 4 && recallTokenSet.has(token)
  }
  const ratio = shared.length / entityTokens.length
  if (ratio < 0.5) return false
  if (shared.length >= 2) return true
  return Math.max(...shared.map((token) => token.length)) >= 6
}

export interface RecallEntity {
  id: string
  name: string
}

export type RecallMatchKind = 'SUPPLIER' | 'INVENTORY_ITEM' | 'MENU_ITEM'

export interface RecallMatch {
  recallTitle: string
  recallUrl: string
  kind: RecallMatchKind
  id: string
  name: string
}

const MAX_MATCHES = 100

export function matchRecalls(args: {
  recalls: readonly RecallEntry[]
  suppliers?: readonly RecallEntity[]
  inventoryItems?: readonly RecallEntity[]
  menuItems?: readonly RecallEntity[]
}): RecallMatch[] {
  const groups: { kind: RecallMatchKind; entities: readonly RecallEntity[] }[] = [
    { kind: 'SUPPLIER', entities: args.suppliers ?? [] },
    { kind: 'INVENTORY_ITEM', entities: args.inventoryItems ?? [] },
    { kind: 'MENU_ITEM', entities: args.menuItems ?? [] },
  ]
  const matches: RecallMatch[] = []
  const seen = new Set<string>()
  for (const recall of args.recalls) {
    for (const group of groups) {
      for (const entity of group.entities) {
        if (!entity?.name || !entity.id) continue
        if (!recallNameMatches(entity.name, recall.title)) continue
        const key = `${recall.url}|${group.kind}|${entity.id}`
        if (seen.has(key)) continue
        seen.add(key)
        matches.push({
          recallTitle: recall.title,
          recallUrl: recall.url,
          kind: group.kind,
          id: entity.id,
          name: entity.name,
        })
        if (matches.length >= MAX_MATCHES) return matches
      }
    }
  }
  return matches
}

export function recallMatchKindLabel(kind: RecallMatchKind): string {
  if (kind === 'SUPPLIER') return 'SUPPLIER'
  if (kind === 'INVENTORY_ITEM') return 'INVENTORY ITEM'
  return 'MENU ITEM'
}
