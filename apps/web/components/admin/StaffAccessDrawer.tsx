'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { PermissionTreeChecklist } from '@/components/admin/PermissionTreeChecklist'
import {
  PERMISSION_PRESETS,
  completeGrantSet,
} from '@/lib/permissions/registry'
import { normaliseWorkProfile, workProfileBadgeLabel } from '@/lib/staff-profile'
import { describeWorkerProfile } from '@/lib/worker-profiles'
import {
  baselineWorkerKeys,
  intersectWorkerProfileKeys,
} from '@/lib/worker-access'

interface AccessRoleOption {
  id: string
  venueId: string
  name: string
  description?: string | null
  permissionKeys: string[]
}

interface WorkerProfileOption {
  id: string
  venueId: string
  name: string
  description?: string | null
  permissionKeys: string[]
}

interface AccessData {
  restricted: boolean
  workProfile?: string | null
  venueId: string
  staffVenues: { venueId: string }[]
  permissions: { venueId: string; permissionKey: string }[]
  /** Default grants from the staff member's roles. */
  roleDefaults?: { venueId: string; permissionKey: string }[]
  /** Custom access roles for the staff member's venues (#451). */
  roles?: AccessRoleOption[]
  /** Live per-venue custom role assignments (#451). */
  roleByVenue?: { venueId: string; roleId: string }[]
  /** Worker-app access profiles for the staff member's venues (#450). */
  workerProfiles?: WorkerProfileOption[]
  /** Live per-venue worker profile assignments (#450). */
  workerProfileByVenue?: { venueId: string; profileId: string }[]
  /** Legacy worker baseline (role/grant) keys per venue for the preview (#450). */
  workerBaselineKeysByVenue?: { venueId: string; keys: string[] }[]
}

interface VenueRef { id: string; name: string }

interface StaffAccessDrawerProps {
  staffId: string
  staffName: string
  staffRole: string
  venues: VenueRef[]
  /** The left panel's active venue; '' means ALL VENUES (read-only). */
  activeVenueId: string
  onClose: () => void
  /** Opens the venue's WORKER PROFILES panel (#450). */
  onOpenWorkerProfiles?: () => void
}

