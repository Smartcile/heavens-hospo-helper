'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { claimStatusTone, DEFAULT_FTP_DURATION_MINUTES } from '@/lib/ftp-parking'
import { generateDigits } from '@/lib/secret-codes'
import {
  describeParkingWindow,
  parkingTypeWindowState,
} from '@/lib/parking-window'
import { describeClaimStatus } from '@/lib/vpermit'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { inlinePdfUrl } from '@/lib/pdf-actions'

interface FtpType {
  id: string
  name: string
  windowLabel: string | null
  durationMinutes: number
  claimUrl: string | null
  claimCode: string | null
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  useContactEmail: boolean
  useContactPhone: boolean
  logPlates: boolean
  plateRemovalRequiresPin: boolean
  showOnKiosk: boolean
  adminPinEnabled: boolean
  adminPinSet: boolean
  adminPinHint: string | null
  credentialMode: 'MEMBER' | 'PIN'
  kioskPinSet: boolean
  kioskPinHint: string | null
  availableFrom: string | null
  availableUntil: string | null
  slotLimit: number | null
  slotUsed: number
  slotRemaining: number | null
  slotFull: boolean
  slotNextFreeAt: string | null
  guestEntryEnabled: boolean
  guestEntryLabel: string | null
  guestEntryPinSet: boolean
  guestEntryPinHint: string | null
  guestPlateLimitEnabled: boolean
  guestPlateLimit: number | null
  guestLimit: number | null
  guestUsed: number
  guestRemaining: number | null
  guestFull: boolean
  guestNextFreeAt: string | null
  guestEntryUrl: string
  healthCheckMode: string
  healthPlate: string
  lastCheckAt: string | null
  lastCheckOk: boolean | null
  lastCheckMessage: string | null
  pipelineCheckAt: string | null
  pipelineCheckOk: boolean | null
  pipelineCheckMessage: string | null
  sortOrder: number
  isActive: boolean
  notes: string | null
  memberCount: number
  claimCount: number
}

interface FtpMember {
  id: string
  membershipNumber: string
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
  parkingTypeId: string | null
  parkingTypeName: string | null
  isActive: boolean
  isTest: boolean
  notes: string | null
  createdAt: string
  plates: { id: string; plate: string; isDefault: boolean; createdAt: string }[]
}

interface FtpClaim {
  id: string
  typeId: string | null
  typeName: string
  memberId: string | null
  membershipNumber: string | null
  credentialKind: string
  licensePlate: string | null
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  claimCode: string | null
  status: string
  message: string | null
  httpStatus: number | null
  validFrom: string | null
  validUntil: string | null
  locations: string[]
  evidencePdfPath: string | null
  evidenceImagePath: string | null
  evidenceHtmlPath: string | null
  durationMs: number | null
  note: string | null
  createdAt: string
}

interface MemberTypeOption {
  id: string
  name: string
  isActive: boolean
}

type PanelTab = 'types' | 'members' | 'log' | 'health'

interface TypeForm {
  name: string
  windowLabel: string
  durationMinutes: string
  claimUrl: string
  contactName: string
  contactEmail: string
  contactPhone: string
  useContactEmail: boolean
  useContactPhone: boolean
  logPlates: boolean
  plateRemovalRequiresPin: boolean
  showOnKiosk: boolean
  adminPinEnabled: boolean
  adminPin: string
  credentialMode: 'MEMBER' | 'PIN'
  availableFrom: string
  availableUntil: string
  slotLimit: string
  guestEntryEnabled: boolean
  guestEntryLabel: string
  guestPlateLimitEnabled: boolean
  guestPlateLimit: string
  healthCheckMode: string
  healthPlate: string
  sortOrder: string
  isActive: boolean
  notes: string
}

interface MemberForm {
  membershipNumber: string
  firstName: string
  lastName: string
  email: string
  phone: string
  parkingTypeId: string
  isActive: boolean
  isTest: boolean
  notes: string
}

const EMPTY_TYPE: TypeForm = {
  name: '',
  windowLabel: '',
  durationMinutes: String(DEFAULT_FTP_DURATION_MINUTES),
  claimUrl: '',
  contactName: '',
  contactEmail: '',
  contactPhone: '',
  useContactEmail: true,
  useContactPhone: true,
  logPlates: true,
  plateRemovalRequiresPin: false,
  showOnKiosk: true,
  adminPinEnabled: false,
  adminPin: '',
  credentialMode: 'MEMBER',
  availableFrom: '',
  availableUntil: '',
  slotLimit: '',
  guestEntryEnabled: false,
  guestEntryLabel: '',
  guestPlateLimitEnabled: false,
  guestPlateLimit: '50',
  healthCheckMode: 'BROWSER',
  healthPlate: 'STELLA',
  sortOrder: '0',
  isActive: true,
  notes: '',
}

const EMPTY_MEMBER: MemberForm = {
  membershipNumber: '',
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  parkingTypeId: '',
  isActive: true,
  isTest: false,
  notes: '',
}

