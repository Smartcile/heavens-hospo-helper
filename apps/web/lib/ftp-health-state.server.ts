// Read-only FTP health state for pages/widgets. Deliberately does NOT import
// the browser module, so `/park` and the dashboard can read the cached state
// without loading Playwright.

import { prisma } from '@hospo-ops/db'
import {
  FTP_CLAIM_PIPELINE_SOURCE,
  parkingHealthState,
  wallClockParts,
  type ParkingHealthState,
} from './parking'

export interface FtpTypeHealth extends ParkingHealthState {
  typeId: string
  name: string
  lastCheckAt: Date | null
}

/** What the public kiosk may show when a check has failed. */
export const PUBLIC_FTP_HEALTH_FAILURE_MESSAGE =
  'PARKING SERVICE CHECK FAILED — SPEAK WITH STAFF'

export interface FtpHealthOptions {
  /**
   * Public surfaces (the kiosk) must never receive raw DB/vendor error text;
   * the detailed message stays in the ParkingHealthCheck row and admin views.
   */
  publicView?: boolean
}

function localDate(date: Date, timezone: string): string {
  return wallClockParts(date, timezone).date
}

/**
 * The frequent claim-pipeline probe is the check that catches an app-side DB
 * regression (#241). A failing (or stale) pipeline row makes the type unhealthy
 * even when the daily vPermit BROWSER check is green.
 */
export function combinePipelineState(
  state: ParkingHealthState,
  pipeline: ParkingHealthState | null,
): ParkingHealthState {
  if (!pipeline || pipeline.ok) return state
  return {
    ok: false,
    stale: state.stale || pipeline.stale,
    message: pipeline.message,
  }
}

export async function ftpHealthForVenue(
  venueId: string,
  now: Date = new Date(),
  options: FtpHealthOptions = {},
): Promise<FtpTypeHealth[]> {
  const [types, venue] = await Promise.all([
    prisma.ftpParkingType.findMany({
      where: { venueId, isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.venue.findUnique({ where: { id: venueId }, select: { timezone: true } }),
  ])
  const timezone = venue?.timezone || 'Pacific/Auckland'

  // One indexed lookup per configured type (a handful). `distinct` would fetch
  // every health row into memory, and the probe writes one per type every 5 min.
  const pipelineRows = await Promise.all(
    types.map((type) =>
      prisma.parkingHealthCheck.findFirst({
        where: {
          venueId,
          source: FTP_CLAIM_PIPELINE_SOURCE,
          typeId: type.id,
          deletedAt: null,
        },
        orderBy: { checkedAt: 'desc' },
        select: { checkedAt: true, ok: true, message: true },
      }),
    ),
  )
  const pipelineByType = new Map(types.map((type, index) => [type.id, pipelineRows[index]]))

  return types.map((type) => {
    const state = parkingHealthState(
      type.lastCheckAt,
      type.lastCheckOk,
      type.lastCheckMessage,
      now,
    )
    const pipeline = pipelineByType.get(type.id)
    const combined = combinePipelineState(
      state,
      pipeline
        ? parkingHealthState(
            pipeline.checkedAt,
            pipeline.ok,
            pipeline.message,
            now,
          )
        : null,
    )
    // The kiosk gets a generic warning; raw Prisma/DB text would leak host,
    // port and SQL details on a public page.
    const visible =
      options.publicView && !combined.ok
        ? { ...combined, message: PUBLIC_FTP_HEALTH_FAILURE_MESSAGE }
        : combined
    if (
      type.lastCheckAt &&
      localDate(type.lastCheckAt, timezone) !== localDate(now, timezone)
    ) {
      return {
        ...visible,
        stale: true,
        typeId: type.id,
        name: type.name,
        lastCheckAt: type.lastCheckAt,
      }
    }
    return {
      ...visible,
      typeId: type.id,
      name: type.name,
      lastCheckAt: type.lastCheckAt,
    }
  })
}

/** The most relevant health state for the dashboard ATTENTION widget. */
export function worstFtpHealth(states: FtpTypeHealth[]): ParkingHealthState | null {
  if (states.length === 0) return null
  const failed = states.find((state) => !state.ok)
  return failed ?? states[0]
}
