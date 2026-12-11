import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { TrainingClient } from '@/components/admin/TrainingClient'

export default async function TrainingPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenueId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  // The menu builder's ?menu= shortcut may only prefill a NEW table when the
  // session can create a guide (its SAVE needs training.playbook.create).
  const staff =
    session.user.role === 'MANAGER'
      ? await prisma.staff.findUnique({ where: { id: session.user.id }, select: { restricted: true } })
      : null
  const effectiveVenueId = activeVenueId
  const grants = staff?.restricted
    ? await prisma.staffPermission.findMany({
        where: { staffId: session.user.id, venueId: effectiveVenueId, deletedAt: null },
        select: { permissionKey: true },
      })
    : []
  const canCreateGuides = resolveAccess(
    { role: session.user.role, restricted: staff?.restricted ?? false, grants: grants.map((g) => g.permissionKey) },
    'training.playbook.create',
  )

  return (
    <TrainingClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      canCreateGuides={canCreateGuides}
    />
  )
}
