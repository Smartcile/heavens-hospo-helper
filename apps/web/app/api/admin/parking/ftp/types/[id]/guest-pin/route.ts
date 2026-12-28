import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { generateAdminPin, hashAdminPin } from '@/lib/ftp-credentials.server'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { isValidAdminPin, pinHint } from '@/lib/vpermit'
import { sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'

// Set or rotate the shared PIN that opens a customer-entry link. The bcrypt
// hash stays the verification source; the encrypted copy is for the ADMIN-only
// reveal. Nothing is generated silently: send `{ pin }` or `{ generate: true }`.
// ADMIN only.

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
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

  const row = await prisma.ftpParkingType.findFirst({
    where: { id: params.id, venueId: effectiveVenueId, deletedAt: null },
    select: { id: true },
  })
  if (!row) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const wanted = typeof body.pin === 'string' ? body.pin.trim() : ''
  const generate = body.generate === true
  if (!wanted && !generate) {
    return NextResponse.json({ error: 'ENTER A PIN OR PRESS GENERATE' }, { status: 422 })
  }
  if (wanted && !isValidAdminPin(wanted)) {
    return NextResponse.json({ error: 'PIN MUST BE 4–8 DIGITS' }, { status: 422 })
  }
  const pin = wanted || generateAdminPin(6)
  await prisma.ftpParkingType.update({
    where: { id: row.id },
    data: {
      guestEntryPinHash: await hashAdminPin(pin),
      guestEntryPinHint: pinHint(pin),
      guestEntryPinEncrypted: encryptSecret(pin),
    },
  })
  return NextResponse.json(
    { pin, hint: pinHint(pin) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
