'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Textarea } from '@/components/ui/Textarea'
import {
  STAFF_SUMMARY_BOX_LABELS,
  availabilityStateLabel,
  type AccessSummaryData,
  type ContactSummaryData,
  type StaffSummary,
  type StaffSummaryBox,
  type StaffSummaryBoxKey,
  type StaffSummaryTone,
} from '@/lib/staff-directory'
import { STAFF_CALL_NOTE_MAX, staffCallWhen, toDatetimeLocalValue } from '@/lib/staff-calls'
import { telHref } from '@/lib/staff-contact'
import { WORK_PROFILE_LABELS, normaliseWorkProfile, workProfileBadgeLabel } from '@/lib/staff-profile'

export type StaffSummaryMode = 'worker' | 'admin'

interface StaffSummaryPanelProps {
  summary: StaffSummary
  mode: StaffSummaryMode
  /** Access managers only: open the access editors. */
  onOpenAccessControls?: () => void
  /** Worker mode: refetch the summary after logging a call. */
  onRefresh?: () => void | Promise<void>
}

const TONE_BORDER: Record<StaffSummaryTone, string> = {
  neutral: 'border-grey-mid',
  good: 'border-success/60',
  warn: 'border-warning/60',
  bad: 'border-danger/60',
}

const TONE_TEXT: Record<StaffSummaryTone, string> = {
  neutral: 'text-white',
  good: 'text-success',
  warn: 'text-warning',
  bad: 'text-danger',
}

/** Where a box tap goes (null = opens the in-panel detail view). */
export function staffSummaryBoxHref(
  mode: StaffSummaryMode,
  key: StaffSummaryBoxKey,
  staffId: string,
): string | null {
  const q = encodeURIComponent(staffId)
  if (mode === 'worker') {
    if (key === 'training') return `/w/training-status?staffId=${q}`
    if (key === 'breaches') return `/w/breaches?staffId=${q}`
    return null
  }
  switch (key) {
    case 'training':
      return `/admin/training?tab=status&staffId=${q}`
    case 'shifts':
      return `/admin/team?tab=roster&staffId=${q}`
    case 'availability':
      return `/admin/team?tab=availability&staffId=${q}`
    case 'activity':
      return `/admin/reports?staffId=${q}`
    case 'breaches':
      return `/admin/team?tab=staff-breaches&staffId=${q}`
    case 'parking':
      return '/admin/settings?tab=ftp'
    case 'licences':
      return `/admin/team?tab=licences&staffId=${q}`
    default:
      return null
  }
}

function DetailShell({
  title,
  onBack,
  children,
}: {
  title: string
  onBack: () => void
  children: React.ReactNode
}) {
  return (
    <div className="space-y-3" data-testid="staff-summary-detail">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-sm font-bold uppercase tracking-widest text-white">{title}</h3>
        <button
          type="button"
          onClick={onBack}
          className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
        >
          ← BOXES
        </button>
      </div>
      {children}
    </div>
  )
}

