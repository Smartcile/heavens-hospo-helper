'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { Modal } from '@/components/ui/Modal'
import { getActiveVenueId } from '@/lib/active-venue'
import {
  describeLicenceDate,
  describeLicenceDaysLeft,
  licenceCategoryLabel,
  licenceStatusLabel,
  licenceStatusVariant,
  type LicenceCategory,
  type LicenceStatus,
} from '@/lib/licences'

interface LicenceRow {
  id: string
  venueId: string
  staffId: string
  staffName: string
  staffActive: boolean
  licenceTypeId: string
  typeName: string
  typeCategory: LicenceCategory
  requiresExpiry: boolean
  reminderDays: number
  licenceNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  daysLeft: number | null
  status: LicenceStatus
  filePath: string | null
  fileName: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
  writable: boolean
}

interface TypeOption {
  id: string
  name: string
  category: LicenceCategory
  requiresExpiry: boolean
  reminderDays: number
  isActive: boolean
  licenceCount: number
}

export interface StaffLicencesModalProps {
  staffId: string
  staffName: string
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  canEdit: boolean
  onClose: () => void
}

function emptyForm() {
  return {
    licenceTypeId: '',
    licenceNumber: '',
    issuedOn: '',
    expiresOn: '',
    notes: '',
  }
}

/**
 * One person's licence list (opened from the staff row LICENCES action). Shows
 * every licence visible at the acting venue — their home venue's rows plus any
 * recorded at another venue they work at — and marks which rows this venue can
 * edit. Permission-gated by `team.licences.*`; no role-requirement check yet
 * (Phase 2).
 */
