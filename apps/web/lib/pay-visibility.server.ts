// Server half of hidden pay visibility (#453/#631).
//
// Hidden pay stays hidden until the person's live Access Role at this venue
// explicitly carries `team.payroll.viewhidden`. There is no ADMIN bypass — the
// seeded OWNER role includes the key, and any other role can be granted it.

import type { Session } from 'next-auth'
import { staffHasPermission } from '@/lib/permissions'
import { HIDDEN_PAY_PERMISSION_KEY } from '@/lib/pay-visibility'

export async function hasHiddenPayGrant(
  staffId: string,
  venueId: string | null | undefined,
): Promise<boolean> {
  if (!staffId || !venueId) return false
  return staffHasPermission(staffId, venueId, HIDDEN_PAY_PERMISSION_KEY)
}

/** True when the session's Access Role at this venue carries hidden-pay access. */
export async function canViewHiddenPay(
  session: Session | null,
  venueId: string | null | undefined,
): Promise<boolean> {
  if (!session || !venueId) return false
  return hasHiddenPayGrant(session.user.id, venueId)
}
