'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Modal } from '@/components/ui/Modal'
import { useDirty } from '@/lib/use-dirty'
import { generateStaffPin } from '@/lib/secret-codes'
import { normaliseWorkProfile, WORK_PROFILE_LABELS } from '@/lib/staff-profile'

interface Department { id: string; name: string; venueId: string }
interface Section { id: string; name: string; venueId: string; departmentId: string }
interface Venue { id: string; name: string }

interface StaffData {
  id: string; firstName: string; lastName: string; email: string | null
  workProfile?: string | null
  venueId: string; departmentId: string | null
  phone?: string | null; contactEmail?: string | null; address?: string | null
  emergencyContactName?: string | null; emergencyContactPhone?: string | null; emergencyContactRelationship?: string | null
  canViewContacts?: boolean; canEditContacts?: boolean
  hourlyRate: number | null; payHidden?: boolean; canViewHiddenPay?: boolean; employmentType: string | null
  outcomeReasonPolicy?: string | null
  minHoursPerWeek: number | null; wantedHoursPerWeek: number | null; targetHoursPerWeek: number | null
  taxCode: string | null; kiwiSaverRate: number | null; studentLoan: boolean
  swiftPosId: string | null; employeeNumber: string | null
  myHrId: string | null; loadedReportsId: string | null
  sections: { sectionId: string }[]
  sectionWorkReviews?: { sectionId: string }[]
  positions?: { positionId: string; hourlyRate: number | null }[]
  staffVenues: { venueId: string }[]
  pinSet?: boolean
  accessRoleByVenue?: { venueId: string; roleId: string; roleName?: string | null }[]
  workerProfileByVenue?: { venueId: string; profileId: string; profileName?: string | null }[]
}

interface PositionOption { id: string; name: string; venueId: string; hourlyRate?: number | null }
interface AccessRoleOption { id: string; venueId: string; name: string }
interface WorkerProfileOption { id: string; venueId: string; name: string }

const WORK_PROFILE_OPTIONS = [
  { value: 'OPERATIONAL', label: WORK_PROFILE_LABELS.OPERATIONAL },
  { value: 'ADMIN_ONLY', label: WORK_PROFILE_LABELS.ADMIN_ONLY },
]

const TAX_CODE_OPTIONS = ['M', 'M SL', 'S', 'S SL', 'SB', 'SB SL', 'SH', 'SH SL', 'ST', 'ST SL', 'CAE', 'CAE SL'].map((c) => ({ value: c, label: c }))

const KIWISAVER_OPTIONS = [
  { value: '', label: 'NOT ENROLLED' },
  { value: '3', label: '3%' },
  { value: '4', label: '4%' },
  { value: '6', label: '6%' },
  { value: '8', label: '8%' },
  { value: '10', label: '10%' },
]

const REASON_POLICY_OPTIONS = [
  { value: 'INHERIT', label: 'USE LIST / TASK SETTING' },
  { value: 'REQUIRE', label: 'ALWAYS ASK' },
  { value: 'WAIVE', label: "DON'T ASK" },
]

