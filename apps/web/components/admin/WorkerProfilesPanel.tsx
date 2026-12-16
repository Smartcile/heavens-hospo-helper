'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { WorkerPermissionChecklist } from '@/components/admin/WorkerPermissionChecklist'
import { describeWorkerProfile } from '@/lib/worker-profiles'
import { unreviewedWorkerKeyGaps } from '@/lib/worker-permission-review'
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

interface ReviewState {
  currentKeys: string[]
  reviewedKeys: string[]
  unreviewedKeys: string[]
  allReviewed?: boolean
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
  const [review, setReview] = useState<ReviewState | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewError, setReviewError] = useState('')

  const activeVenueId = venueId || null
  const activeVenueName = venues.find((venue) => venue.id === activeVenueId)?.name ?? null

  async function load() {
    setLoading(true)
    setError('')
    try {
      const query = activeVenueId ? `?venueId=${encodeURIComponent(activeVenueId)}` : ''
      const [res, reviewRes] = await Promise.all([
        fetch(`/api/admin/worker-profiles${query}`),
        activeVenueId
          ? fetch(`/api/admin/worker-profiles/review${query}`).catch(() => null)
          : Promise.resolve(null),
      ])
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? 'FAILED TO LOAD WORKER PROFILES')
        setProfiles([])
      } else {
        setProfiles(Array.isArray(data) ? (data as ProfileRow[]) : [])
      }
      setReview(null)
      if (reviewRes && reviewRes.ok) {
        const parsed = await reviewRes.json().catch(() => null)
        if (
          parsed &&
          Array.isArray(parsed.currentKeys) &&
          Array.isArray(parsed.unreviewedKeys)
        ) {
          setReview(parsed as ReviewState)
        }
      }
    } catch {
      setError('FAILED TO LOAD WORKER PROFILES')
    } finally {
      setLoading(false)
    }
  }

  async function markReviewed() {
    if (!activeVenueId || reviewBusy) return
    setReviewBusy(true)
    setReviewError('')
    try {
      const res = await fetch('/api/admin/worker-profiles/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId: activeVenueId }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setReviewError(data?.error ?? 'COULD NOT MARK REVIEWED')
        return
      }
      if (data && Array.isArray(data.unreviewedKeys)) setReview(data as ReviewState)
    } catch {
      setReviewError('COULD NOT MARK REVIEWED')
    } finally {
      setReviewBusy(false)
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

          {review && review.unreviewedKeys.length > 0 && (
            <div className="border border-warning p-4 space-y-2" aria-label="Worker permission review">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-xs uppercase text-warning">
                  {review.unreviewedKeys.length} NEW WORKER PERMISSION
                  {review.unreviewedKeys.length === 1 ? '' : 'S'} — REVIEW
                </p>
                <Button size="sm" onClick={markReviewed} loading={reviewBusy}>
                  MARK REVIEWED
                </Button>
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                NEW WORKER SCREENS OR ACTIONS WERE ADDED SINCE THIS VENUE LAST REVIEWED WORKER ACCESS.
                UNASSIGNED STAFF (LEGACY DEFAULT) GET THEM AUTOMATICALLY; EXISTING PROFILES ONLY ALLOW
                WHAT THEY INCLUDE. UPDATE ANY PROFILE THAT SHOULD INCLUDE THEM, THEN MARK REVIEWED.
              </p>
              <ul className="space-y-1">
                {unreviewedWorkerKeyGaps(profiles, review.unreviewedKeys).map((gap) => (
                  <li key={gap.key} className="font-mono text-2xs uppercase text-grey-light">
                    <span className="text-white">{gap.label}</span>
                    {' — '}
                    {profiles.length === 0
                      ? 'NO PROFILES YET (DEFAULT GRANTS IT)'
                      : gap.missingProfiles.length === 0
                        ? 'IN EVERY PROFILE'
                        : `NOT IN: ${gap.missingProfiles.map((profile) => profile.name).join(', ')}`}
                  </li>
                ))}
              </ul>
              {reviewError && <p className="font-mono text-xs text-danger">{reviewError}</p>}
            </div>
          )}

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
