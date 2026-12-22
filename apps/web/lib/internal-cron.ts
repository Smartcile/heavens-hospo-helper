// ── Internal Cron Scheduler ───────────────────────────────────────────
// Replaces the host-machine crontab so the app is fully self-contained
// (works on any Docker host or managed platform — no OS access needed).
// Started once from instrumentation.ts on server boot.
//
// Jobs:
//   EXPIRY SCAN     — daily at 03:00 (DEFAULT_TIMEZONE)
//   SWIFTPOS HEALTH — daily at 04:00 (DEFAULT_TIMEZONE; one request per configured venue)
//   PARKING HEALTH  — daily at 05:00
//   FTP PIPELINE    — every 5 minutes (#241; the app's own claim DB path)
//   WEATHER SYNC    — hourly (venue-local), enabled venues only (#234)
//   IVVY SYNC       — daily at 06:00, once per venue-local day (#233; iVvy bills
//                     per call, so it must never run more often than daily)
//   SWIFTPOS STAFF  — daily at 07:00, once per venue-local day (#311; snapshots
//                     clerks only — it never links, creates or unlinks staff)
//   DOCKET PRUNE    — daily at 08:00 (soft-delete stale KVS line states, #415)
//   FEEDBACK SYNC   — daily at 09:00 (enabled feedback source connectors, #539)
//   SWIFTPOS SALES  — every tick, self-gated per venue from the DB (#123; at
//                     the venue's swiftPosSalesPullTime, just-closed trading day)
//   SWIFTPOS GIFT   — every tick, self-gated per venue-local day after the
//                     venue's sales pull time (#595, #568 Phase 3; reads the
//                     read-only gift-card activity feed, never writes POS)
//   BACKUP          — daily at the admin-set time (02:00 default), global
//                     schedule persisted in BackupSettings (#296 Phase 2)
//
// WooCommerce background pulls were removed in Phase 0 of the integration
// retirement. Disable with INTERNAL_CRON=false to use an external scheduler
// instead (the /api/cron/* endpoints remain available with CRON_SECRET auth).
// ──────────────────────────────────────────────────────────────────────

export const EXPIRY_SCAN_HOUR = 3
export const SWIFTPOS_HEALTH_HOUR = 4
export const PARKING_HEALTH_HOUR = 5
export const IVVY_SYNC_HOUR = 6
export const SWIFTPOS_STAFF_SYNC_HOUR = 7
export const DOCKET_PRUNE_HOUR = 8
export const FEEDBACK_SYNC_HOUR = 9
/** The FTP claim-pipeline probe runs once per bucket of this many minutes. */
export const CLAIM_PIPELINE_INTERVAL_MINUTES = 5

export interface CronState {
  lastExpiryScanDate: string | null
  lastSwiftPosHealthDate: string | null
  lastParkingHealthDate: string | null
  /** `YYYY-MM-DD-HH-mm` in DEFAULT_TIMEZONE — the 5-minute claim pipeline marker. */
  lastClaimPipelineSlot: string | null
  /** `YYYY-MM-DD-HH` in DEFAULT_TIMEZONE — the hourly weather sync marker. */
  lastWeatherSyncHour: string | null
  /** `YYYY-MM-DD` in DEFAULT_TIMEZONE — the once-a-day iVvy sync marker. */
  lastIvvySyncDate: string | null
  /** `YYYY-MM-DD` in DEFAULT_TIMEZONE — the once-a-day SwiftPOS staff sync marker. */
  lastSwiftPosStaffSyncDate: string | null
  /** `YYYY-MM-DD` in DEFAULT_TIMEZONE — the once-a-day docket state prune marker. */
  lastDocketPruneDate: string | null
  /** `YYYY-MM-DD` in DEFAULT_TIMEZONE — the once-a-day feedback connector sync marker. */
  lastFeedbackSyncDate: string | null
}

export interface DueJobs {
  expiryScan: boolean
  swiftPosHealth: boolean
  parkingHealth: boolean
  claimPipeline: boolean
  weatherSync: boolean
  ivvySync: boolean
  swiftPosStaffSync: boolean
  docketPrune: boolean
  feedbackSync: boolean
}

// Local calendar date key, hour and minute for a timezone,
// e.g. { dateKey: '2026-07-15', hour: 3, minute: 25 }
export function localParts(
  now: Date,
  timezone: string,
): { dateKey: string; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10) % 24,
    minute: parseInt(get('minute'), 10),
  }
}

