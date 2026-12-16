import { NextRequest, NextResponse } from 'next/server'
import { runScheduledSalesPulls } from '@/lib/swiftpos-sales-pull.server'

// External scheduler fallback for the SwiftPOS morning sales pull (#123). The
// internal scheduler checks every minute (self-gated per venue from the DB by
// `swiftPosSalesPullTime` + the trading-day row). This route is the external
// fallback; `?force=1` bypasses the pull-time gate but still never duplicates
// an existing day and never auto-retries a FAILED day.
// Auth: Authorization: Bearer <CRON_SECRET>
// Read-only against SwiftDOSnet; writes only the SwiftPosSalesRun cache row.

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
  const results = await runScheduledSalesPulls({ force })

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
