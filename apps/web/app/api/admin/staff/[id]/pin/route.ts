import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { guardAccess } from '@/lib/permissions'
import { decryptSecret } from '@/lib/secret-encryption.server'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'

// Reveal a staff member's floor PIN. ADMIN only, no-store, and scoped to the
// venues the session can access so an admin cannot read another venue's PIN.
// A legacy row with only a bcrypt hash returns 404 SET A NEW PIN TO REVEAL; the
// existing PIN still works for worker login.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) {
    return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403 })
  }

  const accessible = getAccessibleVenueIds(session)
  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findFirst({
    where: {
      id: params.id,
      deletedAt: null,
      ...staffVenueAccessWhere(accessible, sourceVenueIds),
    },
    select: { pin: true, pinEncrypted: true },
  })
  if (!staff) {
    return NextResponse.json({ error: 'NOT FOUND' }, { status: 404, headers: NO_STORE })
  }

  const pin = decryptSecret(staff.pinEncrypted)
  if (!pin) {
    return NextResponse.json(
      {
        error: staff.pin ? 'SET A NEW PIN TO REVEAL' : 'NO PIN SET',
      },
      { status: 404, headers: NO_STORE },
    )
  }
  return NextResponse.json({ pin }, { headers: NO_STORE })
}
