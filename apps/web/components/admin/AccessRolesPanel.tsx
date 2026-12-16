'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { PermissionTreeChecklist } from '@/components/admin/PermissionTreeChecklist'
import { describeAccessRole } from '@/lib/access-roles'

interface RoleRow {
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

interface AccessRolesPanelProps {
  /** Active venue from the left panel; null/'' = ALL VENUES (view only). */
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
 * Admin-only manager for custom access roles (#451): reusable named permission
 * sets, assigned per staff member per venue in the Staff ACCESS drawer.
 */
export function AccessRolesPanel({ venueId, venues, onClose }: AccessRolesPanelProps) {
  const [roles, setRoles] = useState<RoleRow[]>([])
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
      const res = await fetch(`/api/admin/access-roles${query}`)
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? 'FAILED TO LOAD ROLES')
        setRoles([])
      } else {
        setRoles(Array.isArray(data) ? (data as RoleRow[]) : [])
      }
    } catch {
      setError('FAILED TO LOAD ROLES')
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

  function openEdit(role: RoleRow) {
    setEditing(role.id)
    setForm({
      name: role.name,
      description: role.description ?? '',
      permissionKeys: role.permissionKeys,
    })
    setFormError('')
  }

  async function save() {
    if (!editing) return
    setSaving(true)
    setFormError('')
    const isNew = editing === 'new'
    const url = isNew ? '/api/admin/access-roles' : `/api/admin/access-roles/${editing}`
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
    const saved = data as RoleRow
    if (isNew) {
      setRoles((prev) => [...prev, saved])
    } else {
      setRoles((prev) => prev.map((role) => (role.id === saved.id ? saved : role)))
    }
    setEditing(null)
    setForm(EMPTY_FORM)
  }

  async function remove(role: RoleRow) {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`DELETE ROLE "${role.name}"? STAFF HOLDING IT WILL LOSE THIS ROLE.`)
    ) {
      return
    }
    setBusyId(role.id)
    setError('')
    const res = await fetch(`/api/admin/access-roles/${role.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => null)
    setBusyId(null)
    if (!res.ok) {
      setError(data?.error ?? 'DELETE FAILED')
      return
    }
    setRoles((prev) => prev.filter((row) => row.id !== role.id))
    if (editing === role.id) setEditing(null)
  }

  return (
    <Modal isOpen onClose={onClose} title="ACCESS ROLES" size="xl">
      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="font-mono text-xs text-grey-light">
                USER ROLES — NAMED PERMISSION SETS BUILT FROM THE PERMISSION TREE. ASSIGN ONE ROLE PER
                STAFF MEMBER PER VENUE FROM THE STAFF ACCESS DRAWER. ROLE EDITS APPLY ON THE HOLDER&apos;S
                NEXT REQUEST.
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {activeVenueId ? (
                  <>
                    VENUE: <span className="text-white">{activeVenueName ?? activeVenueId}</span>
                  </>
                ) : (
                  'ALL VENUES — SELECT A VENUE IN THE LEFT PANEL TO CREATE A ROLE'
                )}
              </p>
            </div>
            <Button size="sm" onClick={openCreate} disabled={!activeVenueId || editing === 'new'}>
              + NEW ROLE
            </Button>
          </div>

          {error && <p className="font-mono text-xs text-danger">{error}</p>}

          {editing && (
            <div className="border border-white/30 p-4 space-y-3">
              <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                {editing === 'new' ? 'NEW ROLE' : 'EDIT ROLE'}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Input
                  label="ROLE NAME"
                  placeholder="ROLE NAME"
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
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setForm((f) => ({ ...f, permissionKeys: [] }))}
                >
                  CLEAR ALL
                </Button>
              </div>
              <PermissionTreeChecklist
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
                  SAVE ROLE
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2" aria-label="Access roles">
            {roles.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NO CUSTOM ROLES YET. CREATE ONE FROM A SELECTED PERMISSION SET OR FROM THE STAFF
                ACCESS DRAWER&apos;S SAVE AS NEW ROLE.
              </p>
            ) : (
              roles.map((role) => (
                <div key={role.id} className="border border-grey-mid p-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold uppercase text-white">{role.name}</span>
                      {role.isActive === false && <Badge variant="danger">INACTIVE</Badge>}
                    </div>
                    {role.description && (
                      <p className="font-mono text-2xs uppercase text-grey-light">{role.description}</p>
                    )}
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {describeAccessRole(role.permissionKeys)} · {role.holderCount} HOLDER
                      {role.holderCount === 1 ? '' : 'S'}
                      {!activeVenueId && role.venueName ? ` · ${role.venueName}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`EDIT ROLE ${role.name}`}
                      onClick={() => openEdit(role)}
                    >
                      EDIT
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`DELETE ROLE ${role.name}`}
                      loading={busyId === role.id}
                      onClick={() => remove(role)}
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
