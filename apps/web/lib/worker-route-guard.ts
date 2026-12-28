import { NextResponse } from 'next/server'
import type { WorkerSession } from '@hospo-ops/types'
import { workerProfileAllows } from '@/lib/worker-access.server'

/**
 * Worker routes that are infrastructure and deliberately stay unguarded by the
 * worker-profile layer (#450). Every OTHER `/api/worker/**\/route.ts` must call
 * `requireWorkerKey` (enforced by `app/api/worker/route-guard-coverage.test.ts`):
 *   - login / logout / switch            session lifecycle
 *   - session / session/refresh          idle timeout + sliding session
 *   - upload / upload-video              shared media intake (auth-only)
 *   - weather                            venue weather strip (auth-only)
 *   - access                             the access endpoint itself
 */
export const WORKER_INFRA_ROUTE_ALLOWLIST = [
  'login/route.ts',
  'logout/route.ts',
  'session/route.ts',
  'session/refresh/route.ts',
  'switch/route.ts',
  'upload/route.ts',
  'upload-video/route.ts',
  'weather/route.ts',
  'access/route.ts',
] as const

/**
 * Self-scoped worker routes that gate on the resolved `workerStaffBreachAccess`
 * capability instead of a single `requireWorkerKey`: any worker may read and
 * acknowledge their OWN conduct record (when one exists), while the venue-wide
 * register still requires `worker.breaches.view` through the resolver.
 */
export const WORKER_SELF_SCOPED_ROUTE_ALLOWLIST = [
  'breaches/route.ts',
  'breaches/[id]/route.ts',
  'breaches/access/route.ts',
] as const

/**
 * Guard a worker route with a `worker.<area>.<fn>` registry key. Returns a 401
 * when there is no worker session and a 403 ACCESS DENIED when the worker's
 * assigned profile (or role/grant baseline) does not allow the key; null when
 * allowed. Changes take effect on the next request (resolved from the DB).
 */
export async function requireWorkerKey(
  session: WorkerSession | null,
  key: string,
): Promise<NextResponse | null> {
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const allowed = await workerProfileAllows(session, key)
  if (allowed) return null
  return NextResponse.json({ error: 'ACCESS DENIED', requiredKey: key }, { status: 403 })
}
