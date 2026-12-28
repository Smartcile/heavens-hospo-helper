import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { licenceDayKey, normaliseLicenceInput } from '@/lib/licences'
import { normaliseImportKey } from '@/lib/import/similarity'
import { licenceImportDuplicateKey, type LicenceImportValues } from '@/lib/import/licence'
import type { ImportRowAction, ImportSummary } from '@/lib/import/types'

const MAX_ROWS = 400
const MAX_WARNINGS = 200

type Ref = { id: string; name: string }
type TypeRef = Ref & { requiresExpiry: boolean }
type RefMap<T extends Ref> = Map<string, T | 'AMBIGUOUS'>

interface RawRow {
  action?: ImportRowAction
  values?: Partial<LicenceImportValues>
}

function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function pushRef<T extends Ref>(map: RefMap<T>, name: unknown, value: T): void {
  const key = normaliseImportKey(text(name))
  if (!key) return
  if (map.has(key)) map.set(key, 'AMBIGUOUS')
  else map.set(key, value)
}

type RefResult<T> = { ok: true; value: T } | { ok: false; reason: string }

function resolveRef<T extends Ref>(map: RefMap<T>, rawName: unknown): RefResult<T> {
  const raw = text(rawName)
  if (!raw) return { ok: false, reason: 'NOT FOUND' }
  const found = map.get(normaliseImportKey(raw))
  if (!found) return { ok: false, reason: 'NOT FOUND' }
  if (found === 'AMBIGUOUS') return { ok: false, reason: 'IS AMBIGUOUS IN THIS VENUE' }
  return { ok: true, value: found }
}

