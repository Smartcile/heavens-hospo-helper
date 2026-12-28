import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { feedbackActor, feedbackHistoryEntry } from '@/lib/feedback.server'
import {
  FEEDBACK_MAX_BODY,
  FEEDBACK_MAX_ROWS,
  buildFeedbackImportIdempotencyKey,
  cleanFeedbackLine,
  cleanFeedbackText,
  dayKeyToDate,
  detectFeedbackRisk,
  normaliseFeedbackSourceUrl,
  parseFeedbackDay,
  parseFeedbackRating,
  parseFeedbackSubscores,
} from '@/lib/feedback'
import { normaliseEmail } from '@/lib/customer-match'
import { normaliseImportKey } from '@/lib/import/similarity'
import {
  FEEDBACK_CSV_PRESETS,
  feedbackCsvPreset,
  feedbackImportRefsToExisting,
  type FeedbackImportValues,
} from '@/lib/feedback-sources'
import type { ImportRowAction, ImportSummary } from '@/lib/import/types'

const MAX_WARNINGS = 200
const MAX_PAYLOAD_CHARS = 50_000

interface RawImportRow {
  action?: ImportRowAction
  values?: Partial<FeedbackImportValues>
}

function text(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).trim()
}

function parseImportRating(
  rawRating: unknown,
  rawScale: unknown,
  defaultScale: number,
): { rating: number | null; scale: number; warning: string | null } {
  const scaleNumber = Number(rawScale)
  const scale =
    Number.isFinite(scaleNumber) && scaleNumber >= 1 && scaleNumber <= 100
      ? Math.round(scaleNumber)
      : defaultScale
  if (rawRating == null || String(rawRating).trim() === '') {
    return { rating: null, scale, warning: null }
  }
  const parsed = parseFeedbackRating(rawRating, scale)
  if (parsed.warning) {
    return { rating: null, scale: parsed.scale ?? scale, warning: parsed.warning }
  }
  return { rating: parsed.rating, scale: parsed.scale ?? scale, warning: null }
}

function sanitisePayload(raw: unknown): { payload: Record<string, string> | null; dropped: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { payload: null, dropped: false }
  const out: Record<string, string> = {}
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 100) break
    const key = rawKey.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!key) continue
    const value = typeof rawValue === 'string' || typeof rawValue === 'number' ? String(rawValue) : ''
    out[key] = value.slice(0, 4000)
    count += 1
  }
  if (count === 0) return { payload: null, dropped: false }
  if (JSON.stringify(out).length > MAX_PAYLOAD_CHARS) return { payload: null, dropped: true }
  return { payload: out, dropped: false }
}

