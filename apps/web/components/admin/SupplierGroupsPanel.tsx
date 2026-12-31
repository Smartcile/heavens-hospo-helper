'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export interface SupplierGroupRow {
  id: string
  name: string
  departmentId: string
  departmentName: string
  sortOrder: number
  isActive: boolean
  supplierCount: number
}

interface DepartmentOption {
  id: string
  name: string
}

interface SupplierGroupsPanelProps {
  onChanged?: () => void
}

export function SupplierGroupsPanel({ onChanged }: SupplierGroupsPanelProps) {
  const [groups, setGroups] = useState<SupplierGroupRow[]>([])
  const [departments, setDepartments] = useState<DepartmentOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [editing, setEditing] = useState<'new' | string | null>(null)
  const [formName, setFormName] = useState('')
  const [formDepartmentId, setFormDepartmentId] = useState('')
  const [formSortOrder, setFormSortOrder] = useState('')
  const [formIsActive, setFormIsActive] = useState(true)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    setError('')
    try {
      const [groupsRes, deptRes] = await Promise.all([
        fetch('/api/admin/supplier-groups'),
        fetch('/api/admin/supplier-groups/department-options'),
      ])
      const groupsData = await groupsRes.json().catch(() => null)
      if (!groupsRes.ok) {
        setError(groupsData?.error ?? 'FAILED TO LOAD MASTER GROUPS')
        setGroups([])
      } else {
        setGroups(Array.isArray(groupsData) ? (groupsData as SupplierGroupRow[]) : [])
      }
      const deptData = await deptRes.json().catch(() => null)
      setDepartments(Array.isArray(deptData) ? (deptData as DepartmentOption[]) : [])
    } catch {
      setError('FAILED TO LOAD MASTER GROUPS')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  function openCreate() {
    setEditing('new')
    setFormName('')
    setFormDepartmentId(departments[0]?.id ?? '')
    setFormSortOrder('')
    setFormIsActive(true)
    setFormError('')
  }

  function openEdit(group: SupplierGroupRow) {
    setEditing(group.id)
    setFormName(group.name)
    setFormDepartmentId(group.departmentId)
    setFormSortOrder(String(group.sortOrder))
    setFormIsActive(group.isActive)
    setFormError('')
  }

  function closeForm() {
    setEditing(null)
    setFormName('')
    setFormDepartmentId('')
    setFormSortOrder('')
    setFormIsActive(true)
    setFormError('')
  }

  async function save() {
    if (!editing || !formName.trim()) return
    if (!formDepartmentId) {
      setFormError('DEPARTMENT IS REQUIRED')
      return
    }
    let sortOrder: number | undefined
    if (formSortOrder.trim() !== '') {
      if (!/^[+-]?\d+$/.test(formSortOrder.trim())) {
        setFormError('SORT ORDER MUST BE A WHOLE NUMBER')
        return
      }
      sortOrder = Number(formSortOrder.trim())
    }
    setSaving(true)
    setFormError('')
    const isNew = editing === 'new'
    const url = isNew
      ? '/api/admin/supplier-groups'
      : `/api/admin/supplier-groups/${editing}`
    const res = await fetch(url, {
      method: isNew ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: formName.trim().toUpperCase(),
        departmentId: formDepartmentId,
        ...(sortOrder !== undefined ? { sortOrder } : {}),
        isActive: formIsActive,
      }),
    })
    const data = await res.json().catch(() => null)
    setSaving(false)
    if (!res.ok) {
      setFormError(data?.error ?? 'COULD NOT SAVE THE MASTER GROUP')
      return
    }
    closeForm()
    await load()
    onChanged?.()
  }

  async function remove(group: SupplierGroupRow) {
    const warning = `DELETE MASTER GROUP "${group.name}"? ${group.supplierCount} SUPPLIER${
      group.supplierCount === 1 ? '' : 'S'
    } WILL BE UNGROUPED.`
    if (typeof window !== 'undefined' && !window.confirm(warning)) return
    setBusyId(group.id)
    setError('')
    const res = await fetch(`/api/admin/supplier-groups/${group.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => null)
    setBusyId(null)
    if (!res.ok) {
      setError(data?.error ?? 'DELETE FAILED')
      return
    }
    if (editing === group.id) closeForm()
    await load()
    onChanged?.()
  }

  if (loading) {
    return (
      <div className="border border-grey-mid p-4">
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  return (
    <div className="border border-grey-mid p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-xs font-bold text-white uppercase">
            MASTER GROUPS ({groups.length})
          </h2>
          <p className="font-mono text-xs text-grey-light mt-1">
            Venue-owned supplier groups. Each group belongs to one owning department. Inactive
            groups stay here and on supplier chips but are hidden from workers and new picks.
          </p>
        </div>
        <Button size="sm" onClick={openCreate} disabled={editing === 'new'}>
          + NEW GROUP
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      {editing && (
        <div className="border border-white/30 p-4 space-y-3">
          <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
            {editing === 'new' ? 'NEW MASTER GROUP' : 'EDIT MASTER GROUP'}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                GROUP NAME
              </label>
              <Input
                aria-label="GROUP NAME"
                value={formName}
                onChange={(e) => setFormName(e.target.value.toUpperCase())}
                placeholder="GROUP NAME"
              />
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                OWNING DEPARTMENT
              </label>
              <select
                aria-label="OWNING DEPARTMENT"
                value={formDepartmentId}
                onChange={(e) => setFormDepartmentId(e.target.value)}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full"
              >
                <option value="">— SELECT DEPARTMENT —</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">
                SORT ORDER
              </label>
              <Input
                aria-label="SORT ORDER"
                value={formSortOrder}
                onChange={(e) => setFormSortOrder(e.target.value)}
                inputMode="numeric"
                placeholder="AUTO"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
            <input
              type="checkbox"
              aria-label="ACTIVE"
              checked={formIsActive}
              onChange={(e) => setFormIsActive(e.target.checked)}
            />
            ACTIVE
          </label>
          {departments.length === 0 && (
            <p className="font-mono text-xs text-warning">
              NO DEPARTMENTS YET — CREATE ONE UNDER SETTINGS → VENUE SETUP.
            </p>
          )}
          {formError && <p className="font-mono text-xs text-danger">{formError}</p>}
          <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={closeForm}>
              CANCEL
            </Button>
            <Button onClick={save} loading={saving} disabled={!formName.trim()}>
              SAVE GROUP
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-2" aria-label="Master groups">
        {groups.length === 0 ? (
          <p className="font-mono text-xs text-grey-light uppercase">
            NO MASTER GROUPS YET — CREATE ONE TO GROUP SUPPLIERS.
          </p>
        ) : (
          groups.map((group) => (
            <div
              key={group.id}
              className="border border-grey-mid p-3 flex flex-wrap items-start justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold uppercase text-white">
                    {group.name}
                  </span>
                  {!group.isActive && (
                    <span className="font-mono text-2xs uppercase text-danger border border-danger/50 px-1.5 py-0.5">
                      [INACTIVE]
                    </span>
                  )}
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  DEPARTMENT: {group.departmentName || '—'} · SORT {group.sortOrder} ·{' '}
                  {group.supplierCount} SUPPLIER{group.supplierCount === 1 ? '' : 'S'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`EDIT MASTER GROUP ${group.name}`}
                  onClick={() => openEdit(group)}
                >
                  EDIT
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={`DELETE MASTER GROUP ${group.name}`}
                  loading={busyId === group.id}
                  onClick={() => remove(group)}
                >
                  DELETE
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