export function StaffLicencesModal({
  staffId,
  staffName,
  role,
  sessionVenueId,
  defaultVenueId,
  canEdit,
  onClose,
}: StaffLicencesModalProps) {
  const [items, setItems] = useState<LicenceRow[]>([])
  const [typeOptions, setTypeOptions] = useState<TypeOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')

  function venueId(): string {
    return getActiveVenueId(role, sessionVenueId, defaultVenueId)
  }

  async function load() {
    const params = new URLSearchParams({ staffId })
    const active = venueId()
    if (active) params.set('venueId', active)
    const r = await fetch(`/api/admin/licences?${params.toString()}`)
    if (!r.ok) {
      setError(r.status === 403 ? 'YOU DO NOT HAVE ACCESS TO LICENCES' : 'COULD NOT LOAD LICENCES')
      setLoading(false)
      return
    }
    const data = await r.json()
    setItems(Array.isArray(data.items) ? data.items : [])
    setTypeOptions(Array.isArray(data.typeOptions) ? data.typeOptions : [])
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    void load()
    // The staff member is fixed for the life of the modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffId])

  async function save() {
    if (!form.licenceTypeId) {
      setFormError('CHOOSE A LICENCE TYPE')
      return
    }
    setBusy(true)
    setFormError('')
    const r = await fetch('/api/admin/licences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: venueId(),
        staffId,
        licenceTypeId: form.licenceTypeId,
        licenceNumber: form.licenceNumber,
        issuedOn: form.issuedOn || null,
        expiresOn: form.expiresOn || null,
        notes: form.notes,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(data.error ?? 'COULD NOT SAVE THE LICENCE')
      setBusy(false)
      return
    }
    if (file && data.licence?.id) {
      const fd = new FormData()
      fd.append('file', file)
      const upload = await fetch(
        `/api/admin/licences/${data.licence.id}/attachment?venueId=${encodeURIComponent(venueId())}`,
        { method: 'POST', body: fd },
      )
      if (!upload.ok) {
        const uploadData = await upload.json().catch(() => ({}))
        setAdding(false)
        setBusy(false)
        setForm(emptyForm())
        setFile(null)
        setNotice(`LICENCE SAVED — CERTIFICATE NOT UPLOADED: ${uploadData.error ?? 'UPLOAD FAILED'}`)
        await load()
        return
      }
    }
    setAdding(false)
    setBusy(false)
    setForm(emptyForm())
    setFile(null)
    setNotice('LICENCE RECORDED')
    await load()
  }

  async function remove(row: LicenceRow) {
    if (!confirm(`DELETE THIS ${row.typeName} LICENCE?`)) return
    setBusy(true)
    setError('')
    const r = await fetch(
      `/api/admin/licences/${row.id}?venueId=${encodeURIComponent(venueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setError(data.error ?? 'COULD NOT DELETE THE LICENCE')
      setBusy(false)
      return
    }
    setBusy(false)
    setNotice('LICENCE DELETED')
    await load()
  }

  return (
    <Modal isOpen onClose={onClose} title={`LICENCES — ${staffName}`} size="lg">
      <div className="space-y-4">
        {canEdit && (
          <div className="flex justify-end">
            <Button
              size="sm"
              onClick={() => {
                setForm(emptyForm())
                setFile(null)
                setFormError('')
                setAdding((prev) => !prev)
              }}
            >
              {adding ? 'CLOSE FORM' : '+ ADD LICENCE'}
            </Button>
          </div>
        )}

        {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : items.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO LICENCES RECORDED FOR THIS PERSON.</p>
        ) : (
          <div className="space-y-2">
            {items.map((row) => (
              <div key={row.id} className="border border-grey-mid p-3 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold uppercase text-white">{row.typeName}</span>
                  <Badge variant={licenceStatusVariant(row.status)}>{licenceStatusLabel(row.status)}</Badge>
                  <Badge>{licenceCategoryLabel(row.typeCategory)}</Badge>
                  {!row.writable && <Badge variant="warning">OTHER VENUE</Badge>}
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {row.licenceNumber ? `${row.licenceNumber} · ` : ''}
                  ISSUED {describeLicenceDate(row.issuedOn)} · EXPIRES {describeLicenceDate(row.expiresOn)} ·{' '}
                  {describeLicenceDaysLeft(row.daysLeft)}
                </div>
                {row.notes && <p className="font-mono text-2xs text-grey-light">{row.notes}</p>}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {row.filePath && (
                    <a
                      href={`/api/admin/licences/${row.id}/file?venueId=${encodeURIComponent(venueId())}&inline=1`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                    >
                      OPEN PDF ↗
                    </a>
                  )}
                  {canEdit && row.writable && (
                    <button
                      type="button"
                      onClick={() => remove(row)}
                      disabled={busy}
                      className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors disabled:opacity-40"
                    >
                      DELETE
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {canEdit && adding && (
          <div className="border-t border-grey-mid pt-3 space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-grey-light">ADD A LICENCE</div>
            <Select
              label="Licence type"
              aria-label="Licence type"
              value={form.licenceTypeId}
              onChange={(e) => setForm((prev) => ({ ...prev, licenceTypeId: e.target.value }))}
              placeholder="CHOOSE A TYPE"
              options={typeOptions
                .filter((type) => type.isActive)
                .map((type) => ({ value: type.id, label: type.name }))}
            />
            <Input
              label="Licence number (optional)"
              aria-label="Licence number"
              value={form.licenceNumber}
              onChange={(e) => setForm((prev) => ({ ...prev, licenceNumber: e.target.value }))}
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Issued on (optional)"
                aria-label="Issued on"
                type="date"
                value={form.issuedOn}
                onChange={(e) => setForm((prev) => ({ ...prev, issuedOn: e.target.value }))}
              />
              <Input
                label={
                  typeOptions.find((t) => t.id === form.licenceTypeId)?.requiresExpiry === false
                    ? 'Expires on (optional)'
                    : 'Expires on'
                }
                aria-label="Expires on"
                type="date"
                value={form.expiresOn}
                onChange={(e) => setForm((prev) => ({ ...prev, expiresOn: e.target.value }))}
              />
            </div>
            <Textarea
              label="Notes (optional)"
              value={form.notes}
              onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
            />
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider mb-1">Certificate PDF (optional)</div>
              <input
                type="file"
                accept="application/pdf"
                aria-label="Certificate PDF"
                className="font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-transparent file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white hover:file:border-white"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={save} loading={busy}>
                SAVE LICENCE
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)} disabled={busy}>
                CANCEL
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
