import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { WorkerDashboardClient } from '@/components/worker/WorkerDashboardClient'

export default async function DashboardPage() {
  const session = await getServerSession(authOptions)
  const hasAdminAccess = Boolean(session?.user?.hasAdminAccess)
  return <WorkerDashboardClient hasAdminAccess={hasAdminAccess} />
}
