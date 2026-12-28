import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { assertBackupNotEmpty } from '@/lib/backup'
import { buildBackupPayload } from '@/lib/backup.server'
import { guardGlobalAccess } from '@/lib/permissions'

/**
 * The canonical backup download: a JSON export read through Prisma. There is
 * deliberately no `pg_dump`/`psql`/`tar` path — the runtime image ships none of
 * them, and the fallback used to return an empty archive while claiming success.
 * The payload builder is shared with the scheduled backup so both write the
 * same shape.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.view')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const includeUploads = req.nextUrl.searchParams.get('uploads') === '1'
  const stamp = new Date().toISOString().slice(0, 10)

  try {
    const { payload, stats, failedTables } = await buildBackupPayload({ includeUploads })
    assertBackupNotEmpty(stats)

    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="hospo-ops-backup-${stamp}${includeUploads ? '-with-files' : ''}.json"`,
        'Cache-Control': 'no-store',
        ...(failedTables.length > 0 ? { 'X-Backup-Failed-Tables': String(failedTables.length) } : {}),
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UNKNOWN ERROR'
    return NextResponse.json({ error: `BACKUP FAILED — ${message}` }, { status: 500 })
  }
}
