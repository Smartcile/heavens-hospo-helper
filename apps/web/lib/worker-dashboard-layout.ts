// Worker dashboard layout preference (#500).
//
// Pure and Prisma-free. Cards stay the default; staff who want more areas on
// one screen can switch to the compact squares grid. The choice is a
// per-device localStorage value (same model as the app theme), read after
// mount so server-rendered HTML matches the first client render.

export type WorkerDashboardLayout = 'cards' | 'compact'

export const WORKER_DASHBOARD_LAYOUT_KEY = 'hospo-worker-dashboard-layout'
export const DEFAULT_WORKER_DASHBOARD_LAYOUT: WorkerDashboardLayout = 'cards'

/** Tolerant parse: anything other than 'compact' falls back to the cards layout. */
export function parseWorkerDashboardLayout(raw: string | null | undefined): WorkerDashboardLayout {
  return raw === 'compact' ? 'compact' : DEFAULT_WORKER_DASHBOARD_LAYOUT
}

export function toggleWorkerDashboardLayout(layout: WorkerDashboardLayout): WorkerDashboardLayout {
  return layout === 'compact' ? 'cards' : 'compact'
}

/** Read the saved layout, falling back to cards when storage is unavailable. */
export function readWorkerDashboardLayout(): WorkerDashboardLayout {
  if (typeof window === 'undefined') return DEFAULT_WORKER_DASHBOARD_LAYOUT
  try {
    return parseWorkerDashboardLayout(window.localStorage.getItem(WORKER_DASHBOARD_LAYOUT_KEY))
  } catch {
    return DEFAULT_WORKER_DASHBOARD_LAYOUT
  }
}

/** Persist the chosen layout; private mode / blocked storage is non-fatal. */
export function writeWorkerDashboardLayout(layout: WorkerDashboardLayout): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WORKER_DASHBOARD_LAYOUT_KEY, layout)
  } catch {
    /* private mode — non-fatal */
  }
}
