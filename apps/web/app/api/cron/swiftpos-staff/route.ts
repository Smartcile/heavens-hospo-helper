import { NextRequest, NextResponse } from 'next/server'
import { runSwiftPosStaffSyncAll } from '@/lib/swiftpos-staff.server'

// External scheduler fallback for the daily SwiftPOS staff sync. The internal
// scheduler runs the same job at 07:00; it only snapshots clerks and never
// links, creates or unlinks staff.
// Auth: Authorization: Bearer <CRON_SECRET>
// `?force=1` re-runs a venue already refreshed today.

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
  const results = await runSwiftPosStaffSyncAll({ force })

  const statuses = results.map((row) =>
    'result' in row ? row.result.status : ('FAILED' as const),
  )
  const synced = statuses.filter((status) => status === 'OK').length
  const failed = statuses.filter((status) => status === 'FAILED').length
  const skipped = statuses.filter((status) => status === 'SKIPPED').length

  return NextResponse.json({
    venues: results.length,
    synced,
    failed,
    skipped,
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
