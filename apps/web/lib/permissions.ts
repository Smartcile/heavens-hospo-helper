import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { getManagerVenueId } from '@/lib/venue-scope'
import { areaKeyOfPermissionKey, PERMISSION_TREE } from '@/lib/permissions/registry'

/**
 * Pure access decision — the single brain behind the admin UI gating and the
 * route guards, so they cannot diverge:
 *
 *   ADMIN        → always allowed (role-level bypass)
 *   STAFF        → never allowed (admin routes are not for floor staff)
 *   MANAGER      → unrestricted (`restricted: false`) keeps legacy full access
 *                  (opt-in restriction — nothing locks out on deploy)
 *   MANAGER +    → allowed only when `grants` contains the key
 *   restricted
 */
export function resolveAccess(
  args: { role: string; restricted: boolean; grants: string[] },
  key: string,
): boolean {
  if (args.role === 'ADMIN') return true
  if (args.role !== 'MANAGER') return false
  if (!args.restricted) return true
  return args.grants.includes(key)
}

export interface EffectiveGrants {
  restricted: boolean
  grants: string[]
}

interface LoadedEffectiveGrants extends EffectiveGrants {
  role: string | null
  exists: boolean
}

async function loadEffectiveGrants(
  staffId: string,
  venueId: string | null | undefined,
): Promise<LoadedEffectiveGrants> {
  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      role: true,
      restricted: true,
      permissions: {
        where: { venueId: venueId ?? '', deletedAt: null },
        select: { permissionKey: true },
      },
      accessRoles: {
        where: { deletedAt: null },
        select: {
          venueId: true,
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
  if (!staff) return { role: null, exists: false, restricted: true, grants: [] }
  if (staff.role === 'ADMIN') {
    return { role: staff.role, exists: true, restricted: false, grants: [] }
  }

  const manual = (staff.permissions ?? []).map((grant) => grant.permissionKey)
  if (staff.role === 'MANAGER') {
    const liveAssignments = (staff.accessRoles ?? []).filter(
      (assignment) =>
        assignment.role &&
        assignment.role.deletedAt === null &&
        assignment.role.isActive,
    )
    // Any live role assignment makes the account effectively restricted (even
    // at a venue where no role is assigned), so a custom role can never leave
    // another venue unexpectedly unrestricted. Unassigning every role restores
    // the legacy `Staff.restricted` behaviour.
    const restricted = staff.restricted || liveAssignments.length > 0
    if (!venueId) {
      return {
        role: staff.role,
        exists: true,
        restricted,
        grants: [],
      }
    }
    // Role keys only apply at the venue the role is assigned for; manual
    // StaffPermission rows stay venue-scoped too. The two union.
    const roleKeys = liveAssignments
      .filter((assignment) => assignment.venueId === venueId)
      .flatMap((assignment) =>
        (assignment.role?.permissions ?? []).map((permission) => permission.permissionKey),
      )
    return {
      role: staff.role,
      exists: true,
      restricted,
      grants: restricted ? [...new Set([...roleKeys, ...manual])] : [],
    }
  }

  // Floor STAFF stay worker-app only: their grants unlock worker modules and
  // are returned verbatim. Custom access roles never apply to them.
  return {
    role: staff.role,
    exists: true,
    restricted: staff.restricted,
    grants: [...new Set(manual)],
  }
}

/**
 * The single resolver for a staff member's effective admin/worker grants at a
 * venue (#451): a live `StaffAccessRole` makes a MANAGER effectively restricted
 * without writing `Staff.restricted`, and its role keys union the manual
 * `StaffPermission` rows. ADMIN bypasses; a floor STAFF returns their manual
 * worker grants. Everything that gates access must go through this.
 */
export async function effectiveGrants(
  staffId: string,
  venueId: string | null | undefined,
): Promise<EffectiveGrants> {
  const { restricted, grants } = await loadEffectiveGrants(staffId, venueId)
  return { restricted, grants }
}

/**
 * Whether the staff member has the function grant at a venue (DB-backed).
 */
export async function staffHasPermission(staffId: string, venueId: string, key: string): Promise<boolean> {
  const loaded = await loadEffectiveGrants(staffId, venueId)
  if (!loaded.exists) return false
  return resolveAccess(
    { role: loaded.role ?? '', restricted: loaded.restricted, grants: loaded.grants },
    key,
  )
}

/**
 * Can this session perform `key` at a SPECIFIC venue? Unlike `canAccess` this
 * does not resolve the `admin-active-venue` cookie — callers pass the venue
 * whose data they are about to return, so a restricted multi-venue manager is
 * checked against THAT venue rather than whichever venue the sidebar happens to
 * be on. Grant writes are per venue, so the two must be the same venue.
 */
export async function canAccessAtVenue(
  session: Session | null,
  venueId: string | null | undefined,
  key: string,
): Promise<boolean> {
  if (!session) return false
  if (session.user.role === 'ADMIN') return true
  if (session.user.role !== 'MANAGER') return false

  const access = await effectiveGrants(session.user.id, venueId)
  return resolveAccess({ role: session.user.role, ...access }, key)
}

/**
 * Can this session perform `key`? Resolves the effective venue from the
 * `admin-active-venue` cookie (MANAGER) — grants are per venue.
 */
export async function canAccess(session: Session | null, req: NextRequest, key: string): Promise<boolean> {
  if (!session) return false
  if (session.user.role === 'ADMIN') return true
  if (session.user.role !== 'MANAGER') return false

  const venueId = getManagerVenueId(session, req)
  if (!venueId) return false

  const access = await effectiveGrants(session.user.id, venueId)
  return resolveAccess({ role: session.user.role, ...access }, key)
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
 * FTP / Free the Parking settings are ADMIN + unrestricted MANAGER only. There
 * is deliberately no permission key: a restricted manager never manages the
 * car park (settings, kiosk, parking types, staff plates or the plate log).
 * A custom access role makes the account effectively restricted too (#451).
 */
export async function canManageFtp(session: Session | null): Promise<boolean> {
  if (!session) return false
  if (session.user.role === 'ADMIN') return true
  if (session.user.role !== 'MANAGER') return false

  const access = await effectiveGrants(session.user.id, null)
  return !access.restricted
}

/** Route guard for FTP: returns a 403 NextResponse when denied, null when allowed. */
export async function guardFtpManage(session: Session | null): Promise<NextResponse | null> {
  if (await canManageFtp(session)) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/**
 * Venue-to-venue sharing (#322) is ADMIN + unrestricted MANAGER only. There is
 * deliberately no permission key: sharing moves another venue's staff, products
 * and rooms, so a restricted manager never controls it.
 */
export async function canManageVenueSharing(session: Session | null): Promise<boolean> {
  return canManageFtp(session)
}

/** Route guard for venue sharing: 403 unless ADMIN / unrestricted MANAGER. */
export async function guardVenueSharingManage(session: Session | null): Promise<NextResponse | null> {
  if (await canManageVenueSharing(session)) return null
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/**
 * The AREAS this session can see at the given venue (for nav/page gating).
 * ADMIN and unrestricted MANAGER get everything; a restricted MANAGER gets
 * the distinct areas of their granted keys.
 */
export async function sessionGrantedAreas(
  session: Session | null,
  venueId: string | null,
): Promise<string[]> {
  if (!session) return []
  if (session.user.role === 'ADMIN') return PERMISSION_TREE.map((a) => a.key)
  if (session.user.role !== 'MANAGER') return PERMISSION_TREE.map((a) => a.key)

  const access = await effectiveGrants(session.user.id, venueId)
  if (!access.restricted) return PERMISSION_TREE.map((a) => a.key)
  // A restricted manager's grants are per venue. With no resolved venue we
  // cannot know what they were granted, so fail closed rather than showing
  // every area (#323).
  if (!venueId) return []

  const areas = new Set<string>()
  for (const key of access.grants) {
    const area = areaKeyOfPermissionKey(key)
    if (area) areas.add(area)
  }
  return [...areas]
}
