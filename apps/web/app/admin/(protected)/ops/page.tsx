import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { effectiveGrants, resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { OpsClient } from '@/components/admin/OpsClient'

export default async function OpsPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  // The sidebar venue selection drives this page: the admin-active-venue
  // cookie when set, else the user's default venue.
  const activeVenueId = resolveActiveVenueId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  // The menu builder's REFERENCE TABLE → shortcut opens the playbook: VIEW is
  // enough to open an existing table, but starting a new one needs CREATE (its
  // SAVE would 403). A restricted manager's grants decide both.
  const effectiveVenueId = activeVenueId
  const effective =
    session.user.role === 'MANAGER'
      ? await effectiveGrants(session.user.id, effectiveVenueId)
      : { restricted: false, grants: [] }
  const access = {
    role: session.user.role,
    restricted: effective.restricted,
    grants: effective.grants,
  }
  const canViewGuides = resolveAccess(access, 'training.playbook.view')
  const canCreateGuides = resolveAccess(access, 'training.playbook.create')
  // Stock ledger preview (#116 Phase 0) — read-only, so the inventory VIEW grant
  // is the only gate. Nothing is posted from this tab.
  const canPreviewStock = resolveAccess(access, 'ops.inventory.view')
  // Supplier-document automation (#231) — the tab shows a locked state
  // without VIEW; creating jobs or bridge change sets needs CREATE. APPROVE is
  // the decision grant; APPLY needs RUN plus the invoice write grant.
  const canViewAutomation = resolveAccess(access, 'ops.automation.view')
  const canCreateAutomation = resolveAccess(access, 'ops.automation.create')
  const canApproveAutomation = resolveAccess(access, 'ops.automation.approve')
  const canApplyAutomation =
    resolveAccess(access, 'ops.automation.run') && resolveAccess(access, 'ops.purchasing.edit')
  // Match canManageFtp (lib/permissions): ADMIN + unrestricted managers only.
  // A custom access role makes the account effectively restricted too (#451).
  const canManageFtp =
    session.user.role === 'ADMIN' ||
    (session.user.role === 'MANAGER' && !effective.restricted)

  // Which saved menus already have a reference table? Only a view-only manager
  // needs the list (to hide a shortcut that could not create one); anyone with
  // CREATE keeps the shortcut on every saved menu. The menu builder and
  // /api/admin/menus both show a MANAGER their home venue, so match that —
  // an active-venue cookie must not hide a home-venue table.
  const menuVenueId = session.user.role === 'ADMIN' ? activeVenueId ?? session.user.venueId : session.user.venueId
  const linked = canViewGuides && !canCreateGuides
    ? await prisma.guide.findMany({
        where: { venueId: menuVenueId, sourceMenuId: { not: null }, deletedAt: null },
        select: { sourceMenuId: true },
      })
    : []
  const linkedMenuIds = [...new Set(linked.map((g) => g.sourceMenuId).filter((id): id is string => !!id))]
  // The menu list reads a MANAGER's home venue and an ADMIN's page venue
  // (falling back to the home venue under ALL VENUES), so derive the serving-
  // hours timezone from that same venue.
  const servingVenueId =
    session.user.role === 'MANAGER' ? session.user.venueId : pageVenueId || session.user.venueId
  const venueTimezone = servingVenueId
    ? (await prisma.venue.findUnique({ where: { id: servingVenueId }, select: { timezone: true } }))?.timezone ?? null
    : null

  return (
    <OpsClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      venueTimezone={venueTimezone}
      canViewGuides={canViewGuides}
      canCreateGuides={canCreateGuides}
      linkedMenuIds={linkedMenuIds}
      canManageFtp={canManageFtp}
      canViewAutomation={canViewAutomation}
      canCreateAutomation={canCreateAutomation}
      canPreviewStock={canPreviewStock}
      canApproveAutomation={canApproveAutomation}
      canApplyAutomation={canApplyAutomation}
    />
  )
}
