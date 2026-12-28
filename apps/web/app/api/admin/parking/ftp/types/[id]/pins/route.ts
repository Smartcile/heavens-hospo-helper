import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import { decryptSecret } from '@/lib/secret-encryption.server'
import { sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'

// Reveal a parking type's stored PINs (admin PIN, event PIN, customer-entry
// PIN). ADMIN only; the response is no-store and the PINs never appear in any
// list payload. A legacy row that only has hashes returns null for each secret
// (the UI shows SET A NEW PIN TO REVEAL) — the hash still verifies as before.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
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
  // Pin reveal is blocked on a shared receiver even for ADMIN (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) {
    return NextResponse.json(
      { error: readOnly.error },
      { status: readOnly.status, headers: NO_STORE },
    )
  }
  const effectiveVenueId = resolved.context.effectiveVenueId

  const row = await prisma.ftpParkingType.findFirst({
    where: { id: params.id, venueId: effectiveVenueId, deletedAt: null },
    select: {
      adminPinEncrypted: true,
      kioskPinEncrypted: true,
      guestEntryPinEncrypted: true,
    },
  })
  if (!row) {
    return NextResponse.json({ error: 'NOT FOUND' }, { status: 404, headers: NO_STORE })
  }

  return NextResponse.json(
    {
      adminPin: decryptSecret(row.adminPinEncrypted),
      kioskPin: decryptSecret(row.kioskPinEncrypted),
      guestEntryPin: decryptSecret(row.guestEntryPinEncrypted),
    },
    { headers: NO_STORE },
  )
}
