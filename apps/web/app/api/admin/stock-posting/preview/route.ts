import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { isSalesDateKey, salesDateRangeError } from '@/lib/swiftpos'
import { isStockPostingSource } from '@/lib/stock-ledger'
import {
  previewOrderPosting,
  previewStocktakePosting,
  previewSwiftPosSalesPosting,
} from '@/lib/stock-posting.server'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * GET /api/admin/stock-posting/preview — the READ-ONLY stock ledger preview
 * (#116 Phase 0).
 *
 * Returns the per-item quantities an order day, a SwiftPOS sales range or a
 * completed stocktake implies, with the opening balance, the warnings and the
 * proposed idempotency key. It NEVER writes: no posting, no movement, no
 * balance and no `InventoryItem.totalQty` change. P1 adds the post/reverse
 * routes behind ops.inventory.adjust.
 *
 * `source=ORDER` (default, `&date=YYYY-MM-DD`),
 * `source=SWIFTPOS_SALES` (`&from=&to=`), `source=STOCKTAKE` (`&recordId=`).
 * RECEIPT / WASTE / MANUAL / REVERSAL are named in the schema but not
 * previewable yet — they answer 422 rather than an empty plan.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Read-only: the inventory VIEW grant is enough. P1 adds
  // ops.inventory.movements (ledger) and ops.inventory.adjust (post/reverse).
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, timezone: true },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })

  const today = formatDateKey(getTodayDate(venue.timezone))
  const source = req.nextUrl.searchParams.get('source') || 'ORDER'
  if (!isStockPostingSource(source)) {
    return NextResponse.json({ error: 'UNKNOWN SOURCE' }, { status: 400 })
  }

  if (source === 'ORDER') {
    const date = req.nextUrl.searchParams.get('date') || today
    if (!DATE_RE.test(date) || !isSalesDateKey(date)) {
      return NextResponse.json({ error: 'date must be a real YYYY-MM-DD date' }, { status: 400 })
    }
    const result = await previewOrderPosting({ venueId, date })
    if (!result.ok) return NextResponse.json(result.body, { status: result.status })
    return NextResponse.json(result.preview, { headers: { 'Cache-Control': 'no-store' } })
  }

  if (source === 'SWIFTPOS_SALES') {
    const from = req.nextUrl.searchParams.get('from') || today
    const to = req.nextUrl.searchParams.get('to') || from
    const dateError = salesDateRangeError(from, to)
    if (dateError) return NextResponse.json({ error: dateError }, { status: 400 })
    const result = await previewSwiftPosSalesPosting({ venueId, from, to })
    if (!result.ok) return NextResponse.json(result.body, { status: result.status })
    return NextResponse.json(result.preview, { headers: { 'Cache-Control': 'no-store' } })
  }

  if (source === 'STOCKTAKE') {
    const recordId = req.nextUrl.searchParams.get('recordId')
    if (!recordId) return NextResponse.json({ error: 'recordId is required' }, { status: 400 })
    const result = await previewStocktakePosting({ venueId, recordId })
    if (!result.ok) return NextResponse.json(result.body, { status: result.status })
    return NextResponse.json(result.preview, { headers: { 'Cache-Control': 'no-store' } })
  }

  return NextResponse.json(
    {
      error:
        'THIS SOURCE CANNOT BE PREVIEWED YET — USE ORDER, SWIFTPOS_SALES OR STOCKTAKE',
    },
    { status: 422 },
  )
}
