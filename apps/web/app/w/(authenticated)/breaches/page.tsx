import { WorkerBreachesClient } from '@/components/worker/WorkerBreachesClient'
import { getWorkerSession } from '@/lib/worker-session'
import { workerStaffBreachAccess } from '@/lib/worker-staff-breach-access.server'
import { WorkerAccessDenied } from '@/components/worker/WorkerAccessDenied'

export default async function WorkerBreachesPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const session = await getWorkerSession()
  const access = await workerStaffBreachAccess(session)
  if (!access.allowed) {
    return <WorkerAccessDenied title="STAFF BREACHES" />
  }
  const rawStaffId = searchParams?.staffId
  const initialStaffId =
    typeof rawStaffId === 'string' ? rawStaffId : Array.isArray(rawStaffId) ? rawStaffId[0] : undefined
  return <WorkerBreachesClient initialStaffId={initialStaffId} />
}
