import { DepartmentsClient } from '@/components/admin/DepartmentsClient'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function DepartmentsPage() {
  const session = await getServerSession(authOptions)
  return <DepartmentsClient role={uiAccessRole(session)} venueId={session!.user.venueId} />
}
