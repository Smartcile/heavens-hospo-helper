import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { normaliseImportKey } from '@/lib/import/similarity'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  FOOD_SAFETY_RECORD_TYPES,
  isFoodSafetyDayKey,
  isFoodSafetyRecordType,
  normaliseRecordInput,
} from '@/lib/food-safety-records'
import {
  FOOD_SAFETY_METHOD_TYPES,
  isFoodSafetyMethodType,
  normaliseMethodInput,
} from '@/lib/food-safety-methods'
import {
  SUPPLIER_CERTIFICATE_KINDS,
  normaliseSupplierCertificateInput,
} from '@/lib/supplier-certificates'
import { foodSafetyRecordDuplicateKey, type FoodSafetyImportValues } from '@/lib/import/food-safety'
import type { ImportRowAction, ImportSummary } from '@/lib/import/types'

const MAX_ROWS = 500
const MAX_WARNINGS = 200

type Ref = { id: string; name: string }
type RefMap = Map<string, Ref | 'AMBIGUOUS'>

interface RawRow {
  action?: ImportRowAction
  values?: Partial<FoodSafetyImportValues>
}

function dateKey(value: Date | string | null | undefined): string {
  if (value == null) return ''
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function textOrNull(value: unknown): string | null {
  const clean = text(value)
  return clean ? clean : null
}

function pushRef(map: RefMap, name: unknown, value: Ref): void {
  const key = normaliseImportKey(text(name))
  if (!key) return
  if (map.has(key)) map.set(key, 'AMBIGUOUS')
  else map.set(key, value)
}

type RefResult = { ok: true; value: Ref } | { ok: false; reason: string }

function resolveRef(map: RefMap, rawName: unknown): RefResult {
  const raw = text(rawName)
  if (!raw) return { ok: false, reason: 'NOT FOUND' }
  const found = map.get(normaliseImportKey(raw))
  if (!found) return { ok: false, reason: 'NOT FOUND' }
  if (found === 'AMBIGUOUS') return { ok: false, reason: 'IS AMBIGUOUS IN THIS VENUE' }
  return { ok: true, value: found }
}

/** GET /api/admin/import/food-safety?venueId= — pickers + existing keys for the preview. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const [suppliers, staff, menuItems, recipes, inventoryItems, methods, certificates, records] = await Promise.all([
    prisma.supplier.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 1000,
    }),
    prisma.menuItem.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        OR: [
          { venueId },
          { venueShares: { some: { venueId, deletedAt: null, isActive: true } } },
        ],
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.recipe.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 2000,
    }),
    prisma.foodSafetyMethod.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.supplierCertificate.findMany({
      where: { venueId, deletedAt: null, supplier: { deletedAt: null } },
      select: { id: true, title: true, reference: true, supplier: { select: { name: true } } },
      take: 2000,
    }),
    prisma.foodSafetyRecord.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, type: true, recordDate: true, summary: true },
      orderBy: [{ recordDate: 'desc' }, { createdAt: 'desc' }],
      take: 1000,
    }),
  ])

  return NextResponse.json({
    suppliers,
    staff: staff.map((person) => ({
      id: person.id,
      name: `${person.firstName} ${person.lastName}`.trim(),
    })),
    menuItems,
    recipes,
    inventoryItems,
    methods,
    certificates: certificates.map((cert) => ({
      id: cert.id,
      supplierName: cert.supplier?.name ?? '',
      title: cert.title,
      reference: cert.reference,
    })),
    records: records.map((record) => ({
      id: record.id,
      type: record.type,
      recordDate: dateKey(record.recordDate),
      summary: record.summary,
    })),
    recordTypes: FOOD_SAFETY_RECORD_TYPES,
    certificateKinds: SUPPLIER_CERTIFICATE_KINDS,
    methodTypes: FOOD_SAFETY_METHOD_TYPES,
  })
}

/** POST /api/admin/import/food-safety — create historical rows in one transaction. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.records.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { venueId?: string; rows?: RawRow[] } | null
  const scoped = requireScopedVenueId(session, req, typeof body?.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'compliance.records.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!Array.isArray(body?.rows) || body.rows.length === 0) {
    return NextResponse.json({ error: 'NO ROWS TO IMPORT' }, { status: 400 })
  }
  if (body.rows.length > MAX_ROWS) {
    return NextResponse.json({ error: `TOO MANY ROWS - MAX ${MAX_ROWS}` }, { status: 400 })
  }

  const canCreateSuppliers = await canAccessAtVenue(session, venueId, 'ops.inventory.create')
  const canWriteCertificates = canCreateSuppliers || await canAccessAtVenue(session, venueId, 'ops.inventory.edit')

  try {
    const summary = await prisma.$transaction(async (tx): Promise<ImportSummary> => {
      const out: ImportSummary = { created: 0, updated: 0, revived: 0, skipped: 0, warnings: [] }
      const warn = (message: string) => {
        if (out.warnings.length < MAX_WARNINGS) out.warnings.push(message)
      }
      const skip = (message: string) => {
        out.skipped += 1
        if (message) warn(message)
      }

      const [supplierRows, staffRows, menuItemRows, recipeRows, inventoryRows, methodRows, certRows, recordRows] =
        await Promise.all([
          tx.supplier.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, name: true },
            orderBy: { name: 'asc' },
            take: 2000,
          }),
          tx.staff.findMany({
            where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
            select: { id: true, firstName: true, lastName: true },
            take: 2000,
          }),
          tx.menuItem.findMany({
            where: {
              deletedAt: null,
              isActive: true,
              OR: [
                { venueId },
                { venueShares: { some: { venueId, deletedAt: null, isActive: true } } },
              ],
            },
            select: { id: true, name: true },
            take: 2000,
          }),
          tx.recipe.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, name: true },
            take: 2000,
          }),
          tx.inventoryItem.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, name: true },
            take: 5000,
          }),
          tx.foodSafetyMethod.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, name: true },
            take: 2000,
          }),
          tx.supplierCertificate.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, supplierId: true, title: true, reference: true },
            take: 5000,
          }),
          tx.foodSafetyRecord.findMany({
            where: { venueId, deletedAt: null },
            select: { id: true, type: true, recordDate: true, summary: true },
            take: 10000,
          }),
        ])

      const suppliers: RefMap = new Map()
      for (const row of supplierRows) pushRef(suppliers, row.name, { id: row.id, name: row.name })
      const staff: RefMap = new Map()
      for (const row of staffRows) pushRef(staff, `${row.firstName} ${row.lastName}`.trim(), { id: row.id, name: `${row.firstName} ${row.lastName}`.trim() })
      const menuItems: RefMap = new Map()
      for (const row of menuItemRows) pushRef(menuItems, row.name, { id: row.id, name: row.name })
      const recipes: RefMap = new Map()
      for (const row of recipeRows) pushRef(recipes, row.name, { id: row.id, name: row.name })
      const inventoryItems: RefMap = new Map()
      for (const row of inventoryRows) pushRef(inventoryItems, row.name, { id: row.id, name: row.name })
      const methods: RefMap = new Map()
      for (const row of methodRows) pushRef(methods, row.name, { id: row.id, name: row.name })

      const certKeys = new Set<string>(
        certRows.map((c) => `${c.supplierId}|${normaliseImportKey(c.title)}|${normaliseImportKey(c.reference ?? '')}`),
      )
      const recordKeys = new Set<string>(
        recordRows.map((r) => foodSafetyRecordDuplicateKey(r.type, dateKey(r.recordDate), r.summary)),
      )

      for (const raw of body.rows ?? []) {
        const action = raw.action ?? 'CREATE'
        if (action === 'SKIP') {
          skip('')
          continue
        }
        if (action !== 'CREATE') {
          skip('IMPORTS ONLY CREATE NEW ROWS - ROW SKIPPED')
          continue
        }
        const v = (raw.values ?? {}) as Partial<FoodSafetyImportValues>
        const kind = v.kind

        if (kind === 'SUPPLIER') {
          if (!canCreateSuppliers) {
            skip('SUPPLIER SKIPPED - INVENTORY CREATE PERMISSION REQUIRED')
            continue
          }
          const name = text(v.supplierName).toUpperCase()
          if (!name) { skip('SUPPLIER SKIPPED - NAME IS REQUIRED'); continue }
          const key = normaliseImportKey(name)
          if (suppliers.has(key)) {
            skip(`SUPPLIER "${name}" ALREADY EXISTS - SKIPPED`)
            continue
          }
          const created = await tx.supplier.create({
            data: {
              venueId,
              name,
              contact: textOrNull(v.contact),
              email: textOrNull(v.email),
              phone: textOrNull(v.phone),
              notes: textOrNull(v.notes),
            },
            select: { id: true, name: true },
          })
          suppliers.set(key, { id: created.id, name: created.name })
          out.created += 1
          continue
        }

        if (kind === 'SUPPLIER_CERTIFICATE') {
          if (!canWriteCertificates) {
            skip('CERTIFICATE SKIPPED - INVENTORY EDIT PERMISSION REQUIRED')
            continue
          }
          const supplierRes = resolveRef(suppliers, v.certSupplierName)
          if (!supplierRes.ok) {
            skip(`CERTIFICATE SKIPPED - SUPPLIER "${text(v.certSupplierName)}" ${supplierRes.reason}`)
            continue
          }
          const parsed = normaliseSupplierCertificateInput({
            supplierId: supplierRes.value.id,
            kind: v.certKind,
            title: v.certTitle,
            reference: v.certReference,
            issuedOn: v.certIssuedOn,
            expiresOn: v.certExpiresOn,
            reminderDays: v.certReminderDays,
            notes: v.certNotes,
            sourceUrl: v.certSourceUrl,
          })
          if (!parsed.ok) { skip(`CERTIFICATE SKIPPED - ${parsed.error}`); continue }
          const p = parsed.value
          const key = `${p.supplierId}|${normaliseImportKey(p.title)}|${normaliseImportKey(p.reference ?? '')}`
          if (certKeys.has(key)) {
            skip(`CERTIFICATE "${p.title}" ALREADY EXISTS - SKIPPED`)
            continue
          }
          await tx.supplierCertificate.create({
            data: {
              venueId,
              supplierId: p.supplierId,
              kind: p.kind,
              title: p.title,
              reference: p.reference,
              issuedOn: p.issuedOn ? dateValue(p.issuedOn) : null,
              expiresOn: p.expiresOn ? dateValue(p.expiresOn) : null,
              reminderDays: p.reminderDays,
              notes: p.notes,
              sourceUrl: p.sourceUrl,
              verifiedById: session.user.id,
              verifiedAt: new Date(),
            },
          })
          certKeys.add(key)
          out.created += 1
          continue
        }

        if (kind === 'METHOD') {
          const parsed = normaliseMethodInput({
            name: v.methodName,
            methodType: v.methodType,
            description: v.methodDescription,
            isActive: true,
          })
          if (!parsed.ok) { skip(`METHOD SKIPPED - ${parsed.error}`); continue }
          const m = parsed.value
          if (!isFoodSafetyMethodType(m.methodType)) {
            skip(`METHOD "${m.name}" SKIPPED - UNKNOWN METHOD TYPE`)
            continue
          }
          const key = normaliseImportKey(m.name)
          if (methods.has(key)) {
            skip(`METHOD "${m.name}" ALREADY EXISTS - SKIPPED`)
            continue
          }
          let menuItem: Ref | null = null
          if (text(v.menuItemName)) {
            const res = resolveRef(menuItems, v.menuItemName)
            if (!res.ok) {
              skip(`METHOD "${m.name}" SKIPPED - MENU ITEM "${text(v.menuItemName)}" ${res.reason}`)
              continue
            }
            menuItem = res.value
          }
          let recipe: Ref | null = null
          if (text(v.recipeName)) {
            const res = resolveRef(recipes, v.recipeName)
            if (!res.ok) {
              skip(`METHOD "${m.name}" SKIPPED - RECIPE "${text(v.recipeName)}" ${res.reason}`)
              continue
            }
            recipe = res.value
          }
          const created = await tx.foodSafetyMethod.create({
            data: {
              venueId,
              name: m.name,
              methodType: m.methodType,
              description: m.description,
              menuItemId: menuItem?.id ?? null,
              menuItemName: menuItem?.name ?? null,
              recipeId: recipe?.id ?? null,
              isActive: true,
            },
            select: { id: true, name: true },
          })
          methods.set(key, { id: created.id, name: created.name })
          out.created += 1
          continue
        }

        if (kind === 'RECORD') {
          const rawType = text(v.recordType).toUpperCase()
          if (!isFoodSafetyRecordType(rawType)) {
            skip('RECORD SKIPPED - UNKNOWN RECORD TYPE')
            continue
          }
          const recordDate = text(v.recordDate)
          if (!isFoodSafetyDayKey(recordDate)) {
            skip('RECORD SKIPPED - RECORD DATE IS REQUIRED (YYYY-MM-DD)')
            continue
          }
          let method: Ref | null = null
          if (text(v.methodRefName)) {
            const res = resolveRef(methods, v.methodRefName)
            if (!res.ok) { skip(`RECORD SKIPPED - METHOD "${text(v.methodRefName)}" ${res.reason}`); continue }
            method = res.value
          }
          let supplier: Ref | null = null
          if (text(v.supplierRefName)) {
            const res = resolveRef(suppliers, v.supplierRefName)
            if (!res.ok) { skip(`RECORD SKIPPED - SUPPLIER "${text(v.supplierRefName)}" ${res.reason}`); continue }
            supplier = res.value
          }
          let staffMember: Ref | null = null
          if (text(v.staffName)) {
            const res = resolveRef(staff, v.staffName)
            if (!res.ok) { skip(`RECORD SKIPPED - STAFF "${text(v.staffName)}" ${res.reason}`); continue }
            staffMember = res.value
          }
          let menuItem: Ref | null = null
          if (text(v.menuItemRefName)) {
            const res = resolveRef(menuItems, v.menuItemRefName)
            if (!res.ok) { skip(`RECORD SKIPPED - MENU ITEM "${text(v.menuItemRefName)}" ${res.reason}`); continue }
            menuItem = res.value
          }
          let inventoryItem: Ref | null = null
          if (text(v.inventoryItemName)) {
            const res = resolveRef(inventoryItems, v.inventoryItemName)
            if (!res.ok) { skip(`RECORD SKIPPED - INVENTORY ITEM "${text(v.inventoryItemName)}" ${res.reason}`); continue }
            inventoryItem = res.value
          }

          const parsed = normaliseRecordInput({
            type: rawType,
            recordDate,
            recordTime: v.recordTime,
            title: v.recordTitle,
            summary: v.recordSummary,
            notes: v.recordNotes,
            isProof: v.isProof === true,
            data: v.data ?? {},
            methodId: method?.id ?? null,
            supplierId: supplier?.id ?? null,
            staffId: staffMember?.id ?? null,
            menuItemId: menuItem?.id ?? null,
            inventoryItemId: inventoryItem?.id ?? null,
            recordedById: session.user.id,
            recordedByName: v.recordedByName,
          })
          if (!parsed.ok) { skip(`RECORD SKIPPED - ${parsed.error}`); continue }
          const val = parsed.value
          const key = foodSafetyRecordDuplicateKey(val.type, val.recordDate, val.summary)
          if (recordKeys.has(key)) {
            skip(`RECORD ${val.type} ${val.recordDate} ALREADY EXISTS - SKIPPED`)
            continue
          }
          await tx.foodSafetyRecord.create({
            data: {
              venueId,
              type: val.type,
              recordDate: dateValue(val.recordDate),
              recordTime: val.recordTime,
              title: val.title,
              summary: val.summary,
              result: val.result,
              isProof: val.isProof,
              notes: val.notes,
              data: val.data as Prisma.InputJsonValue,
              recordedById: session.user.id,
              recordedByName: val.recordedByName,
              methodId: val.methodId,
              supplierId: val.supplierId,
              staffId: val.staffId,
              menuItemId: val.menuItemId,
              inventoryItemId: val.inventoryItemId,
              temperatureC: val.temperatureC,
            },
          })
          recordKeys.add(key)
          out.created += 1
          continue
        }

        skip('UNKNOWN IMPORT ROW SKIPPED')
      }

      return out
    }, { timeout: 60_000 })

    return NextResponse.json(summary, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'IMPORT FAILED - NOTHING WAS IMPORTED' }, { status: 500 })
  }
}
