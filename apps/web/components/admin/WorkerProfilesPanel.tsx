'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { WorkerPermissionChecklist } from '@/components/admin/WorkerPermissionChecklist'
import { describeWorkerProfile } from '@/lib/worker-profiles'
import { WORKER_PROFILE_PRESETS } from '@/lib/worker-permissions/registry'

interface ProfileRow {
  id: string
  venueId: string
  venueName?: string | null
  name: string
  description?: string | null
  isActive?: boolean
  permissionKeys: string[]
  holderCount: number
}

interface VenueRef {
  id: string
  name: string
}

interface WorkerProfilesPanelProps {
  /** Active venue from the left panel; null/'' = ALL VENUES (view only for create). */
  venueId: string | null
  venues: VenueRef[]
  onClose: () => void
}

interface FormState {
  name: string
  description: string
  permissionKeys: string[]
}

const EMPTY_FORM: FormState = { name: '', description: '', permissionKeys: [] }

/**
 * Venue-owned worker-app access profiles (#450). Profiles narrow the existing
 * worker role/grant baseline; assigning one happens per venue in the Staff
 * ACCESS drawer. No sidebar entry — opened from Team → STAFF.
 */
export function WorkerProfilesPanel({ venueId, venues, onClose }: WorkerProfilesPanelProps) {
  const [profiles, setProfiles] = useState<ProfileRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<'new' | string | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const activeVenueId = venueId || null
  const activeVenueName = venues.find((venue) => venue.id === activeVenueId)?.name ?? null

  async function load() {
    setLoading(true)
    setError('')
    try {
      const query = activeVenueId ? `?venueId=${encodeURIComponent(activeVenueId)}` : ''
      const res = await fetch(`/api/admin/worker-profiles${query}`)
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? 'FAILED TO LOAD WORKER PROFILES')
        setProfiles([])
      } else {
        setProfiles(Array.isArray(data) ? (data as ProfileRow[]) : [])
      }
    } catch {
      setError('FAILED TO LOAD WORKER PROFILES')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVenueId])

  function openCreate() {
    if (!activeVenueId) return
    setEditing('new')
    setForm(EMPTY_FORM)
    setFormError('')
  }

  function openEdit(profile: ProfileRow) {
    setEditing(profile.id)
    setForm({
      name: profile.name,
      description: profile.description ?? '',
      permissionKeys: profile.permissionKeys,
    })
    setFormError('')
  }

  function applyPreset(keys: string[]) {
    setForm((f) => ({ ...f, permissionKeys: [...keys] }))
  }

  async function save() {
    if (!editing) return
    setSaving(true)
    setFormError('')
    const isNew = editing === 'new'
    const url = isNew ? '/api/admin/worker-profiles' : `/api/admin/worker-profiles/${editing}`
    const payload = isNew
      ? {
          venueId: activeVenueId,
          name: form.name,
          description: form.description,
          permissionKeys: form.permissionKeys,
        }
      : {
          name: form.name,
          description: form.description,
          permissionKeys: form.permissionKeys,
        }
    const res = await fetch(url, {
      method: isNew ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => null)
    setSaving(false)
    if (!res.ok) {
      setFormError(data?.error ?? 'SAVE FAILED')
      return
    }
    const saved = data as ProfileRow
    if (isNew) {
      setProfiles((prev) => [...prev, saved])
    } else {
      setProfiles((prev) => prev.map((profile) => (profile.id === saved.id ? saved : profile)))
    }
    setEditing(null)
    setForm(EMPTY_FORM)
  }

  async function remove(profile: ProfileRow) {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `DELETE PROFILE "${profile.name}"? ASSIGNED STAFF MUST BE MOVED TO ANOTHER PROFILE FIRST.`,
      )
    ) {
      return
    }
    setBusyId(profile.id)
    setError('')
    const res = await fetch(`/api/admin/worker-profiles/${profile.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => null)
    setBusyId(null)
    if (!res.ok) {
      if (data?.error === 'IN USE') {
        const names = Array.isArray(data.staff)
          ? data.staff
              .map((s: { name?: string }) => s?.name)
              .filter(Boolean)
              .join(', ')
          : ''
        setError(
          `IN USE — ASSIGNED TO ${data.assignedCount ?? 'SOME'} STAFF${names ? `: ${names}` : ''}. UNASSIGN THIS PROFILE FIRST.`,
        )
      } else {
        setError(data?.error ?? 'DELETE FAILED')
      }
      return
    }
    setProfiles((prev) => prev.filter((row) => row.id !== profile.id))
    if (editing === profile.id) setEditing(null)
  }

  return (
    <Modal isOpen onClose={onClose} title="WORKER ACCESS PROFILES" size="xl">
      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="font-mono text-xs text-grey-light">
                WORKER APP PROFILES — NAMED ALLOW-LISTS OF WORKER SCREENS AND ACTIONS. PROFILES ONLY
                NARROW THE EXISTING ROLE/GRANT ACCESS; ADMIN AND UNRESTRICTED MANAGERS ALWAYS KEEP
                FULL WORKER ACCESS. ASSIGN ONE PROFILE PER STAFF MEMBER PER VENUE FROM THE STAFF
                ACCESS DRAWER.
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {activeVenueId ? (
                  <>
                    VENUE: <span className="text-white">{activeVenueName ?? activeVenueId}</span>
                  </>
                ) : (
                  'ALL VENUES — SELECT A VENUE IN THE LEFT PANEL TO CREATE A PROFILE'
                )}
              </p>
            </div>
            <Button size="sm" onClick={openCreate} disabled={!activeVenueId || editing === 'new'}>
              + NEW PROFILE
            </Button>
          </div>

          {error && <p className="font-mono text-xs text-danger">{error}</p>}

          {editing && (
            <div className="border border-white/30 p-4 space-y-3">
              <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                {editing === 'new' ? 'NEW PROFILE' : 'EDIT PROFILE'}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Input
                  label="PROFILE NAME"
                  placeholder="PROFILE NAME"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
                <Input
                  label="DESCRIPTION (OPTIONAL)"
                  placeholder="DESCRIPTION (OPTIONAL)"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-2xs uppercase text-grey-light">
                  {form.permissionKeys.length} SELECTED
                </span>
                {WORKER_PROFILE_PRESETS.map((preset) => (
                  <Button
                    key={preset.key}
                    size="sm"
                    variant="ghost"
                    onClick={() => applyPreset(preset.keys)}
                  >
                    {preset.label}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setForm((f) => ({ ...f, permissionKeys: [] }))}
                >
                  CLEAR ALL
                </Button>
              </div>
              <WorkerPermissionChecklist
                selected={form.permissionKeys}
                onChange={(permissionKeys) => setForm((f) => ({ ...f, permissionKeys }))}
              />
              {formError && <p className="font-mono text-xs text-danger">{formError}</p>}
              <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditing(null)
                    setForm(EMPTY_FORM)
                    setFormError('')
                  }}
                >
                  CANCEL
                </Button>
                <Button onClick={save} loading={saving}>
                  SAVE PROFILE
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2" aria-label="Worker profiles">
            {profiles.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NO WORKER PROFILES YET. CREATE ONE FROM A PRESET OR PICK THE SCREENS AND ACTIONS THIS
                PROFILE SHOULD ALLOW. UNASSIGNED STAFF KEEP THE DEFAULT — ALL ALLOWED.
              </p>
            ) : (
              profiles.map((profile) => (
                <div
                  key={profile.id}
                  className="border border-grey-mid p-3 flex flex-wrap items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold uppercase text-white">
                        {profile.name}
                      </span>
                      {profile.isActive === false && <Badge variant="danger">INACTIVE</Badge>}
                    </div>
                    {profile.description && (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {profile.description}
                      </p>
                    )}
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {describeWorkerProfile(profile.permissionKeys)} · {profile.holderCount} HOLDER
                      {profile.holderCount === 1 ? '' : 'S'}
                      {!activeVenueId && profile.venueName ? ` · ${profile.venueName}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`EDIT PROFILE ${profile.name}`}
                      onClick={() => openEdit(profile)}
                    >
                      EDIT
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`DELETE PROFILE ${profile.name}`}
                      loading={busyId === profile.id}
                      onClick={() => remove(profile)}
                    >
                      DELETE
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
