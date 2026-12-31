// Permanent-delete protection for staff members (#485).
//
// Pure helpers only (no Prisma). The DB half lives in staff-usage.server.ts so
// a client bundle can import these types/labels safely. Mirrors inventory-usage.

export const STAFF_IN_USE_ERROR = 'IN USE'

export type StaffBlockerKind =
  | 'ACCESS'
  | 'CALLS'
  | 'SHIFTS'
  | 'AVAILABILITY'
  | 'CLOCKS'
  | 'PAYROLL'
  | 'TASKS'
  | 'TRAINING'
  | 'NOTICES'
  | 'MEETINGS'
  | 'REVIEWS'
  | 'LICENCES'
  | 'BREACHES'
  | 'PARKING'
  | 'COMPLIANCE'
  | 'STOCKTAKE'
  | 'COLLECTIONS'
  | 'TIPS'

export interface StaffBlocker {
  kind: StaffBlockerKind
  count: number
  /** Plain-English, e.g. "Has 3 shift records". */
  label: string
  /** The page that owns the reference, so the user can see what holds it. */
  href: string
}

/** Where each kind of reference is viewed in the admin app. */
export const STAFF_BLOCKER_HREF: Record<StaffBlockerKind, string> = {
  ACCESS: '/admin/team?tab=staff',
  CALLS: '/admin/team?tab=staff',
  SHIFTS: '/admin/team?tab=roster',
  AVAILABILITY: '/admin/team?tab=availability',
  CLOCKS: '/admin/team?tab=clocks',
  PAYROLL: '/admin/team?tab=payroll',
  TASKS: '/admin/execution?tab=tasks',
  TRAINING: '/admin/training?tab=playbook',
  NOTICES: '/admin/notices',
  MEETINGS: '/admin/team?tab=meetings',
  REVIEWS: '/admin/training?tab=status',
  LICENCES: '/admin/team?tab=licences',
  BREACHES: '/admin/team?tab=breaches',
  PARKING: '/admin/settings?tab=ftp',
  COMPLIANCE: '/admin/compliance?tab=deliveries',
  STOCKTAKE: '/admin/ops?tab=inventory&sub=stocktake',
  COLLECTIONS: '/admin/ops?tab=inventory',
  TIPS: '/admin/tips',
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** Plain-English description of one blocker row. */
export function describeStaffBlocker(kind: StaffBlockerKind, count: number): string {
  const n = Math.max(0, Math.floor(count))
  switch (kind) {
    case 'ACCESS':
      return `Has ${n} access ${plural(n, 'record', 'records')}`
    case 'CALLS':
      return `Has ${n} staff call ${plural(n, 'record', 'records')}`
    case 'SHIFTS':
      return `Has ${n} shift ${plural(n, 'record', 'records')}`
    case 'AVAILABILITY':
      return `Has ${n} availability ${plural(n, 'record', 'records')}`
    case 'CLOCKS':
      return `Has ${n} clock ${plural(n, 'session', 'sessions')}`
    case 'PAYROLL':
      return `Has ${n} payroll ${plural(n, 'record', 'records')}`
    case 'TASKS':
      return `Has ${n} task ${plural(n, 'record', 'records')}`
    case 'TRAINING':
      return `Has ${n} training or guide ${plural(n, 'record', 'records')}`
    case 'NOTICES':
      return `Has ${n} notice or staff-event ${plural(n, 'record', 'records')}`
    case 'MEETINGS':
      return `Has ${n} meeting ${plural(n, 'record', 'records')}`
    case 'REVIEWS':
      return `Has ${n} section-work ${plural(n, 'review', 'reviews')}`
    case 'LICENCES':
      return `Has ${n} licence or duty-manager ${plural(n, 'record', 'records')}`
    case 'BREACHES':
      return `Has ${n} breach ${plural(n, 'record', 'records')}`
    case 'PARKING':
      return `Has ${n} parking ${plural(n, 'record', 'records')}`
    case 'COMPLIANCE':
      return `Has ${n} compliance or delivery ${plural(n, 'record', 'records')}`
    case 'STOCKTAKE':
      return `Has ${n} stocktake ${plural(n, 'record', 'records')}`
    case 'COLLECTIONS':
      return `Has ${n} collection pickup ${plural(n, 'record', 'records')}`
    case 'TIPS':
      return `Has ${n} tip ${plural(n, 'share', 'shares')}`
    default:
      return 'Still referenced'
  }
}

/** Fixed, human-friendly order for the blocker list. */
export const STAFF_BLOCKER_ORDER: StaffBlockerKind[] = [
  'ACCESS',
  'CALLS',
  'SHIFTS',
  'AVAILABILITY',
  'CLOCKS',
  'PAYROLL',
  'TASKS',
  'TRAINING',
  'NOTICES',
  'MEETINGS',
  'REVIEWS',
  'LICENCES',
  'BREACHES',
  'PARKING',
  'COMPLIANCE',
  'STOCKTAKE',
  'COLLECTIONS',
  'TIPS',
]

/** Stable, deterministic ordering for a list of blockers. */
export function sortStaffBlockers(blockers: StaffBlocker[]): StaffBlocker[] {
  const rank = new Map(STAFF_BLOCKER_ORDER.map((kind, i) => [kind, i]))
  return [...blockers].sort((a, b) => (rank.get(a.kind) ?? 999) - (rank.get(b.kind) ?? 999))
}

/** Summary sentence shown above the blocker list. */
export function summariseStaffBlockers(blockers: StaffBlocker[]): string {
  const total = blockers.reduce((sum, b) => sum + b.count, 0)
  if (total === 0) return ''
  return `This staff member still has history (${total} ${total === 1 ? 'record' : 'records'}). Their history must be kept, so permanent delete is blocked.`
}
