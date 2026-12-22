import { NextRequest, NextResponse } from 'next/server'
import { runScheduledGiftCardActivitySync } from '@/lib/gift-card-pos-sync.server'

// External scheduler fallback for the SwiftPOS gift-card activity sync
// (#568 Phase 3, #595). The internal scheduler checks every minute
// (self-gated per venue-local day after the venue's sales pull time by the
// persisted state). This route is the external fallback; `?force=1` bypasses
// the daily/time gate but never the per-venue run lock and never duplicates
// already-recorded ledger events. Read-only GETs against SwiftDOSnet; writes
// only HHH ledger/card/run rows.
// Auth: Authorization: Bearer <CRON_SECRET>

async function authenticate(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const auth = req.headers.get('authorization') ?? ''
  return auth === `Bearer ${secret}`
}

async function run(req: NextRequest) {
  if (!(await authenticate(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const force = req.nextUrl.searchParams.get('force') === '1'
  const results = await runScheduledGiftCardActivitySync({ force })

  return NextResponse.json({
    venues: results.length,
    complete: results.filter((row) => row.status === 'COMPLETE').length,
    partial: results.filter((row) => row.status === 'PARTIAL').length,
    failed: results.filter((row) => row.status === 'FAILED' || row.status === 'ERROR').length,
    skipped: results.filter((row) => row.status === 'SKIPPED').length,
    results,
  })
}

/** Scheduler fallback. GET is the documented form; POST is accepted for schedulers that prefer it. */
export async function GET(req: NextRequest) {
  return run(req)
}

export async function POST(req: NextRequest) {
  return run(req)
}
