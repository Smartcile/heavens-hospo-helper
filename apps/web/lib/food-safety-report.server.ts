// Server loader for the food-safety inspection report (#398). Prisma only —
// never imported by a client component. Batches every section for a venue and
// omits supplier data unless the caller passes `includeSuppliers: true` (the
// route gates that on ops.inventory.view).

import { prisma } from '@hospo-ops/db'
import {
  buildFoodSafetyReportModel,
  todayKeyForTimezone,
  type FoodSafetyReportModel,
  type ReportAlertSummary,
  type ReportCertificateInput,
  type ReportMethodInput,
  type ReportRecordInput,
  type ReportScope,
  type ReportSupplierInput,
} from './food-safety-report'
import { loadMethodProofStates } from './food-safety-methods.server'
import { supplierCertificateStatus, type SupplierCertificateKind } from './supplier-certificates'
import type { FoodSafetyRecordType, RecordCategoryId } from './food-safety-records'

function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function dateKey(value: Date | string | null | undefined): string | null {
  if (value == null) return null
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

export interface LoadFoodSafetyReportArgs {
  venueId: string
  from: string
  to: string
  scope: ReportScope
  category?: RecordCategoryId | null
  type?: FoodSafetyRecordType | null
  includeSuppliers: boolean
  generatedAt?: string
  maxRowsPerSection?: number
}

export async function loadFoodSafetyReport(args: LoadFoodSafetyReportArgs): Promise<FoodSafetyReportModel> {
  const venue = await prisma.venue.findUnique({
    where: { id: args.venueId },
    select: { name: true, timezone: true },
  })
  const venueName = venue?.name ?? 'VENUE'
  const today = todayKeyForTimezone(venue?.timezone ?? 'Pacific/Auckland')
  const generatedAt = args.generatedAt ?? new Date().toISOString()

  const needsRecords = args.scope === 'full' || args.scope === 'category' || args.scope === 'type'
  const needsMethods = args.scope === 'full' || args.scope === 'methods'
  const needsSuppliers = args.includeSuppliers && (args.scope === 'full' || args.scope === 'suppliers')
  const needsAlerts = args.scope === 'full'

  const [recordRows, methodRows] = await Promise.all([
    needsRecords
      ? prisma.foodSafetyRecord.findMany({
          where: {
            venueId: args.venueId,
            deletedAt: null,
            recordDate: { gte: dateValue(args.from), lte: dateValue(args.to) },
          },
          include: { method: { select: { name: true } } },
          orderBy: [{ recordDate: 'asc' }, { recordTime: 'asc' }, { createdAt: 'asc' }],
          take: 5000,
        })
      : Promise.resolve([]),
    needsMethods
      ? prisma.foodSafetyMethod.findMany({
          where: { venueId: args.venueId, deletedAt: null },
          select: {
            id: true,
            name: true,
            methodType: true,
            menuItemName: true,
            menuItem: { select: { name: true } },
          },
          orderBy: { name: 'asc' },
          take: 1000,
        })
      : Promise.resolve([]),
  ])

  const records: ReportRecordInput[] = recordRows.map((row) => ({
    id: row.id,
    type: row.type as FoodSafetyRecordType,
    recordDate: dateKey(row.recordDate) ?? '',
    recordTime: row.recordTime,
    title: row.title,
    summary: row.summary,
    result: row.result,
    recordedByName: row.recordedByName,
    notes: row.notes,
    data: row.data && typeof row.data === 'object' && !Array.isArray(row.data)
      ? (row.data as Record<string, unknown>)
      : null,
    isProof: row.isProof,
    methodName: row.method?.name ?? null,
  }))

  let methods: ReportMethodInput[] = []
  if (needsMethods && methodRows.length > 0) {
    const states = await loadMethodProofStates(args.venueId, today, methodRows.map((m) => m.id))
    methods = methodRows.map((m) => ({
      id: m.id,
      name: m.name,
      methodType: m.methodType,
      menuItemName: m.menuItemName ?? m.menuItem?.name ?? null,
      proof: states.get(m.id) ?? {
        proven: false,
        progress: 0,
        streak: 0,
        status: 'UNPROVEN',
        label: '0/3',
        lastProofOn: null,
        lastCheckOn: null,
        lastBatchOn: null,
        lastBatchPassed: null,
        batchDueOn: null,
        attention: false,
        proofRuns: 0,
        batchChecks: 0,
      },
    }))
  }

  let suppliers: ReportSupplierInput[] | undefined
  let certificates: ReportCertificateInput[] | undefined
  if (needsSuppliers) {
    const [supplierRows, certRows] = await Promise.all([
      prisma.supplier.findMany({
        where: { venueId: args.venueId, deletedAt: null },
        select: { id: true, name: true, contact: true, email: true, phone: true },
        orderBy: { name: 'asc' },
        take: 1000,
      }),
      prisma.supplierCertificate.findMany({
        where: { venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
        include: { supplier: { select: { name: true } } },
        orderBy: { expiresOn: 'asc' },
        take: 2000,
      }),
    ])
    const certCounts = new Map<string, number>()
    certificates = certRows.map((row) => {
      certCounts.set(row.supplierId, (certCounts.get(row.supplierId) ?? 0) + 1)
      const expiresOn = dateKey(row.expiresOn)
      return {
        id: row.id,
        supplierName: row.supplier?.name ?? 'SUPPLIER REMOVED',
        title: row.title,
        kind: row.kind as SupplierCertificateKind,
        reference: row.reference,
        issuedOn: dateKey(row.issuedOn),
        expiresOn,
        status: supplierCertificateStatus({ expiresOn, reminderDays: row.reminderDays, today }),
        hasFile: !!row.filePath,
        sourceUrl: row.sourceUrl,
      }
    })
    suppliers = supplierRows.map((supplier) => ({
      id: supplier.id,
      name: supplier.name,
      contact: supplier.contact,
      email: supplier.email,
      phone: supplier.phone,
      certificateCount: certCounts.get(supplier.id) ?? 0,
    }))
  }

  let alerts: ReportAlertSummary | undefined
  if (needsAlerts) {
    const [openAlerts, resolved] = await Promise.all([
      prisma.hsAlert.findMany({
        where: { venueId: args.venueId, deletedAt: null, status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
        take: 300,
        select: { severity: true, kind: true, status: true, message: true, createdAt: true },
      }),
      prisma.hsAlert.count({
        where: { venueId: args.venueId, deletedAt: null, status: 'RESOLVED' },
      }),
    ])
    alerts = {
      openCritical: openAlerts.filter((a) => a.severity === 'CRITICAL').length,
      openWarning: openAlerts.filter((a) => a.severity !== 'CRITICAL').length,
      resolved,
      openItems: openAlerts.map((a) => ({
        message: a.message,
        severity: a.severity,
        kind: a.kind,
        status: a.status,
        createdAt: a.createdAt.toISOString(),
      })),
    }
  }

  return buildFoodSafetyReportModel({
    venueName,
    timezone: venue?.timezone ?? 'Pacific/Auckland',
    from: args.from,
    to: args.to,
    generatedAt,
    scope: args.scope,
    category: args.category ?? null,
    type: args.type ?? null,
    records,
    methods,
    suppliers,
    certificates,
    includeSuppliers: args.includeSuppliers,
    alerts,
    maxRowsPerSection: args.maxRowsPerSection,
  })
}
