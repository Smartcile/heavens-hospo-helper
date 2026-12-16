import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { resolveWorkerAccessForSession } from '@/lib/worker-access.server'

export const dynamic = 'force-dynamic'

/**
 * GET /api/worker/access (#450) — the worker-app's effective access map.
 *
 * Returns `{ allowedKeys, profileName, isDefault, isAdminOverride, firstName }`.
 * The worker dashboard uses it to hide disallowed tiles and skip their fetches;
 * the API routes are still guarded server-side. No assignment = the legacy
 * default (`isDefault: true`); ADMIN and unrestricted managers always get every
 * key (`isAdminOverride: true`).
 */
export async function GET() {
  const session = await getWorkerSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await resolveWorkerAccessForSession(session)
  return NextResponse.json(
    {
      ...access,
      firstName: session.firstName ?? '',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