/** `YYYY-MM-DD-HH-mm` in DEFAULT_TIMEZONE, minute rounded down to a 5-min slot. */
export function claimPipelineSlot(now: Date, timezone: string): string {
  const { dateKey, hour, minute } = localParts(now, timezone)
  const slotMinute =
    Math.floor(minute / CLAIM_PIPELINE_INTERVAL_MINUTES) * CLAIM_PIPELINE_INTERVAL_MINUTES
  return `${dateKey}-${String(hour).padStart(2, '0')}-${String(slotMinute).padStart(2, '0')}`
}

// Pure: which jobs are due right now given the last-run state.
export function dueJobs(state: CronState, now: Date, timezone: string): DueJobs {
  const { dateKey, hour } = localParts(now, timezone)
  const expiryScan = hour >= EXPIRY_SCAN_HOUR && state.lastExpiryScanDate !== dateKey
  const swiftPosHealth =
    hour >= SWIFTPOS_HEALTH_HOUR && state.lastSwiftPosHealthDate !== dateKey
  const parkingHealth =
    hour >= PARKING_HEALTH_HOUR && state.lastParkingHealthDate !== dateKey
  const claimPipeline = state.lastClaimPipelineSlot !== claimPipelineSlot(now, timezone)
  const hourKey = `${dateKey}-${String(hour).padStart(2, '0')}`
  const weatherSync = state.lastWeatherSyncHour !== hourKey
  const ivvySync = hour >= IVVY_SYNC_HOUR && state.lastIvvySyncDate !== dateKey
  const swiftPosStaffSync =
    hour >= SWIFTPOS_STAFF_SYNC_HOUR && state.lastSwiftPosStaffSyncDate !== dateKey
  const docketPrune = hour >= DOCKET_PRUNE_HOUR && state.lastDocketPruneDate !== dateKey
  const feedbackSync = hour >= FEEDBACK_SYNC_HOUR && state.lastFeedbackSyncDate !== dateKey

  return {
    expiryScan,
    swiftPosHealth,
    parkingHealth,
    claimPipeline,
    weatherSync,
    ivvySync,
    swiftPosStaffSync,
    docketPrune,
    feedbackSync,
  }
}

// ── Runtime ───────────────────────────────────────────────────────────

const TICK_MS = 60 * 1000

declare global {
  // Survives Next.js dev hot-reloads so we never start two schedulers.
  var __hospoInternalCron: { started: boolean; state: CronState } | undefined
}

