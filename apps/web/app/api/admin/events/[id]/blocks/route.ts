import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  type EventBlockInput,
  logEventEvent,
  saveEventBlocks,
  validateBlockPayload,
} from '@/lib/events.server'
import { loadBlockLibrary } from '@/lib/beo-block-defs.server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'

type Params = { params: { id: string } }

/** PUT /api/admin/events/[id]/blocks — replace the event's blocks wholesale. */
export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.blocks')
  if (denied) return denied

  const scoped =
    { venueId: { in: getAccessibleVenueIds(session) } }
  const event = await prisma.event.findFirst({
    where: { id: params.id, deletedAt: null, ...scoped },
    select: { id: true, venueId: true },
  })
  if (!event) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (event.venueId && !(await staffHasPermission(session.user.id, event.venueId, 'events.events.blocks'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as { blocks?: EventBlockInput[]; historyNote?: string }
  const blocks = Array.isArray(body.blocks) ? body.blocks : []

  const library = await loadBlockLibrary(event.venueId)
  const invalid = validateBlockPayload(blocks, library)
  if (invalid.length > 0) {
    return NextResponse.json({ error: `Unknown block type: ${invalid.join(', ')}` }, { status: 400 })
  }

  const result = await saveEventBlocks(params.id, blocks, library)
  await logEventEvent(
    params.id,
    'BLOCKS',
    `BLOCKS SAVED — ${result.saved.length} BLOCK(S)`,
  )
  // An LLM prompt apply sends a summary of WHAT CHANGED — never the pasted
  // customer message (privacy contract: history is rendered by the viewer).
  if (typeof body.historyNote === 'string' && body.historyNote.trim()) {
    await logEventEvent(params.id, 'LLM_PASTE', body.historyNote.trim())
  }

  return NextResponse.json(result)
}
