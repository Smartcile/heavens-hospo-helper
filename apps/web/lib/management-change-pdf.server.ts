// Server half of the council Notice of Management Change PDF (#434 PR A):
// reads the committed sanitised template and the venue/licence defaults.
// Never imported by a client component. No file is written or uploaded.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { prisma } from '@hospo-ops/db'
import { pickCurrentVenueLicence } from './venue-licences'
import {
  renderManagementChangeNoticePdf,
  type ManagementChangeFormData,
} from './management-change-pdf'

export interface ManagementChangeFormVenue {
  name: string | null
  address: string | null
  alcoholContactPhone: string | null
  alcoholContactFax: string | null
  alcoholSignatoryName: string | null
  alcoholSignatoryPosition: string | null
}

export interface ManagementChangeFormLicence {
  premisesName: string | null
  licenseeName: string | null
  licenceNumber: string | null
  premisesAddress: string | null
}

export interface ManagementChangeFormVenueContext {
  venue: ManagementChangeFormVenue | null
  licence: ManagementChangeFormLicence | null
}

/** `join(process.cwd(),'content/forms/notice-management-change.pdf')` (/app/apps/web in Docker). */
export function noticeTemplatePath(): string {
  return join(process.cwd(), 'content/forms/notice-management-change.pdf')
}

export async function loadManagementChangeNoticeTemplate(): Promise<Uint8Array> {
  return new Uint8Array(await readFile(noticeTemplatePath()))
}

/**
 * Venue contact/signatory settings + the current venue licence (the live row
 * with the latest expiry, via `pickCurrentVenueLicence`). Stored dates are
 * UTC-midnight `@db.Date` values, converted to day keys before sorting.
 */
export async function loadManagementChangeFormVenue(
  venueId: string,
): Promise<ManagementChangeFormVenueContext> {
  const [venue, licences] = await Promise.all([
    prisma.venue.findUnique({
      where: { id: venueId },
      select: {
        name: true,
        address: true,
        alcoholContactPhone: true,
        alcoholContactFax: true,
        alcoholSignatoryName: true,
        alcoholSignatoryPosition: true,
      },
    }),
    prisma.venueLicence.findMany({
      where: { venueId, deletedAt: null },
      select: {
        licenceType: true,
        premisesName: true,
        licenseeName: true,
        licenceNumber: true,
        premisesAddress: true,
        expiresOn: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
  ])

  const sortable = licences.map((row) => ({
    ...row,
    expiresOn: row.expiresOn ? row.expiresOn.toISOString().slice(0, 10) : null,
    createdAt: row.createdAt.toISOString(),
  }))
  const current = pickCurrentVenueLicence(sortable)

  return {
    venue: venue ?? null,
    licence: current
      ? {
          premisesName: current.premisesName,
          licenseeName: current.licenseeName,
          licenceNumber: current.licenceNumber,
          premisesAddress: current.premisesAddress,
        }
      : null,
  }
}

/** Load the committed template, fill it and return the PDF bytes (never persisted). */
export async function generateManagementChangeNoticePdf(
  data: ManagementChangeFormData,
): Promise<Uint8Array> {
  const template = await loadManagementChangeNoticeTemplate()
  return renderManagementChangeNoticePdf(template, data)
}
