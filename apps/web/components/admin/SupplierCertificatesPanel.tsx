'use client'

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { DateInput } from '@/components/ui/DateInput'
import {
  CERTIFICATE_STATUSES,
  SUPPLIER_CERTIFICATE_KINDS,
  SUPPLIER_CERTIFICATE_KIND_LABELS,
  certificateStatusLabel,
  describeCertificateDate,
  isSupplierCertificateKind,
  type CertificateStatus,
  type CertificateSummary,
  type SupplierCertificateKind,
} from '@/lib/supplier-certificates'
import { MpiRegisterLookupModal } from '@/components/admin/MpiRegisterLookupModal'

interface CertificateRow {
  id: string
  venueId: string
  supplierId: string
  supplierName: string
  supplierContact: string | null
  kind: string
  title: string
  reference: string | null
  issuedOn: string | null
  expiresOn: string | null
  reminderDays: number
  daysLeft: number | null
  status: CertificateStatus
  hasFile: boolean
  fileName: string | null
  sourceUrl: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
}

interface SupplierRegisterRow {
  id: string
  name: string
  contact: string | null
  email: string | null
  phone: string | null
  certificateCount: number
  expired: number
  expiresToday: number
  expiring: number
  valid: number
  noExpiry: number
  needsAttention: number
}

interface CertPayload {
  items: CertificateRow[]
  summary: CertificateSummary
  suppliers: SupplierRegisterRow[]
  canEdit: boolean
  today: string
}

interface Props {
  venueId: string | null | undefined
  fixedSupplierId?: string | null
  fixedSupplierName?: string | null
  onChanged?: () => void
}

function statusClass(status: CertificateStatus): string {
  if (status === 'EXPIRED') return 'text-danger border-danger/50'
  if (status === 'EXPIRES_TODAY' || status === 'EXPIRING') return 'text-warning border-warning/50'
  if (status === 'VALID') return 'text-success border-success/50'
  return 'text-grey-light border-grey-mid'
}

