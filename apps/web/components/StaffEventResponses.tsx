'use client'

import { formatVenueStamp, type AttendanceCounts } from '@/lib/staff-events'

export interface StaffEventResponseRow {
  id: string
  staffName: string
  departmentName: string | null
  /** Live job titles held by the person (not sections). */
  positionNames?: string[]
  response: string
  reason: string | null
  respondedAt: string | null
}

const RESPONSE_TONE: Record<string, string> = {
  ACCEPTED: 'text-success border-success/50',
  DECLINED: 'text-danger border-danger/50',
  MAYBE: 'text-warning border-warning/50',
}

/**
 * Read-only RSVP summary and per-person rows. Shared by the admin Staff Events
 * panel and the worker app so the two surfaces cannot drift; the caller owns
 * the fetch and the visibility gate (the server is the source of truth).
 */
export function StaffEventResponses({
  attendance,
  invites,
  venueTimezone,
}: {
  attendance: AttendanceCounts
  invites: readonly StaffEventResponseRow[]
  venueTimezone?: string | null
}) {
  return (
    <>
      <div className="grid grid-cols-4 gap-2">
        {[
          { label: 'YES', value: attendance.accepted, colour: 'text-success' },
          { label: 'NO', value: attendance.declined, colour: 'text-danger' },
          { label: 'MAYBE', value: attendance.maybe, colour: 'text-warning' },
          { label: 'NO REPLY', value: attendance.pending, colour: 'text-white' },
        ].map((s) => (
          <div key={s.label} className="border border-grey-mid p-2">
            <div className="font-mono text-xs uppercase text-grey-light">{s.label}</div>
            <div className={`font-mono text-lg ${s.colour}`}>{s.value}</div>
          </div>
        ))}
      </div>
      <div className="border border-grey-mid divide-y divide-grey-mid max-h-[45vh] overflow-y-auto">
        {invites.length === 0 ? (
          <p className="p-2 font-mono text-xs text-grey-light">NOBODY INVITED.</p>
        ) : invites.map((i) => (
          <div key={i.id} className="p-2 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-mono text-xs text-white">{i.staffName}</div>
              {(i.departmentName || (i.positionNames?.length ?? 0) > 0) && (
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {[i.departmentName, ...(i.positionNames ?? [])].filter(Boolean).join(' / ')}
                </div>
              )}
              {i.respondedAt && (
                <div className="font-mono text-2xs uppercase text-grey-light">
                  RESPONDED {formatVenueStamp(new Date(i.respondedAt), venueTimezone)}
                </div>
              )}
              {i.reason && <div className="font-mono text-2xs text-grey-light mt-0.5">REASON: {i.reason}</div>}
            </div>
            <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 shrink-0 ${RESPONSE_TONE[i.response] ?? 'text-grey-light border-grey-mid'}`}>
              {i.response}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}
