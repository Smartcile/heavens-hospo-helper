import { SettingsClient } from '@/components/admin/SettingsClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { canManageFtp, canManageVenueSharing, sessionGrantedAreas } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { hubRedirect } from '@/lib/ops-redirect'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  // Floor plans moved to Events → Rooms & Plans.
  if (searchParams?.tab === 'floorplans') {
    hubRedirect('/admin/events', 'rooms', 'table-plans', searchParams)
  }
  // Suppliers moved to Ops → Inventory & Stocktake → SUPPLIERS.
  if (searchParams?.tab === 'suppliers') {
    hubRedirect('/admin/ops', 'inventory', 'suppliers', searchParams)
  }
  // Units of measure moved to Ops → Inventory & Stocktake → UNITS OF MEASURE.
  if (searchParams?.tab === 'uoms') {
    hubRedirect('/admin/ops', 'inventory', 'uoms', searchParams)
  }

  const session = await getServerSession(authOptions)
  const cookieStore = cookies()
  const activeVenueId = resolveActiveVenueId(
    session,
    cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  const grantedAreas = await sessionGrantedAreas(session, activeVenueId)
  // FTP (Free the Parking) is ADMIN + unrestricted MANAGER only. A restricted
  // manager never sees the tab; a direct ?tab=ftp lands back on the first tab.
  const manageFtp = await canManageFtp(session)
  if (searchParams?.tab === 'ftp' && !manageFtp) {
    redirect('/admin/settings')
  }
  // SHARING is ADMIN + unrestricted MANAGER only (#322).
  const manageSharing = await canManageVenueSharing(session)
  if (searchParams?.tab === 'sharing' && !manageSharing) {
    redirect('/admin/settings')
  }
  return (
    <SettingsClient
      staffId={session!.user.id}
      role={uiAccessRole(session)}
      sessionVenueId={session!.user.venueId}
      defaultVenueId={pageVenueId}
      venueIsDemo={session!.user.venueIsDemo}
      grantedAreas={grantedAreas}
      canManageFtp={manageFtp}
      canManageSharing={manageSharing}
    />
  )
}
