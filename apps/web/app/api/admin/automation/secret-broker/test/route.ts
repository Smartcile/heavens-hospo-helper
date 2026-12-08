import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { testSecretBroker } from '@/lib/automation/secret-broker.server'

// ADMIN-only diagnostic for the automation secret broker (#231 Phase B).
// Resolves the supplied reference and returns `{ ok, fields, … }` metadata
// only. Usernames, passwords and TOTP secrets are never part of the response.

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'ADMIN ONLY' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as { secretRef?: unknown } | null
  const secretRef = typeof body?.secretRef === 'string' ? body.secretRef.trim() : ''
  if (!secretRef) {
    return NextResponse.json({ error: 'secretRef is required' }, { status: 422, headers: NO_STORE })
  }

  const result = await testSecretBroker(secretRef)
  return NextResponse.json(result, { headers: NO_STORE })
}
