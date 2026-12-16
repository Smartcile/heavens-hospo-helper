import { NextRequest, NextResponse } from 'next/server'
import { runScheduledBackup } from '@/lib/backup.server'

// External scheduler fallback for INTERNAL_CRON=false installs (#296 Phase 2).
// It runs the SAME due check as the internal cron, so calling it every few
// minutes still produces at most one archive per local day; there is no
// arbitrary "force" switch.
// Auth: Authorization: Bearer <CRON_SECRET>
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = req.headers.get('authorization') ?? ''
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const result = await runScheduledBackup()
  // A failed backup is actionable for an external scheduler, so it is a 500
  // even though the run itself never throws. SKIPPED (disabled / not due) and
  // BUSY are normal outcomes.
  return NextResponse.json(result, { status: result.status === 'FAILED' ? 500 : 200 })
}
