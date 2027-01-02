'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { normaliseWorkProfile, WORK_PROFILE_LABELS } from '@/lib/staff-profile'

export interface BulkStaffMember {
  id: string
  firstName: string
  lastName: string
  email: string | null
  workProfile?: string | null
  venueId: string
  departmentId: string | null
  isActive: boolean
  employmentType: string | null
  pinSet?: boolean
  positions?: { positionId: string }[]
  staffVenues?: { venueId: string }[]
  accessRoleByVenue?: { venueId: string; roleId: string }[]
  workerProfileByVenue?: { venueId: string; profileId: string }[]
}

export interface BulkVenue {
  id: string
  name: string
}

export interface BulkDepartment {
  id: string
  name: string
  venueId: string
}

export interface BulkPosition {
  id: string
  name: string
  venueId: string
  departmentId: string | null
  departmentIds?: string[]
}

export interface BulkAccessRole {
  id: string
  venueId: string
  name: string
}

export interface BulkWorkerProfile {
  id: string
  venueId: string
  name: string
}

export interface BulkEditResultRow {
  id: string
  name: string
  ok: boolean
  error?: string
  skippedVenues?: string[]
}

export interface BulkEditResponse {
  ok: boolean
  applied: number
  failed: number
  results: BulkEditResultRow[]
}

const NO_CHANGE = '__no_change__'
const NONE = '__none__'

const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  FULL_TIME: 'FULL TIME',
  PART_TIME: 'PART TIME',
  CASUAL: 'CASUAL',
}

interface PersonPlan {
  id: string
  name: string
  changes: string[]
  warnings: string[]
}

