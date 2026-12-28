import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  SWIFTPOS_PRINT_GROUP_CATEGORY_LABEL_MAX,
  parseOptionalSwiftPosNumberInput,
  swiftPosPrintGroupCategoryKey,
} from '@/lib/swiftpos-print-groups'

// Assign a SwiftPOS product category to a HOSPO print group, or move an
// already-mapped category to this group with an optional label (#630). Placing
// a category under a different print group updates the row in place, so one
// category always belongs to one print group per venue (manual move wins).
export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  const body = raw as Record<string, unknown>

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const group = await prisma.swiftPosPrintGroup.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!group) return NextResponse.json({ error: 'PRINT GROUP NOT FOUND' }, { status: 404 })

  const rawKey =
    (typeof body.categoryKey === 'string' ? body.categoryKey.trim() : '') ||
    (typeof body.categoryName === 'string' ? body.categoryName.trim() : '')
  const number = parseOptionalSwiftPosNumberInput(
    body.swiftPosCategoryNumber,
    'CATEGORY NUMBER',
  )
  if (!number.ok) return NextResponse.json({ error: number.error }, { status: 400 })

  const categoryKey = swiftPosPrintGroupCategoryKey(number.value, rawKey)
  if (!categoryKey) {
    return NextResponse.json(
      { error: 'CATEGORY KEY, NAME OR NUMBER IS REQUIRED' },
      { status: 400 },
    )
  }

  const explicitLabel = typeof body.label === 'string' ? body.label.trim() : ''
  const existing = await prisma.swiftPosPrintGroupCategory.findUnique({
    where: { venueId_categoryKey: { venueId, categoryKey } },
    select: {
      id: true,
      printGroupId: true,
      label: true,
      swiftPosCategoryNumber: true,
    },
  })

  const defaultLabel =
    rawKey ||
    (number.value !== null ? `CATEGORY ${number.value}` : categoryKey)
  const label = (
    explicitLabel ||
    rawKey ||
    existing?.label ||
    defaultLabel
  ).slice(0, SWIFTPOS_PRINT_GROUP_CATEGORY_LABEL_MAX)
  const categoryNumber =
    number.value !== null ? number.value : existing?.swiftPosCategoryNumber ?? null

  let saved
  if (existing) {
    saved = await prisma.swiftPosPrintGroupCategory.update({
      where: { id: existing.id },
      data: {
        printGroupId: group.id,
        label,
        swiftPosCategoryNumber: categoryNumber,
      },
      select: {
        id: true,
        categoryKey: true,
        label: true,
        swiftPosCategoryNumber: true,
        printGroupId: true,
      },
    })
  } else {
    try {
      saved = await prisma.swiftPosPrintGroupCategory.create({
        data: {
          venueId,
          printGroupId: group.id,
          categoryKey,
          label,
          swiftPosCategoryNumber: categoryNumber,
        },
        select: {
          id: true,
          categoryKey: true,
          label: true,
          swiftPosCategoryNumber: true,
          printGroupId: true,
        },
      })
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'P2002') {
        return NextResponse.json({ error: 'CATEGORY CHANGED — TRY AGAIN' }, { status: 409 })
      }
      throw error
    }
  }

  return NextResponse.json(
    {
      ok: true,
      moved: Boolean(existing && existing.printGroupId !== group.id),
      category: saved,
    },
    { status: existing ? 200 : 201 },
  )
}
