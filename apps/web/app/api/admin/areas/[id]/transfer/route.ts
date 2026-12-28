import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { planRoomTransfer, type RoomTransferPlan } from '@/lib/room-transfer'
import {
  buildRoomTransferSnapshot,
  executeRoomTransfer,
  loadRoomForTransfer,
  loadTransferVenue,
  type RoomTransferSession,
} from '@/lib/room-transfer.server'
import { sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'

// Room ownership transfer (#458) — ADMIN ONLY (same gate as the iVvy room map).
//   GET  ?targetVenueId=&keepSourceAsShare=&clearIvvyMapping=  -> { plan }
//        preview: what moves, what is cleared/detached, blockers + summary.
//   POST { targetVenueId, keepSourceAsShare?, clearIvvyMapping? }
//        executes the plan in one transaction and writes the `TRANSFER` audit.
//
// No schema change: every column written already exists.

const NO_STORE = { 'Cache-Control': 'no-store' }

type Prepared = { plan: RoomTransferPlan } | { response: NextResponse }

function parseBool(value: string | null): boolean {
  return value === '1' || value === 'true'
}

async function prepareTransfer(
  session: RoomTransferSession,
  roomId: string,
  input: { targetVenueId: string; keepSourceAsShare: boolean; clearIvvyMapping: boolean },
): Promise<Prepared> {
  const room = await loadRoomForTransfer(roomId)
  if (!room) return { response: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (input.targetVenueId === room.venueId) {
    return {
      response: NextResponse.json(
        { error: 'TARGET VENUE MUST BE DIFFERENT FROM THE CURRENT OWNER' },
        { status: 422 },
      ),
    }
  }
  const accessibleVenueIds = getAccessibleVenueIds(session)
  if (
    !accessibleVenueIds.includes(room.venueId) ||
    !accessibleVenueIds.includes(input.targetVenueId)
  ) {
    return {
      response: NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 }),
    }
  }
  const actorId = session.user.id ?? ''
  for (const venueId of [room.venueId, input.targetVenueId]) {
    const allowed =
      (await staffHasPermission(actorId, venueId, 'settings.sharing.manage')) ||
      (await staffHasPermission(actorId, venueId, 'settings.system.manage'))
    if (!allowed) {
      return {
        response: NextResponse.json(
          { error: 'ONLY A SHARING MANAGER CAN TRANSFER A ROOM' },
          { status: 403 },
        ),
      }
    }
  }
  const targetVenue = await loadTransferVenue(input.targetVenueId)
  if (!targetVenue || targetVenue.deletedAt || !targetVenue.isActive) {
    return {
      response: NextResponse.json(
        { error: 'TARGET VENUE IS UNKNOWN OR INACTIVE' },
        { status: 422 },
      ),
    }
  }
  const sourceVenue = await loadTransferVenue(room.venueId)
  if (!sourceVenue) {
    return { response: NextResponse.json({ error: 'ROOM VENUE NOT FOUND' }, { status: 404 }) }
  }
  const snapshot = await buildRoomTransferSnapshot({
    room,
    sourceVenue,
    targetVenue,
    keepSourceAsShare: input.keepSourceAsShare,
    clearIvvyMapping: input.clearIvvyMapping,
  })
  return { plan: planRoomTransfer(snapshot) }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (
    !(await sessionHasPermissionAnywhere(session, 'settings.sharing.manage')) &&
    !(await sessionHasPermissionAnywhere(session, 'settings.system.manage'))
  ) {
    return NextResponse.json({ error: 'ONLY A SHARING MANAGER CAN TRANSFER A ROOM' }, { status: 403 })
  }
  const sp = req.nextUrl.searchParams
  const targetVenueId = (sp.get('targetVenueId') ?? '').trim()
  if (!targetVenueId) {
    return NextResponse.json({ error: 'TARGET VENUE IS REQUIRED' }, { status: 400 })
  }
  const prepared = await prepareTransfer(session, params.id, {
    targetVenueId,
    keepSourceAsShare: parseBool(sp.get('keepSourceAsShare')),
    clearIvvyMapping: parseBool(sp.get('clearIvvyMapping')),
  })
  if ('response' in prepared) return prepared.response
  return NextResponse.json({ plan: prepared.plan }, { headers: NO_STORE })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (
    !(await sessionHasPermissionAnywhere(session, 'settings.sharing.manage')) &&
    !(await sessionHasPermissionAnywhere(session, 'settings.system.manage'))
  ) {
    return NextResponse.json({ error: 'ONLY A SHARING MANAGER CAN TRANSFER A ROOM' }, { status: 403 })
  }
  const body = (await req.json().catch(() => null)) as {
    targetVenueId?: unknown
    keepSourceAsShare?: unknown
    clearIvvyMapping?: unknown
  } | null
  const targetVenueId =
    typeof body?.targetVenueId === 'string' ? body.targetVenueId.trim() : ''
  if (!targetVenueId) {
    return NextResponse.json({ error: 'TARGET VENUE IS REQUIRED' }, { status: 400 })
  }
  const prepared = await prepareTransfer(session, params.id, {
    targetVenueId,
    keepSourceAsShare: body?.keepSourceAsShare === true,
    clearIvvyMapping: body?.clearIvvyMapping === true,
  })
  if ('response' in prepared) return prepared.response
  const { plan } = prepared
  if (plan.blockers.length > 0) {
    return NextResponse.json(
      { error: plan.blockers[0].message, blockers: plan.blockers, plan },
      { status: 409 },
    )
  }
  try {
    const result = await executeRoomTransfer(plan, session)
    return NextResponse.json({ success: true, plan, result })
  } catch (error) {
    console.error('Room transfer failed:', error)
    return NextResponse.json({ error: 'TRANSFER FAILED' }, { status: 500 })
  }
}
