// Frequent probe of the app's own 4-hour claim DB path.
//
// The daily BROWSER/FULL checks drive vPermit directly, so they stayed green
// while `submitFtpClaim`'s transaction was failing at the advisory lock (#241).
// This probe opens the same interactive transaction, takes a namespaced
// advisory lock, inserts a health FtpClaim row and always rolls back — it never
// calls vPermit and never leaves a claim behind.

import { prisma } from '@hospo-ops/db'
import { acquireClaimTypeLock } from './ftp-claims.server'
import { FTP_OWNING_VENUE_WHERE } from './ftp-source.server'
import { FTP_CLAIM_PIPELINE_MODE, FTP_CLAIM_PIPELINE_SOURCE } from './parking'

export interface FtpClaimPipelineHealthResult {
  venueId: string
  typeId: string
  typeName: string
  mode: typeof FTP_CLAIM_PIPELINE_MODE
  ok: boolean
  message: string
  httpStatus: null
  durationMs: number
}

/** Sentinel thrown inside the transaction so the health insert rolls back. */
class ClaimPipelineRollback extends Error {}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

type PipelineType = {
  id: string
  venueId: string
  name: string
  claimCode: string | null
}

async function probeType(
  type: PipelineType,
  now: Date,
): Promise<FtpClaimPipelineHealthResult> {
  const started = Date.now()
  let ok = true
  let message = 'CLAIM PIPELINE OK'

  try {
    await prisma.$transaction(async (tx) => {
      // The SAME lock helper the real claim uses, with a namespaced key so the
      // probe never queues behind a real claim. If the real lock query ever
      // regresses (e.g. Prisma's void deserialization, #241), this fails too.
      await acquireClaimTypeLock(tx, `health:${type.id}`)
      await tx.ftpClaim.create({
        data: {
          venueId: type.venueId,
          typeId: type.id,
          typeName: type.name,
          credentialKind: 'HEALTH',
          licensePlate: null,
          claimCode: type.claimCode,
          status: 'PENDING',
          message: 'CLAIM PIPELINE HEALTH CHECK',
        },
      })
      throw new ClaimPipelineRollback('claim pipeline health probe')
    })
  } catch (error) {
    if (!(error instanceof ClaimPipelineRollback)) {
      ok = false
      message = `CLAIM PIPELINE FAILED: ${errorText(error)}`
    }
  }

  const durationMs = Date.now() - started

  try {
    await prisma.parkingHealthCheck.create({
      data: {
        venueId: type.venueId,
        source: FTP_CLAIM_PIPELINE_SOURCE,
        typeId: type.id,
        mode: FTP_CLAIM_PIPELINE_MODE,
        ok,
        message,
        durationMs,
        checkedAt: now,
      },
    })
  } catch (error) {
    // A missing audit row must never crash the cron tick; the caller still gets
    // the probe verdict so it can log the failure.
    console.error('[ftp-claim-health] could not record the pipeline check:', error)
  }

  return {
    venueId: type.venueId,
    typeId: type.id,
    typeName: type.name,
    mode: FTP_CLAIM_PIPELINE_MODE,
    ok,
    message,
    httpStatus: null,
    durationMs,
  }
}

/** One probe per active FTP type across every venue. */
export async function runFtpClaimPipelineHealthChecks(args?: {
  now?: Date
}): Promise<FtpClaimPipelineHealthResult[]> {
  const now = args?.now ?? new Date()
  const types = await prisma.ftpParkingType.findMany({
    // #424: only live owning venues; shared source types are probed once.
    where: { isActive: true, deletedAt: null, venue: FTP_OWNING_VENUE_WHERE },
    select: { id: true, venueId: true, name: true, claimCode: true },
    orderBy: [{ venueId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
  })

  const results: FtpClaimPipelineHealthResult[] = []
  for (const type of types) {
    results.push(await probeType(type, now))
  }
  return results
}