/** GET /api/admin/feedback/import?venueId= — existing keys for the preview. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const items = await prisma.feedbackItem.findMany({
    where: { venueId },
    select: { id: true, idempotencyKey: true },
    orderBy: { createdAt: 'desc' },
    take: 10_000,
  })

  return NextResponse.json({
    venueId,
    items,
    existing: feedbackImportRefsToExisting(items),
    presets: FEEDBACK_CSV_PRESETS.map((preset) => ({
      key: preset.key,
      label: preset.label,
      source: preset.source,
      description: preset.description,
      defaultScale: preset.defaultScale,
    })),
  })
}

/**
 * POST /api/admin/feedback/import — commit reviewed CSV rows.
 *
 * The server re-derives every idempotency key (never trusts a client key) and
 * re-checks against existing rows in the venue inside the transaction — keys
 * of soft-deleted rows are included, so re-import skips them as ALREADY
 * IMPORTED. Restoring a deleted item is explicit via the inbox UI. Only CREATE
 * is supported; UPDATE/REVIVE/SKIP rows are skipped with a warning.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { venueId?: string; rows?: RawImportRow[] } | null
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }
  const scoped = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const rawRows = Array.isArray(body.rows) ? body.rows : null
  if (!rawRows || rawRows.length === 0) {
    return NextResponse.json({ error: 'NO ROWS TO IMPORT' }, { status: 400 })
  }
  if (rawRows.length > FEEDBACK_MAX_ROWS) {
    return NextResponse.json({ error: `TOO MANY ROWS - MAX ${FEEDBACK_MAX_ROWS}` }, { status: 400 })
  }

  const actor = feedbackActor(session)

  try {
    const summary = await prisma.$transaction(
      async (tx): Promise<ImportSummary> => {
        const out: ImportSummary = { created: 0, updated: 0, revived: 0, skipped: 0, warnings: [] }
        const warn = (message: string) => {
          if (message && out.warnings.length < MAX_WARNINGS) out.warnings.push(message)
        }
        const skip = (message: string) => {
          out.skipped += 1
          if (message) warn(message)
        }

        const existingRows = await tx.feedbackItem.findMany({
          where: { venueId },
          select: { idempotencyKey: true },
          take: 20_000,
        })
        const existingKeys = new Set(existingRows.map((row) => normaliseImportKey(row.idempotencyKey)))

        for (let index = 0; index < rawRows.length; index += 1) {
          const raw = rawRows[index] ?? {}
          const action = raw.action ?? 'CREATE'
          if (action === 'SKIP') {
            skip('')
            continue
          }
          if (action !== 'CREATE') {
            skip('IMPORTS ONLY CREATE NEW FEEDBACK - ROW SKIPPED')
            continue
          }

          const v = (raw.values ?? {}) as Partial<FeedbackImportValues>
          const def = feedbackCsvPreset(typeof v.preset === 'string' ? v.preset : 'GENERIC')

          const bodyText = cleanFeedbackText(v.body, FEEDBACK_MAX_BODY * 2)
          const ratingResult = parseImportRating(v.rating, v.ratingScale, def.defaultScale)
          if (!bodyText && ratingResult.rating == null) {
            skip('FEEDBACK SKIPPED - REVIEW TEXT OR RATING IS REQUIRED')
            continue
          }
          if (bodyText.length > FEEDBACK_MAX_BODY) {
            skip(`FEEDBACK SKIPPED - REVIEW TEXT IS LIMITED TO ${FEEDBACK_MAX_BODY} CHARACTERS`)
            continue
          }

          const receivedDay = parseFeedbackDay(v.receivedAt)
          if (!receivedDay) {
            const rawDate = text(v.receivedAt).slice(0, 40)
            skip(
              rawDate
                ? `FEEDBACK SKIPPED - REVIEW DATE "${rawDate}" IS NOT RECOGNISED`
                : 'FEEDBACK SKIPPED - REVIEW DATE IS MISSING (NO DATE INVENTED)',
            )
            continue
          }

          if (ratingResult.warning) warn(`ROW ${index + 1}: ${ratingResult.warning}`)

          const subscores = parseFeedbackSubscores(v.subscores)

          let serviceDay: string | null = null
          if (v.serviceDate != null && String(v.serviceDate).trim() !== '') {
            serviceDay = parseFeedbackDay(v.serviceDate)
            if (!serviceDay) {
              warn(`ROW ${index + 1}: VISIT DATE "${text(v.serviceDate).slice(0, 40)}" IS NOT RECOGNISED - LEFT BLANK`)
            }
          }

          const authorLabel = cleanFeedbackLine(v.authorLabel, 200) || null
          const authorPhone = cleanFeedbackLine(v.authorPhone, 40) || null
          let authorEmail: string | null = cleanFeedbackLine(v.authorEmail, 254).toLowerCase() || null
          if (authorEmail && !normaliseEmail(authorEmail)) {
            warn(`ROW ${index + 1}: AUTHOR EMAIL IS NOT VALID - LEFT BLANK`)
            authorEmail = null
          }
          const externalId = cleanFeedbackLine(v.externalId, 200) || null

          const urlResult = normaliseFeedbackSourceUrl(v.sourceUrl)
          let sourceUrl: string | null = null
          if (urlResult === undefined) {
            warn(`ROW ${index + 1}: SOURCE URL MUST START WITH HTTP:// OR HTTPS:// - LEFT BLANK`)
          } else {
            sourceUrl = urlResult
          }

          const { payload, dropped } = sanitisePayload(v.raw)
          if (dropped) warn(`ROW ${index + 1}: ORIGINAL CSV ROW WAS TOO LARGE TO STORE AS PAYLOAD`)

          const idempotencyKey = buildFeedbackImportIdempotencyKey({
            source: def.source,
            externalId,
            authorLabel,
            authorEmail,
            rating: ratingResult.rating,
            ratingScale: ratingResult.scale,
            receivedAt: receivedDay,
            body: bodyText,
            sourceUrl,
          })
          const keyForCompare = normaliseImportKey(idempotencyKey)
          if (existingKeys.has(keyForCompare)) {
            skip(`FEEDBACK "${authorLabel ?? 'UNKNOWN AUTHOR'}" ALREADY IMPORTED - ROW SKIPPED`)
            continue
          }

          const risk = detectFeedbackRisk(bodyText)
          await tx.feedbackItem.create({
            data: {
              venueId,
              source: def.source,
              externalId,
              idempotencyKey,
              authorLabel,
              authorEmail,
              authorPhone,
              rating: ratingResult.rating,
              ratingScale: ratingResult.scale,
              ...(subscores ? { subscores: subscores as Prisma.InputJsonValue } : {}),
              body: bodyText,
              receivedAt: dayKeyToDate(receivedDay),
              serviceDate: serviceDay ? dayKeyToDate(serviceDay) : null,
              sourceUrl,
              ...(payload ? { payload } : {}),
              status: 'NEW',
              riskFlag: risk.riskFlag,
              riskReason: risk.riskReason,
              history: [
                feedbackHistoryEntry('IMPORTED', actor, {
                  note: `IMPORTED FROM ${def.label} CSV`,
                }),
              ],
            },
          })
          existingKeys.add(keyForCompare)
          out.created += 1
        }

        return out
      },
      { timeout: 60_000 },
    )

    return NextResponse.json(summary, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'IMPORT FAILED - NOTHING WAS IMPORTED' }, { status: 500 })
  }
}
