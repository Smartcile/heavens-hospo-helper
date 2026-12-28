import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseLicenceFilters } from '@/lib/licences'
import { licenceTodayForVenue, listLicences } from '@/lib/licences.server'
import { filterVenueLicences, parseVenueLicenceFilters } from '@/lib/venue-licences'
import { listVenueLicences } from '@/lib/venue-licences.server'
import {
  buildLicenceReportModel,
  licenceReportFileName,
} from '@/lib/licence-report'
import {
  generateLicenceReportPdf,
  licenceReportPdfToBuffer,
} from '@/lib/licence-report-pdf'

/**
 * GET /api/admin/licences/report/pdf?venueId=&staffId=&licenceTypeId=&status=&venueLicenceType=&inline=1
 *
 * Guarded on team.licences.view and scoped to one acting venue (MANAGER
 * venue-locked). Reuses the register filters + list (capped at 1000 rows — the
 * report surfaces truncation) plus the venue-wide liquor licence block
 * (#431), filtered by the `venueLicenceType` facet when supplied. Returns a
 * private, non-cached PDF.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.licences.view')
  if (denied) return denied

  const params = req.nextUrl.searchParams
  const scoped = resolveScopedVenueId(session, req, params.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.licences.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const filters = parseLicenceFilters(params)
  const venueFilters = parseVenueLicenceFilters(params)
  const [today, venue] = await Promise.all([
    licenceTodayForVenue(venueId),
    prisma.venue.findUnique({ where: { id: venueId }, select: { name: true } }),
  ])
  const { items } = await listLicences({ venueId, today, filters })
  const { items: allVenueLicences } = await listVenueLicences({ venueId, today })
  const venueLicenceRows = venueFilters.licenceType
    ? filterVenueLicences(allVenueLicences, { licenceType: venueFilters.licenceType })
    : allVenueLicences

  let staffName: string | null = null
  if (filters.staffId) {
    const person = await prisma.staff.findFirst({
      where: { id: filters.staffId, deletedAt: null },
      select: { firstName: true, lastName: true },
    })
    if (person) staffName = `${person.firstName} ${person.lastName}`.trim()
  }
  let typeName: string | null = null
  if (filters.licenceTypeId) {
    const type = await prisma.licenceType.findFirst({
      where: { id: filters.licenceTypeId, deletedAt: null },
      select: { name: true },
    })
    if (type) typeName = type.name
  }

  const model = buildLicenceReportModel({
    venueName: venue?.name ?? 'VENUE',
    today,
    generatedAt: new Date().toISOString(),
    filters: {
      staffName,
      typeName,
      status: filters.status,
      venueLicenceType: venueFilters.licenceType ?? null,
    },
    rows: items.map((item) => ({
      staffName: item.staffName,
      typeName: item.typeName,
      typeCategory: item.typeCategory,
      licenceNumber: item.licenceNumber,
      issuedOn: item.issuedOn,
      expiresOn: item.expiresOn,
      status: item.status,
      writable: item.writable,
    })),
    venueLicences: venueLicenceRows.map((item) => ({
      licenceType: item.licenceType,
      licenceNumber: item.licenceNumber,
      licenseeName: item.licenseeName,
      premisesName: item.premisesName,
      issuedOn: item.issuedOn,
      expiresOn: item.expiresOn,
      status: item.status,
    })),
  })

  const doc = generateLicenceReportPdf(model)
  const buffer = Buffer.from(licenceReportPdfToBuffer(doc))
  const inline = params.get('inline') === '1'
  const filename = licenceReportFileName(today, {
    status: filters.status,
    venueLicenceType: venueFilters.licenceType ?? null,
  })

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
