import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { decryptSecret } from '@/lib/secret-encryption.server'

// Reveal a parking type's stored PINs (admin PIN, event PIN, customer-entry
// PIN). ADMIN only; the response is no-store and the PINs never appear in any
// list payload. A legacy row that only has hashes returns null for each secret
// (the UI shows SET A NEW PIN TO REVEAL) — the hash still verifies as before.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403 })
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const row = await prisma.ftpParkingType.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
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
