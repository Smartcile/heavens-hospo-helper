import { cookies } from 'next/headers'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { DashboardClient } from '@/components/admin/DashboardClient'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueScope } from '@/lib/active-venue'
import { canAccessAtVenue } from '@/lib/permissions'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function AdminDashboardPage() {
  const session = await getServerSession(authOptions)
  const scope = resolveActiveVenueScope(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value)
  const venueId = scope.mode === 'VENUE' ? scope.venueId : null
  // The server page hides widgets the viewer cannot read at the effective
  // venue (route remains authoritative and fails closed). SWIFTPOS_SALES,
  // SALES_PACE and COVERS need ops.inventory.view; ADMIN ALL VENUES keeps them
  // (each widget renders a per-venue breakdown).
  const canViewSwiftPosSales = await canAccessAtVenue(session, venueId, 'ops.inventory.view')
  const unavailableWidgetIds = canViewSwiftPosSales
    ? []
    : ['SWIFTPOS_SALES', 'SALES_PACE', 'COVERS']
  return (
    <DashboardClient
      role={uiAccessRole(session)}
      unavailableWidgetIds={unavailableWidgetIds}
    />
  )
}
