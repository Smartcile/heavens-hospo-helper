import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { ALL_VENUES } from '@/lib/active-venue'
import { areaKeyOfPermissionKey, PERMISSION_TREE } from '@/lib/permissions/registry'

/**
 * Pure access decision — the single brain behind the admin UI gating and the
 * route guards, so they cannot diverge (#631). Admin-side access is purely the
 * set of permission keys granted by the staff member's live Access Role at the
 * venue; there is no role-level bypass.
 */
export function resolveAccess(grants: readonly string[], key: string): boolean {
  return grants.includes(key)
}

export interface EffectiveGrants {
  grants: string[]
}

interface LoadedEffectiveGrants extends EffectiveGrants {
  exists: boolean
}

async function loadEffectiveGrants(
  staffId: string,
  venueId: string | null | undefined,
): Promise<LoadedEffectiveGrants> {
  if (!staffId || !venueId) return { exists: false, grants: [] }
  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      isActive: true,
      deletedAt: true,
      accessRoles: {
        where: { deletedAt: null, venueId },
        select: {
          role: {
            select: {
              deletedAt: true,
              isActive: true,
              permissions: { select: { permissionKey: true } },
            },
          },
        },
      },
    },
  })
  if (!staff || staff.deletedAt || !staff.isActive) return { exists: false, grants: [] }

  const grants = new Set<string>()
  for (const assignment of staff.accessRoles ?? []) {
    const role = assignment.role
    if (!role || role.deletedAt !== null || !role.isActive) continue
    for (const permission of role.permissions ?? []) grants.add(permission.permissionKey)
  }
  return { exists: true, grants: [...grants] }
}

/**
 * The single resolver for a staff member's effective admin grants at a venue
 * (#451/#631): the union of permission keys on their live Access Role assigned
 * at that venue. No live role assignment = no access. Manual StaffPermission
 * rows and Staff.role are no longer read.
 */
export async function effectiveGrants(
  staffId: string,
  venueId: string | null | undefined,
): Promise<EffectiveGrants> {
  const { grants } = await loadEffectiveGrants(staffId, venueId)
  return { grants }
}

/** Whether the staff member has the function grant at a venue (DB-backed). */
export async function staffHasPermission(staffId: string, venueId: string, key: string): Promise<boolean> {
  const loaded = await loadEffectiveGrants(staffId, venueId)
  if (!loaded.exists) return false
  return resolveAccess(loaded.grants, key)
}

type SessionLike = {
  user: { id: string; venueId?: string; availableVenueIds?: string[] }
} | null

/**
 * The venues a session is allowed to act on. A worker-only session (no
 * accessible admin venue) gets an empty list and fails closed.
 */
function sessionVenueIds(session: SessionLike): string[] {
  if (!session) return []
  const user = session.user
  const ids = [
    ...(user?.availableVenueIds ?? []),
    ...(user?.availableVenueIds === undefined && user?.venueId ? [user.venueId] : []),
  ].filter((id): id is string => typeof id === 'string' && id.trim() !== '')
  return [...new Set(ids)]
}

/**
 * Can this session perform `key` at a SPECIFIC venue? Unlike `canAccess` this
 * does not resolve the `admin-active-venue` cookie — callers pass the venue
 * whose data they are about to return.
 */
export async function canAccessAtVenue(
  session: Session | null,
  venueId: string | null | undefined,
  key: string,
): Promise<boolean> {
  if (!session || !venueId) return false
  return staffHasPermission(session.user.id, venueId, key)
}

/** True when the session holds `key` at ANY of its accessible venues. */
export async function sessionHasPermissionAnywhere(
  session: SessionLike | Session | null,
  key: string,
): Promise<boolean> {
  if (!session) return false
  const venueIds = sessionVenueIds(session)
  if (venueIds.length === 0) return false
  const results = await Promise.all(
    venueIds.map((venueId) => staffHasPermission(session.user.id, venueId, key)),
  )
  return results.some(Boolean)
}

/**
 * Can this session perform `key`? Resolves the effective venue from the
 * `admin-active-venue` cookie; under a multi-venue ALL scope it is allowed when
 * the key is granted at any accessible venue.
 */
export async function canAccess(session: Session | null, req: NextRequest, key: string): Promise<boolean> {
  if (!session) return false
  const ticket = req?.cookies?.get?.('admin-active-venue')?.value
  const cookie = typeof ticket === 'string' ? ticket : null
  const venueIds = sessionVenueIds(session)
  if (venueIds.length === 0) return false
  if (cookie && cookie !== ALL_VENUES && venueIds.includes(cookie)) {
    return staffHasPermission(session.user.id, cookie, key)
  }
  if (venueIds.length === 1) {
    return staffHasPermission(session.user.id, venueIds[0], key)
  }
  return sessionHasPermissionAnywhere(session, key)
}

/** Route guard: returns a 403 NextResponse when denied, null when allowed. */
export async function guardAccess(
  session: Session | null,
  req: NextRequest,
  key: string,
): Promise<NextResponse | null> {
  const allowed = await canAccess(session, req, key)
  if (allowed) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/**
 * Route guard for install-wide / system actions gated by a single permission
 * key (backups, files, venue CRUD, integration settings, …). Allowed when the
 * session grants the key at any of its accessible venues.
 */
export async function guardGlobalAccess(
  session: Session | null,
  key: string,
  options: { status?: number } = {},
): Promise<NextResponse | null> {
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const allowed = await sessionHasPermissionAnywhere(session, key)
  if (allowed) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: options.status ?? 403 })
}

/** FTP / Free the Parking settings require the integrations manage key. */
export async function canManageFtp(session: Session | null): Promise<boolean> {
  return sessionHasPermissionAnywhere(session, 'settings.integrations.manage')
}

/** Route guard for FTP: returns a 403 NextResponse when denied, null when allowed. */
export async function guardFtpManage(session: Session | null): Promise<NextResponse | null> {
  if (await canManageFtp(session)) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/** Venue-to-venue sharing requires the sharing manage key (#322/#631). */
export async function canManageVenueSharing(session: Session | null): Promise<boolean> {
  return sessionHasPermissionAnywhere(session, 'settings.sharing.manage')
}

/** Route guard for venue sharing: 403 unless the sharing manage key is held. */
export async function guardVenueSharingManage(session: Session | null): Promise<NextResponse | null> {
  if (await canManageVenueSharing(session)) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/**
 * The AREAS this session can see at the given venue (for nav/page gating).
 * Derived from the venue's granted permission keys; no resolved venue falls
 * back to the union of every accessible venue.
 */
export async function sessionGrantedAreas(
  session: Session | null,
  venueId: string | null,
): Promise<string[]> {
  if (!session) return []
  const venueIds = venueId ? [venueId] : sessionVenueIds(session)
  if (venueIds.length === 0) return []
  const grantSets = await Promise.all(
    venueIds.map((id) => effectiveGrants(session.user.id, id)),
  )
  const areas = new Set<string>()
  for (const { grants } of grantSets) {
    for (const key of grants) {
      const area = areaKeyOfPermissionKey(key)
      if (area) areas.add(area)
    }
  }
  return PERMISSION_TREE.filter((area) => areas.has(area.key)).map((area) => area.key)
}
