import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import {
  markSecretBrokerTest,
  secretBrokerTestCooldown,
  testSecretBroker,
} from '@/lib/automation/secret-broker.server'
import { guardGlobalAccess } from '@/lib/permissions'

// ADMIN-only diagnostic for the automation secret broker (#231 Phase B).
// Resolves the supplied reference and returns `{ ok, fields, … }` metadata
// only. Usernames, passwords and TOTP secrets are never part of the response.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  {
    const denied = await guardGlobalAccess(session, 'settings.system.manage')
    if (denied) return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403, headers: NO_STORE })
  }

  const body = (await req.json().catch(() => null)) as { secretRef?: unknown } | null
  const secretRef = typeof body?.secretRef === 'string' ? body.secretRef.trim() : ''
  if (!secretRef) {
    return NextResponse.json({ error: 'secretRef is required' }, { status: 422, headers: NO_STORE })
  }

  // Cheap per-process throttle: every test performs a fresh `bw login` +
  // unlock, and the vault rate-limits machine accounts.
  const waitMs = secretBrokerTestCooldown()
  if (waitMs > 0) {
    const seconds = Math.ceil(waitMs / 1000)
    return NextResponse.json(
      { error: `TEST COOLDOWN — RETRY IN ${seconds}s` },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(seconds) } },
    )
  }
  markSecretBrokerTest()

  const result = await testSecretBroker(secretRef)
  return NextResponse.json(result, { headers: NO_STORE })
}
