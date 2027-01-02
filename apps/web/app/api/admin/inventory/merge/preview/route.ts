import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  inventoryMergeErrorResponse,
  parseInventoryMergeIds,
  previewInventoryItemMerge,
} from '@/lib/inventory-merge.server'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const deniedEdit = await guardAccess(session, req, 'ops.inventory.edit')
  if (deniedEdit) return deniedEdit
  const deniedDelete = await guardAccess(session, req, 'ops.inventory.delete')
  if (deniedDelete) return deniedDelete

  const rawBody = await req.json().catch(() => null)
  const parsed = parseInventoryMergeIds(rawBody)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const scoped = requireScopedVenueId(session, req, parsed.venueId ?? null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)

  if (
    !(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit')) ||
    !(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.delete'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const preview = await previewInventoryItemMerge({
      masterId: parsed.masterId!,
      duplicateIds: parsed.duplicateIds!,
      venueId: scoped.venueId,
    })
    return NextResponse.json(preview)
  } catch (error) {
    return inventoryMergeErrorResponse(error)
  }
}
