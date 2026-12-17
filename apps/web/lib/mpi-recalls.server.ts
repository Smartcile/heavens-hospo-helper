// Server fetch + cache for the MPI recalled-food-products page (#398, hardened
// #410). Read only: never writes. Short cache so a manager clicking CHECK
// RECALLS twice does not hammer the MPI site. Only healthy page parses are
// cached — a bot challenge, layout change or error is reported and retried.

import {
  MPI_RECALLS_LAYOUT_WARNING,
  MPI_RECALLS_URL,
  classifyRecallPage,
  parseRecallEntries,
  type RecallEntry,
  type RecallPageStatus,
} from './mpi-recalls'

export const MPI_RECALLS_TIMEOUT_MS = 12_000
const RECALLS_CACHE_TTL_MS = 10 * 60 * 1000
const MPI_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

interface RecallsCache {
  at: number
  recalls: RecallEntry[]
  status: RecallPageStatus
}

let recallsCache: RecallsCache | null = null

export function resetMpiRecallsCache(): void {
  recallsCache = null
}

export interface FetchRecallsResult {
  recalls: RecallEntry[]
  status: RecallPageStatus
  error?: string
  warning?: string
  cached?: boolean
}

export async function fetchMpiRecalls(options: { force?: boolean; now?: number } = {}): Promise<FetchRecallsResult> {
  const now = options.now ?? Date.now()
  if (!options.force && recallsCache && now - recallsCache.at < RECALLS_CACHE_TTL_MS) {
    return { recalls: recallsCache.recalls, status: recallsCache.status, cached: true }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MPI_RECALLS_TIMEOUT_MS)
  try {
    const res = await fetch(MPI_RECALLS_URL, {
      method: 'GET',
      headers: {
        'User-Agent': MPI_BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.07,*/*;q=0.7',
      },
      signal: controller.signal,
    })
    if (!res.ok) {
      return { recalls: [], status: 'UNEXPECTED', error: `THE MPI RECALLS PAGE RETURNED HTTP ${res.status}` }
    }
    const html = await res.text()
    const recalls = parseRecallEntries(html)
    const status = classifyRecallPage(html, recalls)
    if (status === 'UNEXPECTED') {
      return { recalls: [], status, warning: MPI_RECALLS_LAYOUT_WARNING }
    }
    recallsCache = { at: now, recalls, status }
    return { recalls, status }
  } catch (err) {
    const aborted = err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError'
    return {
      recalls: [],
      status: 'UNEXPECTED',
      error: aborted
        ? 'THE MPI RECALLS PAGE TIMED OUT - TRY AGAIN'
        : 'COULD NOT CONTACT THE MPI RECALLS PAGE - TRY AGAIN',
    }
  } finally {
    clearTimeout(timer)
  }
}
