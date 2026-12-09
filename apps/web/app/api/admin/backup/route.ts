import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { assertBackupNotEmpty } from '@/lib/backup'
import { collectUploads, exportDatabase } from '@/lib/backup.server'

/**
 * The canonical backup download: a JSON export read through Prisma. There is
 * deliberately no `pg_dump`/`psql`/`tar` path — the runtime image ships none of
 * them, and the fallback used to return an empty archive while claiming success.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const includeUploads = req.nextUrl.searchParams.get('uploads') === '1'
  const stamp = new Date().toISOString().slice(0, 10)

  try {
    const { prisma } = await import('@hospo-ops/db')
    const { data, stats, failedTables } = await exportDatabase(prisma)
    assertBackupNotEmpty(stats)

    const uploads = includeUploads ? await collectUploads() : null
    const json = JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        data,
        ...(uploads ? { uploads: uploads.files } : {}),
      },
      null,
      2,
    )

    return new NextResponse(json, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="hospo-ops-backup-${stamp}${uploads ? '-with-files' : ''}.json"`,
        'Cache-Control': 'no-store',
        ...(failedTables.length > 0 ? { 'X-Backup-Failed-Tables': String(failedTables.length) } : {}),
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UNKNOWN ERROR'
    return NextResponse.json({ error: `BACKUP FAILED — ${message}` }, { status: 500 })
  }
}
