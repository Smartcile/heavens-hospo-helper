'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { Modal } from '@/components/ui/Modal'
import { getActiveVenueId } from '@/lib/active-venue'
import {
  VENUE_LICENCE_DISABLED_NOTICE,
  VENUE_LICENCE_TYPES,
  describeLicenceDate,
  describeLicenceDaysLeft,
  filterVenueLicences,
  licenceStatusLabel,
  licenceStatusVariant,
  normaliseVenueLicenceType,
  pickCurrentVenueLicence,
  sortVenueLicencesNewestFirst,
  type LicenceStatus,
  type LicenceSummary,
} from '@/lib/venue-licences'

export interface VenueLicenceRow {
  id: string
  venueId: string
  licenceType: string
  licenceNumber: string | null
  licenseeName: string | null
  premisesName: string | null
  premisesAddress: string | null
  issuedOn: string | null
  expiresOn: string | null
  daysLeft: number | null
  status: LicenceStatus
  reminderDays: number
  filePath: string | null
  fileName: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
}

interface VenueLicenceForm {
  licenceType: string
  licenceNumber: string
  licenseeName: string
  premisesName: string
  premisesAddress: string
  issuedOn: string
  expiresOn: string
  notes: string
}

function emptyForm(): VenueLicenceForm {
  return {
    licenceType: '',
    licenceNumber: '',
    licenseeName: '',
    premisesName: '',
    premisesAddress: '',
    issuedOn: '',
    expiresOn: '',
    notes: '',
  }
}

function formFromRow(row: VenueLicenceRow): VenueLicenceForm {
  return {
    licenceType: row.licenceType,
    licenceNumber: row.licenceNumber ?? '',
    licenseeName: row.licenseeName ?? '',
    premisesName: row.premisesName ?? '',
    premisesAddress: row.premisesAddress ?? '',
    issuedOn: row.issuedOn ?? '',
    expiresOn: row.expiresOn ?? '',
    notes: row.notes ?? '',
  }
}

export interface VenueLicencePanelProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  /** `team.licences.edit` — create/edit/delete/PDF writes. */
  canEdit: boolean
  /** Controlled `venueLicenceType` facet (also appended to the register PDF link). */
  typeFilter?: string
  onTypeFilterChange?: (value: string) => void
}

/**
 * Venue-wide liquor licence section on Team → LICENCES (#431). One venue
 * licence per issued/renewed licence (a renewal is a new row), recording-venue
 * only, with a private PDF. When `sellsAlcohol` is off the section shows the
 * off-state notice and keeps any existing history read-only.
 */