export function StaffBulkEditModal({
  selected,
  isAdmin,
  venueId,
  venues,
  departments,
  positions,
  accessRoles,
  workerProfiles,
  onClose,
  onDone,
}: {
  selected: BulkStaffMember[]
  isAdmin: boolean
  venueId: string
  venues: BulkVenue[]
  departments: BulkDepartment[]
  positions: BulkPosition[]
  accessRoles: BulkAccessRole[]
  workerProfiles: BulkWorkerProfile[]
  onClose: () => void
  onDone?: (result: { allOk: boolean; failedIds: string[] }) => void
}) {
  const [step, setStep] = useState<'edit' | 'confirm' | 'results'>('edit')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [response, setResponse] = useState<BulkEditResponse | null>(null)

  const [workProfile, setWorkProfile] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [employmentType, setEmploymentType] = useState('')
  const [status, setStatus] = useState('')
  const [positionsAdd, setPositionsAdd] = useState<string[]>([])
  const [positionsRemove, setPositionsRemove] = useState<string[]>([])
  const [accessRoleByVenue, setAccessRoleByVenue] = useState<Record<string, string>>({})
  const [workerProfileByVenue, setWorkerProfileByVenue] = useState<Record<string, string>>({})

  const selectionVenueSet = new Set<string>()
  for (const staff of selected) {
    selectionVenueSet.add(staff.venueId)
    for (const venue of staff.staffVenues ?? []) selectionVenueSet.add(venue.venueId)
  }
  const venueRows = [
    ...venues.filter((venue) => selectionVenueSet.has(venue.id)).map((venue) => venue.id),
    ...[...selectionVenueSet].filter((id) => !venues.some((venue) => venue.id === id)),
  ]
  const venueName = (id: string) => venues.find((venue) => venue.id === id)?.name ?? id
  const venueDepartments = departments.filter((department) => department.venueId === venueId)

  const positionInDept = (position: BulkPosition, deptId: string | null) =>
    !deptId || !position.departmentIds?.length
      ? true
      : position.departmentIds.includes(deptId) || position.departmentId === deptId
  const chosenDepartmentId = departmentId && departmentId !== NONE ? departmentId : null
  const venuePositions = positions.filter(
    (position) =>
      position.venueId === venueId && positionInDept(position, chosenDepartmentId),
  )
  const positionName = (id: string) => positions.find((position) => position.id === id)?.name ?? id

  function changeDepartment(next: string) {
    setDepartmentId(next)
    const dept = next && next !== NONE ? next : null
    const allowed = new Set(
      positions
        .filter((position) => position.venueId === venueId && positionInDept(position, dept))
        .map((position) => position.id),
    )
    setPositionsAdd((prev) => prev.filter((id) => allowed.has(id)))
    setPositionsRemove((prev) => prev.filter((id) => allowed.has(id)))
  }

  function toggleAddPosition(id: string) {
    setPositionsAdd((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    setPositionsRemove((prev) => prev.filter((x) => x !== id))
  }

  function toggleRemovePosition(id: string) {
    setPositionsRemove((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    setPositionsAdd((prev) => prev.filter((x) => x !== id))
  }

  function buildPlan(): {
    payload: Record<string, unknown>
    people: PersonPlan[]
    changeCount: number
    generalWarnings: string[]
  } {
    const payload: Record<string, unknown> = {
      venueId,
      staffIds: selected.map((staff) => staff.id),
    }
    const wpChoice = isAdmin ? workProfile : ''
    if (wpChoice) payload.workProfile = wpChoice
    if (wpChoice !== 'ADMIN_ONLY') {
      if (departmentId === NONE) payload.departmentId = null
      else if (departmentId) payload.departmentId = departmentId
    }
    if (employmentType) {
      payload.employmentType = employmentType === NONE ? null : employmentType
    }
    if (status) payload.isActive = status === 'ACTIVE'
    if (positionsAdd.length > 0) payload.positionsAdd = [...positionsAdd]
    if (positionsRemove.length > 0) payload.positionsRemove = [...positionsRemove]

    const roleEntryByVenue = new Map<string, string | null>()
    const profileEntryByVenue = new Map<string, string | null>()
    if (isAdmin) {
      for (const rowVenue of venueRows) {
        const roleChoice = accessRoleByVenue[rowVenue] ?? NO_CHANGE
        if (roleChoice !== NO_CHANGE) roleEntryByVenue.set(rowVenue, roleChoice || null)
        const profileChoice = workerProfileByVenue[rowVenue] ?? NO_CHANGE
        if (profileChoice !== NO_CHANGE) profileEntryByVenue.set(rowVenue, profileChoice || null)
      }
      if (roleEntryByVenue.size > 0) {
        payload.accessRoleByVenue = [...roleEntryByVenue].map(([rowVenue, roleId]) => ({
          venueId: rowVenue,
          roleId,
        }))
      }
      if (profileEntryByVenue.size > 0) {
        payload.workerProfileByVenue = [...profileEntryByVenue].map(([rowVenue, profileId]) => ({
          venueId: rowVenue,
          profileId,
        }))
      }
    }

    const departmentName = venueDepartments.find((d) => d.id === departmentId)?.name ?? departmentId
    const roleLabel = (rowVenue: string, roleId: string | null) =>
      roleId
        ? (accessRoles.find((role) => role.id === roleId && role.venueId === rowVenue)?.name ??
          roleId)
        : 'NO ACCESS ROLE'
    const profileLabel = (rowVenue: string, profileId: string | null) =>
      profileId
        ? (workerProfiles.find(
            (profile) => profile.id === profileId && profile.venueId === rowVenue,
          )?.name ?? profileId)
        : 'NO WORKER PROFILE'

    let grantsAccessRole = false
    const people: PersonPlan[] = selected.map((staff) => {
      const changes: string[] = []
      const warnings: string[] = []
      const name = `${staff.firstName} ${staff.lastName}`.trim()

      if (wpChoice && normaliseWorkProfile(staff.workProfile) !== wpChoice) {
        changes.push(
          `WORK PROFILE → ${wpChoice === 'ADMIN_ONLY' ? 'ADMIN ACCESS' : 'OPERATIONAL'}`,
        )
      }
      if (wpChoice !== 'ADMIN_ONLY') {
        if (departmentId === NONE) {
          if (staff.departmentId) changes.push('DEPARTMENT → NO DEPARTMENT')
        } else if (departmentId && staff.departmentId !== departmentId) {
          changes.push(`DEPARTMENT → ${departmentName}`)
        }
      }
      if (employmentType) {
        const next = employmentType === NONE ? null : employmentType
        if ((staff.employmentType ?? null) !== next) {
          changes.push(
            `EMPLOYMENT TYPE → ${next ? (EMPLOYMENT_TYPE_LABELS[next] ?? next) : 'NOT SET'}`,
          )
        }
      }
      if (status) {
        const next = status === 'ACTIVE'
        if (staff.isActive !== next) changes.push(`STATUS → ${next ? 'ACTIVE' : 'INACTIVE'}`)
      }
      const held = new Set((staff.positions ?? []).map((position) => position.positionId))
      for (const positionId of positionsAdd) {
        if (!held.has(positionId)) changes.push(`ADD POSITION → ${positionName(positionId)}`)
      }
      for (const positionId of positionsRemove) {
        if (held.has(positionId)) changes.push(`REMOVE POSITION → ${positionName(positionId)}`)
      }

      const belongs = (rowVenue: string) =>
        staff.venueId === rowVenue ||
        (staff.staffVenues ?? []).some((venue) => venue.venueId === rowVenue)
      const existingRole = (rowVenue: string) =>
        (staff.accessRoleByVenue ?? []).find((assignment) => assignment.venueId === rowVenue)
          ?.roleId ?? null
      const existingProfile = (rowVenue: string) =>
        (staff.workerProfileByVenue ?? []).find(
          (assignment) => assignment.venueId === rowVenue,
        )?.profileId ?? null

      const finalRoleVenues = new Set(
        (staff.accessRoleByVenue ?? []).map((assignment) => assignment.venueId),
      )
      for (const [rowVenue, roleId] of roleEntryByVenue) {
        const label = venueName(rowVenue)
        if (!belongs(rowVenue)) {
          warnings.push(`ACCESS ROLE AT ${label} SKIPPED — NOT AT THIS VENUE`)
          continue
        }
        if (roleId) finalRoleVenues.add(rowVenue)
        else finalRoleVenues.delete(rowVenue)
        const current = existingRole(rowVenue)
        if (current !== roleId) {
          changes.push(`ACCESS ROLE (${label}) → ${roleLabel(rowVenue, roleId)}`)
          if (roleId) {
            grantsAccessRole = true
            if (!staff.email) {
              warnings.push(`NO EMAIL — AN ACCESS ROLE AT ${label} NEEDS AN EMAIL (WILL FAIL)`)
            }
          }
        }
      }
      const finalHasRole = finalRoleVenues.size > 0
      for (const [rowVenue, profileId] of profileEntryByVenue) {
        const label = venueName(rowVenue)
        if (!belongs(rowVenue)) {
          warnings.push(`WORKER PROFILE AT ${label} SKIPPED — NOT AT THIS VENUE`)
          continue
        }
        const current = existingProfile(rowVenue)
        if (current !== profileId) {
          changes.push(`WORKER PROFILE (${label}) → ${profileLabel(rowVenue, profileId)}`)
          if (profileId && !finalHasRole && !staff.pinSet) {
            warnings.push(
              `NO PIN — A WORKER PROFILE AT ${label} NEEDS A PIN (WILL FAIL)`,
            )
          }
        }
      }

      return { id: staff.id, name, changes, warnings }
    })

    const generalWarnings: string[] = []
    if (grantsAccessRole) {
      generalWarnings.push(
        'AN ACCESS ROLE NEEDS AN EXISTING PASSWORD — ANYONE WITHOUT ONE WILL BE REPORTED AS FAILED (BULK EDIT DOES NOT SET PASSWORDS).',
      )
    }
    const changeCount = people.reduce((total, person) => total + person.changes.length, 0)
    return { payload, people, changeCount, generalWarnings }
  }

  const plan = buildPlan()
  const canApply = plan.changeCount > 0

  async function apply() {
    if (!canApply || saving) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/admin/staff/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(plan.payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String(data?.error ?? 'BULK EDIT FAILED').toUpperCase())
        setSaving(false)
        return
      }
      const rows: BulkEditResultRow[] = Array.isArray(data.results) ? data.results : []
      const failedRows = rows.filter((row) => !row.ok)
      const applied = typeof data.applied === 'number' ? data.applied : rows.length - failedRows.length
      const failed = typeof data.failed === 'number' ? data.failed : failedRows.length
      const result: BulkEditResponse = {
        ok: data.ok === true,
        applied,
        failed,
        results: rows,
      }
      setResponse(result)
      setSaving(false)
      const allOk = result.ok && result.failed === 0 && failedRows.length === 0
      onDone?.({ allOk, failedIds: failedRows.map((row) => row.id) })
      if (!allOk) setStep('results')
    } catch {
      setSaving(false)
      setError('BULK EDIT FAILED')
    }
  }

  const roleOptionsFor = (rowVenue: string) => [
    { value: NO_CHANGE, label: 'NO CHANGE' },
    { value: '', label: 'NO ACCESS ROLE' },
    ...accessRoles
      .filter((role) => role.venueId === rowVenue)
      .map((role) => ({ value: role.id, label: role.name })),
  ]
  const profileOptionsFor = (rowVenue: string) => [
    { value: NO_CHANGE, label: 'NO CHANGE' },
    { value: '', label: 'NO WORKER PROFILE' },
    ...workerProfiles
      .filter((profile) => profile.venueId === rowVenue)
      .map((profile) => ({ value: profile.id, label: profile.name })),
  ]

  return (
    <Modal
      isOpen
      onClose={() => {
        if (!saving) onClose()
      }}
      title="BULK EDIT STAFF"
      size="lg"
    >
      {step === 'edit' && (
        <div className="space-y-4">
          <p className="font-mono text-xs uppercase text-grey-light">
            {selected.length} STAFF SELECTED — LEAVE A FIELD ON NO CHANGE TO KEEP IT AS STORED.
            PAY, PIN/PASSWORD, CONTACT, SECTIONS AND SHARED VENUES ARE NOT BULK-EDITABLE.
          </p>

          {isAdmin && (
            <Select
              label="Work Profile"
              value={workProfile}
              onChange={(e) => setWorkProfile(e.target.value)}
              options={[
                { value: '', label: 'NO CHANGE' },
                { value: 'OPERATIONAL', label: WORK_PROFILE_LABELS.OPERATIONAL },
                { value: 'ADMIN_ONLY', label: WORK_PROFILE_LABELS.ADMIN_ONLY },
              ]}
            />
          )}

          {workProfile !== 'ADMIN_ONLY' && (
            <Select
              label="Department"
              value={departmentId}
              onChange={(e) => changeDepartment(e.target.value)}
              options={[
                { value: '', label: 'NO CHANGE' },
                { value: NONE, label: 'NO DEPARTMENT' },
                ...venueDepartments.map((department) => ({
                  value: department.id,
                  label: department.name,
                })),
              ]}
            />
          )}

          {venuePositions.length > 0 && (
            <div className="space-y-2">
              <div>
                <div className="label">Positions to add</div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {venuePositions.map((position) => (
                    <button
                      key={`bulk-add-${position.id}`}
                      type="button"
                      aria-pressed={positionsAdd.includes(position.id)}
                      onClick={() => toggleAddPosition(position.id)}
                      className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                        positionsAdd.includes(position.id)
                          ? 'bg-white text-black border-white'
                          : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                      }`}
                    >
                      + {position.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="label">Positions to remove</div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {venuePositions.map((position) => (
                    <button
                      key={`bulk-remove-${position.id}`}
                      type="button"
                      aria-pressed={positionsRemove.includes(position.id)}
                      onClick={() => toggleRemovePosition(position.id)}
                      className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                        positionsRemove.includes(position.id)
                          ? 'bg-white text-black border-white'
                          : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                      }`}
                    >
                      − {position.name}
                    </button>
                  ))}
                </div>
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                EXISTING POSITIONS AND THEIR RATES STAY UNLESS REMOVED — ADDED POSITIONS USE THE
                ROLE DEFAULT RATE.
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Employment Type"
              value={employmentType}
              onChange={(e) => setEmploymentType(e.target.value)}
              options={[
                { value: '', label: 'NO CHANGE' },
                { value: NONE, label: 'NOT SET' },
                { value: 'FULL_TIME', label: 'FULL TIME' },
                { value: 'PART_TIME', label: 'PART TIME' },
                { value: 'CASUAL', label: 'CASUAL' },
              ]}
            />
            <Select
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              options={[
                { value: '', label: 'NO CHANGE' },
                { value: 'ACTIVE', label: 'ACTIVE' },
                { value: 'INACTIVE', label: 'INACTIVE' },
              ]}
            />
          </div>

          {isAdmin && venueRows.length > 0 && (
            <div className="space-y-2">
              <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
                Access Role &amp; Worker Profile per venue
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                AN ENTRY APPLIES ONLY TO SELECTED PEOPLE WHO BELONG TO THAT VENUE — OTHERS SKIP
                IT AND ARE REPORTED.
              </p>
              {venueRows.map((rowVenue) => {
                const name = venueName(rowVenue)
                return (
                  <div key={`bulk-venue-${rowVenue}`} className="grid grid-cols-2 gap-3">
                    <Select
                      label={`Access Role — ${name}`}
                      value={accessRoleByVenue[rowVenue] ?? NO_CHANGE}
                      onChange={(e) =>
                        setAccessRoleByVenue((prev) => ({ ...prev, [rowVenue]: e.target.value }))
                      }
                      options={roleOptionsFor(rowVenue)}
                    />
                    <Select
                      label={`Worker Profile — ${name}`}
                      value={workerProfileByVenue[rowVenue] ?? NO_CHANGE}
                      onChange={(e) =>
                        setWorkerProfileByVenue((prev) => ({
                          ...prev,
                          [rowVenue]: e.target.value,
                        }))
                      }
                      options={profileOptionsFor(rowVenue)}
                    />
                  </div>
                )
              })}
            </div>
          )}

          {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
          <div className="flex flex-wrap gap-2 pt-2">
            <Button onClick={() => setStep('confirm')} disabled={!canApply}>
              REVIEW CHANGES
            </Button>
            <Button variant="ghost" onClick={onClose}>
              CANCEL
            </Button>
          </div>
        </div>
      )}

      {step === 'confirm' && (
        <div className="space-y-4">
          <p className="font-mono text-xs uppercase text-grey-light">
            {selected.length} STAFF · {plan.changeCount} CHANGE{plan.changeCount === 1 ? '' : 'S'} —
            CHECK EVERY PERSON BELOW BEFORE APPLYING.
          </p>
          {plan.generalWarnings.map((warning, index) => (
            <p key={`general-${index}`} className="font-mono text-xs uppercase text-warning">
              {warning}
            </p>
          ))}
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {plan.people.map((person) => (
              <div key={person.id} className="border border-grey-mid p-2 space-y-1">
                <div className="font-mono text-xs font-semibold uppercase text-white">
                  {person.name}
                </div>
                {person.changes.length === 0 ? (
                  <div className="font-mono text-xs uppercase text-grey-light">NO CHANGE</div>
                ) : (
                  person.changes.map((change, index) => (
                    <div key={`${person.id}-c-${index}`} className="font-mono text-xs uppercase text-grey-light">
                      {change}
                    </div>
                  ))
                )}
                {person.warnings.map((warning, index) => (
                  <div key={`${person.id}-w-${index}`} className="font-mono text-xs uppercase text-warning">
                    {warning}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
          <div className="flex flex-wrap gap-2 pt-2">
            <Button onClick={() => void apply()} loading={saving} disabled={!canApply}>
              APPLY
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setError('')
                setStep('edit')
              }}
              disabled={saving}
            >
              BACK
            </Button>
            <Button variant="ghost" onClick={onClose} disabled={saving}>
              CANCEL
            </Button>
          </div>
        </div>
      )}

      {step === 'results' && response && (
        <div className="space-y-4">
          <p className="font-mono text-sm font-semibold uppercase text-white">
            {response.applied} UPDATED · {response.failed} FAILED
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            FAILED PEOPLE STAY SELECTED — FIX THEM AND RUN BULK EDIT AGAIN.
          </p>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {response.results.map((row) => (
              <div key={row.id} className="flex flex-col gap-0.5 border-b border-grey-mid pb-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase text-white">
                    {row.name || row.id}
                  </span>
                  <span
                    className={`font-mono text-xs uppercase ${
                      row.ok ? 'text-success' : 'text-danger'
                    }`}
                  >
                    {row.ok ? 'UPDATED' : 'FAILED'}
                  </span>
                </div>
                {!row.ok && row.error && (
                  <span className="font-mono text-xs uppercase text-danger">{row.error}</span>
                )}
                {row.skippedVenues && row.skippedVenues.length > 0 && (
                  <span className="font-mono text-2xs uppercase text-warning">
                    SKIPPED AT {row.skippedVenues.map(venueName).join(', ')}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button onClick={onClose}>CLOSE</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
