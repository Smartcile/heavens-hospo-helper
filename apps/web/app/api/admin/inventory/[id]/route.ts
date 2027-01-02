import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { cleanStorageLocations } from '@/lib/inventory-locations'
import { findInventoryBlockers } from '@/lib/inventory-usage.server'
import { INVENTORY_IN_USE_ERROR } from '@/lib/inventory-usage'
import { parseOptionalKegSizeLitres } from '@/lib/keg-tally'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  parseBarcodeInput,
  type InventoryBarcode,
} from '@/lib/inventory-barcodes'
import {
  BarcodeConflictError,
  findBarcodeConflicts,
  syncItemBarcodes,
} from '@/lib/inventory-barcodes.server'

function parseKegBrand(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'KEG BRAND MUST BE TEXT' }
  const trimmed = value.trim()
  return { ok: true, value: trimmed ? trimmed : null }
}

// Single inventory item for the reference popup (photo, unit, cost, storage).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, deletedAt: null },
    include: {
      category: { select: { id: true, name: true, tab: true } },
      storageLocations: {
        where: { deletedAt: null },
        include: { section: { select: { name: true, department: { select: { name: true } } } } },
      },
      barcodes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, code: true, label: true },
      },
    },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return NextResponse.json(item)
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { name, categoryId, unit, defaultParLevel, totalQty, furnitureType, elementWidth, elementDepth, elementShape, defaultColour, defaultChairCount, countingUnitId, orderingUnitId, countingUnitQty, orderingUnitQty, parLevelUnitId, yieldPercentage, costPrice, expiryDate, fallbackCategoryId, allergyInfo, imageUrls, storageLocations, storageSectionId, storageNotes, serialNumber, purchaseDate, warrantyExpiry, serviceIntervalDays, lastServicedAt, nextServiceAt, maintenanceNotes, supplierId, shelfLifeDays, canFreeze, freezerShelfLifeDays, densityGramsPerMl, weightPerUnitGrams, menuItemIds, serviceSupplierIds, kegSizeLitres, kegBrand, collectionPartnerId, barcodes } = await req.json()

  let parsedBarcodes: ReturnType<typeof parseBarcodeInput> | null = null
  if (barcodes !== undefined) {
    parsedBarcodes = parseBarcodeInput(barcodes)
    if (!parsedBarcodes.ok) {
      return NextResponse.json({ error: parsedBarcodes.error }, { status: 400 })
    }
    if (parsedBarcodes.items.length > 0) {
      const conflicts = await findBarcodeConflicts(
        item.venueId,
        parsedBarcodes.items.map((entry) => entry.code),
        item.id,
      )
      if (conflicts.length > 0) {
        return NextResponse.json(
          { error: BARCODE_IN_USE_ERROR, code: BARCODE_IN_USE_CODE, conflicts },
          { status: 409 },
        )
      }
    }
  }

  const data: Record<string, unknown> = {}
  if (name !== undefined) data.name = name.toUpperCase().trim()
  if (categoryId !== undefined) data.categoryId = categoryId
  if (unit !== undefined) data.unit = unit
  if (defaultParLevel !== undefined) data.defaultParLevel = parseInt(String(defaultParLevel)) || 0
  if (totalQty !== undefined) data.totalQty = parseInt(String(totalQty)) || 0
  if (furnitureType !== undefined) data.furnitureType = furnitureType || null
  if (elementWidth !== undefined) data.elementWidth = parseFloat(String(elementWidth)) || null
  if (elementDepth !== undefined) data.elementDepth = parseFloat(String(elementDepth)) || null
  if (elementShape !== undefined) data.elementShape = elementShape || null
  if (defaultColour !== undefined) data.defaultColour = defaultColour || null
  if (defaultChairCount !== undefined) data.defaultChairCount = parseInt(String(defaultChairCount)) || 0
  if (countingUnitId !== undefined) data.countingUnitId = countingUnitId || null
  if (orderingUnitId !== undefined) data.orderingUnitId = orderingUnitId || null
  if (countingUnitQty !== undefined) data.countingUnitQty = countingUnitQty ? parseFloat(String(countingUnitQty)) : null
  if (orderingUnitQty !== undefined) data.orderingUnitQty = orderingUnitQty ? parseFloat(String(orderingUnitQty)) : null
  if (parLevelUnitId !== undefined) data.parLevelUnitId = parLevelUnitId || null
  if (yieldPercentage !== undefined) data.yieldPercentage = yieldPercentage ? parseFloat(String(yieldPercentage)) : null
  if (costPrice !== undefined) data.costPrice = costPrice ? parseFloat(String(costPrice)) : null
  if (expiryDate !== undefined) data.expiryDate = expiryDate ? new Date(expiryDate) : null
  if (fallbackCategoryId !== undefined) data.fallbackCategoryId = fallbackCategoryId || null
  if (allergyInfo !== undefined) data.allergyInfo = allergyInfo || null

  // Equipment / tool tracking
  if (imageUrls !== undefined) data.imageUrls = Array.isArray(imageUrls) ? imageUrls : undefined
  // Linked menu items (products) replace the whole set.
  if (menuItemIds !== undefined) {
    const ids: string[] = Array.isArray(menuItemIds) ? [...new Set(menuItemIds as string[])] : []
    data.menuLinks = { deleteMany: {}, create: ids.map((menuItemId) => ({ menuItemId })) }
  }
  if (serviceSupplierIds !== undefined) {
    const ids: string[] = Array.isArray(serviceSupplierIds) ? [...new Set(serviceSupplierIds as string[])] : []
    data.serviceSuppliers = { deleteMany: {}, create: ids.map((supplierId) => ({ supplierId })) }
  }
  // storageLocations replaces the whole set; the single storageSectionId/notes
  // stay in sync as the first location for legacy readers.
  if (storageLocations !== undefined) {
    const locs = cleanStorageLocations(storageLocations)
    data.storageLocations = { deleteMany: {}, create: locs }
    data.storageSectionId = locs[0]?.sectionId ?? null
    data.storageNotes = locs[0]?.notes ?? null
  } else {
    if (storageSectionId !== undefined) data.storageSectionId = storageSectionId || null
    if (storageNotes !== undefined) data.storageNotes = storageNotes || null
  }
  if (serialNumber !== undefined) data.serialNumber = serialNumber || null
  if (purchaseDate !== undefined) data.purchaseDate = purchaseDate ? new Date(purchaseDate) : null
  if (warrantyExpiry !== undefined) data.warrantyExpiry = warrantyExpiry ? new Date(warrantyExpiry) : null
  if (serviceIntervalDays !== undefined) data.serviceIntervalDays = serviceIntervalDays ? parseInt(String(serviceIntervalDays)) || null : null
  if (lastServicedAt !== undefined) data.lastServicedAt = lastServicedAt ? new Date(lastServicedAt) : null
  // Auto-compute nextServiceAt from lastServicedAt + serviceIntervalDays unless explicitly provided
  if (nextServiceAt != null && nextServiceAt !== '') {
    data.nextServiceAt = new Date(nextServiceAt)
  } else if (data.lastServicedAt && data.serviceIntervalDays) {
    const next = new Date(data.lastServicedAt as Date)
    next.setDate(next.getDate() + (data.serviceIntervalDays as number))
    data.nextServiceAt = next
  } else {
    data.nextServiceAt = null
  }
  if (maintenanceNotes !== undefined) data.maintenanceNotes = maintenanceNotes || null
  if (supplierId !== undefined) data.supplierId = supplierId || null

  // Food shelf life
  if (shelfLifeDays !== undefined) data.shelfLifeDays = shelfLifeDays ? parseInt(String(shelfLifeDays)) || null : null
  if (canFreeze !== undefined) data.canFreeze = !!canFreeze
  if (freezerShelfLifeDays !== undefined) data.freezerShelfLifeDays = freezerShelfLifeDays ? parseInt(String(freezerShelfLifeDays)) || null : null

  // Density (volume ↔ mass ↔ count conversion)
  if (densityGramsPerMl !== undefined) data.densityGramsPerMl = densityGramsPerMl != null && densityGramsPerMl !== '' ? parseFloat(String(densityGramsPerMl)) : null
  if (weightPerUnitGrams !== undefined) data.weightPerUnitGrams = weightPerUnitGrams != null && weightPerUnitGrams !== '' ? parseFloat(String(weightPerUnitGrams)) : null

  // Keg / collection metadata (#662)
  if (kegSizeLitres !== undefined) {
    const parsed = parseOptionalKegSizeLitres(kegSizeLitres)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.kegSizeLitres = parsed.value
  }
  if (kegBrand !== undefined) {
    const parsed = parseKegBrand(kegBrand)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    data.kegBrand = parsed.value
  }
  if (collectionPartnerId !== undefined) {
    if (collectionPartnerId === null || collectionPartnerId === '') {
      data.collectionPartnerId = null
    } else if (typeof collectionPartnerId !== 'string') {
      return NextResponse.json(
        { error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE' },
        { status: 400 },
      )
    } else {
      const wanted = collectionPartnerId.trim()
      if (!wanted) {
        data.collectionPartnerId = null
      } else {
        const partner = await prisma.collectionPartner.findFirst({
          where: { id: wanted, venueId: item.venueId, deletedAt: null },
          select: { id: true },
        })
        if (!partner) {
          return NextResponse.json(
            { error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE' },
            { status: 400 },
          )
        }
        data.collectionPartnerId = partner.id
      }
    }
  }

  const updated = await prisma.inventoryItem.update({
    where: { id: params.id },
    data,
    include: { category: true },
  })

  let savedBarcodes: InventoryBarcode[] | null = null
  if (parsedBarcodes && parsedBarcodes.ok) {
    try {
      savedBarcodes = await syncItemBarcodes({
        venueId: item.venueId,
        itemId: item.id,
        barcodes: parsedBarcodes.items,
      })
    } catch (e) {
      if (e instanceof BarcodeConflictError) {
        return NextResponse.json(
          {
            error: BARCODE_IN_USE_ERROR,
            code: BARCODE_IN_USE_CODE,
            conflicts: [{ code: e.barcodeCode, itemId: e.itemId }],
          },
          { status: 409 },
        )
      }
      throw e
    }
  }

  // Log maintenance if notes were provided
  if (maintenanceNotes !== undefined && maintenanceNotes && maintenanceNotes.trim()) {
    await prisma.maintenanceLog.create({
      data: {
        inventoryItemId: params.id,
        staffId: (session.user as any)?.id ?? null,
        note: String(maintenanceNotes).trim(),
      },
    })
  }

  return NextResponse.json(savedBarcodes ? { ...updated, barcodes: savedBarcodes } : updated)
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.delete')
  if (denied) return denied

  const permanent = req.nextUrl.searchParams.get('permanent') === '1'

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id },
    select: { id: true, venueId: true },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.inventory.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Never delete (or purge) an item a live record still points at. A permanent
  // purge also counts soft-deleted links, because their FK still makes the
  // hard delete fail. The caller can remove those links first, then try again.
  const blockers = await findInventoryBlockers(params.id, { includeDeletedParents: permanent })
  if (blockers.length > 0) {
    return NextResponse.json(
      { error: INVENTORY_IN_USE_ERROR, blockers },
      { status: 409 },
    )
  }

  if (permanent) {
    // Hard delete — permanently remove
    await prisma.inventoryItem.delete({ where: { id: params.id } })
  } else {
    await prisma.inventoryItem.update({
      where: { id: params.id },
      data: { deletedAt: new Date() },
    })
  }
  return NextResponse.json({ ok: true })
}