function AccessDetail({
  access,
  mode,
  onOpenAccessControls,
}: {
  access: AccessSummaryData
  mode: StaffSummaryMode
  onOpenAccessControls?: () => void
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs uppercase border border-warning/60 px-2 py-0.5 text-warning">
          {workProfileBadgeLabel(access.workProfile)}
        </span>
      </div>
      {access.workProfile === 'ADMIN_ONLY' && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          {WORK_PROFILE_LABELS.ADMIN_ONLY} — EXCLUDED FROM ROSTER, AVAILABILITY, CLOCKS, PAYROLL,
          TRAINING, TASKS, TIPS AND STAFF EVENTS.
        </p>
      )}
      {access.venues.map((venue) => (
        <div key={venue.venueId} className="border border-grey-mid p-3 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs uppercase text-white">{venue.venueName}</span>
            <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
              {venue.venueAccess}
            </span>
            {venue.isHome && (
              <span className="font-mono text-2xs uppercase text-grey-light">HOME VENUE</span>
            )}
          </div>
          <div className="font-mono text-2xs uppercase text-grey-light">
            CUSTOM ROLE:{' '}
            <span className="text-white">
              {venue.customRoleName ? `${venue.customRoleName} (${venue.customRoleKeys.length} KEYS)` : 'NONE'}
            </span>
          </div>
          <div className="font-mono text-2xs uppercase text-grey-light">
            ADMIN AREAS:{' '}
            <span className="text-white">
              {venue.adminAccess
                ? venue.adminAreas.length > 0
                  ? venue.adminAreas.join(' + ')
                  : 'NONE GRANTED'
                : 'NO ADMIN PANEL ACCESS'}
            </span>
          </div>
          <div className="font-mono text-2xs uppercase text-grey-light">
            WORKER APP:{' '}
            <span className="text-white">
              {venue.workerDenied
                ? 'NO ACCESS'
                : venue.workerProfileName ?? 'NO PROFILE'}
            </span>
            {!venue.workerDenied && (
              <>
                {' · '}
                <span className="text-white">{venue.workerKeyCount} KEYS</span>
              </>
            )}
          </div>
          {!venue.workerDenied && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              WORKER AREAS: <span className="text-white">{venue.workerAreas.join(' + ') || 'NONE'}</span>
            </div>
          )}
        </div>
      ))}
      {access.canEdit && mode === 'admin' && onOpenAccessControls && (
        <button
          type="button"
          onClick={onOpenAccessControls}
          className="font-mono text-xs uppercase border border-white text-white px-3 py-1.5 hover:bg-white hover:text-black transition-colors"
        >
          OPEN ACCESS CONTROLS
        </button>
      )}
    </div>
  )
}