async function tick(state: CronState) {
  const timezone = process.env.DEFAULT_TIMEZONE || 'Pacific/Auckland'
  const now = new Date()
  const due = dueJobs(state, now, timezone)

  if (due.expiryScan) {
    state.lastExpiryScanDate = localParts(now, timezone).dateKey
    try {
      const { runExpiryScan } = await import('@/lib/expiry-scan')
      const result = await runExpiryScan()
      console.log(`[internal-cron] expiry scan: ${result.message}`)
    } catch (e) {
      console.error('[internal-cron] expiry scan failed:', e)
    }
  }

  if (due.swiftPosHealth) {
    state.lastSwiftPosHealthDate = localParts(now, timezone).dateKey
    try {
      const { runSwiftPosHealthChecks } = await import('@/lib/swiftpos-health.server')
      const rows = await runSwiftPosHealthChecks({ now })
      const checked = rows.filter((r) => r.result)
      const failed = checked.filter((r) => r.result && !r.result.ok)
      const errored = rows.filter((r) => r.error)
      console.log(
        `[internal-cron] swiftpos health: ${checked.length} checked, ${failed.length} failed, ${errored.length} errored, ${rows.length - checked.length - errored.length} skipped`,
      )
    } catch (e) {
      console.error('[internal-cron] swiftpos health failed:', e)
    }
  }

  if (due.parkingHealth) {
    state.lastParkingHealthDate = localParts(now, timezone).dateKey
    try {
      const { runParkingHealthChecks } = await import('@/lib/parking-health.server')
      const results = await runParkingHealthChecks({ now })
      const failed = results.filter((r) => !r.ok && !r.skipped)
      console.log(
        `[internal-cron] parking health: ${results.length} checked, ${failed.length} failed`,
      )
    } catch (e) {
      console.error('[internal-cron] parking health failed:', e)
    }

    try {
      const { runFtpHealthChecks } = await import('@/lib/ftp-health.server')
      const results = await runFtpHealthChecks({ now })
      const failed = results.filter((r) => !r.ok && !r.skipped)
      console.log(
        `[internal-cron] FTP claim health: ${results.length} checked, ${failed.length} failed`,
      )
    } catch (e) {
      console.error('[internal-cron] FTP claim health failed:', e)
    }
  }

  if (due.claimPipeline) {
    state.lastClaimPipelineSlot = claimPipelineSlot(now, timezone)
    try {
      const { runFtpClaimPipelineHealthChecks } = await import(
        '@/lib/ftp-claim-health.server'
      )
      const results = await runFtpClaimPipelineHealthChecks({ now })
      const failed = results.filter((result) => !result.ok)
      console.log(
        `[internal-cron] FTP claim pipeline: ${results.length} checked, ${failed.length} failed`,
      )
    } catch (e) {
      console.error('[internal-cron] FTP claim pipeline check failed:', e)
    }
  }

  if (due.weatherSync) {
    const { dateKey, hour } = localParts(now, timezone)
    state.lastWeatherSyncHour = `${dateKey}-${String(hour).padStart(2, '0')}`
    try {
      const { runWeatherSync } = await import('@/lib/weather.server')
      const results = await runWeatherSync({ now })
      const alerts = results.reduce((sum, r) => sum + r.alertsCreated, 0)
      const failed = results.filter((r) => r.error && r.configured)
      console.log(
        `[internal-cron] weather sync: ${results.length} venues, ${alerts} alerts, ${failed.length} failed`,
      )
    } catch (e) {
      console.error('[internal-cron] weather sync failed:', e)
    }
  }

  if (due.ivvySync) {
    // Once per day, like expiry/parking. `runIvvySyncAll` also checks the
    // persisted `IvvyIntegration.lastSyncAt`, so a restart after today's run
    // does not repeat it.
    state.lastIvvySyncDate = localParts(now, timezone).dateKey
    try {
      const { runIvvySyncAll } = await import('@/lib/ivvy.server')
      const results = await runIvvySyncAll({ now })
      const synced = results.filter((r) => !r.skipped)
      console.log(
        `[internal-cron] ivvy sync: ${synced.length} venues synced, ${results.length - synced.length} skipped`,
      )
    } catch (e) {
      console.error('[internal-cron] ivvy sync failed:', e)
    }
  }

  if (due.swiftPosStaffSync) {
    // Once per venue-local day; the persisted runs also dedupe a restart. It
    // snapshots clerks only — it never links, creates or unlinks staff.
    state.lastSwiftPosStaffSyncDate = localParts(now, timezone).dateKey
    try {
      const { runSwiftPosStaffSyncAll } = await import('@/lib/swiftpos-staff.server')
      const results = await runSwiftPosStaffSyncAll({ now })
      const statuses = results.map((row) =>
        'result' in row ? row.result.status : ('FAILED' as const),
      )
      console.log(
        `[internal-cron] swiftpos staff sync: ${statuses.filter((s) => s === 'OK').length} synced, ${statuses.filter((s) => s === 'FAILED').length} failed, ${statuses.filter((s) => s === 'SKIPPED').length} skipped`,
      )
    } catch (e) {
      console.error('[internal-cron] swiftpos staff sync failed:', e)
    }
  }

  if (due.docketPrune) {
    // Soft-delete stale KVS line states (#415): keeps the table bounded without
    // a hard-delete exception; the 7-day threshold is beyond the 24 h paid cap.
    state.lastDocketPruneDate = localParts(now, timezone).dateKey
    try {
      const { pruneDocketLineStates } = await import('@/lib/docket-kvs.server')
      const result = await pruneDocketLineStates({ now })
      if (result.pruned + result.holdsPruned > 0) {
        console.log(
          `[internal-cron] docket state prune: ${result.pruned} stale line state(s) and ${result.holdsPruned} ticket hold(s) soft-deleted (older than ${result.olderThanDays} days)`,
        )
      }
    } catch (e) {
      console.error('[internal-cron] docket line state prune failed:', e)
    }
  }

  if (due.feedbackSync) {
    // Once per day; the persisted connector `nextAttemptAt` also prevents a
    // restart from double-fetching the same source. Sequential, one request
    // per connector per run; one connector failing never stops the rest.
    state.lastFeedbackSyncDate = localParts(now, timezone).dateKey
    try {
      const { runFeedbackSyncAll } = await import('@/lib/feedback-sync.server')
      const results = await runFeedbackSyncAll({ now })
      const synced = results.filter((r) => r.status === 'SUCCESS')
      const failed = results.filter((r) => r.status === 'ERROR')
      const skipped = results.filter((r) => r.status === 'SKIPPED')
      if (results.length > 0) {
        console.log(
          `[internal-cron] feedback sync: ${synced.length} synced, ${failed.length} failed, ${skipped.length} skipped`,
        )
      }
    } catch (e) {
      console.error('[internal-cron] feedback sync failed:', e)
    }
  }

  // Scheduled SwiftPOS sales pull (#123). Self-gated per venue from the DB
  // (venue-local pull time + the trading-day row), so every minute is safe and
  // restarts/second instances never double-pull. No network calls when no venue
  // is configured; one venue failing never stops the rest.
  try {
    const { runScheduledSalesPulls } = await import('@/lib/swiftpos-sales-pull.server')
    const results = await runScheduledSalesPulls({ now })
    const pulled = results.filter((r) => r.status === 'COMPLETE' || r.status === 'PARTIAL')
    const failed = results.filter((r) => r.status === 'FAILED' || r.status === 'ERROR')
    if (pulled.length > 0 || failed.length > 0) {
      console.log(
        `[internal-cron] swiftpos sales: ${pulled.length} pulled, ${failed.length} failed, ${results.length - pulled.length - failed.length} skipped`,
      )
    }
  } catch (e) {
    console.error('[internal-cron] swiftpos sales pull failed:', e)
  }

  // Scheduled SwiftPOS gift-card activity sync (#568 Phase 3, #595).
  // Self-gated per venue-local day (after the venue's sales pull time) from
  // the DB, so every minute is safe and restarts/second instances never
  // double-apply. No network calls when no venue has an enabled mapping; one
  // venue failing never stops the rest. Never writes to SwiftPOS.
  try {
    const { runScheduledGiftCardActivitySync } = await import(
      '@/lib/gift-card-pos-sync.server'
    )
    const results = await runScheduledGiftCardActivitySync({ now })
    const synced = results.filter((r) => r.status === 'COMPLETE' || r.status === 'PARTIAL')
    const failed = results.filter((r) => r.status === 'FAILED' || r.status === 'ERROR')
    if (synced.length > 0 || failed.length > 0) {
      console.log(
        `[internal-cron] swiftpos gift-card activity: ${synced.length} synced, ${failed.length} failed, ${results.length - synced.length - failed.length} skipped`,
      )
    }
  } catch (e) {
    console.error('[internal-cron] swiftpos gift-card activity sync failed:', e)
  }

  // Scheduled backups (#296 Phase 2). The due check reads the persisted
  // `BackupSettings.lastRunAt`, so every minute is safe and a restart never
  // repeats the day. A run already in progress is reported as BUSY, not thrown.
  try {
    const { runScheduledBackup } = await import('@/lib/backup.server')
    const result = await runScheduledBackup({ now })
    if (result.status === 'OK') {
      const failed = result.failedTables?.length ?? 0
      console.log(
        `[internal-cron] backup: wrote ${result.path} (${result.bytes} bytes${failed > 0 ? `, ${failed} tables failed` : ''})`,
      )
    } else if (result.status === 'FAILED') {
      console.error(`[internal-cron] backup failed: ${result.error}`)
    } else if (result.status === 'BUSY') {
      console.warn('[internal-cron] backup skipped: a run is already in progress')
    }
  } catch (e) {
    console.error('[internal-cron] backup check failed:', e)
  }
}