export function VenueLicencePanel({
  role,
  sessionVenueId,
  defaultVenueId,
  canEdit,
  typeFilter = '',
  onTypeFilterChange,
}: VenueLicencePanelProps) {
  const searchParams = useSearchParams()
  const [items, setItems] = useState<VenueLicenceRow[]>([])
  const [summary, setSummary] = useState<LicenceSummary | null>(null)
  const [venue, setVenue] = useState<{
    name: string | null
    address: string | null
    sellsAlcohol: boolean
  }>({ name: null, address: null, sellsAlcohol: false })
  const [today, setToday] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [selected, setSelected] = useState<VenueLicenceRow | null>(null)
  const [editingRow, setEditingRow] = useState(false)
  const [rowForm, setRowForm] = useState<VenueLicenceForm>(emptyForm)
  const [rowError, setRowError] = useState('')
  const [rowBusy, setRowBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<VenueLicenceForm>(emptyForm)
  const [formFile, setFormFile] = useState<File | null>(null)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const deepLink = searchParams.get('venueLicence')
  const deepLinkHandled = useRef<string | null>(null)

  function activeVenueId(): string {
    return getActiveVenueId(role, sessionVenueId, defaultVenueId)
  }

  async function load() {
    const active = activeVenueId()
    const params = new URLSearchParams()
    if (active) params.set('venueId', active)
    const r = await fetch(`/api/admin/venue-licences?${params.toString()}`)
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setError(
        r.status === 403
          ? 'YOU DO NOT HAVE ACCESS TO VENUE LICENCES'
          : String(data?.error ?? 'COULD NOT LOAD VENUE LICENCES').toUpperCase(),
      )
      setItems([])
      setSummary(null)
      setLoading(false)
      return
    }
    const data = await r.json()
    setItems(Array.isArray(data.items) ? data.items : [])
    setSummary(data.summary ?? null)
    setToday(typeof data.today === 'string' ? data.today : '')
    const v = data.venue && typeof data.venue === 'object' ? (data.venue as Record<string, unknown>) : {}
    setVenue({
      name: typeof v.name === 'string' ? v.name : null,
      address: typeof v.address === 'string' ? v.address : null,
      sellsAlcohol: v.sellsAlcohol === true,
    })
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function openDetail(row: VenueLicenceRow, opts: { editing?: boolean; confirmDelete?: boolean } = {}) {
    setSelected(row)
    setRowForm(formFromRow(row))
    setRowError('')
    setConfirmDelete(opts.confirmDelete === true)
    setEditingRow(opts.editing === true)
  }

  // Deep link from the calendar day modal (`?tab=licences&venueLicence=<id>`):
  // open the row ONCE per deep link. Closing the modal must not reopen it on
  // the next reload; a different `?venueLicence=` opens again.
  useEffect(() => {
    if (!deepLink) return
    if (deepLinkHandled.current === deepLink) return
    const row = items.find((item) => item.id === deepLink)
    if (row) {
      deepLinkHandled.current = deepLink
      openDetail(row)
    }
  }, [deepLink, items])

  const trackingOn = venue.sellsAlcohol
  const canWrite = canEdit && trackingOn

  const filtered = useMemo(() => {
    const type = normaliseVenueLicenceType(typeFilter)
    return type ? filterVenueLicences(items, { licenceType: type }) : items
  }, [items, typeFilter])

  const sorted = useMemo(() => sortVenueLicencesNewestFirst(filtered), [filtered])
  const current = useMemo(() => pickCurrentVenueLicence(filtered), [filtered])
  const history = useMemo(
    () => sorted.filter((row) => row.id !== current?.id),
    [sorted, current],
  )

  function openNew() {
    setForm(emptyForm())
    setFormFile(null)
    setFormError('')
    setCreating(true)
  }

  function closeNew() {
    setCreating(false)
  }

  async function uploadFile(
    licenceId: string,
    file: File,
  ): Promise<{ ok: true; filePath: string; fileName: string } | { ok: false; error: string }> {
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch(
      `/api/admin/venue-licences/${licenceId}/attachment?venueId=${encodeURIComponent(activeVenueId())}`,
      { method: 'POST', body: fd },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      return { ok: false, error: data.error ?? 'COULD NOT UPLOAD THE PDF' }
    }
    const data = await r.json().catch(() => ({}))
    return {
      ok: true,
      filePath: typeof data.filePath === 'string' ? data.filePath : '',
      fileName: typeof data.fileName === 'string' ? data.fileName : file.name,
    }
  }

  async function submitNew() {
    if (!form.licenceType) {
      setFormError('CHOOSE A VENUE LICENCE TYPE')
      return
    }
    setSaving(true)
    setFormError('')
    const r = await fetch('/api/admin/venue-licences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: activeVenueId(),
        licenceType: form.licenceType,
        licenceNumber: form.licenceNumber,
        licenseeName: form.licenseeName,
        premisesName: form.premisesName,
        premisesAddress: form.premisesAddress,
        issuedOn: form.issuedOn || null,
        expiresOn: form.expiresOn || null,
        notes: form.notes,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setFormError(data.error ?? 'COULD NOT SAVE THE VENUE LICENCE')
      setSaving(false)
      return
    }
    if (formFile && data.licence?.id) {
      const upload = await uploadFile(data.licence.id, formFile)
      if (!upload.ok) {
        setSaving(false)
        closeNew()
        setNotice(`VENUE LICENCE SAVED — PDF NOT UPLOADED: ${upload.error}`)
        await load()
        return
      }
    }
    setSaving(false)
    closeNew()
    setNotice('VENUE LICENCE RECORDED')
    await load()
  }

  async function saveRow() {
    if (!selected) return
    if (!rowForm.licenceType) {
      setRowError('CHOOSE A VENUE LICENCE TYPE')
      return
    }
    setRowBusy(true)
    setRowError('')
    const r = await fetch(`/api/admin/venue-licences/${selected.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: activeVenueId(),
        licenceType: rowForm.licenceType,
        licenceNumber: rowForm.licenceNumber,
        licenseeName: rowForm.licenseeName,
        premisesName: rowForm.premisesName,
        premisesAddress: rowForm.premisesAddress,
        issuedOn: rowForm.issuedOn || null,
        expiresOn: rowForm.expiresOn || null,
        notes: rowForm.notes,
      }),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setRowError(data.error ?? 'COULD NOT SAVE THE VENUE LICENCE')
      setRowBusy(false)
      return
    }
    setSelected(data.licence ?? null)
    setEditingRow(false)
    setRowBusy(false)
    setNotice('VENUE LICENCE UPDATED')
    await load()
  }

  async function deleteRow() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(
      `/api/admin/venue-licences/${selected.id}?venueId=${encodeURIComponent(activeVenueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setRowError(data.error ?? 'COULD NOT DELETE THE VENUE LICENCE')
      setRowBusy(false)
      return
    }
    setSelected(null)
    setConfirmDelete(false)
    setRowBusy(false)
    setNotice('VENUE LICENCE DELETED')
    await load()
  }

  async function attachToSelected(file: File) {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const result = await uploadFile(selected.id, file)
    if (!result.ok) {
      setRowError(result.error)
      setRowBusy(false)
      return
    }
    setSelected({ ...selected, filePath: result.filePath, fileName: result.fileName })
    setRowBusy(false)
    setNotice('PDF UPLOADED')
    await load()
  }

  async function removeAttachment() {
    if (!selected) return
    setRowBusy(true)
    setRowError('')
    const r = await fetch(
      `/api/admin/venue-licences/${selected.id}/attachment?venueId=${encodeURIComponent(activeVenueId())}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setRowError(data.error ?? 'COULD NOT REMOVE THE PDF')
      setRowBusy(false)
      return
    }
    setRowBusy(false)
    setSelected({ ...selected, filePath: null, fileName: null })
    setNotice('PDF REMOVED FROM THE RECORD')
    await load()
  }

  const activeVenue = activeVenueId()

  return (
    <div className="border border-grey-mid p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-mono text-sm font-bold uppercase tracking-widest text-white">VENUE LICENCE</h3>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">
            VENUE-WIDE LIQUOR LICENCE — ON-LICENCE, OFF-LICENCE, CLUB LICENCE, SPECIAL LICENCE. RECORD ONLY; THE
            APP DOES NOT VERIFY COMPLIANCE.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[12rem]">
            <Select
              label="Venue licence type"
              aria-label="Venue licence type filter"
              value={typeFilter}
              onChange={(e) => onTypeFilterChange?.(e.target.value)}
              options={[
                { value: '', label: 'ALL VENUE LICENCES' },
                ...VENUE_LICENCE_TYPES.map((type) => ({ value: type.key, label: type.label })),
              ]}
            />
          </div>
          {canWrite && (
            <Button size="sm" onClick={openNew}>
              + NEW VENUE LICENCE
            </Button>
          )}
        </div>
      </div>

      {!trackingOn && (
        <div className="border border-warning p-3">
          <p className="font-mono text-xs uppercase text-warning">{VENUE_LICENCE_DISABLED_NOTICE}</p>
          {summary && summary.total > 0 && (
            <p className="font-mono text-2xs uppercase text-grey-light mt-1">
              {summary.total} EXISTING VENUE LICENCE{summary.total === 1 ? '' : 'S'} KEPT — TURN TRACKING ON TO
              MANAGE THEM.
            </p>
          )}
        </div>
      )}

      {notice && <p className="font-mono text-xs uppercase text-success">{notice}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : trackingOn || items.length > 0 ? (
        <>
          {summary && trackingOn && (
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs uppercase text-grey-light">
              <span>{summary.total} VENUE LICENCE{summary.total === 1 ? '' : 'S'}</span>
              {summary.expired > 0 && <span className="text-danger">· {summary.expired} EXPIRED</span>}
              {(summary.expiring + summary.expiresToday) > 0 && (
                <span className="text-warning">
                  · {summary.expiring + summary.expiresToday} EXPIRING
                </span>
              )}
              {today && <span>· TODAY {describeLicenceDate(today)}</span>}
            </div>
          )}

          {current && (
            <div className="border border-grey-mid p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold uppercase text-white">CURRENT LICENCE</span>
                  <Badge>{current.licenceType}</Badge>
                  <Badge variant={licenceStatusVariant(current.status)}>
                    {licenceStatusLabel(current.status)}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {current.filePath && (
                    <a
                      href={`/api/admin/venue-licences/${current.id}/file?venueId=${encodeURIComponent(activeVenue)}&inline=1`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open venue licence PDF"
                      className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                    >
                      OPEN PDF ↗
                    </a>
                  )}
                  {canWrite && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => openDetail(current, { editing: true })}>
                        EDIT
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => openDetail(current, { confirmDelete: true })}
                      >
                        DELETE
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  ['TYPE', current.licenceType],
                  ['NUMBER', current.licenceNumber || '—'],
                  ['LICENSEE', current.licenseeName || '—'],
                  ['PREMISES', current.premisesName || '—'],
                  ['ADDRESS', current.premisesAddress || '—'],
                  ['ISSUED', describeLicenceDate(current.issuedOn)],
                  ['EXPIRES', describeLicenceDate(current.expiresOn)],
                  ['DAYS LEFT', describeLicenceDaysLeft(current.daysLeft)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div className="font-mono text-2xs uppercase text-grey-light">{label}</div>
                    <div className="font-mono text-xs text-white break-words">{value}</div>
                  </div>
                ))}
              </div>
              {current.notes && (
                <p className="font-mono text-xs text-white whitespace-pre-wrap">{current.notes}</p>
              )}
              <div className="font-mono text-2xs uppercase text-grey-light">
                VERIFIED BY {current.verifiedByName || '—'}
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="space-y-2">
              <div className="font-mono text-xs uppercase tracking-wider text-grey-light">HISTORY</div>
              <div className="overflow-x-auto">
                <table className="w-full border border-grey-mid">
                  <thead>
                    <tr className="border-b border-grey-mid">
                      {['TYPE', 'NUMBER', 'LICENSEE', 'PREMISES', 'ISSUED', 'EXPIRES', 'STATUS', 'PDF'].map((h) => (
                        <th key={h} className="px-3 py-2 font-mono text-xs uppercase text-grey-light text-left">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-grey-mid">
                    {history.map((row) => (
                      <tr
                        key={row.id}
                        className="hover:bg-black/20 transition-colors cursor-pointer"
                        onClick={() => openDetail(row)}
                      >
                        <td className="px-3 py-2 font-mono text-xs uppercase text-white">{row.licenceType}</td>
                        <td className="px-3 py-2 font-mono text-xs text-grey-light">{row.licenceNumber || '—'}</td>
                        <td className="px-3 py-2 font-mono text-xs uppercase text-grey-light">
                          {row.licenseeName || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs uppercase text-grey-light">
                          {row.premisesName || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-grey-light">
                          {describeLicenceDate(row.issuedOn)}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-grey-light">
                          {describeLicenceDate(row.expiresOn)}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={licenceStatusVariant(row.status)}>
                            {licenceStatusLabel(row.status)}
                          </Badge>
                        </td>
                        <td className="px-3 py-2">
                          {row.filePath ? (
                            <a
                              href={`/api/admin/venue-licences/${row.id}/file?venueId=${encodeURIComponent(activeVenue)}&inline=1`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              aria-label={`Open venue licence PDF for ${row.licenceType}`}
                              className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                            >
                              PDF ↗
                            </a>
                          ) : (
                            <span className="font-mono text-xs text-grey-light">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {trackingOn && !current && history.length === 0 && (
            <p className="font-mono text-xs text-grey-light">
              NO VENUE LICENCES RECORDED.{canWrite ? ' ADD ONE WITH + NEW VENUE LICENCE.' : ''}
            </p>
          )}
        </>
      ) : null}

      {/* ── Detail / edit ─────────────────────────────────────────────── */}
      <Modal
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? `VENUE LICENCE — ${selected.licenceType}` : 'VENUE LICENCE'}
        size="lg"
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{selected.licenceType}</Badge>
              <Badge variant={licenceStatusVariant(selected.status)}>
                {licenceStatusLabel(selected.status)}
              </Badge>
            </div>

            {!editingRow ? (
              <div className="grid grid-cols-2 gap-3">
                {[
                  ['TYPE', selected.licenceType],
                  ['NUMBER', selected.licenceNumber || '—'],
                  ['LICENSEE', selected.licenseeName || '—'],
                  ['PREMISES', selected.premisesName || '—'],
                  ['ADDRESS', selected.premisesAddress || '—'],
                  ['ISSUED', describeLicenceDate(selected.issuedOn)],
                  ['EXPIRES', describeLicenceDate(selected.expiresOn)],
                  ['DAYS LEFT', describeLicenceDaysLeft(selected.daysLeft)],
                  ['VERIFIED BY', selected.verifiedByName || '—'],
                  ['PDF', selected.fileName || '—'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div className="font-mono text-xs uppercase text-grey-light">{label}</div>
                    <div className="font-mono text-xs text-white break-words">{value}</div>
                  </div>
                ))}
                {selected.notes && (
                  <div className="col-span-2">
                    <div className="font-mono text-xs uppercase text-grey-light">NOTES</div>
                    <p className="font-mono text-xs text-white whitespace-pre-wrap">{selected.notes}</p>
                  </div>
                )}
                {selected.filePath && (
                  <div className="col-span-2">
                    <a
                      href={`/api/admin/venue-licences/${selected.id}/file?venueId=${encodeURIComponent(activeVenue)}&inline=1`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open venue licence PDF"
                      className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                    >
                      OPEN PDF ↗
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <Select
                  label="Venue licence type"
                  aria-label="Venue licence type"
                  value={rowForm.licenceType}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, licenceType: e.target.value }))}
                  options={VENUE_LICENCE_TYPES.map((type) => ({ value: type.key, label: type.label }))}
                />
                <Input
                  label="Licence number"
                  aria-label="Licence number"
                  value={rowForm.licenceNumber}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, licenceNumber: e.target.value }))}
                  placeholder="AS ISSUED"
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Licensee name"
                    aria-label="Licensee name"
                    value={rowForm.licenseeName}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, licenseeName: e.target.value }))}
                  />
                  <Input
                    label="Premises name"
                    aria-label="Premises name"
                    value={rowForm.premisesName}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, premisesName: e.target.value }))}
                  />
                </div>
                <Input
                  label="Premises address"
                  aria-label="Premises address"
                  value={rowForm.premisesAddress}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, premisesAddress: e.target.value }))}
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Issued on"
                    aria-label="Issued on"
                    type="date"
                    value={rowForm.issuedOn}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, issuedOn: e.target.value }))}
                  />
                  <Input
                    label="Expires on (optional)"
                    aria-label="Expires on"
                    type="date"
                    value={rowForm.expiresOn}
                    onChange={(e) => setRowForm((prev) => ({ ...prev, expiresOn: e.target.value }))}
                  />
                </div>
                <Textarea
                  label="Notes"
                  aria-label="Notes"
                  value={rowForm.notes}
                  onChange={(e) => setRowForm((prev) => ({ ...prev, notes: e.target.value }))}
                />
                {rowError && <p className="font-mono text-xs uppercase text-danger">{rowError}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={saveRow} loading={rowBusy}>
                    SAVE VENUE LICENCE
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingRow(false)} disabled={rowBusy}>
                    CANCEL
                  </Button>
                </div>
              </div>
            )}

            {canWrite && (
              <div className="border-t border-grey-mid pt-3 space-y-2">
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light">LICENCE PDF</div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex">
                    <input
                      type="file"
                      accept="application/pdf"
                      aria-label="Upload venue licence PDF"
                      className="font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-transparent file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white hover:file:border-white"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) void attachToSelected(file)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  {selected.filePath && (
                    <Button size="sm" variant="danger" onClick={removeAttachment} disabled={rowBusy}>
                      REMOVE PDF
                    </Button>
                  )}
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PDF ONLY, 25MB MAX. STORED PRIVATELY — ONLY MANAGERS WITH LICENCE ACCESS CAN OPEN IT.
                </p>
                {rowError && !editingRow && (
                  <p className="font-mono text-xs uppercase text-danger">{rowError}</p>
                )}
              </div>
            )}

            {canWrite && (
              <div className="border-t border-grey-mid pt-3 space-y-2">
                {!editingRow && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => { setRowError(''); setEditingRow(true) }}>
                      EDIT
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)} disabled={rowBusy}>
                      DELETE
                    </Button>
                  </div>
                )}
                {confirmDelete && (
                  <div className="border border-danger p-3 space-y-2">
                    <p className="font-mono text-xs uppercase text-danger">
                      DELETE THIS VENUE LICENCE? THE AUDIT ROW IS KEPT BUT IT DISAPPEARS FROM THE REGISTER. A
                      RENEWAL SHOULD BE ADDED AS A NEW VENUE LICENCE INSTEAD.
                    </p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="danger" onClick={deleteRow} loading={rowBusy}>
                        YES, DELETE
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)} disabled={rowBusy}>
                        CANCEL
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-grey-mid pt-3">
              <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                CLOSE
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* ── New venue licence ─────────────────────────────────────────── */}
      <Modal isOpen={creating} onClose={closeNew} title="NEW VENUE LICENCE" size="lg">
        <div className="space-y-3">
          <Select
            label="Venue licence type"
            aria-label="Venue licence type"
            value={form.licenceType}
            onChange={(e) => setForm((prev) => ({ ...prev, licenceType: e.target.value }))}
            placeholder="CHOOSE A TYPE"
            options={VENUE_LICENCE_TYPES.map((type) => ({ value: type.key, label: type.label }))}
          />
          <Input
            label="Licence number (optional)"
            aria-label="Licence number"
            value={form.licenceNumber}
            onChange={(e) => setForm((prev) => ({ ...prev, licenceNumber: e.target.value }))}
            placeholder="AS ISSUED — NOT UPPERCASED"
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Licensee name (optional)"
              aria-label="Licensee name"
              value={form.licenseeName}
              onChange={(e) => setForm((prev) => ({ ...prev, licenseeName: e.target.value }))}
            />
            <Input
              label="Premises name (optional)"
              aria-label="Premises name"
              value={form.premisesName}
              onChange={(e) => setForm((prev) => ({ ...prev, premisesName: e.target.value }))}
            />
          </div>
          <Input
            label="Premises address (optional)"
            aria-label="Premises address"
            value={form.premisesAddress}
            onChange={(e) => setForm((prev) => ({ ...prev, premisesAddress: e.target.value }))}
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
              label="Expires on (optional)"
              aria-label="Expires on"
              type="date"
              value={form.expiresOn}
              onChange={(e) => setForm((prev) => ({ ...prev, expiresOn: e.target.value }))}
            />
          </div>
          <Textarea
            label="Notes (optional)"
            aria-label="Notes"
            value={form.notes}
            onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
          />
          <div>
            <div className="font-mono text-xs uppercase text-grey-light tracking-wider mb-1">
              Licence PDF (optional)
            </div>
            <input
              type="file"
              accept="application/pdf"
              aria-label="Venue licence PDF"
              className="font-mono text-xs text-grey-light file:mr-2 file:border file:border-grey-mid file:bg-transparent file:px-2 file:py-1 file:font-mono file:text-xs file:uppercase file:text-white hover:file:border-white"
              onChange={(e) => setFormFile(e.target.files?.[0] ?? null)}
            />
            <p className="font-mono text-2xs uppercase text-grey-light mt-1">
              PDF ONLY, 25MB MAX. STORED PRIVATELY.
            </p>
          </div>
          {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
          <div className="border-t border-grey-mid pt-3 flex gap-2">
            <Button size="sm" onClick={submitNew} loading={saving}>
              SAVE VENUE LICENCE
            </Button>
            <Button size="sm" variant="ghost" onClick={closeNew} disabled={saving}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
