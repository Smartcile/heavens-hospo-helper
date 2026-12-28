import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { brokerStatus } from '@/lib/automation/secret-broker.server'
import { guardGlobalAccess } from '@/lib/permissions'

// ADMIN-only, no permission key (same rule as the parking kiosk code): the
// secret broker is infrastructure configuration, not venue work. Reports
// configuration state and the last redacted error — never a credential value.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  {
    const denied = await guardGlobalAccess(session, 'settings.system.manage')
    if (denied) return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403, headers: NO_STORE })
  }

  return NextResponse.json(brokerStatus(), { headers: NO_STORE })
}