/** GET /api/admin/import/licences?venueId= — pickers + existing keys for the preview. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const sourceVenueIds = await staffShareSourceVenueIds()
  const [staffRows, typeRows] = await Promise.all([
    prisma.staff.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...operationalStaffWhere(),
        ...staffVenueAccessWhere([venueId], sourceVenueIds),
      },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 1000,
    }),
    prisma.licenceType.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, requiresExpiry: true, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      take: 200,
    }),
  ])
  const staff = staffRows.map((person) => ({
    id: person.id,
    name: `${person.firstName} ${person.lastName}`.trim(),
  }))
  const subjectIds = staff.map((person) => person.id)
  const licenceRows = await prisma.staffLicence.findMany({
    where: {
      deletedAt: null,
      OR: [{ venueId }, ...(subjectIds.length > 0 ? [{ staffId: { in: subjectIds } }] : [])],
    },
    select: {
      id: true,
      licenceNumber: true,
      expiresOn: true,
      staff: { select: { firstName: true, lastName: true } },
      licenceType: { select: { name: true } },
    },
    take: 5000,
  })

  return NextResponse.json({
    staff,
    licenceTypes: typeRows,
    licences: licenceRows.map((row) => ({
      id: row.id,
      staffName: `${row.staff.firstName} ${row.staff.lastName}`.trim(),
      licenceTypeName: row.licenceType.name,
      licenceNumber: row.licenceNumber,
      expiresOn: licenceDayKey(row.expiresOn),
    })),
  })
}

/** POST /api/admin/import/licences — create licences in one transaction (CREATE only). */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { venueId?: string; rows?: RawRow[] } | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  const scoped = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!Array.isArray(body.rows) || body.rows.length === 0) {
    return NextResponse.json({ error: 'NO ROWS TO IMPORT' }, { status: 400 })
  }
  if (body.rows.length > MAX_ROWS) {
    return NextResponse.json({ error: `TOO MANY ROWS - MAX ${MAX_ROWS}` }, { status: 400 })
  }

  const sourceVenueIds = await staffShareSourceVenueIds()

  try {
    const summary = await prisma.$transaction(
      async (tx): Promise<ImportSummary> => {
        const out: ImportSummary = { created: 0, updated: 0, revived: 0, skipped: 0, warnings: [] }
        const warn = (message: string) => {
          if (out.warnings.length < MAX_WARNINGS) out.warnings.push(message)
        }
        const skip = (message: string) => {
          out.skipped += 1
          if (message) warn(message)
        }

        const [staffRows, typeRows] = await Promise.all([
          tx.staff.findMany({
            where: {
              deletedAt: null,
              isActive: true,
              ...operationalStaffWhere(),
              ...staffVenueAccessWhere([venueId], sourceVenueIds),
            },
            select: { id: true, firstName: true, lastName: true },
            take: 2000,
          }),
          tx.licenceType.findMany({
            where: { venueId, deletedAt: null, isActive: true },
            select: { id: true, name: true, requiresExpiry: true },
            take: 500,
          }),
        ])

        const staff: RefMap<Ref> = new Map()
        for (const row of staffRows) {
          const name = `${row.firstName} ${row.lastName}`.trim()
          pushRef(staff, name, { id: row.id, name })
        }
        const types: RefMap<TypeRef> = new Map()
        for (const row of typeRows) {
          pushRef(types, row.name, {
            id: row.id,
            name: row.name,
            requiresExpiry: row.requiresExpiry,
          })
        }

        const subjectIds = staffRows.map((person) => person.id)
        const existingRows = await tx.staffLicence.findMany({
          where: {
            deletedAt: null,
            OR: [{ venueId }, ...(subjectIds.length > 0 ? [{ staffId: { in: subjectIds } }] : [])],
          },
          select: {
            licenceNumber: true,
            expiresOn: true,
            staff: { select: { firstName: true, lastName: true } },
            licenceType: { select: { name: true } },
          },
          take: 10000,
        })
        const existingKeys = new Set(
          existingRows.map((row) =>
            licenceImportDuplicateKey({
              staffName: `${row.staff.firstName} ${row.staff.lastName}`.trim(),
              licenceTypeName: row.licenceType.name,
              licenceNumber: row.licenceNumber,
              expiresOn: licenceDayKey(row.expiresOn),
            }),
          ),
        )

        for (const raw of body.rows ?? []) {
          const action = raw.action ?? 'CREATE'
          if (action === 'SKIP') {
            skip('')
            continue
          }
          if (action !== 'CREATE') {
            skip('IMPORTS ONLY CREATE NEW LICENCES - ROW SKIPPED')
            continue
          }
          const v = (raw.values ?? {}) as Partial<LicenceImportValues>
          const staffName = text(v.staffName)
          const staffRes = resolveRef(staff, staffName)
          if (!staffRes.ok) {
            skip(`LICENCE SKIPPED - STAFF "${staffName}" ${staffRes.reason}`)
            continue
          }
          const typeName = text(v.licenceTypeName)
          const typeRes = resolveRef(types, typeName)
          if (!typeRes.ok) {
            skip(`LICENCE SKIPPED - LICENCE TYPE "${typeName}" ${typeRes.reason}`)
            continue
          }
          const type = typeRes.value
          const parsed = normaliseLicenceInput(
            {
              staffId: staffRes.value.id,
              licenceTypeId: type.id,
              licenceNumber: v.licenceNumber,
              issuedOn: v.issuedOn,
              expiresOn: v.expiresOn,
              notes: v.notes,
            },
            { requiresExpiry: type.requiresExpiry },
          )
          if (!parsed.ok) {
            skip(`LICENCE SKIPPED - ${parsed.error}`)
            continue
          }
          const p = parsed.value
          const key = licenceImportDuplicateKey({
            staffName,
            licenceTypeName: typeName,
            licenceNumber: p.licenceNumber,
            expiresOn: p.expiresOn,
          })
          if (existingKeys.has(key)) {
            skip(`LICENCE ${staffRes.value.name} ${type.name} ALREADY EXISTS - SKIPPED`)
            continue
          }
          await tx.staffLicence.create({
            data: {
              venueId,
              staffId: staffRes.value.id,
              licenceTypeId: type.id,
              licenceNumber: p.licenceNumber,
              issuedOn: p.issuedOn ? dateValue(p.issuedOn) : null,
              expiresOn: p.expiresOn ? dateValue(p.expiresOn) : null,
              notes: p.notes,
              verifiedById: session.user.id,
              verifiedAt: new Date(),
            },
          })
          existingKeys.add(key)
          out.created += 1
        }

        return out
      },
      { timeout: 60_000 },
    )

    return NextResponse.json(summary, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'IMPORT FAILED - NOTHING WAS IMPORTED' }, { status: 500 })
  }
}