export function SupplierCertificatesPanel({ venueId, fixedSupplierId, fixedSupplierName, onChanged }: Props) {
  const embedded = !!fixedSupplierId
  const [data, setData] = useState<CertPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'' | CertificateStatus>('')

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<CertificateRow | null>(null)
  const [formSupplierId, setFormSupplierId] = useState('')
  const [formKind, setFormKind] = useState<SupplierCertificateKind>('FOOD_REGISTRATION')
  const [formTitle, setFormTitle] = useState('')
  const [formReference, setFormReference] = useState('')
  const [formIssuedOn, setFormIssuedOn] = useState('')
  const [formExpiresOn, setFormExpiresOn] = useState('')
  const [formReminderDays, setFormReminderDays] = useState('30')
  const [formNotes, setFormNotes] = useState('')
  const [formSourceUrl, setFormSourceUrl] = useState('')
  const [formFile, setFormFile] = useState<File | null>(null)
  const [formRemoveFile, setFormRemoveFile] = useState(false)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [lookupOpen, setLookupOpen] = useState(false)

  const load = useCallback(async () => {
    if (!venueId) { setLoading(false); return }
    setLoading(true)
    setError('')
    const params = new URLSearchParams({ venueId })
    if (embedded) {
      params.set('supplierId', fixedSupplierId ?? '')
    } else if (supplierFilter) {
      params.set('supplierId', supplierFilter)
    }
    if (statusFilter) params.set('status', statusFilter)
    const r = await fetch(`/api/admin/supplier-certificates?${params.toString()}`)
    if (r.ok) setData(await r.json())
    else {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'COULD NOT LOAD CERTIFICATES').toUpperCase())
    }
    setLoading(false)
  }, [venueId, embedded, fixedSupplierId, supplierFilter, statusFilter])

  useEffect(() => { load() }, [load])

  function openNew() {
    setEditing(null)
    setFormSupplierId(fixedSupplierId ?? supplierFilter ?? '')
    setFormKind('FOOD_REGISTRATION')
    setFormTitle('')
    setFormReference('')
    setFormIssuedOn('')
    setFormExpiresOn('')
    setFormReminderDays('30')
    setFormNotes('')
    setFormSourceUrl('')
    setFormFile(null)
    setFormRemoveFile(false)
    setFormError('')
    setFormOpen(true)
  }

  function openEdit(cert: CertificateRow) {
    setEditing(cert)
    setFormSupplierId(cert.supplierId)
    setFormKind(isSupplierCertificateKind(cert.kind) ? cert.kind : 'OTHER')
    setFormTitle(cert.title)
    setFormReference(cert.reference ?? '')
    setFormIssuedOn(cert.issuedOn ?? '')
    setFormExpiresOn(cert.expiresOn ?? '')
    setFormReminderDays(String(cert.reminderDays ?? 30))
    setFormNotes(cert.notes ?? '')
    setFormSourceUrl(cert.sourceUrl ?? '')
    setFormFile(null)
    setFormRemoveFile(false)
    setFormError('')
    setFormOpen(true)
  }

  async function saveCertificate() {
    if (!venueId) return
    const supplierId = fixedSupplierId ?? formSupplierId
    if (!supplierId) { setFormError('CHOOSE A SUPPLIER'); return }
    if (!formTitle.trim()) { setFormError('ADD A CERTIFICATE TITLE'); return }
    setSaving(true)
    setFormError('')
    const body = {
      venueId,
      supplierId,
      kind: formKind,
      title: formTitle.trim(),
      reference: formReference.trim() || null,
      issuedOn: formIssuedOn || null,
      expiresOn: formExpiresOn || null,
      reminderDays: Number(formReminderDays) || 30,
      notes: formNotes.trim() || null,
      sourceUrl: formSourceUrl.trim() || null,
    }
    try {
      const r = await fetch(
        editing ? `/api/admin/supplier-certificates/${editing.id}` : '/api/admin/supplier-certificates',
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        setFormError(String(json?.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
      const savedId: string | undefined = json?.certificate?.id ?? editing?.id
      if (savedId && formFile) {
        const fd = new FormData()
        fd.append('file', formFile)
        const up = await fetch(
          `/api/admin/supplier-certificates/${savedId}/attachment?venueId=${encodeURIComponent(venueId)}`,
          { method: 'POST', body: fd },
        )
        if (!up.ok) {
          const j = await up.json().catch(() => null)
          setFormError(String(j?.error ?? 'FILE UPLOAD FAILED').toUpperCase())
          load()
          onChanged?.()
          return
        }
      } else if (savedId && formRemoveFile && editing?.hasFile) {
        await fetch(
          `/api/admin/supplier-certificates/${savedId}/attachment?venueId=${encodeURIComponent(venueId)}`,
          { method: 'DELETE' },
        )
      }
      setFormOpen(false)
      setEditing(null)
      load()
      onChanged?.()
    } catch {
      setFormError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setSaving(false)
    }
  }

  async function deleteCertificate(cert: CertificateRow) {
    if (!venueId) return
    if (!window.confirm(`DELETE CERTIFICATE "${cert.title}"? THE STORED FILE IS KEPT.`)) return
    const r = await fetch(
      `/api/admin/supplier-certificates/${cert.id}?venueId=${encodeURIComponent(venueId)}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'DELETE FAILED').toUpperCase())
      return
    }
    load()
    onChanged?.()
  }

  const filterSupplierName = supplierFilter
    ? data?.suppliers.find((s) => s.id === supplierFilter)?.name ?? ''
    : ''

  const certList = data?.items ?? []

  return (
    <div className={embedded ? 'border border-grey-mid p-3 space-y-3' : 'space-y-4'}>
      {embedded ? (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">FOOD SAFETY CERTIFICATES</h3>
            <p className="font-mono text-2xs uppercase text-grey-light">
              REGISTRATIONS, CERTIFICATES, EXPIRY TRACKING & PRIVATE FILE UPLOAD
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" onClick={openNew} disabled={!data?.canEdit || !venueId}>+ ADD CERTIFICATE</Button>
            {data?.canEdit && (
              <Button size="sm" variant="ghost" onClick={() => setLookupOpen(true)} disabled={!venueId}>MPI LOOKUP</Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-end justify-between flex-wrap gap-3">
            <div>
              <h1 className="font-mono text-xl font-bold uppercase tracking-widest">SUPPLIER CERTIFICATES</h1>
              <p className="font-mono text-xs text-grey-light mt-0.5">
                SUPPLIER REGISTRATIONS & CERTIFICATES · EXPIRY TRACKING · PRIVATE FILE STORAGE
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" onClick={openNew} disabled={!data?.canEdit || !venueId}>+ ADD CERTIFICATE</Button>
              {data?.canEdit && (
                <Button size="sm" variant="ghost" onClick={() => setLookupOpen(true)} disabled={!venueId}>MPI LOOKUP</Button>
              )}
              <a
                href={`/api/admin/food-safety/report/pdf?scope=suppliers&venueId=${encodeURIComponent(venueId ?? '')}`}
                download
                className="font-mono text-xs font-semibold uppercase tracking-wider border border-white bg-white text-black px-3 py-1.5 hover:bg-grey-light"
              >
                ⬇ PDF
              </a>
              <a
                href={`/api/admin/food-safety/report/export?format=csv&scope=suppliers&venueId=${encodeURIComponent(venueId ?? '')}`}
                download
                className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
              >
                ⬇ CSV
              </a>
              <a
                href={`/api/admin/food-safety/report/export?format=json&scope=suppliers&venueId=${encodeURIComponent(venueId ?? '')}`}
                download
                className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
              >
                ⬇ JSON
              </a>
            </div>
          </div>
        </>
      )}

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {!embedded && data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {[
              { label: 'TOTAL', value: data.summary.total, className: 'text-white' },
              { label: 'EXPIRED', value: data.summary.expired, className: data.summary.expired > 0 ? 'text-danger' : 'text-white' },
              { label: 'EXPIRING', value: data.summary.expiring + data.summary.expiresToday, className: data.summary.expiring + data.summary.expiresToday > 0 ? 'text-warning' : 'text-white' },
              { label: 'VALID', value: data.summary.valid, className: 'text-success' },
              { label: 'NO EXPIRY', value: data.summary.noExpiry, className: 'text-white' },
            ].map((stat) => (
              <div key={stat.label} className="border border-grey-mid p-2">
                <div className="font-mono text-2xs uppercase text-grey-light">{stat.label}</div>
                <div className={`font-mono text-lg ${stat.className}`}>{stat.value}</div>
              </div>
            ))}
          </div>

          <div className="border border-grey-mid">
            <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-mono text-xs uppercase tracking-wider text-white">
                SUPPLIER REGISTER ({data.suppliers.length})
              </h2>
              <a
                href="/admin/settings?tab=suppliers"
                className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white"
              >
                OPEN SETTINGS → SUPPLIERS
              </a>
            </div>
            {data.suppliers.length === 0 ? (
              <p className="font-mono text-xs text-grey-light p-3 uppercase">NO SUPPLIERS YET</p>
            ) : (
              <div className="divide-y divide-grey-mid">
                {data.suppliers.map((supplier) => (
                  <div key={supplier.id} className="p-2.5 flex items-center gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs uppercase text-white">{supplier.name}</div>
                      <div className="font-mono text-2xs text-grey-light">
                        {[supplier.contact, supplier.phone, supplier.email].filter(Boolean).join(' · ') || 'NO CONTACT DETAILS'}
                      </div>
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {supplier.certificateCount} CERTIFICATE{supplier.certificateCount === 1 ? '' : 'S'}
                    </div>
                    <div className="flex items-center gap-1">
                      {supplier.expired > 0 && (
                        <span className="font-mono text-2xs border border-danger/50 px-1 text-danger">EXPIRED {supplier.expired}</span>
                      )}
                      {supplier.expiresToday + supplier.expiring > 0 && (
                        <span className="font-mono text-2xs border border-warning/50 px-1 text-warning">
                          EXPIRING {supplier.expiresToday + supplier.expiring}
                        </span>
                      )}
                      {supplier.valid > 0 && (
                        <span className="font-mono text-2xs border border-success/50 px-1 text-success">VALID {supplier.valid}</span>
                      )}
                      {supplier.noExpiry > 0 && (
                        <span className="font-mono text-2xs border border-grey-mid px-1 text-grey-light">NO EXPIRY {supplier.noExpiry}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-grey-mid p-3 flex items-center gap-2 flex-wrap">
            <label className="flex items-center gap-1">
              <span className="font-mono text-2xs uppercase text-grey-light">SUPPLIER</span>
              <select
                aria-label="FILTER SUPPLIER"
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              >
                <option value="">ALL SUPPLIERS</option>
                {data.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              <span className="font-mono text-2xs uppercase text-grey-light">STATUS</span>
              <select
                aria-label="FILTER STATUS"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as '' | CertificateStatus)}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              >
                <option value="">ALL STATUSES</option>
                {CERTIFICATE_STATUSES.map((status) => (
                  <option key={status} value={status}>{certificateStatusLabel(status)}</option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}

      {loading && <p className="font-mono text-xs text-grey-light py-6 text-center">LOADING…</p>}
      {!loading && !data && !embedded && (
        <p className="font-mono text-xs text-danger py-6 text-center">SELECT A VENUE IN THE SIDEBAR</p>
      )}

      {!loading && data && (
        <div className={embedded ? '' : 'border border-grey-mid'}>
          {!embedded && (
            <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between gap-2">
              <h2 className="font-mono text-xs uppercase tracking-wider text-white">CERTIFICATES ({certList.length})</h2>
              <span className="font-mono text-2xs uppercase text-grey-light">PRIVATE FILES · SIGNED-IN VIEW ONLY</span>
            </div>
          )}
          {certList.length === 0 ? (
            <p className="font-mono text-xs text-grey-light p-3 uppercase">NO CERTIFICATES RECORDED</p>
          ) : (
            <div className="divide-y divide-grey-mid">
              {certList.map((cert) => (
                <div key={cert.id} className="p-2.5 flex items-start gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs uppercase text-white">{cert.title}</span>
                      {!embedded && <span className="font-mono text-2xs uppercase text-grey-light">{cert.supplierName}</span>}
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        {isSupplierCertificateKind(cert.kind) ? SUPPLIER_CERTIFICATE_KIND_LABELS[cert.kind] : cert.kind}
                      </span>
                      {cert.reference && <span className="font-mono text-2xs uppercase text-grey-light">REF {cert.reference}</span>}
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                      {cert.expiresOn ? `EXPIRES ${describeCertificateDate(cert.expiresOn)}` : 'NO EXPIRY DATE'}
                      {cert.daysLeft != null && cert.daysLeft < 0
                        ? ` (${Math.abs(cert.daysLeft)} DAYS AGO)`
                        : cert.daysLeft != null && cert.daysLeft <= 60
                          ? ` (IN ${cert.daysLeft} DAYS)`
                          : ''}
                      {cert.fileName ? ` · FILE ${cert.fileName}` : ''}
                    </div>
                    {cert.notes && <div className="font-mono text-2xs text-grey-light break-words">{cert.notes}</div>}
                    <div className="flex items-center gap-2 flex-wrap mt-1">
                      {cert.hasFile && (
                        <a
                          href={`/api/admin/supplier-certificates/${cert.id}/file?venueId=${encodeURIComponent(venueId ?? '')}&inline=1`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light hover:border-white hover:text-white"
                        >
                          VIEW FILE ↗
                        </a>
                      )}
                      {cert.sourceUrl && (
                        <a
                          href={cert.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light hover:border-white hover:text-white"
                        >
                          MPI SOURCE ↗
                        </a>
                      )}
                      {cert.verifiedByName && (
                        <span className="font-mono text-2xs uppercase text-grey-light">RECORDED BY {cert.verifiedByName}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`font-mono text-xs font-bold uppercase border px-1.5 py-0.5 ${statusClass(cert.status)}`}>
                      {certificateStatusLabel(cert.status)}
                    </span>
                    {data.canEdit && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => openEdit(cert)}>EDIT</Button>
                        <Button size="sm" variant="danger" onClick={() => deleteCertificate(cert)}>DEL</Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {formOpen && (
        <Modal isOpen onClose={() => { setFormOpen(false); setEditing(null) }} title={editing ? 'EDIT CERTIFICATE' : 'ADD CERTIFICATE'} size="lg">
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">SUPPLIER</span>
                {embedded ? (
                  <p className="font-mono text-xs text-white border border-grey-mid px-2 py-1.5">
                    {fixedSupplierName || 'SELECTED SUPPLIER'}
                  </p>
                ) : (
                  <select
                    aria-label="SUPPLIER"
                    value={formSupplierId}
                    onChange={(e) => setFormSupplierId(e.target.value)}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  >
                    <option value="">— CHOOSE A SUPPLIER —</option>
                    {(data?.suppliers ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                )}
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">CERTIFICATE TYPE</span>
                <select
                  aria-label="CERTIFICATE TYPE"
                  value={formKind}
                  onChange={(e) => setFormKind(e.target.value as SupplierCertificateKind)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                >
                  {SUPPLIER_CERTIFICATE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>{SUPPLIER_CERTIFICATE_KIND_LABELS[kind]}</option>
                  ))}
                </select>
              </label>
              <label className="block sm:col-span-2">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">TITLE</span>
                <input
                  aria-label="CERTIFICATE TITLE"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="E.G. MPI FOOD IMPORTER REGISTRATION"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">REFERENCE / REGISTRATION NUMBER</span>
                <input
                  aria-label="REFERENCE / REGISTRATION NUMBER"
                  value={formReference}
                  onChange={(e) => setFormReference(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">REMINDER (DAYS BEFORE EXPIRY)</span>
                <input
                  aria-label="REMINDER (DAYS BEFORE EXPIRY)"
                  type="number"
                  min={0}
                  max={365}
                  value={formReminderDays}
                  onChange={(e) => setFormReminderDays(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">ISSUED ON (OPTIONAL)</span>
                <DateInput aria-label="ISSUED ON (OPTIONAL)" value={formIssuedOn} onChange={(e) => setFormIssuedOn(e.target.value)} className="w-full" />
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">EXPIRES ON (OPTIONAL)</span>
                <DateInput aria-label="EXPIRES ON (OPTIONAL)" value={formExpiresOn} onChange={(e) => setFormExpiresOn(e.target.value)} className="w-full" />
              </label>
              <label className="block sm:col-span-2">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">NOTES (OPTIONAL)</span>
                <textarea
                  aria-label="NOTES (OPTIONAL)"
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
            </div>

            {formSourceUrl && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                MPI REGISTER SOURCE:{' '}
                <a href={formSourceUrl} target="_blank" rel="noreferrer" className="underline hover:text-white">
                  {formSourceUrl} ↗
                </a>
              </p>
            )}

            <div className="border border-grey-mid p-3 space-y-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">CERTIFICATE FILE (PDF OR IMAGE, 25MB MAX)</h3>
              {editing?.hasFile && (
                <div className="flex items-center gap-2 flex-wrap">
                  <a
                    href={`/api/admin/supplier-certificates/${editing.id}/file?venueId=${encodeURIComponent(venueId ?? '')}&inline=1`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light hover:border-white hover:text-white"
                  >
                    VIEW CURRENT FILE ↗
                  </a>
                  <span className="font-mono text-2xs uppercase text-grey-light">{editing.fileName ?? 'FILE'}</span>
                  {!formFile && (
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formRemoveFile}
                        onChange={(e) => setFormRemoveFile(e.target.checked)}
                        className="accent-white"
                      />
                      <span className="font-mono text-2xs uppercase text-grey-light">REMOVE FILE</span>
                    </label>
                  )}
                </div>
              )}
              <input
                aria-label="CERTIFICATE FILE"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => { setFormFile(e.target.files?.[0] ?? null); setFormRemoveFile(false) }}
                className="font-mono text-xs text-grey-light"
              />
              <p className="font-mono text-2xs uppercase text-grey-light">
                STORED PRIVATELY - ONLY SIGNED-IN STAFF WITH INVENTORY VIEW CAN OPEN IT. REPLACING REMOVES THE OLD FILE; DELETING THE CERTIFICATE KEEPS THE FILE.
              </p>
            </div>

            {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}

            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button onClick={saveCertificate} disabled={saving || !venueId}>{saving ? 'SAVING...' : 'SAVE CERTIFICATE'}</Button>
              <Button variant="ghost" size="sm" onClick={() => { setFormOpen(false); setEditing(null) }}>CANCEL</Button>
            </div>
          </div>
        </Modal>
      )}

      {lookupOpen && (
        <MpiRegisterLookupModal
          venueId={venueId}
          supplierId={fixedSupplierId ?? null}
          supplierName={embedded ? fixedSupplierName ?? '' : filterSupplierName}
          supplierOptions={(data?.suppliers ?? []).map((s) => ({ id: s.id, name: s.name }))}
          onClose={() => setLookupOpen(false)}
          onAdded={() => { load(); onChanged?.() }}
        />
      )}
    </div>
  )
}
