import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  previewBaseRate,
  previewClockRole,
  roleOptionsForPositions,
  type ClockRolePreview,
  type StaffPositionRateRow,
} from '@/lib/clock-rate'
import { isPayHiddenFromViewer, stripStaffPayFields } from '@/lib/pay-visibility'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { loadVenueLocationScope } from '@/lib/swiftpos-venue-locations.server'
import { swiftPosLocationOptionsForScope } from '@/lib/swiftpos-venue-locations'

// GET ?venueId=&staffId=&positionId= — edit-modal option lists (#580): active
// roles at the venue with payroll-identical rate previews for the person, plus
// the SwiftPOS locations the clock can be stamped with. Guarded by
// team.clocks.view (saving still requires team.clocks.manual) and venue-scoped
// — deliberately not `/api/admin/positions` (which needs training.playbook.view
// and ignores the manager's active-venue lock).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.clocks.view')
  if (denied) return denied

  const url = req.nextUrl
  const scoped = requireScopedVenueId(session, req, url.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.clocks.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const staffId = (url.searchParams.get('staffId') ?? '').trim()
  if (!staffId) {
    return NextResponse.json({ error: 'STAFF IS REQUIRED' }, { status: 400 })
  }
  const positionIdParam = (url.searchParams.get('positionId') ?? '').trim() || null

  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      id: true,
      hourlyRate: true,
      payHidden: true,
      positions: { select: { positionId: true, hourlyRate: true } },
    },
  })
  if (!staff) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const [positions, canSeeHiddenPay, locationScope] = await Promise.all([
    prisma.position.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, hourlyRate: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    canViewHiddenPay(session, venueId),
    loadVenueLocationScope(venueId),
  ])

  const visibleStaff = stripStaffPayFields(
    staff,
    isPayHiddenFromViewer(staff.payHidden === true, canSeeHiddenPay),
  )
  const staffPositions: StaffPositionRateRow[] = Array.isArray(visibleStaff.positions)
    ? visibleStaff.positions
    : []
  const staffRate = visibleStaff.hourlyRate ?? null
  const roleOptions = roleOptionsForPositions({
    positions: Array.isArray(positions) ? positions : [],
    staffPositions,
    staffRate,
  })
  const baseRate = previewBaseRate({ staffPositions, staffRate })

  // The clock's current role may be no longer active (or from another venue
  // before a transfer); still preview its name/rate so the edit modal can show
  // it until the manager picks another role.
  let current: ClockRolePreview | null = null
  if (positionIdParam) {
    const active = roleOptions.find((option) => option.id === positionIdParam)
    if (active) {
      current = {
        positionId: active.id,
        positionName: active.name,
        rate: active.rate,
        held: active.held,
      }
    } else {
      const position = await prisma.position.findUnique({
        where: { id: positionIdParam },
        select: { id: true, name: true, hourlyRate: true },
      })
      if (position) {
        current = previewClockRole({
          positionId: position.id,
          positionName: position.name,
          positionRate: position.hourlyRate,
          staffPositions,
          staffRate,
        })
      }
    }
  }

  const swiftPosLocations = swiftPosLocationOptionsForScope({
    mode: locationScope.mode,
    lookupLocations: locationScope.lookupLocations,
    ownership: locationScope.ownership,
    ownLocations: locationScope.view.ownLocations,
  })

  return NextResponse.json(
    { positions: roleOptions, baseRate, current, swiftPosLocations },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
