import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { loadBackupSettings, defaultBackupTimezone, type BackupPrismaClient, type BackupSettingsRow } from '@/lib/backup.server'
import { parseBackupTime } from '@/lib/backup-schedule'
import { guardGlobalAccess } from '@/lib/permissions'

// Scheduled backups are install-wide (the database is shared by every venue),
// so they are ADMIN-only exactly like the backup download itself.

const MIN_RETAIN_COUNT = 1
const MAX_RETAIN_COUNT = 90

function serialise(settings: BackupSettingsRow) {
  return {
    enabled: settings.enabled,
    timeOfDay: settings.timeOfDay,
    includeUploads: settings.includeUploads,
    retainCount: settings.retainCount,
    lastRunAt: settings.lastRunAt,
    lastStatus: settings.lastStatus,
    lastError: settings.lastError,
    lastWarning: settings.lastWarning,
    lastPath: settings.lastPath,
    lastBytes: settings.lastBytes,
  }
}

function normaliseTime(value: string): string {
  const parsed = parseBackupTime(value)
  if (!parsed) return value
  return `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`
}

export async function GET() {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const settings = await loadBackupSettings(prisma as unknown as BackupPrismaClient)
  return NextResponse.json({
    settings: serialise(settings),
    timezone: defaultBackupTimezone(),
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID SETTINGS' }, { status: 400 })
  }
  const { enabled, timeOfDay, includeUploads, retainCount } = body as Record<string, unknown>

  if (typeof enabled !== 'boolean') {
    return NextResponse.json({ error: 'enabled (boolean) required' }, { status: 400 })
  }
  if (typeof includeUploads !== 'boolean') {
    return NextResponse.json({ error: 'includeUploads (boolean) required' }, { status: 400 })
  }
  if (!parseBackupTime(timeOfDay)) {
    return NextResponse.json({ error: 'timeOfDay must be HH:mm' }, { status: 400 })
  }
  if (
    typeof retainCount !== 'number' ||
    !Number.isInteger(retainCount) ||
    retainCount < MIN_RETAIN_COUNT ||
    retainCount > MAX_RETAIN_COUNT
  ) {
    return NextResponse.json(
      { error: `retainCount must be a whole number ${MIN_RETAIN_COUNT}–${MAX_RETAIN_COUNT}` },
      { status: 400 },
    )
  }

  const saved = await prisma.backupSettings.upsert({
    where: { id: 'global' },
    // Every write goes through upsert; reviving a soft-deleted row keeps the
    // last-run history because the row keeps its id.
    create: {
      id: 'global',
      enabled,
      timeOfDay: normaliseTime(timeOfDay as string),
      includeUploads,
      retainCount,
    },
    update: {
      enabled,
      timeOfDay: normaliseTime(timeOfDay as string),
      includeUploads,
      retainCount,
      deletedAt: null,
    },
    select: {
      enabled: true,
      timeOfDay: true,
      includeUploads: true,
      retainCount: true,
      lastRunAt: true,
      lastStatus: true,
      lastError: true,
      lastWarning: true,
      lastPath: true,
      lastBytes: true,
    },
  })

  return NextResponse.json({ settings: serialise(saved as BackupSettingsRow) })
}
