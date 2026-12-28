import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import { kioskCodeError, normaliseKioskCode } from '@/lib/parking-kiosk'
import { generateKioskCode, hashKioskCode, kioskCodeHint } from '@/lib/parking-kiosk.server'
import { decryptSecret, encryptSecret } from '@/lib/secret-encryption.server'
import { sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'

// Set, rotate or reveal the kiosk code. A manual code is stored as a sha256
// hash (verification) plus an AES-256-GCM encrypted copy (ADMIN reveal only).
// Nothing is generated silently: the caller sends `{ code }` or
// `{ generate: true }`. ADMIN only — managers can run the kiosk but not change
// or read the device code.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await sessionHasPermissionAnywhere(session, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  const effectiveVenueId = resolved.context.effectiveVenueId

  const wanted = typeof body.code === 'string' ? body.code.trim() : ''
  const generate = body.generate === true
  if (!wanted && !generate) {
    return NextResponse.json({ error: 'ENTER A CODE OR PRESS GENERATE' }, { status: 422 })
  }

  const code = wanted ? normaliseKioskCode(wanted) : generateKioskCode(8)
  const invalid = kioskCodeError(code)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 422 })

  const data = {
    kioskCodeHash: hashKioskCode(code),
    kioskCodeHint: kioskCodeHint(code),
    kioskCodeEncrypted: encryptSecret(code),
    deletedAt: null,
  }

  await prisma.ftpSettings.upsert({
    where: { venueId: effectiveVenueId },
    create: { venueId: effectiveVenueId, ...data },
    update: data,
  })

  return NextResponse.json({ code, hint: data.kioskCodeHint }, { headers: NO_STORE })
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await sessionHasPermissionAnywhere(session, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403 })
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  // Reveal endpoints are blocked for a shared receiver even for ADMIN (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) {
    return NextResponse.json(
      { error: readOnly.error },
      { status: readOnly.status, headers: NO_STORE },
    )
  }
  const effectiveVenueId = resolved.context.effectiveVenueId

  const row = await prisma.ftpSettings.findFirst({
    where: { venueId: effectiveVenueId, deletedAt: null },
    select: { kioskCodeEncrypted: true, kioskCodeHash: true },
  })
  const code = decryptSecret(row?.kioskCodeEncrypted)
  if (!code) {
    return NextResponse.json(
      { error: row?.kioskCodeHash ? 'SET A NEW CODE TO REVEAL' : 'NO KIOSK CODE SET' },
      { status: 404, headers: NO_STORE },
    )
  }
  return NextResponse.json({ code }, { headers: NO_STORE })
}
