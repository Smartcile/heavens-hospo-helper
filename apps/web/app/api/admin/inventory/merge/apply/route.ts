import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  applyInventoryItemMerge,
  inventoryMergeErrorResponse,
  parseInventoryMergeIds,
} from '@/lib/inventory-merge.server'
import type { InventoryMergeChoices } from '@/lib/inventory-merge'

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

  const record = parsed.body ?? {}
  const choicesRaw = record.choices
  if (
    choicesRaw !== undefined &&
    choicesRaw !== null &&
    (typeof choicesRaw !== 'object' || Array.isArray(choicesRaw))
  ) {
    return NextResponse.json({ error: 'CHOICES MUST BE AN OBJECT' }, { status: 400 })
  }
  const fingerprint = typeof record.fingerprint === 'string' ? record.fingerprint.trim() : ''
  if (!fingerprint) return NextResponse.json({ error: 'FINGERPRINT REQUIRED' }, { status: 400 })

  const scoped = requireScopedVenueId(session, req, parsed.venueId ?? null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)

  if (
    !(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit')) ||
    !(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.delete'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await applyInventoryItemMerge({
      masterId: parsed.masterId!,
      duplicateIds: parsed.duplicateIds!,
      choices: (choicesRaw ?? {}) as InventoryMergeChoices,
      fingerprint,
      venueId: scoped.venueId,
      actor: { id: session.user.id, name: session.user.name ?? null },
    })
    return NextResponse.json(result)
  } catch (error) {
    return inventoryMergeErrorResponse(error)
  }
}
