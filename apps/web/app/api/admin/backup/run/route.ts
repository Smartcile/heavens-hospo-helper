import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { runBackupNow } from '@/lib/backup.server'
import { guardGlobalAccess } from '@/lib/permissions'

// BACK UP NOW: ADMIN-only and install-wide. Runs regardless of the configured
// schedule, but a run already in progress (another instance or a double click)
// is a 409 so two archives are never written at once.
export async function POST() {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const result = await runBackupNow()

  if (result.status === 'BUSY') {
    return NextResponse.json(
      { error: 'BACKUP ALREADY RUNNING', status: result.status },
      { status: 409 },
    )
  }
  if (result.status === 'FAILED') {
    return NextResponse.json(
      { error: result.error ?? 'BACKUP FAILED', status: result.status },
      { status: 500 },
    )
  }

  return NextResponse.json({
    status: result.status,
    path: result.path ?? null,
    bytes: result.bytes ?? null,
    warning: result.warning ?? null,
    pruned: result.pruned ?? [],
    failedTables: result.failedTables ?? [],
  })
}
