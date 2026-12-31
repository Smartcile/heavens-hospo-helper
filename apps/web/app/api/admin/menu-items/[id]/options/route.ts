import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  normaliseOptionGroups,
  validateOptionGroups,
  validateOptionSwiftPosCodes,
} from '@/lib/menu-options'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

// Product-level option groups (shared across every menu the product is on).
// The PUT is a replace-set: groups/choices not in the payload are soft-deleted,
// matching soft-deleted rows are revived by their unique key.

async function scopedItem(id: string, session: { user: { venueId: string } }) {
  const item = await prisma.menuItem.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, venueId: true, name: true, swiftPosId: true },
  })
  if (!item) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { item }
}

async function loadGroups(menuItemId: string) {
  return prisma.menuItemOptionGroup.findMany({
    where: { menuItemId, deletedAt: null },
    orderBy: { sortOrder: 'asc' },
    include: {
      choices: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
      },
    },
  })
}

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const scoped = await scopedItem(params.id, session)
  if (scoped.error) return scoped.error
  if (!(await staffHasPermission(session.user.id, scoped.item!.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return NextResponse.json(await loadGroups(params.id))
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const scoped = await scopedItem(params.id, session)
  if (scoped.error) return scoped.error
  if (!(await staffHasPermission(session.user.id, scoped.item!.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json()) as { groups?: unknown }
  if (!Array.isArray(body.groups)) {
    return NextResponse.json({ error: 'groups must be an array' }, { status: 400 })
  }

  const groups = normaliseOptionGroups(body.groups)
  const errors = validateOptionGroups(groups)
  if (errors.length > 0) {
    return NextResponse.json({ error: errors[0], errors }, { status: 400 })
  }

  // Component targets must belong to the acting venue and still exist.
  const venueId = scoped.item.venueId
  const allChoices = groups.flatMap((g) => g.choices)
  const menuItemIds = [...new Set(allChoices.map((c) => c.menuItemId).filter((x): x is string => !!x))]
  const recipeIds = [...new Set(allChoices.map((c) => c.recipeId).filter((x): x is string => !!x))]
  const itemIds = [...new Set(allChoices.map((c) => c.inventoryItemId).filter((x): x is string => !!x))]
  const uomIds = [...new Set(allChoices.map((c) => c.uomId).filter((x): x is string => !!x))]

  const [menuItems, recipes, invItems, uoms] = await Promise.all([
    menuItemIds.length
      ? prisma.menuItem.findMany({
          where: { id: { in: menuItemIds }, venueId, deletedAt: null },
          select: { id: true },
        })
      : [],
    recipeIds.length
      ? prisma.recipe.findMany({
          where: { id: { in: recipeIds }, venueId, deletedAt: null },
          select: { id: true },
        })
      : [],
    itemIds.length
      ? prisma.inventoryItem.findMany({
          where: { id: { in: itemIds }, venueId, deletedAt: null },
          select: { id: true },
        })
      : [],
    uomIds.length
      ? prisma.unitOfMeasure.findMany({ where: { id: { in: uomIds } }, select: { id: true } })
      : [],
  ])

  const menuItemSet = new Set(menuItems.map((m) => m.id))
  const recipeSet = new Set(recipes.map((r) => r.id))
  const itemSet = new Set(invItems.map((i) => i.id))
  const uomSet = new Set(uoms.map((u) => u.id))
  const targetErrors: string[] = []
  if (menuItemIds.some((id) => !menuItemSet.has(id))) targetErrors.push('A LINKED PRODUCT IS MISSING')
  if (recipeIds.some((id) => !recipeSet.has(id))) targetErrors.push('A LINKED RECIPE IS MISSING')
  if (itemIds.some((id) => !itemSet.has(id))) targetErrors.push('A LINKED STOCK ITEM IS MISSING')
  if (uomIds.some((id) => !uomSet.has(id))) targetErrors.push('A LINKED UNIT IS MISSING')
  if (targetErrors.length > 0) {
    return NextResponse.json({ error: targetErrors[0], errors: targetErrors }, { status: 400 })
  }

  // A swiftPosCode may belong to only one live choice and must not collide
  // with a live product's swiftPosId (#667). App-level check (same safety-net
  // pattern as swiftPosId): existing legacy duplicates stay readable until
  // the product is edited. Soft-deleted choices/products are ignored.
  if (allChoices.some((choice) => choice.swiftPosCode)) {
    const [otherChoices, venueProducts] = await Promise.all([
      prisma.menuItemOptionChoice.findMany({
        where: {
          deletedAt: null,
          swiftPosCode: { not: null },
          group: {
            deletedAt: null,
            menuItem: { venueId, deletedAt: null, id: { not: params.id } },
          },
        },
        select: {
          id: true,
          name: true,
          swiftPosCode: true,
          group: {
            select: {
              name: true,
              menuItem: { select: { id: true, name: true } },
            },
          },
        },
      }),
      prisma.menuItem.findMany({
        where: { venueId, deletedAt: null, swiftPosId: { not: null } },
        select: { id: true, name: true, swiftPosId: true },
      }),
    ])
    const codeErrors = validateOptionSwiftPosCodes({
      parent: {
        id: scoped.item.id,
        name: scoped.item.name,
        swiftPosId: scoped.item.swiftPosId,
      },
      groups,
      otherChoices: otherChoices.map((choice) => ({
        id: choice.id,
        name: choice.name,
        swiftPosCode: choice.swiftPosCode,
        groupName: choice.group?.name ?? null,
        productId: choice.group?.menuItem?.id ?? null,
        productName: choice.group?.menuItem?.name ?? null,
      })),
      products: venueProducts.map((product) => ({
        id: product.id,
        name: product.name,
        swiftPosId: product.swiftPosId,
      })),
    })
    if (codeErrors.length > 0) {
      return NextResponse.json({ error: codeErrors[0], errors: codeErrors }, { status: 400 })
    }
  }

  // Include soft-deleted rows: the unique keys span them, so a returning group
  // or choice must be revived rather than inserted (P2002 otherwise).
  const existing = await prisma.menuItemOptionGroup.findMany({
    where: { menuItemId: params.id },
    include: { choices: true },
  })

  await prisma.$transaction(async (tx) => {
    const byName = new Map(existing.map((g) => [g.name, g]))
    const byId = new Map(existing.map((g) => [g.id, g]))
    const keepGroups = new Set<string>()

    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]
      // Name is the unique key (and is available on soft-deleted rows); fall
      // back to the id for a rename into a fresh name.
      const target = byName.get(group.name) ?? (group.id ? byId.get(group.id) : undefined)

      const groupData = {
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        quantityBasis: group.quantityBasis ?? 'PER_ITEM',
        sortOrder: gi,
        deletedAt: null,
      }

      const savedGroup = target
        ? await tx.menuItemOptionGroup.update({ where: { id: target.id }, data: groupData })
        : await tx.menuItemOptionGroup.create({
            data: { menuItemId: params.id, ...groupData },
          })
      keepGroups.add(savedGroup.id)

      const existingChoices = target?.choices ?? []
      const choicesByName = new Map(existingChoices.map((c) => [c.name, c]))
      const choicesById = new Map(existingChoices.map((c) => [c.id, c]))
      const keepChoices = new Set<string>()

      for (let ci = 0; ci < group.choices.length; ci++) {
        const choice = group.choices[ci]
        const choiceTarget =
          choicesByName.get(choice.name) ?? (choice.id ? choicesById.get(choice.id) : undefined)

        const choiceData = {
          name: choice.name,
          priceDelta: choice.priceDelta,
          // ADD is the default (stored null); REMOVE subtracts its target.
          action: choice.action ?? null,
          isDefault: choice.isDefault,
          menuItemId: choice.menuItemId ?? null,
          recipeId: choice.recipeId ?? null,
          inventoryItemId: choice.inventoryItemId ?? null,
          qty: choice.qty ?? null,
          uomId: choice.uomId ?? null,
          componentQty: choice.componentQty ?? null,
          swiftPosCode: choice.swiftPosCode ?? null,
          sortOrder: ci,
          deletedAt: null,
        }

        const savedChoice = choiceTarget
          ? await tx.menuItemOptionChoice.update({ where: { id: choiceTarget.id }, data: choiceData })
          : await tx.menuItemOptionChoice.create({
              data: { groupId: savedGroup.id, ...choiceData },
            })
        keepChoices.add(savedChoice.id)
      }

      const removedChoices = existingChoices
        .filter((c) => !c.deletedAt && !keepChoices.has(c.id))
        .map((c) => c.id)
      if (removedChoices.length > 0) {
        await tx.menuItemOptionChoice.updateMany({
          where: { id: { in: removedChoices } },
          data: { deletedAt: new Date() },
        })
      }
    }

    const removedGroups = existing
      .filter((g) => !g.deletedAt && !keepGroups.has(g.id))
      .map((g) => g.id)
    if (removedGroups.length > 0) {
      await tx.menuItemOptionChoice.updateMany({
        where: { groupId: { in: removedGroups }, deletedAt: null },
        data: { deletedAt: new Date() },
      })
      await tx.menuItemOptionGroup.updateMany({
        where: { id: { in: removedGroups } },
        data: { deletedAt: new Date() },
      })
    }
  })

  return NextResponse.json(await loadGroups(params.id))
}