function formatDateTime(value: string | null, timezone: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-NZ', {
    timeZone: timezone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

/** The venue-local calendar day as `YYYY-MM-DD` (for OPEN TODAY). */
function todayKey(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Pacific/Auckland',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function typeFormFrom(type: FtpType): TypeForm {
  return {
    name: type.name,
    windowLabel: type.windowLabel ?? '',
    durationMinutes: String(type.durationMinutes),
    claimUrl: type.claimUrl ?? '',
    contactName: type.contactName ?? '',
    contactEmail: type.contactEmail ?? '',
    contactPhone: type.contactPhone ?? '',
    useContactEmail: type.useContactEmail,
    useContactPhone: type.useContactPhone,
    logPlates: type.logPlates,
    plateRemovalRequiresPin: type.plateRemovalRequiresPin,
    showOnKiosk: type.showOnKiosk,
    adminPinEnabled: type.adminPinEnabled,
    adminPin: '',
    credentialMode: type.credentialMode === 'PIN' ? 'PIN' : 'MEMBER',
    availableFrom: type.availableFrom ?? '',
    availableUntil: type.availableUntil ?? '',
    slotLimit: type.slotLimit == null ? '' : String(type.slotLimit),
    guestEntryEnabled: type.guestEntryEnabled,
    guestEntryLabel: type.guestEntryLabel ?? '',
    guestPlateLimitEnabled: type.guestPlateLimitEnabled,
    guestPlateLimit: type.guestPlateLimit == null ? '50' : String(type.guestPlateLimit),
    healthCheckMode: type.healthCheckMode,
    healthPlate: type.healthPlate,
    sortOrder: String(type.sortOrder),
    isActive: type.isActive,
    notes: type.notes ?? '',
  }
}

function memberFormFrom(member: FtpMember): MemberForm {
  return {
    membershipNumber: member.membershipNumber,
    firstName: member.firstName,
    lastName: member.lastName,
    email: member.email ?? '',
    phone: member.phone ?? '',
    parkingTypeId: member.parkingTypeId ?? '',
    isActive: member.isActive,
    isTest: member.isTest,
    notes: member.notes ?? '',
  }
}

function toneClass(status: string): string {
  const tone = claimStatusTone(status)
  if (tone === 'success') return 'text-success border-success/40'
  if (tone === 'warning') return 'text-warning border-warning/40'
  if (tone === 'muted') return 'text-grey-light border-grey-mid'
  return 'text-danger border-danger/40'
}

/** One revealed secret line; a legacy hash-only value says how to make it readable. */
function PinValue({ label, value, set }: { label: string; value: string | null; set: boolean }) {
  return (
    <p className="font-mono text-2xs uppercase text-grey-light">
      {label}{' '}
      {value ? (
        <span className="tracking-[0.2em] text-white">{value}</span>
      ) : set ? (
        'SET A NEW PIN TO REVEAL'
      ) : (
        'NOT SET'
      )}
    </p>
  )
}

export function FtpFourHourPanel({ venueId, role }: { venueId: string; role: string }) {
  const [tab, setTab] = useState<PanelTab>('types')
  const [types, setTypes] = useState<FtpType[]>([])
  const [members, setMembers] = useState<FtpMember[]>([])
  const [memberTypes, setMemberTypes] = useState<MemberTypeOption[]>([])
  const [claims, setClaims] = useState<FtpClaim[]>([])
  const [timezone, setTimezone] = useState('Pacific/Auckland')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const [typeForm, setTypeForm] = useState<TypeForm>(EMPTY_TYPE)
  const [editingType, setEditingType] = useState<string | null>(null)
  const [typeOpen, setTypeOpen] = useState(false)
  const [eventPinDraft, setEventPinDraft] = useState('')
  const [guestPinDraft, setGuestPinDraft] = useState('')
  const [revealedPins, setRevealedPins] = useState<{
    typeId: string
    adminPin: string | null
    kioskPin: string | null
    guestEntryPin: string | null
  } | null>(null)
  const [newGuestPin, setNewGuestPin] = useState<{ typeId: string; pin: string } | null>(
    null,
  )
  const [newKioskPin, setNewKioskPin] = useState<{ typeId: string; pin: string } | null>(
    null,
  )

  const [memberForm, setMemberForm] = useState<MemberForm>(EMPTY_MEMBER)
  const [editingMember, setEditingMember] = useState<string | null>(null)
  const [memberOpen, setMemberOpen] = useState(false)

  const [filters, setFilters] = useState({
    typeId: '',
    status: '',
    from: '',
    to: '',
    plate: '',
  })
  const [applied, setApplied] = useState(filters)
  const [filterNonce, setFilterNonce] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({})
  const [claimTotal, setClaimTotal] = useState(0)
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)

  const loadTypes = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/types?venueId=${encodeURIComponent(venueId)}`,
      )
      if (!res.ok) {
        setError('COULD NOT LOAD PARKING TYPES')
        return
      }
      const body = await res.json()
      setTypes(body.types ?? [])
      setTimezone(body.timezone || 'Pacific/Auckland')
      setError('')
    } catch {
      setError('COULD NOT LOAD PARKING TYPES')
    }
  }, [venueId])

  const loadMembers = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/test-members?venueId=${encodeURIComponent(venueId)}`,
      )
      if (!res.ok) {
        setError('COULD NOT LOAD MEMBERS')
        return
      }
      const body = await res.json()
      setMembers(body.members ?? [])
      setMemberTypes(body.types ?? [])
      setTimezone(body.timezone || 'Pacific/Auckland')
      setError('')
    } catch {
      setError('COULD NOT LOAD MEMBERS')
    }
  }, [venueId])

  const claimQuery = useMemo(() => {
    const params = new URLSearchParams({ venueId, limit: '200' })
    if (applied.typeId) params.set('typeId', applied.typeId)
    if (applied.status) params.set('status', applied.status)
    if (applied.plate) params.set('plate', applied.plate)
    if (applied.from) params.set('from', new Date(`${applied.from}T00:00:00`).toISOString())
    if (applied.to) params.set('to', new Date(`${applied.to}T23:59:59`).toISOString())
    return params.toString()
  }, [venueId, applied])

  const loadClaims = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/parking/ftp/claims?${claimQuery}`)
      if (!res.ok) {
        setError('COULD NOT LOAD THE PLATE LOG')
        return
      }
      const body = await res.json()
      setClaims(body.claims ?? [])
      setClaimTotal(body.total ?? 0)
      setTimezone(body.timezone || 'Pacific/Auckland')
      setSelected(new Set())
      setNoteDraft(
        Object.fromEntries((body.claims ?? []).map((c: FtpClaim) => [c.id, c.note ?? ''])),
      )
      setError('')
    } catch {
      setError('COULD NOT LOAD THE PLATE LOG')
    }
  }, [claimQuery])

  useEffect(() => {
    void (async () => {
      setLoading(true)
      await loadTypes()
      setLoading(false)
    })()
  }, [loadTypes])

  useEffect(() => {
    if (tab === 'members') void loadMembers()
  }, [tab, loadMembers])

  // Revealed values must not linger when the admin moves to another tab.
  useEffect(() => {
    setRevealedPins(null)
  }, [tab])

  useEffect(() => {
    if (tab !== 'log') return
    void loadClaims()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, filterNonce])

  function flash(text: string) {
    setMessage(text)
    setError('')
  }

  // ----- types -----

  function openNewType() {
    setEditingType(null)
    setTypeForm(EMPTY_TYPE)
    setTypeOpen(true)
    setEventPinDraft('')
    setGuestPinDraft('')
    setRevealedPins(null)
    setNewGuestPin(null)
    setNewKioskPin(null)
    setError('')
  }

  function openEditType(type: FtpType) {
    setEditingType(type.id)
    setTypeForm(typeFormFrom(type))
    setTypeOpen(true)
    setEventPinDraft('')
    setGuestPinDraft('')
    setRevealedPins(null)
    setNewKioskPin(null)
    setError('')
  }

  const editingTypeRow = editingType
    ? types.find((type) => type.id === editingType) ?? null
    : null
  const plateRemovalPinReady =
    typeForm.adminPinEnabled &&
    (typeForm.adminPin.trim().length > 0 || Boolean(editingTypeRow?.adminPinSet))

  async function saveType() {
    if (typeForm.plateRemovalRequiresPin && !plateRemovalPinReady) {
      setMessage('')
      setError('SET AN ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL')
      return
    }
    if (typeForm.credentialMode === 'PIN' && !editingTypeRow?.kioskPinSet) {
      setMessage('')
      setError('SET THE EVENT PIN BEFORE CHOOSING SHARED PIN ENTRY')
      return
    }
    setBusy('type-save')
    setMessage('')
    setError('')
    try {
      const body: Record<string, unknown> = {
        venueId,
        name: typeForm.name,
        windowLabel: typeForm.windowLabel || null,
        durationMinutes: Number(typeForm.durationMinutes) || DEFAULT_FTP_DURATION_MINUTES,
        claimUrl: typeForm.claimUrl,
        contactName: typeForm.contactName || null,
        contactEmail: typeForm.contactEmail || null,
        contactPhone: typeForm.contactPhone || null,
        useContactEmail: typeForm.useContactEmail,
        useContactPhone: typeForm.useContactPhone,
        logPlates: typeForm.logPlates,
        plateRemovalRequiresPin: typeForm.plateRemovalRequiresPin,
        showOnKiosk: typeForm.showOnKiosk,
        adminPinEnabled: typeForm.adminPinEnabled,
        credentialMode: typeForm.credentialMode,
        availableFrom: typeForm.availableFrom || null,
        availableUntil: typeForm.availableUntil || null,
        slotLimit: typeForm.slotLimit.trim() ? Number(typeForm.slotLimit) : null,
        guestEntryEnabled: typeForm.guestEntryEnabled,
        guestEntryLabel: typeForm.guestEntryLabel || null,
        guestPlateLimitEnabled: typeForm.guestPlateLimitEnabled,
        guestPlateLimit: typeForm.guestPlateLimitEnabled
          ? Number(typeForm.guestPlateLimit) || 50
          : null,
        healthCheckMode: typeForm.healthCheckMode,
        healthPlate: typeForm.healthPlate,
        sortOrder: Number(typeForm.sortOrder) || 0,
        isActive: typeForm.isActive,
        notes: typeForm.notes || null,
      }
      if (typeForm.adminPin.trim()) body.adminPin = typeForm.adminPin.trim()
      const res = await fetch(
        editingType
          ? `/api/admin/parking/ftp/types/${editingType}?venueId=${encodeURIComponent(venueId)}`
          : '/api/admin/parking/ftp/types',
        {
          method: editingType ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'SAVE FAILED')
        return
      }
      flash(editingType ? 'PARKING TYPE SAVED' : 'PARKING TYPE CREATED')
      setTypeOpen(false)
      setRevealedPins(null)
      await loadTypes()
    } catch {
      setError('SAVE FAILED')
    } finally {
      setBusy('')
    }
  }

  async function deleteType(type: FtpType) {
    if (!window.confirm(`DELETE ${type.name}? CLAIMS AND MEMBERS ARE KEPT.`)) return
    setBusy(type.id)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/types/${type.id}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}))
        setError(payload.error || 'DELETE FAILED')
        return
      }
      flash('PARKING TYPE DELETED')
      await loadTypes()
    } catch {
      setError('DELETE FAILED')
    } finally {
      setBusy('')
    }
  }

  // Save a manually typed secret or a value the GENERATE button filled in. The
  // route stores the hash plus the encrypted copy; nothing is generated here.
  async function saveTypePin(
    kind: 'kiosk-pin' | 'guest-pin',
    typeId: string,
    pin: string,
    label: string,
  ) {
    const wanted = pin.trim()
    if (!wanted) {
      setMessage('')
      setError('ENTER A PIN OR PRESS GENERATE')
      return
    }
    setBusy(`${typeId}-${kind}`)
    setMessage('')
    setError('')
    try {
      const res = await fetch(`/api/admin/parking/ftp/types/${typeId}/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, pin: wanted }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'COULD NOT SET THE PIN')
        return
      }
      if (kind === 'kiosk-pin') {
        setEventPinDraft('')
        setNewKioskPin({ typeId, pin: payload.pin })
      } else {
        setGuestPinDraft('')
        setNewGuestPin({ typeId, pin: payload.pin })
      }
      flash(`${label} SAVED`)
      setRevealedPins(null)
      await loadTypes()
    } catch {
      setError('COULD NOT SET THE PIN')
    } finally {
      setBusy('')
    }
  }

  async function revealPins(type: FtpType) {
    setBusy(`${type.id}-reveal`)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/types/${type.id}/pins?venueId=${encodeURIComponent(venueId)}`,
      )
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'COULD NOT REVEAL THE PINS')
        return
      }
      setRevealedPins({
        typeId: type.id,
        adminPin: payload.adminPin ?? null,
        kioskPin: payload.kioskPin ?? null,
        guestEntryPin: payload.guestEntryPin ?? null,
      })
    } catch {
      setError('COULD NOT REVEAL THE PINS')
    } finally {
      setBusy('')
    }
  }

  async function copyGuestUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      flash('CUSTOMER ENTRY LINK COPIED')
    } catch {
      setError('COPY FAILED — SELECT THE LINK MANUALLY')
    }
  }

  // ----- members -----

  function openNewMember() {
    setEditingMember(null)
    setMemberForm({
      ...EMPTY_MEMBER,
      parkingTypeId: memberTypes.find((type) => type.isActive)?.id ?? memberTypes[0]?.id ?? '',
    })
    setMemberOpen(true)
    setError('')
  }

  function openEditMember(member: FtpMember) {
    setEditingMember(member.id)
    setMemberForm(memberFormFrom(member))
    setMemberOpen(true)
    setError('')
  }

  async function saveMember() {
    setBusy('member-save')
    setMessage('')
    setError('')
    try {
      const res = await fetch(
        editingMember
          ? `/api/admin/parking/ftp/test-members/${editingMember}?venueId=${encodeURIComponent(venueId)}`
          : '/api/admin/parking/ftp/test-members',
        {
          method: editingMember ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId, ...memberForm }),
        },
      )
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'SAVE FAILED')
        return
      }
      flash(editingMember ? 'MEMBER SAVED' : 'MEMBER CREATED')
      setMemberOpen(false)
      await loadMembers()
    } catch {
      setError('SAVE FAILED')
    } finally {
      setBusy('')
    }
  }

  async function deleteMember(member: FtpMember) {
    if (!window.confirm(`DELETE MEMBER ${member.membershipNumber}?`)) return
    setBusy(member.id)
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/test-members/${member.id}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}))
        setError(payload.error || 'DELETE FAILED')
        return
      }
      flash('MEMBER DELETED')
      await loadMembers()
    } catch {
      setError('DELETE FAILED')
    } finally {
      setBusy('')
    }
  }

  async function removePlate(member: FtpMember, plateId: string, plate: string) {
    if (!window.confirm(`REMOVE PLATE ${plate} FROM ${member.membershipNumber}?`)) return
    setBusy(plateId)
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/test-members/${member.id}/plates/${plateId}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}))
        setError(payload.error || 'COULD NOT REMOVE THE PLATE')
        return
      }
      flash('PLATE REMOVED')
      await loadMembers()
    } catch {
      setError('COULD NOT REMOVE THE PLATE')
    } finally {
      setBusy('')
    }
  }

  // ----- plate log -----

  async function saveNote(claim: FtpClaim) {
    const note = noteDraft[claim.id] ?? ''
    setBusy(`${claim.id}-note`)
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/claims/${claim.id}?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note }),
        },
      )
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}))
        setError(payload.error || 'COULD NOT SAVE THE NOTE')
        return
      }
      flash('NOTE SAVED')
    } catch {
      setError('COULD NOT SAVE THE NOTE')
    } finally {
      setBusy('')
    }
  }

  function applyFilters() {
    setApplied(filters)
    setFilterNonce((value) => value + 1)
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    setSelected((current) => {
      if (current.size === claims.length) return new Set()
      return new Set(claims.map((claim) => claim.id))
    })
  }

  function downloadEvidence() {
    const ids =
      selected.size > 0
        ? [...selected]
        : claims.filter((claim) => claim.evidencePdfPath).map((claim) => claim.id)
    if (ids.length === 0) {
      setError('NO EVIDENCE PDFS IN THIS SELECTION')
      return
    }
    // pdf-download-ok: ftp evidence pack
    window.open(
      `/api/admin/parking/ftp/claims/evidence-pack?ids=${encodeURIComponent(
        ids.slice(0, 100).join(','),
      )}&venueId=${encodeURIComponent(venueId)}`,
      '_blank',
    )
  }

  // ----- health -----

  async function runHealth(typeId: string | null, mode: 'BROWSER' | 'FULL') {
    if (mode === 'FULL' && !window.confirm('FULL CHECK USES ONE REAL PARKING SLOT. CONTINUE?')) {
      return
    }
    setBusy(`health-${typeId ?? 'all'}-${mode}`)
    setMessage('')
    setError('')
    try {
      const res = await fetch('/api/admin/parking/ftp/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          ...(typeId ? { typeId } : {}),
          mode,
          confirm: mode === 'FULL' ? true : undefined,
        }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'CHECK FAILED')
        return
      }
      const results = (payload.results ?? []) as { typeName: string; ok: boolean; message: string }[]
      flash(
        results.length
          ? results.map((result) => `${result.typeName}: ${result.ok ? 'OK' : result.message}`).join(' · ')
          : 'CHECK COMPLETE',
      )
      await loadTypes()
    } catch {
      setError('CHECK FAILED')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="space-y-3" id="ftp-four-hour-panel">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['types', `PARKING TYPES (${types.length})`],
            ['log', `PLATE LOG (${claimTotal})`],
            ['health', 'HEALTH'],
          ] as [PanelTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`border px-3 py-1.5 font-mono text-2xs uppercase tracking-wider ${
              tab === id
                ? 'border-white bg-white text-black'
                : 'border-grey-mid text-grey-light'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : tab === 'types' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="font-mono text-xs text-grey-light">
              THE MEMBERSHIP NUMBER (OR OPTIONAL ADMIN PIN) SELECTS THE TYPE. A SHARED-PIN
              TYPE ASKS FOR ONE EVENT PIN INSTEAD. EACH TYPE HAS ITS OWN VPERMIT CLAIM URL,
              PLATE LOG, OPTIONAL DATE WINDOW AND SLOT POOL.
            </p>
            <Button size="sm" onClick={openNewType}>
              + ADD PARKING TYPE
            </Button>
          </div>

          {typeOpen && (
            <div className="border border-grey-mid p-4 space-y-3">
              <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                {editingType ? 'EDIT PARKING TYPE' : 'NEW PARKING TYPE'}
              </h3>
              <div className="grid gap-3 md:grid-cols-2">
                <Input
                  label="Name"
                  value={typeForm.name}
                  onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })}
                  placeholder="RAYC"
                />
                <Input
                  label="Window label (optional)"
                  value={typeForm.windowLabel}
                  onChange={(e) => setTypeForm({ ...typeForm, windowLabel: e.target.value })}
                  placeholder="4 HOURS"
                />
                <Input
                  label="Duration (minutes)"
                  type="number"
                  min="15"
                  max="1440"
                  value={typeForm.durationMinutes}
                  onChange={(e) => setTypeForm({ ...typeForm, durationMinutes: e.target.value })}
                />
                <Input
                  label="vPermit claim URL"
                  value={typeForm.claimUrl}
                  onChange={(e) => setTypeForm({ ...typeForm, claimUrl: e.target.value })}
                  placeholder="https://vpermit.com.au/tld/ClaimableEvents/Claim?code=…"
                />
                <Input
                  label="Contact name"
                  value={typeForm.contactName}
                  onChange={(e) => setTypeForm({ ...typeForm, contactName: e.target.value })}
                />
                <Input
                  label="Contact email"
                  type="email"
                  value={typeForm.contactEmail}
                  onChange={(e) => setTypeForm({ ...typeForm, contactEmail: e.target.value })}
                />
                <Input
                  label="Contact phone"
                  value={typeForm.contactPhone}
                  onChange={(e) => setTypeForm({ ...typeForm, contactPhone: e.target.value })}
                />
                <Input
                  label="Health check plate"
                  value={typeForm.healthPlate}
                  onChange={(e) => setTypeForm({ ...typeForm, healthPlate: e.target.value })}
                />
                <Select
                  label="Health check"
                  value={typeForm.healthCheckMode}
                  onChange={(e) => setTypeForm({ ...typeForm, healthCheckMode: e.target.value })}
                  options={[
                    { value: 'BROWSER', label: 'BROWSER (NO SLOT)' },
                    { value: 'FULL', label: 'FULL (USES A SLOT)' },
                    { value: 'OFF', label: 'OFF' },
                  ]}
                />
                <Input
                  label="Sort order"
                  type="number"
                  value={typeForm.sortOrder}
                  onChange={(e) => setTypeForm({ ...typeForm, sortOrder: e.target.value })}
                />
                <div className="flex flex-col gap-1">
                  <Input
                    label={
                      editingType
                        ? 'Admin PIN (leave blank to keep the current PIN)'
                        : 'Admin PIN (optional, 4–8 digits)'
                    }
                    value={typeForm.adminPin}
                    onChange={(e) => setTypeForm({ ...typeForm, adminPin: e.target.value })}
                    placeholder="4–8 DIGITS"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="GENERATE ADMIN PIN"
                    onClick={() => setTypeForm({ ...typeForm, adminPin: generateDigits(6) })}
                  >
                    GENERATE
                  </Button>
                  {editingType && editingTypeRow && (
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      ADMIN PIN{' '}
                      {editingTypeRow.adminPinSet
                        ? `••••${editingTypeRow.adminPinHint ?? ''}`
                        : 'NOT SET'}
                      {' · '}TYPE A NEW PIN OR PRESS GENERATE, THEN SAVE TYPE.
                    </p>
                  )}
                  {role === 'ADMIN' && editingType && editingTypeRow && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void revealPins(editingTypeRow)}
                        loading={busy === `${editingTypeRow.id}-reveal`}
                      >
                        REVEAL
                      </Button>
                      <PinValue
                        label="CURRENT ADMIN PIN"
                        value={
                          revealedPins?.typeId === editingTypeRow.id
                            ? revealedPins.adminPin
                            : null
                        }
                        set={editingTypeRow.adminPinSet}
                      />
                    </div>
                  )}
                </div>
                <Select
                  label="Entry mode"
                  value={typeForm.credentialMode}
                  onChange={(e) =>
                    setTypeForm({
                      ...typeForm,
                      credentialMode: e.target.value === 'PIN' ? 'PIN' : 'MEMBER',
                    })
                  }
                  options={[
                    { value: 'MEMBER', label: 'MEMBER NUMBER' },
                    { value: 'PIN', label: 'SHARED EVENT PIN' },
                  ]}
                />
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.logPlates}
                    onChange={(e) => setTypeForm({ ...typeForm, logPlates: e.target.checked })}
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">LOG PLATES</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.plateRemovalRequiresPin}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, plateRemovalRequiresPin: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    ADMIN PIN TO REMOVE PLATES
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.showOnKiosk}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, showOnKiosk: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">SHOW ON KIOSK</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.adminPinEnabled}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, adminPinEnabled: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    ALLOW ADMIN PIN
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.isActive}
                    onChange={(e) => setTypeForm({ ...typeForm, isActive: e.target.checked })}
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">ACTIVE</span>
                </label>
              </div>
              {typeForm.plateRemovalRequiresPin && !plateRemovalPinReady && (
                <p className="font-mono text-2xs uppercase text-warning">
                  SET AN ADMIN PIN AND ALLOW ADMIN PIN BEFORE REQUIRING IT FOR PLATE REMOVAL.
                </p>
              )}

              <div className="space-y-3 border border-grey-mid/60 p-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                  EVENT ENTRY · ONE-OFF WINDOW · SLOTS
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  SHARED PIN ASKS GUESTS FOR ONE EVENT PIN AND REJECTS MEMBERSHIP NUMBERS.
                  MEMBER NUMBER KEEPS THE NORMAL MEMBERSHIP FLOW.
                </p>
                {editingType && editingTypeRow && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    EVENT PIN{' '}
                    {editingTypeRow.kioskPinSet
                      ? `••••${editingTypeRow.kioskPinHint ?? ''}`
                      : 'NOT SET'}
                    {' · '}SEPARATE FROM THE CUSTOMER ENTRY LINK PIN
                  </p>
                )}
                {role === 'ADMIN' && editingType && editingTypeRow && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-[10rem] flex-1">
                        <Input
                          label="Event PIN (4–8 digits)"
                          value={eventPinDraft}
                          onChange={(e) => setEventPinDraft(e.target.value)}
                          placeholder="EVENT PIN"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label="GENERATE EVENT PIN"
                        onClick={() => setEventPinDraft(generateDigits(6))}
                      >
                        GENERATE
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          void saveTypePin(
                            'kiosk-pin',
                            editingTypeRow.id,
                            eventPinDraft,
                            'EVENT PIN',
                          )
                        }
                        loading={busy === `${editingTypeRow.id}-kiosk-pin`}
                      >
                        SAVE EVENT PIN
                      </Button>
                    </div>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      TYPE THE PIN THE EVENT GUESTS WILL USE, OR PRESS GENERATE AND COPY IT. ONLY
                      AN ADMIN CAN SET OR REVEAL IT.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void revealPins(editingTypeRow)}
                        loading={busy === `${editingTypeRow.id}-reveal`}
                      >
                        REVEAL
                      </Button>
                      <PinValue
                        label="CURRENT EVENT PIN"
                        value={
                          revealedPins?.typeId === editingTypeRow.id
                            ? revealedPins.kioskPin
                            : null
                        }
                        set={editingTypeRow.kioskPinSet}
                      />
                    </div>
                  </div>
                )}
                {typeForm.credentialMode === 'PIN' && !editingTypeRow?.kioskPinSet && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    SET THE EVENT PIN BEFORE THIS TYPE CAN USE SHARED PIN ENTRY.
                  </p>
                )}
                <div className="grid gap-3 md:grid-cols-2">
                  <Input
                    label="Available from (optional)"
                    type="date"
                    value={typeForm.availableFrom}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, availableFrom: e.target.value })
                    }
                  />
                  <Input
                    label="Available until (optional)"
                    type="date"
                    value={typeForm.availableUntil}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, availableUntil: e.target.value })
                    }
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setTypeForm({
                        ...typeForm,
                        availableFrom: todayKey(timezone),
                        availableUntil: todayKey(timezone),
                      })
                    }
                  >
                    OPEN TODAY
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setTypeForm({ ...typeForm, availableFrom: '', availableUntil: '' })
                    }
                  >
                    ALWAYS
                  </Button>
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  INCLUSIVE VENUE-LOCAL DATES. LEAVE BOTH BLANK FOR ALWAYS. OUTSIDE THE
                  WINDOW THE TYPE HIDES FROM THE KIOSK AND ITS CUSTOMER LINK.
                </p>
                <div className="w-40">
                  <Input
                    label="Type slots"
                    type="number"
                    min="1"
                    max="9999"
                    value={typeForm.slotLimit}
                    onChange={(e) => setTypeForm({ ...typeForm, slotLimit: e.target.value })}
                    placeholder="NO LIMIT"
                  />
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  ONE SHARED POOL PER TYPE: MEMBERS, EVENT PIN, ADMIN PIN AND CUSTOMER
                  LINKS ALL USE THE SAME SLOTS. A SLOT FREES AFTER{' '}
                  {typeForm.durationMinutes || DEFAULT_FTP_DURATION_MINUTES} MINUTES. SET
                  THE DURATION TO HOW LONG A CAR ACTUALLY STAYS.
                </p>
                {editingType && editingTypeRow && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    USAGE{' '}
                    {editingTypeRow.slotLimit == null
                      ? `${editingTypeRow.slotUsed} PARKED · NO APP LIMIT`
                      : editingTypeRow.slotFull
                        ? `FULL · ${editingTypeRow.slotUsed}/${editingTypeRow.slotLimit}`
                        : `${editingTypeRow.slotUsed}/${editingTypeRow.slotLimit} USED · ${editingTypeRow.slotRemaining ?? 0} LEFT`}
                    {editingTypeRow.slotNextFreeAt
                      ? ` · NEXT FREE ${formatDateTime(editingTypeRow.slotNextFreeAt, timezone)}`
                      : ''}
                  </p>
                )}
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                SHOW ON KIOSK OFF = HIDDEN FROM THE 4 HOUR TAB ON THE PUBLIC KIOSK. EVENT GUEST LINKS STILL WORK.
              </p>
              <div className="space-y-2 border border-grey-mid/60 p-3">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.useContactEmail}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, useContactEmail: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    USE THE CONTACT EMAIL FOR EVERY CLAIM
                  </span>
                </label>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  THE MEMBER EMAIL IS IGNORED. LEAVE THE CONTACT EMAIL BLANK TO SEND NO EMAIL.
                </p>
                {typeForm.useContactEmail && !typeForm.contactEmail.trim() && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    NO CONTACT EMAIL IS SET — CLAIMS WILL HAVE NO EMAIL.
                  </p>
                )}
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.useContactPhone}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, useContactPhone: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    USE THE CONTACT PHONE FOR EVERY CLAIM
                  </span>
                </label>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  THE MEMBER PHONE IS IGNORED. LEAVE THE CONTACT PHONE BLANK TO SEND NO PHONE.
                </p>
                {typeForm.useContactPhone && !typeForm.contactPhone.trim() && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    NO CONTACT PHONE IS SET — CLAIMS WILL HAVE NO PHONE.
                  </p>
                )}
              </div>
              <div className="space-y-3 border border-grey-mid/60 p-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                  CUSTOMER ENTRY LINK (EVENT GUESTS)
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  GUESTS SCAN THE LINK&apos;S QR CODE, ENTER THE SHARED PIN, THEN ENTER PLATES
                  ONE AFTER ANOTHER. EACH PLATE IS SUBMITTED TO THIS LINK&apos;S VPERMIT URL.
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeForm.guestEntryEnabled}
                    onChange={(e) =>
                      setTypeForm({ ...typeForm, guestEntryEnabled: e.target.checked })
                    }
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    SHOW THIS LINK ON CUSTOMER ENTRY
                  </span>
                </label>
                <Input
                  label="Link label (optional)"
                  value={typeForm.guestEntryLabel}
                  onChange={(e) => setTypeForm({ ...typeForm, guestEntryLabel: e.target.value })}
                  placeholder={typeForm.name || 'CUSTOMER ENTRY'}
                />
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={typeForm.guestPlateLimitEnabled}
                      onChange={(e) =>
                        setTypeForm({
                          ...typeForm,
                          guestPlateLimitEnabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-white"
                    />
                    <span className="font-mono text-xs uppercase text-white">
                      GUEST LINK SUB-LIMIT
                    </span>
                  </label>
                  {typeForm.guestPlateLimitEnabled && (
                    <div className="w-32">
                      <Input
                        label="Guest slots"
                        type="number"
                        min="1"
                        max="9999"
                        value={typeForm.guestPlateLimit}
                        onChange={(e) =>
                          setTypeForm({ ...typeForm, guestPlateLimit: e.target.value })
                        }
                      />
                    </div>
                  )}
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  OPTIONAL CAP FOR THE CUSTOMER ENTRY LINK ONLY. THE EFFECTIVE GUEST CAP IS
                  THE TIGHTER OF THIS SUB-LIMIT AND THE TYPE&apos;S SLOT POOL. A SLOT FREES
                  AFTER {typeForm.durationMinutes || DEFAULT_FTP_DURATION_MINUTES}{' '}
                  MINUTES. THE KIOSK SHOWS THE NEXT FREE TIME WHEN FULL.
                </p>
                {editingType &&
                  (() => {
                    const current = types.find((type) => type.id === editingType)
                    if (!current) return null
                    return (
                      <div className="space-y-2 border-t border-grey-mid/60 pt-3">
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          PIN {current.guestEntryPinSet ? `••••${current.guestEntryPinHint ?? ''}` : 'NOT SET'}
                          {' · '}
                          {current.guestFull
                            ? `FULL · ${current.guestUsed}/${current.guestLimit ?? current.guestUsed}`
                            : current.guestRemaining != null
                              ? `${current.guestRemaining} OF ${current.guestLimit ?? current.guestUsed} SLOTS LEFT`
                              : `${current.guestUsed} PLATES IN THE WINDOW`}
                          {current.guestFull && current.guestNextFreeAt
                            ? ` · NEXT FREE ${formatDateTime(current.guestNextFreeAt, timezone)}`
                            : ''}
                        </p>
                        {role === 'ADMIN' && (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-end gap-2">
                              <div className="min-w-[10rem] flex-1">
                                <Input
                                  label="Customer entry PIN (4–8 digits)"
                                  value={guestPinDraft}
                                  onChange={(e) => setGuestPinDraft(e.target.value)}
                                  placeholder="CUSTOMER PIN"
                                />
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label="GENERATE CUSTOMER PIN"
                                onClick={() => setGuestPinDraft(generateDigits(6))}
                              >
                                GENERATE
                              </Button>
                              <Button
                                size="sm"
                                onClick={() =>
                                  void saveTypePin(
                                    'guest-pin',
                                    current.id,
                                    guestPinDraft,
                                    'CUSTOMER ENTRY PIN',
                                  )
                                }
                                loading={busy === `${current.id}-guest-pin`}
                              >
                                SAVE PIN
                              </Button>
                            </div>
                            <p className="font-mono text-2xs uppercase text-grey-light">
                              SHARE THIS PIN WITH THE EVENT GUESTS. ONLY AN ADMIN CAN SET OR
                              REVEAL IT.
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void revealPins(current)}
                                loading={busy === `${current.id}-reveal`}
                              >
                                REVEAL
                              </Button>
                              <PinValue
                                label="CURRENT CUSTOMER PIN"
                                value={
                                  revealedPins?.typeId === current.id
                                    ? revealedPins.guestEntryPin
                                    : null
                                }
                                set={current.guestEntryPinSet}
                              />
                            </div>
                          </div>
                        )}
                        <div className="space-y-1">
                          <p className="break-all font-mono text-2xs text-white">
                            {current.guestEntryUrl}
                          </p>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void copyGuestUrl(current.guestEntryUrl)}
                          >
                            COPY CUSTOMER LINK
                          </Button>
                        </div>
                        {typeForm.guestEntryEnabled && !current.guestEntryPinSet && (
                          <p className="font-mono text-2xs uppercase text-warning">
                            SET THE CUSTOMER PIN BEFORE THIS LINK CAN BE USED.
                          </p>
                        )}
                      </div>
                    )
                  })()}
              </div>

              {typeForm.adminPinEnabled && !typeForm.adminPin && !editingType && (
                <p className="font-mono text-2xs uppercase text-warning">
                  TYPE AN ADMIN PIN TO ENABLE IT.
                </p>
              )}
              {typeForm.adminPinEnabled && !typeForm.adminPin && editingType && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  LEAVE BLANK TO KEEP THE CURRENT PIN.
                </p>
              )}
              {role === 'ADMIN' && editingType && editingTypeRow && (
                <div className="space-y-2 border border-grey-mid/60 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                      REVEAL PINS
                    </p>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void revealPins(editingTypeRow)}
                      loading={busy === `${editingTypeRow.id}-reveal`}
                    >
                      REVEAL
                    </Button>
                  </div>
                  {revealedPins?.typeId === editingTypeRow.id ? (
                    <div className="space-y-1">
                      <PinValue
                        label="ADMIN PIN"
                        value={revealedPins.adminPin}
                        set={editingTypeRow.adminPinSet}
                      />
                      <PinValue
                        label="EVENT PIN"
                        value={revealedPins.kioskPin}
                        set={editingTypeRow.kioskPinSet}
                      />
                      <PinValue
                        label="CUSTOMER PIN"
                        value={revealedPins.guestEntryPin}
                        set={editingTypeRow.guestEntryPinSet}
                      />
                    </div>
                  ) : (
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      REVEAL SHOWS THE CURRENT PIN. A PIN SET BEFORE THIS FEATURE SHOWS
                      SET A NEW PIN TO REVEAL — THE OLD PIN STILL WORKS.
                    </p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2 border-t border-grey-mid pt-3">
                <Button size="sm" onClick={() => void saveType()} loading={busy === 'type-save'}>
                  SAVE TYPE
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setTypeOpen(false)
                    setError('')
                  }}
                >
                  CANCEL
                </Button>
              </div>
            </div>
          )}

          {newGuestPin && (
            <div className="border border-success/50 bg-success/5 p-3 space-y-1">
              <p className="font-mono text-xs font-bold uppercase text-success">
                NEW CUSTOMER ENTRY PIN — SHOWN ONCE
              </p>
              <p className="font-mono text-2xl tracking-[0.3em] text-white">
                {newGuestPin.pin}
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                SHARE THIS PIN WITH THE EVENT GUESTS. WRITE IT DOWN.
              </p>
            </div>
          )}

          {newKioskPin && (
            <div className="border border-success/50 bg-success/5 p-3 space-y-1">
              <p className="font-mono text-xs font-bold uppercase text-success">
                NEW EVENT PIN — SHOWN ONCE
              </p>
              <p className="font-mono text-2xl tracking-[0.3em] text-white">
                {newKioskPin.pin}
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                GIVE THIS PIN TO THE EVENT GUESTS. IT ONLY OPENS A SHARED-PIN TYPE AND
                DOES NOT CHANGE THE CUSTOMER ENTRY LINK PIN.
              </p>
            </div>
          )}

          <div className="space-y-2">
            {types.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NO PARKING TYPES YET. ADD ONE TO SHOW THE 4 HOUR TAB.
              </p>
            ) : (
              types.map((type) => (
                <div key={type.id} className="border border-grey-mid p-3 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm text-white">
                        {type.name}
                        {type.windowLabel ? ` · ${type.windowLabel}` : ''}
                      </p>
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {type.memberCount} MEMBERS · {type.claimCount} CLAIMS ·{' '}
                        {type.logPlates ? 'PLATES LOGGED' : 'PLATES NOT LOGGED'}
                        {type.plateRemovalRequiresPin ? ' · PIN TO REMOVE' : ''}
                      </p>
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {type.claimUrl ?? 'NO CLAIM URL'}
                      </p>
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {describeParkingWindow(type, todayKey(timezone))}
                        {' · '}
                        {type.slotLimit == null
                          ? `${type.slotUsed} PARKED · NO APP LIMIT`
                          : type.slotFull
                            ? `FULL · ${type.slotUsed}/${type.slotLimit}`
                            : `${type.slotUsed}/${type.slotLimit} USED · ${type.slotRemaining ?? 0} LEFT`}
                        {type.slotNextFreeAt
                          ? ` · NEXT FREE ${formatDateTime(type.slotNextFreeAt, timezone)}`
                          : ''}
                      </p>
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {type.guestEntryEnabled
                          ? `CUSTOMER ENTRY ON · ${type.guestUsed} PLATES${
                              type.guestFull ? ` · FULL (NEXT ${type.guestNextFreeAt ? formatDateTime(type.guestNextFreeAt, timezone) : '—'})` : ''
                            }`
                          : 'CUSTOMER ENTRY OFF'}
                      </p>
                      {type.guestEntryEnabled && (
                        <button
                          type="button"
                          onClick={() => void copyGuestUrl(type.guestEntryUrl)}
                          className="mt-1 border border-grey-mid px-2 py-1 font-mono text-2xs uppercase tracking-wider text-white hover:border-white"
                        >
                          COPY CUSTOMER LINK
                        </button>
                      )}
                    </div>
                    <div className="shrink-0 text-right space-y-1">
                      <span
                        className={`inline-block border px-2 py-0.5 font-mono text-2xs uppercase ${
                          !type.isActive
                            ? 'border-grey-mid text-grey-light'
                            : type.lastCheckOk === false || type.pipelineCheckOk === false
                              ? 'border-danger/40 text-danger'
                              : 'border-success/40 text-success'
                        }`}
                      >
                        {!type.isActive
                          ? 'INACTIVE'
                          : type.lastCheckOk === false || type.pipelineCheckOk === false
                            ? 'HEALTH FAILED'
                            : type.lastCheckAt
                              ? 'HEALTH OK'
                              : 'NOT CHECKED'}
                      </span>
                      {!type.showOnKiosk && (
                        <span className="inline-block border border-grey-mid px-2 py-0.5 font-mono text-2xs uppercase text-grey-light">
                          HIDDEN FROM KIOSK
                        </span>
                      )}
                      {type.credentialMode === 'PIN' && (
                        <span className="inline-block border border-white/60 px-2 py-0.5 font-mono text-2xs uppercase text-white">
                          PIN ENTRY
                        </span>
                      )}
                      {parkingTypeWindowState(type, todayKey(timezone)) === 'OPEN' && (
                        <span className="inline-block border border-success/40 px-2 py-0.5 font-mono text-2xs uppercase text-success">
                          OPEN TODAY
                        </span>
                      )}
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {type.adminPinSet
                          ? `ADMIN PIN ${type.adminPinHint ? `�?��?�${type.adminPinHint}` : 'SET'}`
                          : 'NO ADMIN PIN'}
                      </p>
                      {type.credentialMode === 'PIN' && (
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          {type.kioskPinSet
                            ? `EVENT PIN ••••${type.kioskPinHint ?? ''}`
                            : 'NO EVENT PIN'}
                        </p>
                      )}
                    </div>
                  </div>
                  {type.lastCheckMessage && (
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      LAST CHECK: {type.lastCheckMessage}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" onClick={() => openEditType(type)}>
                      EDIT
                    </Button>
                    {role === 'ADMIN' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void revealPins(type)}
                        loading={busy === `${type.id}-reveal`}
                      >
                        REVEAL PINS
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void runHealth(type.id, 'BROWSER')}
                      loading={busy === `health-${type.id}-BROWSER`}
                    >
                      CHECK NOW
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void deleteType(type)}>
                      DELETE
                    </Button>
                  </div>
                  {role === 'ADMIN' && revealedPins?.typeId === type.id && (
                    <div className="space-y-1 border border-warning/40 bg-warning/5 p-2">
                      <PinValue label="ADMIN PIN" value={revealedPins.adminPin} set={type.adminPinSet} />
                      <PinValue label="EVENT PIN" value={revealedPins.kioskPin} set={type.kioskPinSet} />
                      <PinValue
                        label="CUSTOMER PIN"
                        value={revealedPins.guestEntryPin}
                        set={type.guestEntryPinSet}
                      />
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      ) : tab === 'members' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="space-y-1">
              <p className="font-mono text-xs text-grey-light">
                REAL MEMBERS — OPS → CUSTOMERS → PARKING MEMBERS IS THE CANONICAL LIST. PLATES
                ARE ADDED BY THE KIOSK ON THE FIRST CONFIRMED CLAIM.
              </p>
              <a
                href="/admin/ops?tab=customers&sub=parking"
                className="inline-block border border-grey-mid px-2 py-1 font-mono text-2xs uppercase tracking-wider text-white hover:border-white"
              >
                OPEN PARKING MEMBERS →
              </a>
            </div>
            <Button size="sm" onClick={openNewMember} disabled={memberTypes.length === 0}>
              + ADD MEMBER
            </Button>
          </div>

          {memberOpen && (
            <div className="border border-grey-mid p-4 space-y-3">
              <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                {editingMember ? 'EDIT MEMBER' : 'NEW MEMBER'}
              </h3>
              <div className="grid gap-3 md:grid-cols-2">
                <Input
                  label="Membership number (2–5 digits)"
                  value={memberForm.membershipNumber}
                  onChange={(e) => setMemberForm({ ...memberForm, membershipNumber: e.target.value })}
                />
                <Select
                  label="Parking type"
                  value={memberForm.parkingTypeId}
                  onChange={(e) => setMemberForm({ ...memberForm, parkingTypeId: e.target.value })}
                  options={memberTypes.map((type) => ({
                    value: type.id,
                    label: `${type.name}${type.isActive ? '' : ' (INACTIVE)'}`,
                  }))}
                />
                <Input
                  label="First name"
                  value={memberForm.firstName}
                  onChange={(e) => setMemberForm({ ...memberForm, firstName: e.target.value })}
                />
                <Input
                  label="Last name"
                  value={memberForm.lastName}
                  onChange={(e) => setMemberForm({ ...memberForm, lastName: e.target.value })}
                />
                <Input
                  label="Email"
                  type="email"
                  value={memberForm.email}
                  onChange={(e) => setMemberForm({ ...memberForm, email: e.target.value })}
                />
                <Input
                  label="Phone"
                  value={memberForm.phone}
                  onChange={(e) => setMemberForm({ ...memberForm, phone: e.target.value })}
                />
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={memberForm.isActive}
                    onChange={(e) => setMemberForm({ ...memberForm, isActive: e.target.checked })}
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">ACTIVE</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={memberForm.isTest}
                    onChange={(e) => setMemberForm({ ...memberForm, isTest: e.target.checked })}
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">TEST MEMBER</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-2 border-t border-grey-mid pt-3">
                <Button size="sm" onClick={() => void saveMember()} loading={busy === 'member-save'}>
                  SAVE MEMBER
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setMemberOpen(false)}>
                  CANCEL
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {members.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NO MEMBERS YET. ADD ONE TO USE THE MEMBERSHIP-NUMBER KIOSK FLOW.
              </p>
            ) : (
              members.map((member) => (
                <div key={member.id} className="border border-grey-mid p-3 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm text-white">
                        {member.membershipNumber} · {member.firstName} {member.lastName}
                      </p>
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        {member.parkingTypeName ?? 'NO TYPE'} · {member.email ?? 'NO EMAIL'} ·{' '}
                        {member.phone ?? 'NO PHONE'}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 border px-2 py-0.5 font-mono text-2xs uppercase ${
                        member.isActive
                          ? 'border-success/40 text-success'
                          : 'border-grey-mid text-grey-light'
                      }`}
                    >
                      {member.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                    {member.isTest && (
                      <span className="shrink-0 border border-warning/40 px-2 py-0.5 font-mono text-2xs uppercase text-warning">
                        TEST
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {member.plates.length === 0 ? (
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        NO PLATES YET — THE KIOSK WILL ADD ONE
                      </span>
                    ) : (
                      member.plates.map((plate) => (
                        <span
                          key={plate.id}
                          className="inline-flex items-center gap-2 border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white"
                        >
                          {plate.plate}
                          {plate.isDefault ? ' · DEFAULT' : ''}
                          <button
                            type="button"
                            onClick={() => void removePlate(member, plate.id, plate.plate)}
                            className="text-danger"
                            aria-label={`Remove plate ${plate.plate}`}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" onClick={() => openEditMember(member)}>
                      EDIT
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void deleteMember(member)}>
                      DELETE
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : tab === 'log' ? (
        <div className="space-y-3">
          <div className="grid gap-2 md:grid-cols-6">
            <Select
              label="Type"
              value={filters.typeId}
              onChange={(e) => setFilters({ ...filters, typeId: e.target.value })}
              options={[{ value: '', label: 'ALL TYPES' }, ...types.map((type) => ({ value: type.id, label: type.name }))]}
            />
            <Select
              label="Status"
              value={filters.status}
              onChange={(e) => setFilters({ ...filters, status: e.target.value })}
              options={[
                { value: '', label: 'ALL STATUSES' },
                { value: 'CONFIRMED', label: 'CONFIRMED' },
                { value: 'ALREADY_CLAIMED', label: 'ALREADY CLAIMED' },
                { value: 'FAILED', label: 'FAILED' },
                { value: 'CAPTCHA_BLOCKED', label: 'BLOCKED' },
                { value: 'EXHAUSTED', label: 'NO SLOTS' },
                { value: 'SLOT_LIMIT', label: 'SOFT LIMIT' },
                { value: 'MANUAL_CONFIRMED', label: 'MANUAL CONFIRMED' },
                { value: 'MANUAL_UNCONFIRMED', label: 'MANUAL NOT CONFIRMED' },
              ]}
            />
            <Input
              label="From"
              type="date"
              value={filters.from}
              onChange={(e) => setFilters({ ...filters, from: e.target.value })}
            />
            <Input
              label="To"
              type="date"
              value={filters.to}
              onChange={(e) => setFilters({ ...filters, to: e.target.value })}
            />
            <Input
              label="Plate"
              value={filters.plate}
              onChange={(e) => setFilters({ ...filters, plate: e.target.value })}
            />
            <div className="flex items-end">
              <Button size="sm" onClick={applyFilters} className="w-full">
                APPLY
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-t border-grey-mid pt-3">
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                // pdf-download-ok: csv export
                window.open(`/api/admin/parking/ftp/claims/export?${claimQuery}`, '_blank')
              }
            >
              ⬇ CSV
            </Button>
            <Button size="sm" variant="ghost" onClick={downloadEvidence}>
              ⬇ EVIDENCE PACK (PDF)
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void loadClaims()}>
              ↻ RELOAD
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light self-center">
              {claimTotal} ROWS · SELECTED {selected.size}
            </span>
          </div>

          {claims.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">
              NO CLAIMS MATCH THESE FILTERS.
            </p>
          ) : (
            <div className="overflow-x-auto border border-grey-mid">
              <table className="w-full text-left">
                <thead className="bg-grey-dark/40">
                  <tr className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                    <th className="p-2">
                      <input
                        type="checkbox"
                        checked={selected.size === claims.length && claims.length > 0}
                        onChange={toggleAll}
                        className="h-4 w-4 accent-white"
                        aria-label="Select all claims"
                      />
                    </th>
                    <th className="p-2">CLAIMED</th>
                    <th className="p-2">PLATE</th>
                    <th className="p-2">TYPE</th>
                    <th className="p-2">MEMBER / PIN</th>
                    <th className="p-2">STATUS</th>
                    <th className="p-2">VALIDITY</th>
                    <th className="p-2">EVIDENCE</th>
                    <th className="p-2">NOTE</th>
                  </tr>
                </thead>
                <tbody>
                  {claims.map((claim) => (
                    <tr key={claim.id} className="border-t border-grey-mid align-top">
                      <td className="p-2">
                        <input
                          type="checkbox"
                          checked={selected.has(claim.id)}
                          onChange={() => toggleSelected(claim.id)}
                          className="h-4 w-4 accent-white"
                          aria-label={`Select claim ${claim.id}`}
                        />
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        {formatDateTime(claim.createdAt, timezone)}
                      </td>
                      <td className="p-2 font-mono text-xs text-white">{claim.licensePlate ?? '—'}</td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        {claim.typeName}
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        {claim.credentialKind === 'ADMIN_PIN'
                          ? 'ADMIN PIN'
                          : claim.credentialKind === 'GUEST'
                            ? 'CUSTOMER ENTRY'
                            : claim.credentialKind === 'EVENT_PIN'
                              ? 'EVENT PIN'
                              : claim.membershipNumber ?? 'MEMBER'}
                        {claim.contactName ? ` · ${claim.contactName}` : ''}
                      </td>
                      <td className="p-2">
                        <span
                          className={`inline-block border px-2 py-0.5 font-mono text-2xs uppercase ${toneClass(
                            claim.status,
                          )}`}
                        >
                          {describeClaimStatus(claim.status)}
                        </span>
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        {claim.validFrom || claim.validUntil
                          ? `${claim.validFrom ?? '—'} → ${claim.validUntil ?? '—'}`
                          : '—'}
                      </td>
                      <td className="p-2">
                        <div className="flex flex-wrap gap-2">
                          {claim.evidencePdfPath && (
                            <button
                              type="button"
                              onClick={() => {
                                const downloadUrl = `/api/admin/parking/ftp/claims/${claim.id}/evidence?format=pdf&venueId=${encodeURIComponent(venueId)}`
                                setPdfTarget({
                                  url: inlinePdfUrl(downloadUrl),
                                  downloadUrl,
                                  filename: `Parking claim ${claim.licensePlate ?? claim.membershipNumber ?? claim.id}.pdf`,
                                  title: `PARKING CLAIM ${claim.licensePlate ?? claim.membershipNumber ?? claim.id}`,
                                })
                              }}
                              className="font-mono text-2xs uppercase text-white underline"
                            >
                              PDF
                            </button>
                          )}
                          {claim.evidenceImagePath && (
                            <a
                              href={`/api/admin/parking/ftp/claims/${claim.id}/evidence?format=png&venueId=${encodeURIComponent(venueId)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-mono text-2xs uppercase text-white underline"
                            >
                              IMG
                            </a>
                          )}
                          {!claim.evidencePdfPath && !claim.evidenceImagePath && (
                            <span className="font-mono text-2xs uppercase text-grey-light">—</span>
                          )}
                        </div>
                      </td>
                      <td className="p-2">
                        <div className="flex gap-1">
                          <input
                            value={noteDraft[claim.id] ?? ''}
                            onChange={(e) =>
                              setNoteDraft((current) => ({
                                ...current,
                                [claim.id]: e.target.value,
                              }))
                            }
                            className="w-40 border border-grey-mid bg-black px-2 py-1 font-mono text-2xs text-white outline-none focus:border-white"
                            placeholder="NOTE"
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void saveNote(claim)}
                            loading={busy === `${claim.id}-note`}
                          >
                            SAVE
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="font-mono text-xs text-grey-light">
            BROWSER CHECKS LOAD THE CLAIM PAGE (NO SLOT). FULL CHECKS SUBMIT A REAL TEST CLAIM AND
            USE ONE SLOT. THE CLAIM PIPELINE RUNS EVERY 5 MINUTES AND CHECKS THE APP&apos;S OWN CLAIM
            SAVE PATH — IT NEVER CALLS VPERMIT OR USES A SLOT.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void runHealth(null, 'BROWSER')}
              loading={busy === 'health-all-BROWSER'}
            >
              CHECK ALL (BROWSER)
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => void runHealth(null, 'FULL')}
              loading={busy === 'health-all-FULL'}
            >
              CHECK ALL (FULL — USES SLOTS)
            </Button>
          </div>
          <div className="space-y-2">
            {types.map((type) => (
              <div key={type.id} className="border border-grey-mid p-3 space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-mono text-sm text-white">{type.name}</p>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {type.lastCheckAt
                        ? `LAST CHECK ${formatDateTime(type.lastCheckAt, timezone)}`
                        : 'NEVER CHECKED'}
                      {type.lastCheckMessage ? ` · ${type.lastCheckMessage}` : ''}
                    </p>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      CLAIM PIPELINE{' '}
                      {type.pipelineCheckAt
                        ? `${type.pipelineCheckOk === true ? 'OK' : 'FAILED'} · ${formatDateTime(
                            type.pipelineCheckAt,
                            timezone,
                          )}${type.pipelineCheckMessage ? ` · ${type.pipelineCheckMessage}` : ''}`
                        : 'NOT RUN YET'}
                    </p>
                  </div>
                  <span
                    className={`border px-2 py-0.5 font-mono text-2xs uppercase ${
                      type.lastCheckOk === true
                        ? 'border-success/40 text-success'
                        : type.lastCheckOk === false
                          ? 'border-danger/40 text-danger'
                          : 'border-grey-mid text-grey-light'
                    }`}
                  >
                    {type.lastCheckOk === true ? 'OK' : type.lastCheckOk === false ? 'FAILED' : 'UNKNOWN'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void runHealth(type.id, 'BROWSER')}
                    loading={busy === `health-${type.id}-BROWSER`}
                  >
                    BROWSER CHECK
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void runHealth(type.id, 'FULL')}
                    loading={busy === `health-${type.id}-FULL`}
                  >
                    FULL CHECK (USES A SLOT)
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(message || error) && (
        <div className="border-t border-grey-mid pt-2">
          {message && <p className="font-mono text-xs text-success">{message}</p>}
          {error && <p className="font-mono text-xs text-danger">{error}</p>}
        </div>
      )}

      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
    </div>
  )
}