function ContactDetail({
  contact,
  canLogCall,
  onLogCall,
}: {
  contact: ContactSummaryData
  canLogCall: boolean
  onLogCall: () => void
}) {
  const tel = telHref(contact.phone)
  const emergencyTel = telHref(contact.emergencyContactPhone)
  const hasContact = Boolean(contact.phone || contact.contactEmail || contact.address)
  const hasEmergency = Boolean(
    contact.emergencyContactName ||
      contact.emergencyContactPhone ||
      contact.emergencyContactRelationship,
  )
  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-1.5">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">CONTACT DETAILS</p>
        {!hasContact && (
          <p className="font-mono text-xs uppercase text-grey-light">NO CONTACT DETAILS ON RECORD.</p>
        )}
        {contact.phone && (
          <p className="font-mono text-xs uppercase text-grey-light">
            PHONE:{' '}
            {tel ? (
              <a href={tel} className="text-white underline hover:text-grey-light">
                {contact.phone}
              </a>
            ) : (
              <span className="text-white">{contact.phone}</span>
            )}
          </p>
        )}
        {contact.contactEmail && (
          <p className="font-mono text-xs uppercase text-grey-light">
            EMAIL:{' '}
            <a href={`mailto:${contact.contactEmail}`} className="text-white underline hover:text-grey-light">
              {contact.contactEmail}
            </a>
          </p>
        )}
        {contact.address && (
          <p className="font-mono text-xs uppercase text-grey-light">
            ADDRESS: <span className="text-white">{contact.address}</span>
          </p>
        )}
      </div>
      <div className="border border-grey-mid p-3 space-y-1.5">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">EMERGENCY CONTACT</p>
        {!hasEmergency && (
          <p className="font-mono text-xs uppercase text-grey-light">NO EMERGENCY CONTACT ON RECORD.</p>
        )}
        {contact.emergencyContactName && (
          <p className="font-mono text-xs uppercase text-grey-light">
            NAME: <span className="text-white">{contact.emergencyContactName}</span>
          </p>
        )}
        {contact.emergencyContactPhone && (
          <p className="font-mono text-xs uppercase text-grey-light">
            PHONE:{' '}
            {emergencyTel ? (
              <a href={emergencyTel} className="text-white underline hover:text-grey-light">
                {contact.emergencyContactPhone}
              </a>
            ) : (
              <span className="text-white">{contact.emergencyContactPhone}</span>
            )}
          </p>
        )}
        {contact.emergencyContactRelationship && (
          <p className="font-mono text-xs uppercase text-grey-light">
            RELATIONSHIP: <span className="text-white">{contact.emergencyContactRelationship}</span>
          </p>
        )}
      </div>
      <div className="border border-grey-mid p-3 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">CALL HISTORY</p>
          {canLogCall && (
            <button
              type="button"
              onClick={onLogCall}
              className="font-mono text-xs uppercase border border-white text-white px-2 py-1 hover:bg-white hover:text-black transition-colors"
            >
              LOG CALL
            </button>
          )}
        </div>
        {contact.calls.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO CALLS LOGGED.</p>
        ) : (
          <div className="space-y-1">
            {contact.calls.map((call) => (
              <div key={call.id} className="border border-grey-mid p-2 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-white">{staffCallWhen(call.calledAt)}</span>
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    BY {call.calledByName || 'UNKNOWN'}
                  </span>
                </div>
                {call.note && (
                  <p className="font-mono text-2xs uppercase text-grey-light">{call.note}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Shared per-person summary boxes rendered identically on the worker phone
 * page and the admin Team → Staff SUMMARY drawer. Taps navigate where a view
 * exists (worker training/breaches, admin tabs) and open an in-panel detail list
 * otherwise. Denied boxes render NO ACCESS (data is stripped server-side).
 */
export function StaffSummaryPanel({
  summary,
  mode,
  onOpenAccessControls,
  onRefresh,
}: StaffSummaryPanelProps) {
  const [openBox, setOpenBox] = useState<StaffSummaryBoxKey | null>(null)
  const [callOpen, setCallOpen] = useState(false)
  const [callAt, setCallAt] = useState('')
  const [callNote, setCallNote] = useState('')
  const [callSaving, setCallSaving] = useState(false)
  const [callError, setCallError] = useState('')
  const person = summary.person
  const workProfile = normaliseWorkProfile(person.workProfile)
  const canLogCall = mode === 'worker' && summary.canLogCall === true

  function openCallModal() {
    setCallAt(toDatetimeLocalValue(new Date()))
    setCallNote('')
    setCallError('')
    setCallOpen(true)
  }

  async function submitCall() {
    if (callSaving) return
    setCallSaving(true)
    setCallError('')
    try {
      let calledAt: string | undefined
      if (callAt) {
        const parsed = new Date(callAt)
        if (Number.isNaN(parsed.getTime())) {
          setCallError('CALL TIME IS INVALID')
          return
        }
        calledAt = parsed.toISOString()
      }
      const trimmedNote = callNote.trim()
      const r = await fetch(`/api/worker/staff-directory/${person.id}/calls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ calledAt, note: trimmedNote || undefined }),
      }).catch(() => null)
      if (!r) {
        setCallError('COULD NOT LOG THE CALL')
        return
      }
      if (!r.ok) {
        const body = await r.json().catch(() => null)
        setCallError(String(body?.error ?? 'COULD NOT LOG THE CALL').toUpperCase())
        return
      }
      setCallOpen(false)
      try {
        await onRefresh?.()
      } catch {
        /* the call is already logged — a summary refresh failure is non-fatal */
      }
    } finally {
      setCallSaving(false)
    }
  }

  const callModal = callOpen ? (
    <Modal isOpen onClose={() => setCallOpen(false)} title="LOG CALL" size="sm">
      <div className="space-y-3" data-testid="log-call-modal">
        <p className="font-mono text-xs uppercase text-grey-light">
          CALLED: <span className="text-white">{person.name}</span>
        </p>
        <div className="flex flex-col gap-1">
          <label className="label" htmlFor="log-call-at">
            Date &amp; Time
          </label>
          <input
            id="log-call-at"
            type="datetime-local"
            className="field"
            value={callAt}
            onChange={(e) => setCallAt(e.target.value)}
          />
        </div>
        <Textarea
          label="Note / Outcome (optional)"
          value={callNote}
          onChange={(e) => setCallNote(e.target.value)}
          maxLength={STAFF_CALL_NOTE_MAX}
          placeholder="OPTIONAL NOTE / OUTCOME"
        />
        {callError && <p className="font-mono text-xs uppercase text-danger">{callError}</p>}
        <div className="flex gap-2 pt-2">
          <Button type="button" onClick={() => void submitCall()} loading={callSaving}>
            LOG CALL
          </Button>
          <Button type="button" variant="ghost" onClick={() => setCallOpen(false)}>
            CANCEL
          </Button>
        </div>
      </div>
    </Modal>
  ) : null

  const open = openBox ? summary.boxes.find((b) => b.key === openBox) : undefined
  if (openBox && open && open.allowed) {
    let detail: React.ReactNode = (
      <p className="font-mono text-xs uppercase text-grey-light">NO DETAIL AVAILABLE.</p>
    )
    if (openBox === 'contact' && summary.contact) {
      detail = (
        <ContactDetail
          contact={summary.contact}
          canLogCall={canLogCall}
          onLogCall={openCallModal}
        />
      )
    } else if (openBox === 'access' && summary.access) {
      detail = (
        <AccessDetail
          access={summary.access}
          mode={mode}
          onOpenAccessControls={onOpenAccessControls}
        />
      )
    } else if (openBox === 'shifts') {
      detail = summary.shifts ? (
        <div className="space-y-2">
          {(summary.shifts.pendingClaims > 0 || summary.shifts.approvedClaims > 0) && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              OPEN-SHIFT CLAIMS: {summary.shifts.pendingClaims} PENDING ·{' '}
              {summary.shifts.approvedClaims} APPROVED
            </p>
          )}
          {summary.shifts.items.length === 0 ? (
            <p className="font-mono text-xs uppercase text-grey-light">NO PUBLISHED SHIFTS IN THE NEXT 14 DAYS.</p>
          ) : (
            <div className="space-y-1">
              {summary.shifts.items.map((item) => (
                <div key={item.id} className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-white">
                    {item.date} · {item.startTime}–{item.endTime}
                  </span>
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {[item.positionName, item.tag, item.note].filter(Boolean).join(' · ') || 'SHIFT'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null
    } else if (openBox === 'availability') {
      detail = summary.availability ? (
        <div className="space-y-1">
          {summary.availability.pendingRequests > 0 && (
            <p className="font-mono text-2xs uppercase text-warning">
              {summary.availability.pendingRequests} PENDING EDIT REQUEST
              {summary.availability.pendingRequests === 1 ? '' : 'S'}
            </p>
          )}
          {summary.availability.days.map((day) => (
            <div key={day.date} className="border border-grey-mid p-2 flex items-center justify-between gap-2">
              <span className="font-mono text-xs text-white">{day.date}</span>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {availabilityStateLabel(day.state)}
                {day.timeOff ? ' · TIME OFF' : ''}
                {day.status ? ` · ${day.status}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null
    } else if (openBox === 'activity') {
      detail = summary.activity ? (
        <div className="space-y-1 font-mono text-xs uppercase text-grey-light">
          <p>LAST 30 DAYS (SINCE {summary.activity.since})</p>
          <p>
            TASKS DONE: <span className="text-white">{summary.activity.tasksDone}</span>
          </p>
          <p>
            GUIDE COMPLETIONS: <span className="text-white">{summary.activity.guideCompletions}</span>
          </p>
          <p>
            NOTICE ACKS: <span className="text-white">{summary.activity.noticeAcks}</span>
          </p>
          <p>
            APPROVED CLOCKS: <span className="text-white">{summary.activity.approvedClockHours.toFixed(1)}H</span>{' '}
            ({summary.activity.approvedClockSessions} SESSIONS)
          </p>
        </div>
      ) : null
    } else if (openBox === 'parking') {
      detail = summary.parking ? (
        <div className="space-y-2">
          {summary.parking.sharedFrom && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              SHARED FROM {summary.parking.sharedFrom.venueName}
            </p>
          )}
          {summary.parking.plates.length === 0 && summary.parking.pendingRequests.length === 0 && (
            <p className="font-mono text-xs uppercase text-grey-light">NO STAFF PLATE ON RECORD.</p>
          )}
          {summary.parking.plates.map((plate) => (
            <div key={plate.id} className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs text-white">{plate.plate}</span>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {plate.areaName ?? 'UNASSIGNED'} · {plate.status}
              </span>
            </div>
          ))}
          {summary.parking.pendingRequests.map((request) => (
            <div key={request.id} className="border border-warning/60 p-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs text-white">{request.plate}</span>
              <span className="font-mono text-2xs uppercase text-warning">
                PENDING · {request.areaName ?? 'UNASSIGNED'}
              </span>
            </div>
          ))}
        </div>
      ) : null
    } else if (openBox === 'licences') {
      detail = summary.licences ? (
        summary.licences.items.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">NO LICENCES ON RECORD.</p>
        ) : (
          <div className="space-y-1">
            {summary.licences.items.map((item) => (
              <div key={item.id} className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs text-white">
                  {item.typeName}
                  {item.licenceNumber ? ` · ${item.licenceNumber}` : ''}
                </span>
                <span className="font-mono text-2xs uppercase text-grey-light">
                  {item.status}
                  {item.expiresOn ? ` · ${item.expiresOn}` : ''}
                </span>
              </div>
            ))}
          </div>
        )
      ) : null
    }

    return (
      <>
      <DetailShell
        title={`${person.name} — ${STAFF_SUMMARY_BOX_LABELS[openBox]}`}
        onBack={() => setOpenBox(null)}
      >
        {detail}
      </DetailShell>
      {callModal}
      </>
    )
  }

  const boxBody = (box: StaffSummaryBox) => (
    <>
      <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">{box.label}</span>
      {box.allowed ? (
        <>
          <span className={`font-mono text-sm font-bold uppercase leading-tight ${TONE_TEXT[box.tone]}`}>
            {box.headline}
          </span>
          {box.lines.length > 0 && (
            <span className="font-mono text-2xs uppercase text-grey-light leading-tight line-clamp-3">
              {box.lines.join(' · ')}
            </span>
          )}
        </>
      ) : (
        <>
          <span className="font-mono text-sm font-bold uppercase text-grey-light">NO ACCESS</span>
          {box.reason && box.reason !== 'NO ACCESS' && (
            <span className="font-mono text-2xs uppercase text-grey-light leading-tight">{box.reason}</span>
          )}
        </>
      )}
    </>
  )

  return (
    <div className="space-y-3" data-testid="staff-summary-panel">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-xs font-bold uppercase text-white">{person.name}</span>
        {workProfile === 'ADMIN_ONLY' && (
          <span className="font-mono text-2xs uppercase border border-warning text-warning px-1.5 py-0.5">
            {workProfileBadgeLabel(workProfile)}
          </span>
        )}
        {person.positions.map((p) => (
          <span
            key={p.id}
            className="font-mono text-2xs uppercase border border-grey-mid text-grey-light px-1.5 py-0.5"
          >
            {p.name}
          </span>
        ))}
        {!person.isActive && (
          <span className="font-mono text-2xs uppercase border border-danger text-danger px-1.5 py-0.5">
            INACTIVE
          </span>
        )}
        {person.shared && (
          <span className="font-mono text-2xs uppercase border border-info text-info px-1.5 py-0.5">
            SHARED FROM {person.venueName ?? 'HOME VENUE'}
          </span>
        )}
      </div>

      {canLogCall && (
        <button
          type="button"
          onClick={openCallModal}
          data-testid="log-call-button"
          className="font-mono text-xs uppercase border border-white text-white px-3 py-1.5 hover:bg-white hover:text-black transition-colors"
        >
          LOG CALL
        </button>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {summary.boxes.map((box) => {
          const base = `aspect-square bg-grey-dark border-2 p-2 flex flex-col items-start justify-between text-left gap-1 ${TONE_BORDER[box.tone]}`
          if (!box.allowed) {
            return (
              <div
                key={box.key}
                aria-disabled="true"
                data-testid={`summary-box-${box.key}`}
                className={`${base} opacity-60`}
              >
                {boxBody(box)}
              </div>
            )
          }
          const href = staffSummaryBoxHref(mode, box.key, person.id)
          if (href) {
            return (
              <a
                key={box.key}
                href={href}
                data-testid={`summary-box-${box.key}`}
                className={`${base} hover:border-white transition-colors`}
              >
                {boxBody(box)}
                <span className="font-mono text-2xs uppercase text-grey-light">OPEN →</span>
              </a>
            )
          }
          return (
            <button
              key={box.key}
              type="button"
              onClick={() => setOpenBox(box.key)}
              data-testid={`summary-box-${box.key}`}
              className={`${base} hover:border-white transition-colors`}
            >
              {boxBody(box)}
              <span className="font-mono text-2xs uppercase text-grey-light">DETAIL →</span>
            </button>
          )
        })}
      </div>
      {callModal}
    </div>
  )
}
