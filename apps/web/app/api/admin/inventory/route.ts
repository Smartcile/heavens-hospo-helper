import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { cleanStorageLocations } from '@/lib/inventory-locations'
import { parseOptionalKegSizeLitres } from '@/lib/keg-tally'
import { getAccessibleVenueIds, requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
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

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const url = new URL(req.url)
  const categoryId = url.searchParams.get('categoryId')
  const furnitureOnly = url.searchParams.get('furniture') === 'true'
  const deleted = url.searchParams.get('deleted') === 'true'
  const venueId = url.searchParams.get('venueId')

  const where: any = {}
  if (deleted) { where.deletedAt = { not: null } } else { where.deletedAt = null }
  if (categoryId) where.categoryId = categoryId
  if (furnitureOnly) where.furnitureType = { not: null }

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const permittedVenueIds: string[] = []
  for (const id of accessibleVenueIds) {
    if (await staffHasPermission(session.user.id, id, 'ops.inventory.view')) {
      permittedVenueIds.push(id)
    }
  }
  if (permittedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (venueId) {
    if (!permittedVenueIds.includes(venueId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    where.venueId = venueId
  } else {
    where.venueId = { in: permittedVenueIds }
  }

  const items = await prisma.inventoryItem.findMany({
    where,
    include: {
      category: true,
      storageLocations: {
        where: { deletedAt: null },
        include: { section: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      },
      barcodes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, code: true, label: true },
      },
      menuLinks: { include: { menuItem: { select: { id: true, name: true } } } },
      serviceSuppliers: { include: { supplier: { select: { id: true, name: true } } } },
      _count: { select: { elements: true } },
    },
    orderBy: { name: 'asc' },
  })
  const result = items.map(({ _count, ...item }) => ({ ...item, placedCount: _count.elements }))
  return NextResponse.json(result)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const { name, categoryId, unit, defaultParLevel, totalQty, furnitureType, elementWidth, elementDepth, elementShape, defaultColour, defaultChairCount, countingUnitId, orderingUnitId, yieldPercentage, costPrice, expiryDate, fallbackCategoryId, allergyInfo, imageUrls, storageLocations, storageSectionId, storageNotes, serialNumber, purchaseDate, warrantyExpiry, serviceIntervalDays, lastServicedAt, nextServiceAt, maintenanceNotes, supplierId, shelfLifeDays, canFreeze, freezerShelfLifeDays, densityGramsPerMl, weightPerUnitGrams, menuItemIds, serviceSupplierIds, kegSizeLitres, kegBrand, collectionPartnerId, barcodes, venueId: bodyVenueId } = await req.json()
  const cleanLocations = cleanStorageLocations(storageLocations)
  if (!name || !categoryId) {
    return NextResponse.json({ error: 'name and categoryId are required' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const kegSize = parseOptionalKegSizeLitres(kegSizeLitres)
  if (!kegSize.ok) return NextResponse.json({ error: kegSize.error }, { status: 400 })
  const brand = parseKegBrand(kegBrand)
  if (!brand.ok) return NextResponse.json({ error: brand.error }, { status: 400 })
  let collectionPartnerIdValue: string | null = null
  if (collectionPartnerId !== null && collectionPartnerId !== undefined) {
    if (typeof collectionPartnerId !== 'string') {
      return NextResponse.json(
        { error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE' },
        { status: 400 },
      )
    }
    const wanted = collectionPartnerId.trim()
    if (wanted) {
      const partner = await prisma.collectionPartner.findFirst({
        where: { id: wanted, venueId, deletedAt: null },
        select: { id: true },
      })
      if (!partner) {
        return NextResponse.json(
          { error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE' },
          { status: 400 },
        )
      }
      collectionPartnerIdValue = partner.id
    }
  }

  function computeNextService() {
    if (nextServiceAt) return new Date(nextServiceAt)
    if (lastServicedAt && serviceIntervalDays) {
      const d = new Date(lastServicedAt)
      d.setDate(d.getDate() + parseInt(String(serviceIntervalDays)))
      return d
    }
    return null
  }

  const parsedBarcodes = parseBarcodeInput(barcodes)
  if (!parsedBarcodes.ok) {
    return NextResponse.json({ error: parsedBarcodes.error }, { status: 400 })
  }
  if (parsedBarcodes.items.length > 0) {
    const conflicts = await findBarcodeConflicts(
      venueId,
      parsedBarcodes.items.map((entry) => entry.code),
    )
    if (conflicts.length > 0) {
      return NextResponse.json(
        { error: BARCODE_IN_USE_ERROR, code: BARCODE_IN_USE_CODE, conflicts },
        { status: 409 },
      )
    }
  }

  const item = await prisma.inventoryItem.create({
    data: {
      venueId,
      name: name.toUpperCase().trim(),
      categoryId,
      unit: unit ?? 'EA',
      defaultParLevel: defaultParLevel ?? 0,
      totalQty: totalQty ?? 0,
      furnitureType: furnitureType ?? null,
      elementWidth: elementWidth ?? null,
      elementDepth: elementDepth ?? null,
      elementShape: elementShape ?? null,
      defaultColour: defaultColour ?? null,
      defaultChairCount: defaultChairCount ?? 0,
      countingUnitId: countingUnitId || null,
      orderingUnitId: orderingUnitId || null,
      yieldPercentage: yieldPercentage ? parseFloat(String(yieldPercentage)) : null,
      costPrice: costPrice ? parseFloat(String(costPrice)) : null,
      expiryDate: expiryDate ? new Date(expiryDate) : null,
      fallbackCategoryId: fallbackCategoryId || null,
      allergyInfo: allergyInfo || null,
      imageUrls: Array.isArray(imageUrls) ? imageUrls : undefined,
      // storageSectionId/storageNotes mirror the first location for legacy readers.
      storageSectionId: cleanLocations[0]?.sectionId ?? (storageSectionId || null),
      storageNotes: cleanLocations[0]?.notes ?? (storageNotes || null),
      storageLocations: cleanLocations.length ? { create: cleanLocations } : undefined,
      menuLinks: Array.isArray(menuItemIds) && menuItemIds.length
        ? { create: [...new Set(menuItemIds as string[])].map((menuItemId) => ({ menuItemId })) }
        : undefined,
      serviceSuppliers: Array.isArray(serviceSupplierIds) && serviceSupplierIds.length
        ? { create: [...new Set(serviceSupplierIds as string[])].map((supplierId) => ({ supplierId })) }
        : undefined,
      serialNumber: serialNumber || null,
      purchaseDate: purchaseDate ? new Date(purchaseDate) : null,
      warrantyExpiry: warrantyExpiry ? new Date(warrantyExpiry) : null,
      serviceIntervalDays: serviceIntervalDays ? parseInt(String(serviceIntervalDays)) || null : null,
      lastServicedAt: lastServicedAt ? new Date(lastServicedAt) : null,
      nextServiceAt: computeNextService(),
      maintenanceNotes: maintenanceNotes || null,
      supplierId: supplierId || null,
      shelfLifeDays: shelfLifeDays ? parseInt(String(shelfLifeDays)) || null : null,
      canFreeze: !!canFreeze,
      freezerShelfLifeDays: freezerShelfLifeDays ? parseInt(String(freezerShelfLifeDays)) || null : null,
      densityGramsPerMl: densityGramsPerMl != null && densityGramsPerMl !== '' ? parseFloat(String(densityGramsPerMl)) : null,
      weightPerUnitGrams: weightPerUnitGrams != null && weightPerUnitGrams !== '' ? parseFloat(String(weightPerUnitGrams)) : null,
      kegSizeLitres: kegSize.value,
      kegBrand: brand.value,
      collectionPartnerId: collectionPartnerIdValue,
    },
  })

  let savedBarcodes: InventoryBarcode[] = []
  if (parsedBarcodes.items.length > 0) {
    try {
      savedBarcodes = await syncItemBarcodes({
        venueId,
        itemId: item.id,
        barcodes: parsedBarcodes.items,
      })
    } catch (e) {
      if (e instanceof BarcodeConflictError) {
        // A code was taken between the pre-check and the write — roll the
        // freshly created item back (nothing can reference it yet).
        await prisma.inventoryItem.delete({ where: { id: item.id } }).catch(() => {})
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

  return NextResponse.json({ ...item, barcodes: savedBarcodes }, { status: 201 })
}