export function startInternalCron() {
  if (process.env.INTERNAL_CRON === 'false') {
    console.log('[internal-cron] disabled via INTERNAL_CRON=false')
    return
  }
  if (globalThis.__hospoInternalCron?.started) return

  const state: CronState = {
    lastExpiryScanDate: null,
    lastSwiftPosHealthDate: null,
    lastParkingHealthDate: null,
    lastClaimPipelineSlot: null,
    lastWeatherSyncHour: null,
    lastIvvySyncDate: null,
    lastSwiftPosStaffSyncDate: null,
    lastDocketPruneDate: null,
    lastFeedbackSyncDate: null,
  }
  globalThis.__hospoInternalCron = { started: true, state }

  console.log(
    '[internal-cron] started — expiry scan 03:00, SwiftPOS health 04:00, parking health 05:00, iVvy sync 06:00, SwiftPOS staff sync 07:00, docket state prune 08:00, feedback sync 09:00, SwiftPOS sales pull + gift-card activity per venue pull time, weather hourly, FTP claim pipeline every 5 minutes, scheduled backup per BackupSettings',
  )
  setInterval(() => {
    tick(state).catch((e) => console.error('[internal-cron] tick failed:', e))
  }, TICK_MS)

  // Kick off an initial tick shortly after boot so a restart can still run
  // today's expiry scan without waiting for the first interval.
  setTimeout(() => {
    tick(state).catch((e) => console.error('[internal-cron] initial tick failed:', e))
  }, 15 * 1000)
}