export function StaffAccessDrawer({
  staffId,
  staffName,
  staffRole,
  venues,
  activeVenueId,
  onClose,
  onOpenWorkerProfiles,
}: StaffAccessDrawerProps) {
  const [data, setData] = useState<AccessData | null>(null)
  const [selectedVenueId, setSelectedVenueId] = useState(activeVenueId)
  const [keysByVenue, setKeysByVenue] = useState<Record<string, string[]>>({})
  const [roleDefaultsByVenue, setRoleDefaultsByVenue] = useState<Record<string, string[]>>({})
  const [roleByVenue, setRoleByVenue] = useState<Record<string, string>>({})
  const [workerProfileByVenue, setWorkerProfileByVenue] = useState<Record<string, string>>({})
  const [newRoleOpen, setNewRoleOpen] = useState(false)
  const [newRoleName, setNewRoleName] = useState('')
  const [savingRole, setSavingRole] = useState(false)
  const [roleError, setRoleError] = useState('')
  const [restricted, setRestricted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch(`/api/admin/staff/${staffId}/permissions`)
      .then((r) => r.json())
      .then((d: AccessData) => {
        if (cancelled) return
        setData(d)
        setRestricted(d.restricted)
        setSelectedVenueId(activeVenueId)
        const byVenue: Record<string, string[]> = {}
        for (const v of [d.venueId, ...d.staffVenues.map((s) => s.venueId)]) {
          byVenue[v] = d.permissions.filter((p) => p.venueId === v).map((p) => p.permissionKey)
        }
        setKeysByVenue(byVenue)
        const defaults: Record<string, string[]> = {}
        for (const rd of d.roleDefaults ?? []) {
          defaults[rd.venueId] = [...(defaults[rd.venueId] ?? []), rd.permissionKey]
        }
        setRoleDefaultsByVenue(defaults)
        const assigned: Record<string, string> = {}
        for (const assignment of d.roleByVenue ?? []) {
          if (assignment.roleId) assigned[assignment.venueId] = assignment.roleId
        }
        setRoleByVenue(assigned)
        const workerAssigned: Record<string, string> = {}
        for (const assignment of d.workerProfileByVenue ?? []) {
          if (assignment.profileId) workerAssigned[assignment.venueId] = assignment.profileId
        }
        setWorkerProfileByVenue(workerAssigned)
      })
      .catch(() => {
        if (!cancelled) setError('FAILED TO LOAD ACCESS SETTINGS')
      })
    return () => {
      cancelled = true
    }
  }, [staffId, activeVenueId])

  const staffVenueIds = data ? new Set([data.venueId, ...data.staffVenues.map((s) => s.venueId)]) : new Set<string>()
  const venueTabs = data ? [...new Set([data.venueId, ...data.staffVenues.map((s) => s.venueId)])] : []
  const canEditScope = !!data && !!activeVenueId && staffVenueIds.has(activeVenueId)
  const workProfile = normaliseWorkProfile(data?.workProfile)
  const isAdminAccess = workProfile === 'ADMIN_ONLY'

  const activeKeys = keysByVenue[selectedVenueId] ?? []
  const selectedRoleId = roleByVenue[selectedVenueId] ?? ''
  const venueRoles = (data?.roles ?? []).filter((role) => role.venueId === selectedVenueId)
  const selectedRole = venueRoles.find((role) => role.id === selectedRoleId) ?? null
  const venueWorkerProfiles = (data?.workerProfiles ?? []).filter(
    (profile) => profile.venueId === selectedVenueId,
  )
  const selectedWorkerProfileId = workerProfileByVenue[selectedVenueId] ?? ''
  const selectedWorkerProfile =
    venueWorkerProfiles.find((profile) => profile.id === selectedWorkerProfileId) ?? null
  const baselineKeysForVenue =
    data?.workerBaselineKeysByVenue?.find((row) => row.venueId === selectedVenueId)?.keys ??
    baselineWorkerKeys({
      role: staffRole,
      restricted: restricted && staffRole === 'MANAGER',
      grants: selectedRole ? selectedRole.permissionKeys : activeKeys,
    })
  const effectiveWorkerKeys = selectedWorkerProfile
    ? intersectWorkerProfileKeys(baselineKeysForVenue, selectedWorkerProfile)
    : baselineKeysForVenue
  // Any live role assignment makes the account effectively restricted (even
  // at a venue where no role is assigned), mirroring effectiveGrants.
  const hasAssignedRole = Object.values(roleByVenue).some((roleId) => Boolean(roleId))
  const effectiveRestricted = restricted || (staffRole !== 'STAFF' && hasAssignedRole)
  const adminOverride = staffRole === 'ADMIN' || (staffRole === 'MANAGER' && !effectiveRestricted)

  function setKeysForVenue(next: string[]) {
    setKeysByVenue((prev) => ({ ...prev, [selectedVenueId]: next }))
  }

  function applyPreset(presetKeys: string[]) {
    setKeysForVenue(completeGrantSet(presetKeys))
  }

  function clearVenue() {
    setKeysForVenue([])
  }

  // Merge the role's default grants into the active venue and flip RESTRICTED on
  // (defaults only take effect when the person is restricted).
  function applyRoleDefaults() {
    const defaults = roleDefaultsByVenue[selectedVenueId] ?? []
    setKeysForVenue(completeGrantSet([...activeKeys, ...defaults]))
    setRestricted(true)
  }

  async function saveAsNewRole() {
    const name = newRoleName.trim()
    if (!name) {
      setRoleError('ROLE NAME IS REQUIRED')
      return
    }
    setSavingRole(true)
    setRoleError('')
    const res = await fetch('/api/admin/access-roles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: selectedVenueId,
        name,
        permissionKeys: activeKeys,
      }),
    })
    const body = await res.json().catch(() => null)
    setSavingRole(false)
    if (!res.ok) {
      setRoleError(body?.error ?? 'COULD NOT SAVE ROLE')
      return
    }
    const created = body as AccessRoleOption
    setData((prev) =>
      prev ? { ...prev, roles: [...(prev.roles ?? []), created] } : prev,
    )
    setRoleByVenue((prev) => ({ ...prev, [selectedVenueId]: created.id }))
    setNewRoleOpen(false)
    setNewRoleName('')
  }

  async function save() {
    setSaving(true)
    setError('')
    const grants = Object.entries(keysByVenue).map(([venueId, keys]) => ({ venueId, keys }))
    const payload: Record<string, unknown> = { restricted, grants }
    if (staffRole !== 'STAFF') {
      payload.roleByVenue = venueTabs.map((venueId) => ({
        venueId,
        roleId: roleByVenue[venueId] || null,
      }))
    }
    payload.workerProfileByVenue = venueTabs.map((venueId) => ({
      venueId,
      profileId: workerProfileByVenue[venueId] || null,
    }))
    const res = await fetch(`/api/admin/staff/${staffId}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      setError(body?.error ?? 'SAVE FAILED')
      return
    }
    onClose()
  }

  return (
    <Modal isOpen onClose={onClose} title={`ACCESS — ${staffName}`} size="xl">
      {!data ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">
          {error || 'LOADING'}
        </p>
      ) : !canEditScope ? (
        <div className="border border-warning px-3 py-2 space-y-1">
          <p className="font-mono text-xs uppercase text-warning">
            {!activeVenueId
              ? 'SELECT A VENUE IN THE LEFT PANEL'
              : 'THIS PERSON IS NOT ASSIGNED TO THE ACTIVE VENUE'}
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            STAFF ACCESS IS EDITED PER VENUE. PICK THE VENUE IN THE LEFT PANEL (THE ONLY VENUE SELECTOR).
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant={staffRole === 'ADMIN' ? 'warning' : 'default'}>{staffRole}</Badge>
            <Badge variant={effectiveRestricted ? 'danger' : 'success'}>
              {effectiveRestricted ? 'RESTRICTED' : 'FULL ACCESS'}
            </Badge>
            {selectedRole && (
              <Badge variant="warning">{`ROLE: ${selectedRole.name}`}</Badge>
            )}
            {isAdminAccess && (
              <Badge variant="warning">{workProfileBadgeLabel(workProfile)}</Badge>
            )}
          </div>

          {isAdminAccess && (
            <p className="font-mono text-xs text-grey-light">
              ADMIN ACCESS ONLY — NOT ROSTERED. EXCLUDED FROM ROSTER, AVAILABILITY, CLOCKS, PAYROLL,
              TRAINING, TASKS, TIPS AND STAFF EVENTS. PERMISSION GRANTS STILL APPLY PER VENUE.
            </p>
          )}

          {staffRole === 'ADMIN' && (
            <p className="font-mono text-xs text-grey-light">
              ADMINS ALWAYS PASS EVERY GUARD — GRANTS DO NOT APPLY. THIS IS SHOWN FOR REFERENCE ONLY.
            </p>
          )}

          <div className="border border-grey-mid p-4 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">
                RESTRICTED — GRANTS ONLY
              </span>
              <input
                type="checkbox"
                checked={restricted}
                onChange={(e) => setRestricted(e.target.checked)}
                disabled={staffRole === 'ADMIN'}
                className="accent-white"
              />
            </label>
            <p className="font-mono text-xs text-grey-light">
              {staffRole === 'STAFF' ? (
                <>
                  FLOOR STAFF NEVER REACH THE ADMIN PANEL — THEIR GRANTS UNLOCK WORKER-PHONE MODULES.
                  TICK <span className="text-white">PERFORMANCE → GIFT CARDS → ISSUE</span> TO LET THIS
                  PERSON ISSUE GIFT CARDS ON THEIR PHONE.
                </>
              ) : (
                <>
                  OFF = THIS PERSON KEEPS FULL ACCESS (LEGACY BEHAVIOUR). ON = ACCESS IS EXACTLY THE GRANTS BELOW,
                  PER VENUE. TEAM → PAYROLL → VIEW HIDDEN PAY ONLY APPLIES WHEN TICKED, EVEN WITH RESTRICTED OFF.
                </>
              )}
            </p>
          </div>

          {venueTabs.length > 0 && (
            <div className="space-y-1">
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="Venue access">
                {venueTabs.map((venueId) => (
                  <button
                    key={venueId}
                    type="button"
                    role="tab"
                    aria-selected={selectedVenueId === venueId}
                    onClick={() => {
                      setSelectedVenueId(venueId)
                      setNewRoleOpen(false)
                      setRoleError('')
                    }}
                    className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
                      selectedVenueId === venueId
                        ? 'bg-white text-black border-white'
                        : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                    }`}
                  >
                    {venues.find((v) => v.id === venueId)?.name ?? venueId}
                  </button>
                ))}
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                VENUE ACCESS IS THE HOME VENUE PLUS ANY SHARED VENUES ON THE STAFF RECORD. JWT VENUE ACCESS UPDATES AT NEXT LOGIN.
              </p>
            </div>
          )}

          {venues.find((v) => v.id === selectedVenueId) && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              WORKING IN: <span className="text-white">{venues.find((v) => v.id === selectedVenueId)?.name}</span>
            </p>
          )}

          {staffRole !== 'STAFF' && (
            <div className="border border-grey-mid p-4 space-y-2">
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">
                CUSTOM ROLE — THIS VENUE
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                ASSIGN A REUSABLE USER ROLE BUILT FROM PERMISSIONS. ROLE KEYS APPLY AUTOMATICALLY AND
                COMBINE WITH THE MANUAL GRANTS BELOW. A ROLE MAKES THIS ACCOUNT RESTRICTED EVEN WHEN
                THE RESTRICTED TOGGLE IS OFF.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="ROLE"
                  value={selectedRoleId}
                  onChange={(e) => {
                    const value = e.target.value
                    setRoleByVenue((prev) => ({ ...prev, [selectedVenueId]: value }))
                  }}
                  className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                >
                  <option value="">NONE — MANUAL GRANTS ONLY</option>
                  {venueRoles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setNewRoleOpen((open) => !open)
                    setRoleError('')
                  }}
                >
                  SAVE AS NEW ROLE
                </Button>
              </div>
              {selectedRole && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  ROLE KEYS: <span className="text-white">{selectedRole.permissionKeys.length}</span> +
                  MANUAL GRANTS BELOW (UNION).
                  {selectedRole.description ? ` — ${selectedRole.description}` : ''}
                </p>
              )}
              {newRoleOpen && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    aria-label="NEW ROLE NAME"
                    placeholder="NEW ROLE NAME"
                    value={newRoleName}
                    onChange={(e) => setNewRoleName(e.target.value)}
                    className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  />
                  <Button size="sm" onClick={saveAsNewRole} loading={savingRole}>
                    SAVE ROLE
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setNewRoleOpen(false)
                      setNewRoleName('')
                      setRoleError('')
                    }}
                  >
                    CANCEL
                  </Button>
                </div>
              )}
              {roleError && <p className="font-mono text-xs text-danger">{roleError}</p>}
            </div>
          )}

          <div className="border border-grey-mid p-4 space-y-2" aria-label="Worker app access">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">
                WORKER APP ACCESS
              </div>
              {onOpenWorkerProfiles && (
                <Button size="sm" variant="ghost" onClick={onOpenWorkerProfiles}>
                  WORKER PROFILES
                </Button>
              )}
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              ONE PROFILE PER STAFF MEMBER PER VENUE. PROFILES ONLY NARROW THE EXISTING ROLE/GRANT
              ACCESS FOR THE WORKER APP; ADMIN AND UNRESTRICTED MANAGERS ALWAYS KEEP FULL WORKER
              ACCESS.
            </p>
            <select
              aria-label="WORKER APP PROFILE"
              value={selectedWorkerProfileId}
              onChange={(e) => {
                const value = e.target.value
                setWorkerProfileByVenue((prev) => ({ ...prev, [selectedVenueId]: value }))
              }}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">DEFAULT — ALL ALLOWED</option>
              {venueWorkerProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            {selectedWorkerProfile ? (
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PROFILE: <span className="text-white">{selectedWorkerProfile.name}</span>
                  {selectedWorkerProfile.description ? ` — ${selectedWorkerProfile.description}` : ''}
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PROFILE ALLOWS: <span className="text-white">{describeWorkerProfile(selectedWorkerProfile.permissionKeys)}</span>
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  EFFECTIVE KEYS: <span className="text-white">{effectiveWorkerKeys.length}</span>
                  {adminOverride ? ' — ADMIN / UNRESTRICTED MANAGER OVERRIDE (ALL WORKER FUNCTIONS)' : ''}
                </p>
              </div>
            ) : (
              <p className="font-mono text-2xs uppercase text-grey-light">
                DEFAULT — ALL ALLOWED (EXISTING ROLE/GRANT ACCESS UNCHANGED). EFFECTIVE KEYS:{' '}
                <span className="text-white">{effectiveWorkerKeys.length}</span>
                {adminOverride ? ' — ADMIN / UNRESTRICTED MANAGER OVERRIDE (ALL WORKER FUNCTIONS)' : ''}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {PERMISSION_PRESETS.map((preset) => (
              <Button
                key={preset.key}
                size="sm"
                variant="ghost"
                onClick={() => applyPreset(preset.keys)}
              >
                {preset.label}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={clearVenue}>CLEAR ALL</Button>
            {(roleDefaultsByVenue[selectedVenueId]?.length ?? 0) > 0 && (
              <Button size="sm" variant="ghost" onClick={applyRoleDefaults}>APPLY ROLE DEFAULTS</Button>
            )}
          </div>

          <PermissionTreeChecklist selected={activeKeys} onChange={setKeysForVenue} />

          {error && <p className="font-mono text-xs text-danger">{error}</p>}

          <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>CANCEL</Button>
            <Button onClick={save} loading={saving}>SAVE ACCESS</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
