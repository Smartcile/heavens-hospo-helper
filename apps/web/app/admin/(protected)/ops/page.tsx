import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'
import { resolveEffectiveVenueId } from '@/lib/venue-scope'
import { OpsClient } from '@/components/admin/OpsClient'

export default async function OpsPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  // The sidebar venue selection drives this page: the admin-active-venue
  // cookie when set, else the user's default venue.
  const cookieVenueId = cookies().get('admin-active-venue')?.value ?? null
  const activeVenueId = cookieVenueId ?? session.user.defaultVenueId ?? undefined

  // The menu builder's REFERENCE TABLE → shortcut opens the playbook, so a
  // restricted manager without that grant must not see the dead end.
  const staff =
    session.user.role === 'MANAGER'
      ? await prisma.staff.findUnique({ where: { id: session.user.id }, select: { restricted: true } })
      : null
  const effectiveVenueId = resolveEffectiveVenueId(session, cookieVenueId) ?? session.user.venueId
  const grants = staff?.restricted
    ? await prisma.staffPermission.findMany({
        where: { staffId: session.user.id, venueId: effectiveVenueId, deletedAt: null },
        select: { permissionKey: true },
      })
    : []
  const canViewGuides = resolveAccess(
    { role: session.user.role, restricted: staff?.restricted ?? false, grants: grants.map((g) => g.permissionKey) },
    'training.playbook.view',
  )

  return (
    <OpsClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={activeVenueId}
      canViewGuides={canViewGuides}
    />
  )
}