export function StaffEditModal({
  staffId,
  role,
  canManageAccess,
  onClose,
  onSaved,
}: {
  staffId: string
  role: string
  canManageAccess?: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const isAdmin = role === 'ADMIN' || canManageAccess === true
  const [staff, setStaff] = useState<StaffData | null>(null)
  const [venues, setVenues] = useState<Venue[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [sectionIds, setSectionIds] = useState<string[]>([])
  const [allPositions, setAllPositions] = useState<PositionOption[]>([])
  const [positionIds, setPositionIds] = useState<string[]>([])
  const [positionRates, setPositionRates] = useState<Record<string, string>>({})
  const [venueIds, setVenueIds] = useState<string[]>([])
  const [accessRoles, setAccessRoles] = useState<AccessRoleOption[]>([])
  const [workerProfiles, setWorkerProfiles] = useState<WorkerProfileOption[]>([])
  const [accessRoleByVenue, setAccessRoleByVenue] = useState<Record<string, string>>({})
  const [workerProfileByVenue, setWorkerProfileByVenue] = useState<Record<string, string>>({})
  const [pin, setPin] = useState('')
  const [generatedPin, setGeneratedPin] = useState('')
  const [revealedPin, setRevealedPin] = useState('')
  const [revealBusy, setRevealBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { dirty, markClean } = useDirty(
    { staff, sectionIds, positionIds, positionRates, venueIds, pin, password },
    { enabled: !loading },
  )

  useEffect(() => {
    let active = true
    Promise.all([
      fetch(`/api/admin/staff/${staffId}`).then((r) => r.json()),
      fetch('/api/admin/venues').then((r) => r.json()),
      fetch('/api/admin/departments').then((r) => r.json()),
      fetch('/api/admin/sections').then((r) => r.json()),
      fetch('/api/admin/positions').then((r) => (r.ok ? r.json() : [])),
      fetch('/api/admin/access-roles').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/api/admin/worker-profiles').then((r) => (r.ok ? r.json() : [])).catch(() => []),
    ]).then(([s, v, d, sec, pos, roles, profiles]) => {
      if (!active) return
      setStaff(s)
      setSectionIds((s.sections ?? []).map((x: { sectionId: string }) => x.sectionId))
      setPositionIds((s.positions ?? []).map((x: { positionId: string }) => x.positionId))
      setPositionRates(Object.fromEntries(
        (s.positions ?? [])
          .filter((x: { hourlyRate: number | null }) => x.hourlyRate != null)
          .map((x: { positionId: string; hourlyRate: number }) => [x.positionId, String(x.hourlyRate)]),
      ))
      setAllPositions(Array.isArray(pos) ? pos : [])
      setVenueIds((s.staffVenues ?? []).map((x: { venueId: string }) => x.venueId))
      setVenues(Array.isArray(v) ? v : [])
      setDepartments(Array.isArray(d) ? d : [])
      setSections(Array.isArray(sec) ? sec : [])
      setAccessRoles(Array.isArray(roles) ? roles : [])
      setWorkerProfiles(Array.isArray(profiles) ? profiles : [])
      setAccessRoleByVenue(Object.fromEntries(
        (s.accessRoleByVenue ?? []).map((x: { venueId: string; roleId: string }) => [x.venueId, x.roleId]),
      ))
      setWorkerProfileByVenue(Object.fromEntries(
        (s.workerProfileByVenue ?? []).map((x: { venueId: string; profileId: string }) => [x.venueId, x.profileId]),
      ))
      setLoading(false)
    })
    return () => { active = false }
  }, [staffId])

  function patch(p: Partial<StaffData>) {
    setStaff((prev) => (prev ? { ...prev, ...p } : prev))
  }
  function toggleSection(id: string) {
    setSectionIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }
  function togglePosition(id: string) {
    setPositionIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }
  function toggleVenue(id: string) {
    setVenueIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const workProfile = normaliseWorkProfile(staff?.workProfile)
  const isAdminAccess = workProfile === 'ADMIN_ONLY'
  const hasAccessRole = Object.values(accessRoleByVenue).some(Boolean)
  const hasWorkerProfile = Object.values(workerProfileByVenue).some(Boolean)
  const staffVenueIds = staff ? [staff.venueId, ...venueIds] : []
  const canEditPassword = isAdmin
  const canViewHiddenPay = staff?.canViewHiddenPay ?? isAdmin
  const payHidden = staff?.payHidden === true
  const canViewContacts = staff?.canViewContacts === true
  const canEditContacts = canViewContacts && staff?.canEditContacts === true
  // #453: a hidden person's rates are kept server-side but not shown (or sent)
  // to a viewer without hidden-pay access.
  const hidePay = payHidden && !canViewHiddenPay

  async function revealPin() {
    setRevealBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/staff/${staffId}/pin`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT REVEAL THE PIN')
        return
      }
      setRevealedPin(body.pin)
    } catch {
      setError('COULD NOT REVEAL THE PIN')
    } finally {
      setRevealBusy(false)
    }
  }

  async function handleSave() {
    if (!staff) return
    if (!staff.firstName.trim() || !staff.lastName.trim()) { setError('FIRST AND LAST NAME ARE REQUIRED'); return }
    if (hasAccessRole && !(staff.email ?? '').trim()) { setError('EMAIL IS REQUIRED FOR AN ACCESS ROLE'); return }
    if (password && password.length < 8) { setError('PASSWORD MUST BE AT LEAST 8 CHARACTERS'); return }
    if (pin && !/^\d{2,4}$/.test(pin)) { setError('PIN MUST BE 2-4 DIGITS'); return }
    if (hasWorkerProfile && !hasAccessRole && !staff.pinSet && !pin) { setError('A PIN IS REQUIRED FOR A WORKER PROFILE'); return }
    setSaving(true); setError('')
    const body: Record<string, unknown> = {
      firstName: staff.firstName, lastName: staff.lastName,
      email: staff.email || null, departmentId: staff.departmentId || null,
      employmentType: staff.employmentType || null,
      outcomeReasonPolicy: staff.outcomeReasonPolicy ?? 'INHERIT',
      minHoursPerWeek: staff.minHoursPerWeek, wantedHoursPerWeek: staff.wantedHoursPerWeek, targetHoursPerWeek: staff.targetHoursPerWeek,
      taxCode: staff.taxCode || null, kiwiSaverRate: staff.kiwiSaverRate, studentLoan: staff.studentLoan,
      swiftPosId: staff.swiftPosId || null, employeeNumber: staff.employeeNumber || null,
      myHrId: staff.myHrId || null, loadedReportsId: staff.loadedReportsId || null,
    }
    // #453: OMIT pay fields for a hidden person this viewer cannot see; the
    // server preserves the real base rate + per-position overrides.
    if (!hidePay) body.hourlyRate = staff.hourlyRate
    if (canViewHiddenPay) body.payHidden = payHidden
    // #631: positions and sections apply to all staff, including admins.
    body.sectionIds = sectionIds
    if (hidePay) {
      body.positionIds = positionIds
    } else {
      body.positions = positionIds.map((positionId) => ({
        positionId,
        hourlyRate: positionRates[positionId]?.trim() ? Number(positionRates[positionId]) : null,
      }))
    }
    // Venue/access assignments are gated by team.staff.access on the server.
    if (isAdmin) {
      body.venueIds = venueIds
      body.workProfile = workProfile
      body.venueId = staff.venueId
      body.accessRoleByVenue = staffVenueIds.map((venueId) => ({
        venueId,
        roleId: accessRoleByVenue[venueId] || null,
      }))
      body.workerProfileByVenue = staffVenueIds.map((venueId) => ({
        venueId,
        profileId: workerProfileByVenue[venueId] || null,
      }))
    }
    if (canEditContacts) {
      body.phone = staff.phone ?? ''
      body.contactEmail = staff.contactEmail ?? ''
      body.address = staff.address ?? ''
      body.emergencyContactName = staff.emergencyContactName ?? ''
      body.emergencyContactPhone = staff.emergencyContactPhone ?? ''
      body.emergencyContactRelationship = staff.emergencyContactRelationship ?? ''
    }
    if (pin) body.pin = pin
    if (password && canEditPassword) body.password = password
    const r = await fetch(`/api/admin/staff/${staff.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    setSaving(false)
    if (!r.ok) { const d = await r.json(); setError(d.error ?? 'SAVE FAILED'); return }
    markClean()
    onSaved()
  }

  const deptOptions = staff
    ? [{ value: '', label: 'NO DEPARTMENT' }, ...departments.filter((d) => d.venueId === staff.venueId).map((d) => ({ value: d.id, label: d.name }))]
    : []
  const formSections = staff ? sections.filter((s) => s.venueId === staff.venueId) : []
  const formPositions = staff ? allPositions.filter((p) => p.venueId === staff.venueId) : []
  const pendingSectionIds = new Set(
    (staff?.sectionWorkReviews ?? []).map((r) => r.sectionId),
  )

  return (
    <Modal isOpen onClose={onClose} title="EDIT STAFF" size="md" dirty={dirty}>
      {loading || !staff ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Input label="First Name" value={staff.firstName} onChange={(e) => patch({ firstName: e.target.value })} placeholder="JANE" />
            <Input label="Last Name" value={staff.lastName} onChange={(e) => patch({ lastName: e.target.value })} placeholder="SMITH" />
          </div>
          {isAdmin ? (
            <div className="space-y-2">
              <Select
                label="Work Profile"
                value={workProfile}
                onChange={(e) => patch({ workProfile: e.target.value })}
                options={WORK_PROFILE_OPTIONS}
              />
              <p className="font-mono text-2xs uppercase text-grey-light">
                {isAdminAccess
                  ? 'ADMIN PANEL ONLY — NOT ROSTERED. EXCLUDED FROM ROSTER, AVAILABILITY, CLOCKS, PAYROLL, TRAINING, TASKS, TIPS, STAFF EVENTS AND THE WORKER APP. EXISTING RECORDS ARE KEPT BUT FUTURE PICKERS AND AUTO-ADDS WILL SKIP THIS PERSON.'
                  : 'ROSTERED STAFF — APPEARS IN ROSTER, AVAILABILITY, CLOCKS, PAYROLL, TRAINING, TASKS AND THE WORKER APP.'}
              </p>
            </div>
          ) : (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Work Profile</div>
              <div className="font-mono text-xs text-white uppercase">{WORK_PROFILE_LABELS[workProfile]}</div>
            </div>
          )}
          {isAdmin && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Venue</div>
              <div className="font-mono text-xs text-white uppercase">{venues.find((v) => v.id === staff.venueId)?.name ?? '—'}</div>
            </div>
          )}
          {canViewContacts && (
            <>
              <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
                <p className="font-mono text-xs uppercase tracking-wider text-grey-light">CONTACT DETAILS</p>
                {canEditContacts ? (
                  <>
                    <Input label="Phone" value={staff.phone ?? ''} onChange={(e) => patch({ phone: e.target.value })} placeholder="021 555 0100" />
                    <Input label="Contact Email" type="email" value={staff.contactEmail ?? ''} onChange={(e) => patch({ contactEmail: e.target.value })} placeholder="name@example.com" />
                    <Input label="Address" value={staff.address ?? ''} onChange={(e) => patch({ address: e.target.value })} placeholder="STREET, CITY" />
                  </>
                ) : (
                  <div className="space-y-1 font-mono text-xs uppercase text-grey-light">
                    <div>PHONE: <span className="text-white">{staff.phone || '—'}</span></div>
                    <div>CONTACT EMAIL: <span className="text-white">{staff.contactEmail || '—'}</span></div>
                    <div>ADDRESS: <span className="text-white">{staff.address || '—'}</span></div>
                  </div>
                )}
              </div>
              <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
                <p className="font-mono text-xs uppercase tracking-wider text-grey-light">EMERGENCY CONTACT</p>
                {canEditContacts ? (
                  <>
                    <Input label="Contact Name" value={staff.emergencyContactName ?? ''} onChange={(e) => patch({ emergencyContactName: e.target.value })} placeholder="CONTACT NAME" />
                    <Input label="Contact Phone" value={staff.emergencyContactPhone ?? ''} onChange={(e) => patch({ emergencyContactPhone: e.target.value })} placeholder="021 555 0101" />
                    <Input label="Relationship" value={staff.emergencyContactRelationship ?? ''} onChange={(e) => patch({ emergencyContactRelationship: e.target.value })} placeholder="PARTNER" />
                  </>
                ) : (
                  <div className="space-y-1 font-mono text-xs uppercase text-grey-light">
                    <div>NAME: <span className="text-white">{staff.emergencyContactName || '—'}</span></div>
                    <div>PHONE: <span className="text-white">{staff.emergencyContactPhone || '—'}</span></div>
                    <div>RELATIONSHIP: <span className="text-white">{staff.emergencyContactRelationship || '—'}</span></div>
                  </div>
                )}
              </div>
            </>
          )}
          {!isAdminAccess && (
            <Select label="Department" value={staff.departmentId ?? ''} onChange={(e) => patch({ departmentId: e.target.value })} options={deptOptions} />
          )}
          {staffVenueIds.map((venueId) => {
            const venueName = venues.find((v) => v.id === venueId)?.name ?? venueId
            const roleOptions = [
              { value: '', label: 'NO ACCESS ROLE' },
              ...accessRoles.filter((r) => r.venueId === venueId).map((r) => ({ value: r.id, label: r.name })),
            ]
            const profileOptions = [
              { value: '', label: 'NO WORKER PROFILE' },
              ...workerProfiles.filter((p) => p.venueId === venueId).map((p) => ({ value: p.id, label: p.name })),
            ]
            return (
              <div key={`access-${venueId}`} className="grid grid-cols-2 gap-3">
                <Select
                  label={`Access Role — ${venueName}`}
                  value={accessRoleByVenue[venueId] ?? ''}
                  onChange={(e) => setAccessRoleByVenue((prev) => ({ ...prev, [venueId]: e.target.value }))}
                  options={roleOptions}
                  disabled={!isAdmin}
                />
                <Select
                  label={`Worker Profile — ${venueName}`}
                  value={workerProfileByVenue[venueId] ?? ''}
                  onChange={(e) => setWorkerProfileByVenue((prev) => ({ ...prev, [venueId]: e.target.value }))}
                  options={profileOptions}
                  disabled={!isAdmin}
                />
              </div>
            )
          })}
          {!isAdminAccess && (
          <div className="grid grid-cols-2 gap-3">
            {hidePay ? (
              <div>
                <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Hourly Rate ($)</div>
                <div className="font-mono text-xs uppercase text-white border border-grey-mid px-2 py-1.5">PAY HIDDEN</div>
              </div>
            ) : (
              <Input label="Hourly Rate ($)" type="number" min="0" step="0.01" value={staff.hourlyRate != null ? String(staff.hourlyRate) : ''} onChange={(e) => patch({ hourlyRate: e.target.value ? Number(e.target.value) : null })} placeholder="23.50" />
            )}
            <Select label="Employment Type" value={staff.employmentType ?? ''} onChange={(e) => patch({ employmentType: e.target.value })} options={[
              { value: '', label: 'NOT SET' },
              { value: 'FULL_TIME', label: 'FULL TIME' },
              { value: 'PART_TIME', label: 'PART TIME' },
              { value: 'CASUAL', label: 'CASUAL' },
            ]} />
          </div>
          )}

          {!isAdminAccess && canViewHiddenPay && (
            <div className="border-l-4 border-l-grey-mid pl-3 space-y-1">
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer">
                <input
                  type="checkbox"
                  checked={payHidden}
                  onChange={(e) => patch({ payHidden: e.target.checked })}
                  className="accent-white"
                />
                HIDE PAY
              </label>
              <p className="font-mono text-2xs uppercase text-grey-light">
                HIDES THIS PERSON&apos;S RATE AND PER-PERSON PAY FROM VIEWERS WITHOUT HIDDEN-PAY ACCESS. TOTALS STILL INCLUDE THE REAL RATE.
              </p>
            </div>
          )}

          {!isAdminAccess && (
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">ROSTER HOURS PER WEEK</p>
            <div className="grid grid-cols-3 gap-3">
              <Input label="Contract Min" type="number" min="0" step="0.5" value={staff.minHoursPerWeek != null ? String(staff.minHoursPerWeek) : ''} onChange={(e) => patch({ minHoursPerWeek: e.target.value ? Number(e.target.value) : null })} placeholder="20" />
              <Input label="Wanted (Casual)" type="number" min="0" step="0.5" value={staff.wantedHoursPerWeek != null ? String(staff.wantedHoursPerWeek) : ''} onChange={(e) => patch({ wantedHoursPerWeek: e.target.value ? Number(e.target.value) : null })} placeholder="30" />
              <Input label="Admin Target" type="number" min="0" step="0.5" value={staff.targetHoursPerWeek != null ? String(staff.targetHoursPerWeek) : ''} onChange={(e) => patch({ targetHoursPerWeek: e.target.value ? Number(e.target.value) : null })} placeholder="40" />
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">PLANNING ONLY — THESE DO NOT AFFECT PAYROLL.</p>
          </div>
          )}

          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">REASON FOR NON-DONE OUTCOMES</p>
            <Select
              label="Reason Policy"
              value={staff.outcomeReasonPolicy ?? 'INHERIT'}
              onChange={(e) => patch({ outcomeReasonPolicy: e.target.value })}
              options={REASON_POLICY_OPTIONS}
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              USE LIST / TASK SETTING KEEPS THE CHECKLIST OR TASK RULE. A TASK THAT EXPLICITLY REQUIRES A REASON IS STILL ASKED.
            </p>
          </div>

          {!isAdminAccess && (
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">NZ PAYROLL</p>
            <div className="grid grid-cols-2 gap-3">
              <Select label="Tax Code" value={staff.taxCode ?? ''} onChange={(e) => patch({ taxCode: e.target.value || null })} options={[{ value: '', label: 'VENUE DEFAULT' }, ...TAX_CODE_OPTIONS]} />
              <Select label="KiwiSaver" value={staff.kiwiSaverRate != null ? String(staff.kiwiSaverRate) : ''} onChange={(e) => patch({ kiwiSaverRate: e.target.value ? Number(e.target.value) : null })} options={KIWISAVER_OPTIONS} />
            </div>
            <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer">
              <input type="checkbox" checked={staff.studentLoan} onChange={(e) => patch({ studentLoan: e.target.checked })} className="accent-white" />
              STUDENT LOAN (12% WITHHELD)
            </label>
          </div>
          )}

          {formSections.length > 0 && (
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Sections worked (optional)</label>
              <div className="flex flex-wrap gap-1">
                {formSections.map((s) => (
                  <button key={s.id} type="button" onClick={() => toggleSection(s.id)} className={`font-mono text-xs px-2 py-1.5 border transition-colors ${sectionIds.includes(s.id) ? 'bg-white text-black border-white' : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'}`}>{s.name}</button>
                ))}
              </div>
              {formSections.some((s) => pendingSectionIds.has(s.id) && !sectionIds.includes(s.id)) && (
                <div className="flex flex-wrap gap-1">
                  {formSections
                    .filter((s) => pendingSectionIds.has(s.id) && !sectionIds.includes(s.id))
                    .map((s) => (
                      <span key={`pending-${s.id}`} className="font-mono text-xs uppercase px-2 py-1.5 border border-warning/60 text-warning">
                        {s.name} · PENDING REVIEW
                      </span>
                    ))}
                </div>
              )}
            </div>
          )}

          {formPositions.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Positions held (optional)</label>
                <button
                  type="button"
                  onClick={() => setPositionIds(
                    positionIds.length === formPositions.length ? [] : formPositions.map((p) => p.id)
                  )}
                  className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors"
                >
                  {positionIds.length === formPositions.length ? 'CLEAR ALL' : 'SELECT ALL'}
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {formPositions.map((p) => (
                  <button key={p.id} type="button" onClick={() => togglePosition(p.id)} className={`font-mono text-xs px-2 py-1.5 border transition-colors ${positionIds.includes(p.id) ? 'bg-white text-black border-white' : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'}`}>{p.name}</button>
                ))}
              </div>
              {positionIds.length > 0 && (
                <div className="space-y-1.5 mt-2 border-t border-grey-mid pt-2">
                  {hidePay ? (
                    <div className="font-mono text-xs uppercase text-grey-light">PAY HIDDEN — POSITION RATES KEPT AS STORED</div>
                  ) : (
                    <>
                      <div className="font-mono text-xs uppercase text-grey-light">Per-position rate (blank = position rate, then base)</div>
                      {positionIds.map((pid) => {
                        const p = formPositions.find((x) => x.id === pid)
                        if (!p) return null
                        return (
                          <div key={pid} className="flex items-center gap-2">
                            <span className="font-mono text-xs uppercase text-grey-light w-36 truncate" title={p.name}>{p.name}</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={positionRates[pid] ?? ''}
                              onChange={(e) => setPositionRates((prev) => ({ ...prev, [pid]: e.target.value }))}
                              placeholder={p.hourlyRate != null ? String(p.hourlyRate) : 'BASE'}
                              className="w-24 bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 text-right outline-none focus:border-white placeholder:text-grey-light"
                            />
                            <span className="font-mono text-xs text-grey-light">/HR</span>
                          </div>
                        )
                      })}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Shared/extra venues — available venues other than home venue.
              Venue access needs the access-control grant (#317). */}
          {isAdmin && venues.length > 1 && (
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">SHARED VENUES (OPTIONAL)</label>
              <div className="flex flex-wrap gap-1">
                {venues.filter((v) => v.id !== staff.venueId).map((v) => (
                  <button key={v.id} type="button" onClick={() => toggleVenue(v.id)} className={`font-mono text-xs px-2 py-1.5 border transition-colors ${venueIds.includes(v.id) ? 'bg-white text-black border-white' : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'}`}>{v.name}</button>
                ))}
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {isAdminAccess
                  ? 'ADMIN ACCESS VENUES DO NOT NEED VENUE SHARING ENABLED. VENUE ACCESS UPDATES AT NEXT LOGIN.'
                  : 'VENUE SHARING MUST BE ENABLED FOR THE HOME VENUE TO SHARE OPERATIONAL STAFF.'}
              </p>
            </div>
          )}

          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">WEB LOGIN</p>
            <Input label="Email" type="email" value={staff.email ?? ''} onChange={(e) => patch({ email: e.target.value })} placeholder="name@venue.com" autoComplete="off" disabled={!isAdmin} />
            {canEditPassword && (
              <Input label="New Password (leave blank to keep)" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
            )}
          </div>

          {true ? (
            <div className="space-y-2">
              <Input label={hasAccessRole ? 'Floor PIN — optional (leave blank to keep)' : 'New PIN (leave blank to keep)'} type="password" value={pin} onChange={(e) => { setPin(e.target.value); setGeneratedPin('') }} placeholder="••••" maxLength={4} pattern="\d{2,4}" />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const generated = generateStaffPin()
                    setPin(generated)
                    setGeneratedPin(generated)
                  }}
                >
                  GENERATE
                </Button>
                {isAdmin && staff.pinSet && (
                  <Button type="button" size="sm" variant="ghost" loading={revealBusy} onClick={() => void revealPin()}>
                    REVEAL
                  </Button>
                )}
                {revealedPin && (
                  <p className="font-mono text-xs uppercase text-grey-light">
                    CURRENT PIN <span className="tracking-[0.2em] text-white">{revealedPin}</span>
                  </p>
                )}
              </div>
              {generatedPin && (
                <p className="font-mono text-xs uppercase text-success" aria-live="polite">
                  GENERATED PIN: <span className="tracking-widest text-white">{generatedPin}</span>
                </p>
              )}
              {isAdmin && staff.pinSet && !revealedPin && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  REVEAL SHOWS THE CURRENT PIN. A PIN SET BEFORE THIS FEATURE SHOWS SET A NEW PIN TO
                  REVEAL — THE OLD PIN STILL WORKS.
                </p>
              )}
            </div>
          ) : null}

          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">STAFF SYNC IDS</p>
            <Input label="SwiftPOS ID" value={staff.swiftPosId ?? ''} onChange={(e) => patch({ swiftPosId: e.target.value })} placeholder="SWIFTPOS STAFF ID" />
            <Input label="Employee Number" value={staff.employeeNumber ?? ''} onChange={(e) => patch({ employeeNumber: e.target.value })} placeholder="EMPLOYEE NUMBER" />
            <Input label="MyHR ID" value={staff.myHrId ?? ''} onChange={(e) => patch({ myHrId: e.target.value })} placeholder="MYHR ID" />
            <Input label="LoadedReports ID" value={staff.loadedReportsId ?? ''} onChange={(e) => patch({ loadedReportsId: e.target.value })} placeholder="LOADEDREPORTS ID" />
          </div>

          {error && <p className="font-mono text-xs text-danger">{error}</p>}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleSave} loading={saving}>SAVE</Button>
            <Button variant="ghost" onClick={onClose}>CANCEL</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
