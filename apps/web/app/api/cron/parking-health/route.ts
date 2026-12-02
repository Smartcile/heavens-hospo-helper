import { NextRequest, NextResponse } from 'next/server'
import { runParkingHealthChecks } from '@/lib/parking-health.server'
import { runFtpHealthChecks } from '@/lib/ftp-health.server'
import { runFtpClaimPipelineHealthChecks } from '@/lib/ftp-claim-health.server'

// External scheduler fallback. The internal scheduler runs this daily at 05:00
// and the FTP claim pipeline every 5 minutes.
// Auth: Authorization: Bearer <CRON_SECRET>
// `?force=1` re-runs venues already checked today.

async function authenticate(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const auth = req.headers.get('authorization') ?? ''
  return auth === `Bearer ${secret}`
}

export async function GET(req: NextRequest) {
  if (!(await authenticate(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const force = req.nextUrl.searchParams.get('force') === '1'
  const [results, ftpResults, pipelineResults] = await Promise.all([
    runParkingHealthChecks({ force }),
    runFtpHealthChecks({ force }),
    runFtpClaimPipelineHealthChecks(),
  ])

  return NextResponse.json({
    checked: results.length,
    failed: results.filter((r) => !r.ok && !r.skipped).length,
    skipped: results.filter((r) => r.skipped).length,
    results,
    ftp: {
      checked: ftpResults.length,
      failed: ftpResults.filter((r) => !r.ok && !r.skipped).length,
      skipped: ftpResults.filter((r) => r.skipped).length,
      results: ftpResults,
    },
    // The app's own claim DB path (#241). Runs on every call; it is cheap and
    // never touches vPermit or a real parking session.
    pipeline: {
      checked: pipelineResults.length,
      failed: pipelineResults.filter((r) => !r.ok).length,
      results: pipelineResults,
    },
  })
}
