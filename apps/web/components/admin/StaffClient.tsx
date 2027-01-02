'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { StaffGuidesModal } from '@/components/admin/StaffGuidesModal'
import { StaffEditModal } from '@/components/admin/StaffEditModal'
import { StaffBulkEditModal } from '@/components/admin/StaffBulkEditModal'
import { StaffSummaryModal } from '@/components/admin/StaffSummaryModal'
import { StaffLicencesModal } from '@/components/admin/StaffLicencesModal'
import { AccessRolesPanel } from '@/components/admin/AccessRolesPanel'
import { WorkerProfilesPanel } from '@/components/admin/WorkerProfilesPanel'
import { InUseBlockersModal } from '@/components/ui/InUseBlockersModal'
import { getActiveVenueId } from '@/lib/active-venue'
import { generateStaffPin } from '@/lib/secret-codes'
import { normaliseWorkProfile, WORK_PROFILE_LABELS, workProfileBadgeLabel } from '@/lib/staff-profile'
import { nearestIndex, type Rect } from '@/lib/reorder'
import { moveItem } from '@/lib/array'
import { collectPositions, groupByPosition as groupStaffByPosition, insertSubset, reorderSubset } from '@/lib/staff-groups'
import { formatDateDMY } from '@/lib/date-nav'
import { summariseStaffBlockers, type StaffBlocker } from '@/lib/staff-usage'

interface StaffMember {
  id: string
  firstName: string
  lastName: string
  email: string | null
  workProfile?: string | null
  accessRoleByVenue?: { venueId: string; roleId: string; roleName?: string | null }[]
  workerProfileByVenue?: { venueId: string; profileId: string; profileName?: string | null }[]
  venueId: string
  departmentId: string | null
  isActive: boolean
  profilePhotoUrl: string | null
  phone?: string | null
  contactEmail?: string | null
  address?: string | null
  emergencyContactName?: string | null
  emergencyContactPhone?: string | null
  emergencyContactRelationship?: string | null
  hourlyRate: number | null
  payHidden?: boolean
  canViewHiddenPay?: boolean
  employmentType: string | null
  minHoursPerWeek: number | null
  wantedHoursPerWeek: number | null
  targetHoursPerWeek: number | null
  taxCode: string | null
  kiwiSaverRate: number | null
  studentLoan: boolean
  swiftPosId: string | null
  myHrId: string | null
  loadedReportsId: string | null
  sortOrder?: number | null
  venue: { id: string; name: string }
  department: { id: string; name: string } | null
  sections: { sectionId: string }[]
  positions: {
    positionId: string
    hourlyRate: number | null
    position: { id: string; name: string; hourlyRate: number | null; colour?: string | null }
  }[]
  pinSet?: boolean
  staffVenues?: { venueId: string; venue?: { id: string; name: string } }[]
  /** Home venue for a shared staff member (#423). */
  homeVenueId?: string | null
  shared?: boolean
  /** Set on soft-deleted rows listed by SHOW DELETED (#485). */
  deletedAt?: string | null
}

interface Venue { id: string; name: string }
interface Department { id: string; name: string; venueId: string }
interface Section { id: string; name: string; venueId: string; departmentId: string }
interface Position {
  id: string
  name: string
  venueId: string
  departmentId: string | null
  departmentIds: string[]
  hourlyRate: number | null
  colour?: string | null
  sortOrder?: number | null
}

interface AccessRoleOption { id: string; venueId: string; name: string }
interface WorkerProfileOption { id: string; venueId: string; name: string }

interface FormState {
  firstName: string
  lastName: string
  pin: string
  email: string
  password: string
  workProfile: string
  accessRoleByVenue: Record<string, string>
  workerProfileByVenue: Record<string, string>
  venueId: string
  sharedVenueIds: string[]
  departmentId: string
  hourlyRate: string
  payHidden: boolean
  employmentType: string
  minHoursPerWeek: string
  wantedHoursPerWeek: string
  targetHoursPerWeek: string
  taxCode: string
  kiwiSaverRate: string
  studentLoan: boolean
  swiftPosId: string
  myHrId: string
  loadedReportsId: string
  phone: string
  contactEmail: string
  address: string
  emergencyContactName: string
  emergencyContactPhone: string
  emergencyContactRelationship: string
  sectionIds: string[]
  positionIds: string[]
  /** positionId → rate override string ('' = use the role default / base). */
  positionRates: Record<string, string>
}

const EMPTY_FORM: FormState = {
  firstName: '',
  lastName: '',
  pin: '',
  email: '',
  password: '',
  workProfile: 'OPERATIONAL',
  accessRoleByVenue: {},
  workerProfileByVenue: {},
  venueId: '',
  sharedVenueIds: [],
  departmentId: '',
  hourlyRate: '',
  payHidden: false,
  employmentType: '',
  minHoursPerWeek: '',
  wantedHoursPerWeek: '',
  targetHoursPerWeek: '',
  taxCode: '',
  kiwiSaverRate: '',
  studentLoan: false,
  swiftPosId: '',
  myHrId: '',
  loadedReportsId: '',
  phone: '',
  contactEmail: '',
  address: '',
  emergencyContactName: '',
  emergencyContactPhone: '',
  emergencyContactRelationship: '',
  sectionIds: [],
  positionIds: [],
  positionRates: {},
}

const TAX_CODE_OPTIONS = ['M', 'M SL', 'S', 'S SL', 'SB', 'SB SL', 'SH', 'SH SL', 'ST', 'ST SL', 'CAE', 'CAE SL'].map((c) => ({ value: c, label: c }))

const KIWISAVER_OPTIONS = [
  { value: '', label: 'NOT ENROLLED' },
  { value: '3', label: '3%' },
  { value: '4', label: '4%' },
  { value: '6', label: '6%' },
  { value: '8', label: '8%' },
  { value: '10', label: '10%' },
]

const WORK_PROFILE_OPTIONS = [
  { value: 'OPERATIONAL', label: WORK_PROFILE_LABELS.OPERATIONAL },
  { value: 'ADMIN_ONLY', label: WORK_PROFILE_LABELS.ADMIN_ONLY },
]

type ProfileFilter = 'ALL' | 'OPERATIONAL' | 'ADMIN_ONLY'
const PROFILE_FILTERS: { value: ProfileFilter; label: string }[] = [
  { value: 'ALL', label: 'ALL' },
  { value: 'OPERATIONAL', label: 'OPERATIONAL' },
  { value: 'ADMIN_ONLY', label: 'ADMIN ACCESS' },
]

// #632/#631: every operational person (including admins) groups by their
// highest-ranked held position. #631: ADMIN access accounts can hold positions
// too, so only the not-rostered ADMIN_ONLY work profile stays in NO POSITION.
function staffPositionIds(s: StaffMember): string[] {
  if (normaliseWorkProfile(s.workProfile) === 'ADMIN_ONLY') return []
  return (s.positions ?? []).map((p) => p.positionId)
}

export function StaffClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canViewLicences = false,
  canEditLicences = false,
  canManageWorkerProfiles = false,
  canViewHiddenPay,
  canViewContacts = false,
  canEditContacts: canEditContactsProp = false,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  canViewLicences?: boolean
  canEditLicences?: boolean
  canManageWorkerProfiles?: boolean
  /** A viewer granted team.payroll.viewhidden (#453/#631). */
  canViewHiddenPay?: boolean
  /** A viewer granted team.staff.contacts (#665). */
  canViewContacts?: boolean
  /** A viewer granted team.staff.contacts AND team.staff.edit (#665). */
  canEditContacts?: boolean
}) {
  const canEditContacts = canViewContacts && canEditContactsProp
  const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const canManageRow = (s: StaffMember) =>
    Boolean(activeVenueId) && !s.shared && s.venueId === activeVenueId
  const [search, setSearch] = useState('')
  const [staff, setStaff] = useState<StaffMember[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [positions, setPositions] = useState<Position[]>([])
  const [accessRoles, setAccessRoles] = useState<AccessRoleOption[]>([])
  const [workerProfiles, setWorkerProfiles] = useState<WorkerProfileOption[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [guidesFor, setGuidesFor] = useState<StaffMember | null>(null)
  const [licencesFor, setLicencesFor] = useState<StaffMember | null>(null)
  const [summaryFor, setSummaryFor] = useState<StaffMember | null>(null)
  const [rolesOpen, setRolesOpen] = useState(false)
  const [workerProfilesOpen, setWorkerProfilesOpen] = useState(false)
  const [editing, setEditing] = useState<StaffMember | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // #454: a 409 email clash for an ADMIN carries the existing record so the
  // create modal can jump straight to editing it (add the venue there).
  const [existingStaff, setExistingStaff] = useState<{
    id: string
    name: string
    venueId: string
    venueName: string | null
  } | null>(null)
  const [existingEditId, setExistingEditId] = useState<string | null>(null)
  const [revealedPin, setRevealedPin] = useState('')
  const [generatedPin, setGeneratedPin] = useState('')
  const [revealBusy, setRevealBusy] = useState(false)
  const [profileFilter, setProfileFilter] = useState<ProfileFilter>('ALL')
  // #485: SHOW DELETED — soft-deleted staff + restore / permanent delete.
  const [showDeleted, setShowDeleted] = useState(false)
  const [deletedStaff, setDeletedStaff] = useState<StaffMember[]>([])
  const [deletedError, setDeletedError] = useState('')
  const [deletedBusyId, setDeletedBusyId] = useState<string | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<StaffMember | null>(null)
  const [purging, setPurging] = useState(false)
  const [blockersFor, setBlockersFor] = useState<{ name: string; blockers: StaffBlocker[] } | null>(null)
  const [reorderError, setReorderError] = useState('')
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const [groupByPosition, setGroupByPosition] = useState(true)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkOpen, setBulkOpen] = useState(false)
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null)
  const [overGroup, setOverGroup] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())
  const rowDragRef = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const overRowRef = useRef<string | null>(null)
  const reorderBusyRef = useRef(false)
  const groupHeaderRefs = useRef(new Map<string, HTMLElement>())
  const groupDragRef = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null)
  const overGroupRef = useRef<string | null>(null)

  const isAdmin = role === 'ADMIN' || canManageWorkerProfiles === true
  const searchQuery = search.trim().toLowerCase()
  const matchesSearch = (s: StaffMember) => {
    if (!searchQuery) return true
    const haystack = [
      `${s.firstName} ${s.lastName}`,
      s.email,
      s.phone,
      s.contactEmail,
      s.emergencyContactName,
      s.emergencyContactPhone,
    ]
    return haystack.some((value) => (value ?? '').toLowerCase().includes(searchQuery))
  }
  const visibleStaff = staff.filter(
    (s) =>
      (profileFilter === 'ALL' ? true : normaliseWorkProfile(s.workProfile) === profileFilter) &&
      matchesSearch(s),
  )
  // Reuse GET /api/admin/positions (already ordered by sortOrder + colour); a
  // restricted manager without that payload still groups from staff rows.
  const groupPositions = positions.length > 0
    ? positions
    : collectPositions(staff, (s) => (s.positions ?? []).map((p) => p.position))
  const visibleGroups = groupStaffByPosition(visibleStaff, groupPositions, staffPositionIds)
  const visibleGroupKeys = visibleGroups.filter((g) => g.positionId).map((g) => g.key)
  const canReorderGroups =
    Boolean(getActiveVenueId(role, sessionVenueId, defaultVenueId)) && positions.length > 0
  const renderedStaff = groupByPosition ? visibleGroups.flatMap((g) => g.items) : visibleStaff
  const selectableVisibleIds = visibleStaff.filter(canManageRow).map((s) => s.id)
  const selectableVisibleKey = selectableVisibleIds.join(',')
  const allVisibleSelected =
    selectableVisibleIds.length > 0 && selectableVisibleIds.every((id) => selectedIds.has(id))
  const someVisibleSelected = selectableVisibleIds.some((id) => selectedIds.has(id))
  const selectedStaff = staff.filter((s) => selectedIds.has(s.id))

  // Prune selection to visible, editable rows when search/filter/load changes.
  useEffect(() => {
    const allowed = new Set(selectableVisibleKey ? selectableVisibleKey.split(',') : [])
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (allowed.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [selectableVisibleKey])

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function setSelectionFor(ids: string[], select: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (select) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  function toggleSelectAllVisible() {
    setSelectionFor(selectableVisibleIds, !allVisibleSelected)
  }

  function toggleGroupSelection(ids: string[]) {
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id))
    setSelectionFor(ids, !allSelected)
  }

  async function load() {
    const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
    const venueParam = isAdmin && activeVenueId ? `?venueId=${encodeURIComponent(activeVenueId)}` : ''
    const [sR, vR, dR, secR, pR, rR, wpR] = await Promise.all([
      fetch(`/api/admin/staff${venueParam}`),
      fetch('/api/admin/venues'),
      fetch('/api/admin/departments'),
      fetch('/api/admin/sections'),
      fetch(`/api/admin/positions${venueParam}`),
      fetch('/api/admin/access-roles').catch(() => null),
      fetch('/api/admin/worker-profiles').catch(() => null),
    ])
    const [staffData, venueData, deptData, sectionData, positionData] = await Promise.all([sR.json(), vR.json(), dR.json(), secR.json(), pR.json()])
    const roleData = rR && rR.ok ? await rR.json().catch(() => []) : []
    const profileData = wpR && wpR.ok ? await wpR.json().catch(() => []) : []
    setStaff(staffData)
    setVenues(venueData)
    setDepartments(deptData)
    setSections(sectionData)
    setPositions(Array.isArray(positionData) ? positionData : [])
    setAccessRoles(Array.isArray(roleData) ? roleData : [])
    setWorkerProfiles(Array.isArray(profileData) ? profileData : [])
    setLoading(false)
  }

  function deletedStaffUrl() {
    const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
    const venuePart = isAdmin && activeVenueId ? `venueId=${encodeURIComponent(activeVenueId)}&` : ''
    return `/api/admin/staff?${venuePart}deleted=1`
  }

  async function loadDeleted() {
    try {
      const r = await fetch(deletedStaffUrl())
      const data = await r.json().catch(() => null)
      if (!r.ok) {
        setDeletedError((data?.error ?? 'COULD NOT LOAD DELETED STAFF').toUpperCase())
        setDeletedStaff([])
        return
      }
      setDeletedStaff(Array.isArray(data) ? data : [])
    } catch {
      setDeletedError('COULD NOT LOAD DELETED STAFF')
      setDeletedStaff([])
    }
  }

  function toggleShowDeleted() {
    if (showDeleted) {
      setShowDeleted(false)
      setDeletedError('')
      setDeletedStaff([])
    } else {
      setShowDeleted(true)
      setDeletedError('')
      void loadDeleted()
    }
  }

  async function restoreStaff(s: StaffMember) {
    if (!confirm(`RESTORE ${s.firstName} ${s.lastName} AS INACTIVE?`)) return
    setDeletedError('')
    setDeletedBusyId(s.id)
    try {
      const r = await fetch(`/api/admin/staff/${s.id}/restore`, { method: 'POST' })
      if (!r.ok) {
        const data = await r.json().catch(() => ({}))
        setDeletedError((data.error ?? 'COULD NOT RESTORE STAFF').toUpperCase())
        return
      }
      await Promise.all([load(), loadDeleted()])
    } catch {
      setDeletedError('COULD NOT RESTORE STAFF')
    } finally {
      setDeletedBusyId(null)
    }
  }

  function openPurge(s: StaffMember) {
    setDeletedError('')
    setPurgeTarget(s)
  }

  async function purgeStaff() {
    if (!purgeTarget) return
    setPurging(true)
    setDeletedError('')
    try {
      const r = await fetch(`/api/admin/staff/${purgeTarget.id}?permanent=1`, { method: 'DELETE' })
      if (!r.ok) {
        const data = await r.json().catch(() => ({}))
        if (r.status === 409 && Array.isArray(data?.blockers) && data.blockers.length > 0) {
          const name = `${purgeTarget.firstName} ${purgeTarget.lastName}`
          setPurgeTarget(null)
          setBlockersFor({ name, blockers: data.blockers as StaffBlocker[] })
          return
        }
        setDeletedError((data.error ?? 'COULD NOT DELETE STAFF').toUpperCase())
        return
      }
      setPurgeTarget(null)
      await Promise.all([load(), loadDeleted()])
    } catch {
      setDeletedError('COULD NOT DELETE STAFF')
    } finally {
      setPurging(false)
    }
  }

  useEffect(() => { load() }, [])

  function collectRowRects(): Rect[] {
    return renderedStaff
      .map((s) => rowRefs.current.get(s.id))
      .filter((el): el is HTMLTableRowElement => !!el)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      })
  }

  function onRowPointerDown(e: React.PointerEvent, id: string) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // One optimistic reorder at a time so an in-flight POST cannot race.
    if (reorderBusyRef.current) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    rowDragRef.current = { id, x: e.clientX, y: e.clientY, moved: false }
    setDraggingId(id)
    setReorderError('')
  }

  function onRowPointerMove(e: React.PointerEvent) {
    const drag = rowDragRef.current
    if (!drag) return
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true
    if (!drag.moved) return
    const idx = nearestIndex(collectRowRects(), e.clientX, e.clientY)
    const target = idx == null ? null : renderedStaff[idx]?.id ?? null
    overRowRef.current = target
    setOverId(target)
  }

  function onRowPointerUp() {
    const drag = rowDragRef.current
    rowDragRef.current = null
    setDraggingId(null)
    const target = overRowRef.current
    overRowRef.current = null
    setOverId(null)
    if (!drag || !drag.moved || !target || target === drag.id) return
    applyStaffOrder(drag.id, target)
  }

  function onRowPointerCancel() {
    rowDragRef.current = null
    overRowRef.current = null
    setDraggingId(null)
    setOverId(null)
  }

  // Move one staff row over another. Hidden rows (profile filter) keep their
  // slots via `insertSubset`; the full order is persisted on `Staff.sortOrder`.
  // In grouped mode a drag only reorders inside the person's position group —
  // crossing a group is a no-op so assignment never changes.
  function applyStaffOrder(fromId: string, toId: string) {
    let visibleBefore = visibleStaff.map((s) => s.id)
    if (groupByPosition) {
      const group = visibleGroups.find((g) => g.items.some((s) => s.id === fromId))
      if (!group || !group.items.some((s) => s.id === toId)) return
      visibleBefore = group.items.map((s) => s.id)
    }
    const fullBefore = staff.map((s) => s.id)
    const fullAfter = reorderSubset(fullBefore, visibleBefore, fromId, toId)
    if (fullAfter === fullBefore) return
    const byId = new Map(staff.map((s) => [s.id, s]))
    const next = fullAfter.map((id) => byId.get(id)).filter((s): s is StaffMember => !!s)
    const prev = staff
    setStaff(next)
    reorderBusyRef.current = true
    const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
    void fetch('/api/admin/staff/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId: activeVenueId || undefined, order: fullAfter }),
    })
      .then(async (r) => {
        if (r.ok) return
        setStaff(prev)
        const d = await r.json().catch(() => ({}))
        setReorderError((d.error ?? 'COULD NOT REORDER STAFF').toUpperCase())
      })
      .catch(() => {
        setStaff(prev)
        setReorderError('COULD NOT REORDER STAFF')
      })
      .finally(() => {
        reorderBusyRef.current = false
      })
  }

  function collectGroupRects(): Rect[] {
    return visibleGroupKeys
      .map((k) => groupHeaderRefs.current.get(k))
      .filter((el): el is HTMLElement => !!el)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      })
  }

  function onGroupPointerDown(e: React.PointerEvent, key: string) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (!canReorderGroups) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    groupDragRef.current = { key, x: e.clientX, y: e.clientY, moved: false }
    setDraggingGroup(key)
    setReorderError('')
  }

  function onGroupPointerMove(e: React.PointerEvent) {
    const drag = groupDragRef.current
    if (!drag) return
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true
    if (!drag.moved) return
    const idx = nearestIndex(collectGroupRects(), e.clientX, e.clientY)
    const key = idx == null ? null : visibleGroupKeys[idx] ?? null
    overGroupRef.current = key
    setOverGroup(key)
  }

  function onGroupPointerUp() {
    const drag = groupDragRef.current
    groupDragRef.current = null
    setDraggingGroup(null)
    const target = overGroupRef.current
    overGroupRef.current = null
    setOverGroup(null)
    if (!drag || !drag.moved || !target || target === drag.key) return
    applyGroupOrder(drag.key, target)
  }

  function onGroupPointerCancel() {
    groupDragRef.current = null
    overGroupRef.current = null
    setDraggingGroup(null)
    setOverGroup(null)
  }

  // Move one visible position group over another and persist the full position
  // order on `Position.sortOrder` (empty/hidden positions keep their slots).
  function applyGroupOrder(fromKey: string, toKey: string) {
    const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
    if (!activeVenueId) return
    const visibleBefore = positions.filter((p) => visibleGroupKeys.includes(p.id)).map((p) => p.id)
    const fi = visibleBefore.indexOf(fromKey)
    const ti = visibleBefore.indexOf(toKey)
    if (fi < 0 || ti < 0 || fi === ti) return
    const visibleAfter = moveItem(visibleBefore, fi, ti)
    const fullOrder = insertSubset(positions.map((p) => p.id), visibleBefore, visibleAfter)
    const byId = new Map(positions.map((p) => [p.id, p]))
    const next = fullOrder.map((id) => byId.get(id)).filter((p): p is Position => !!p)
    const prev = positions
    setPositions(next)
    void fetch('/api/admin/positions/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId: activeVenueId, order: fullOrder }),
    })
      .then(async (r) => {
        if (r.ok) return
        setPositions(prev)
        const d = await r.json().catch(() => ({}))
        setReorderError((d.error ?? 'COULD NOT REORDER THE GROUPS').toUpperCase())
      })
      .catch(() => {
        setPositions(prev)
        setReorderError('COULD NOT REORDER THE GROUPS')
      })
  }

  function openCreate() {
    const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
    if (!activeVenueId) return
    setEditing(null)
    setForm({ ...EMPTY_FORM, venueId: activeVenueId })
    setError('')
    setExistingStaff(null)
    setRevealedPin('')
    setGeneratedPin('')
    setModalOpen(true)
  }

  function openEdit(s: StaffMember) {
    setEditing(s)
    setForm({
      firstName: s.firstName,
      lastName: s.lastName,
      pin: '',
      email: s.email ?? '',
      password: '',
      workProfile: normaliseWorkProfile(s.workProfile),
      accessRoleByVenue: Object.fromEntries(
        (s.accessRoleByVenue ?? []).map((x) => [x.venueId, x.roleId]),
      ),
      workerProfileByVenue: Object.fromEntries(
        (s.workerProfileByVenue ?? []).map((x) => [x.venueId, x.profileId]),
      ),
      venueId: s.venueId,
      sharedVenueIds: (s.staffVenues ?? []).map((v) => v.venueId).filter((id) => id !== s.venueId),
      departmentId: s.departmentId ?? '',
      swiftPosId: s.swiftPosId ?? '',
      myHrId: s.myHrId ?? '',
      loadedReportsId: s.loadedReportsId ?? '',
      phone: s.phone ?? '',
      contactEmail: s.contactEmail ?? '',
      address: s.address ?? '',
      emergencyContactName: s.emergencyContactName ?? '',
      emergencyContactPhone: s.emergencyContactPhone ?? '',
      emergencyContactRelationship: s.emergencyContactRelationship ?? '',
      hourlyRate: s.hourlyRate != null ? String(s.hourlyRate) : '',
      payHidden: s.payHidden === true,
      employmentType: s.employmentType ?? '',
      minHoursPerWeek: s.minHoursPerWeek != null ? String(s.minHoursPerWeek) : '',
      wantedHoursPerWeek: s.wantedHoursPerWeek != null ? String(s.wantedHoursPerWeek) : '',
      targetHoursPerWeek: s.targetHoursPerWeek != null ? String(s.targetHoursPerWeek) : '',
      taxCode: s.taxCode ?? '',
      kiwiSaverRate: s.kiwiSaverRate != null ? String(s.kiwiSaverRate) : '',
      studentLoan: s.studentLoan ?? false,
      sectionIds: (s.sections ?? []).map((x) => x.sectionId),
      positionIds: (s.positions ?? []).map((x) => x.positionId),
      // Only an explicit per-role override is shown; the role default stays a placeholder.
      positionRates: Object.fromEntries(
        (s.positions ?? [])
          .filter((x) => x.hourlyRate != null)
          .map((x) => [x.positionId, String(x.hourlyRate)]),
      ),
    })
    setError('')
    setExistingStaff(null)
    setRevealedPin('')
    setGeneratedPin('')
    setModalOpen(true)
  }

  async function revealPin(staffId: string) {
    setRevealBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/staff/${staffId}/pin`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT REVEAL THE PIN')
        return
      }
      setRevealedPin(body.pin)
    } catch {
      setError('COULD NOT REVEAL THE PIN')
    } finally {
      setRevealBusy(false)
    }
  }

  async function handleSave() {
    const formVenues = [form.venueId, ...form.sharedVenueIds.filter((id) => id !== form.venueId)]
    const hasAccessRole = formVenues.some((venueId) => Boolean(form.accessRoleByVenue[venueId]))
    const hasWorkerProfile = formVenues.some((venueId) => Boolean(form.workerProfileByVenue[venueId]))
    const isAdminAccess = form.workProfile === 'ADMIN_ONLY'

    if (!form.firstName.trim() || !form.lastName.trim() || !form.venueId) {
      setError('FIRST NAME, LAST NAME AND VENUE ARE REQUIRED')
      return
    }
    if (hasAccessRole) {
      if (!form.email.trim()) {
        setError('EMAIL IS REQUIRED FOR AN ACCESS ROLE')
        return
      }
      if (!editing && form.password.length < 8) {
        setError('PASSWORD (MIN 8 CHARS) IS REQUIRED FOR AN ACCESS ROLE')
        return
      }
      if (form.password && form.password.length < 8) {
        setError('PASSWORD MUST BE AT LEAST 8 CHARACTERS')
        return
      }
    } else if (!editing && !form.pin) {
      setError('PIN IS REQUIRED FOR FLOOR STAFF')
      return
    }
    if (hasWorkerProfile && !hasAccessRole && !editing && !form.pin) {
      setError('PIN IS REQUIRED FOR A WORKER PROFILE')
      return
    }
    if (form.pin && !/^\d{2,4}$/.test(form.pin)) {
      setError('PIN MUST BE 2-4 DIGITS')
      return
    }

    setSaving(true)
    setError('')
    setExistingStaff(null)

    const canToggleHiddenPay = canViewHiddenPay ?? editing?.canViewHiddenPay ?? isAdmin
    const hidePay = form.payHidden && !canToggleHiddenPay
    const url = editing ? `/api/admin/staff/${editing.id}` : '/api/admin/staff'
    const method = editing ? 'PUT' : 'POST'
    const body: Record<string, unknown> = {
      firstName: form.firstName,
      lastName: form.lastName,
      venueId: form.venueId,
      departmentId: form.departmentId || null,
      email: form.email || null,
      swiftPosId: form.swiftPosId || null,
      myHrId: form.myHrId || null,
      loadedReportsId: form.loadedReportsId || null,
      employmentType: form.employmentType || null,
      minHoursPerWeek: form.minHoursPerWeek ? Number(form.minHoursPerWeek) : null,
      wantedHoursPerWeek: form.wantedHoursPerWeek ? Number(form.wantedHoursPerWeek) : null,
      targetHoursPerWeek: form.targetHoursPerWeek ? Number(form.targetHoursPerWeek) : null,
      taxCode: form.taxCode || null,
      kiwiSaverRate: form.kiwiSaverRate ? Number(form.kiwiSaverRate) : null,
      studentLoan: form.studentLoan,
    }
    // #453: never send pay fields for a hidden person the actor cannot see;
    // the server also preserves stored rates. The toggle is admin/grant-gated.
    if (!hidePay) body.hourlyRate = form.hourlyRate ? Number(form.hourlyRate) : null
    if (canToggleHiddenPay) body.payHidden = form.payHidden
    // #631: positions and sections apply to all staff, including admins.
    body.sectionIds = form.sectionIds
    if (hidePay) {
      body.positionIds = form.positionIds
    } else {
      body.positions = form.positionIds.map((positionId) => ({
        positionId,
        hourlyRate: form.positionRates[positionId]?.trim() ? Number(form.positionRates[positionId]) : null,
      }))
    }
    if (canEditContacts) {
      body.phone = form.phone
      body.contactEmail = form.contactEmail
      body.address = form.address
      body.emergencyContactName = form.emergencyContactName
      body.emergencyContactPhone = form.emergencyContactPhone
      body.emergencyContactRelationship = form.emergencyContactRelationship
    }
    if (form.pin) body.pin = form.pin
    if (form.password) body.password = form.password
    if (isAdmin) {
      body.workProfile = form.workProfile
      body.venueIds = form.sharedVenueIds
      body.accessRoleByVenue = formVenues.map((venueId) => ({
        venueId,
        roleId: form.accessRoleByVenue[venueId] || null,
      }))
      body.workerProfileByVenue = formVenues.map((venueId) => ({
        venueId,
        profileId: form.workerProfileByVenue[venueId] || null,
      }))
    }

    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setError(data.error ?? 'SAVE FAILED')
      setExistingStaff(data.existingStaff ?? null)
      setSaving(false)
      return
    }

    setSaving(false)
    setModalOpen(false)
    load()
  }

  async function handleDelete(id: string) {
    if (!confirm('SOFT-DELETE THIS STAFF MEMBER? THEY CAN BE RESTORED WITH SHOW DELETED.')) return
    await fetch(`/api/admin/staff/${id}`, { method: 'DELETE' })
    load()
  }

  async function toggleActive(s: StaffMember) {
    await fetch(`/api/admin/staff/${s.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !s.isActive }),
    })
    load()
  }

  const deptOptions = [
    { value: '', label: 'NO DEPARTMENT' },
    ...departments
      .filter((d) => d.venueId === form.venueId)
      .map((d) => ({ value: d.id, label: d.name })),
  ]
  const formSections = sections.filter((s) => s.venueId === form.venueId)
  const formVenueIds = [form.venueId, ...form.sharedVenueIds.filter((id) => id !== form.venueId)].filter(Boolean)
  const hasAccessRole = formVenueIds.some((venueId) => Boolean(form.accessRoleByVenue[venueId]))
  const isAdminAccess = form.workProfile === 'ADMIN_ONLY'
  const canToggleHiddenPay = canViewHiddenPay ?? editing?.canViewHiddenPay ?? isAdmin
  const hidePay = form.payHidden && !canToggleHiddenPay
  // Roles for the chosen venue + department. A department-less role (e.g. DUTY
  // MANAGER, which spans every section) stays available under any department.
  const positionInDept = (p: Position, deptId: string | null) =>
    !deptId || !p.departmentIds?.length ? true : p.departmentIds.includes(deptId) || p.departmentId === deptId
  const formPositions = positions.filter(
    (p) => p.venueId === form.venueId && positionInDept(p, form.departmentId || null),
  )

  function toggleSection(id: string) {
    setForm((f) => ({
      ...f,
      sectionIds: f.sectionIds.includes(id) ? f.sectionIds.filter((x) => x !== id) : [...f.sectionIds, id],
    }))
  }

  function togglePosition(id: string) {
    setForm((f) => ({
      ...f,
      positionIds: f.positionIds.includes(id) ? f.positionIds.filter((x) => x !== id) : [...f.positionIds, id],
    }))
  }

  // Picking a department narrows the roles to that department (plus spanning
  // roles) and drops any role no longer offered — the cascade the user asked for.
  function setDepartment(id: string) {
    setForm((f) => {
      const allowed = positions
        .filter((p) => p.venueId === f.venueId && positionInDept(p, id || null))
        .map((p) => p.id)
      return { ...f, departmentId: id, positionIds: f.positionIds.filter((pid) => allowed.includes(pid)) }
    })
  }

  function renderStaffRow(s: StaffMember) {
    const manageable = canManageRow(s)
    const isSelected = selectedIds.has(s.id)
    const contactLines = canViewContacts
      ? [
          s.phone,
          s.contactEmail,
          s.address,
          s.emergencyContactName
            ? `EMERGENCY: ${s.emergencyContactName}${
                s.emergencyContactPhone ? ` · ${s.emergencyContactPhone}` : ''
              }`
            : null,
        ].filter((line): line is string => Boolean(line))
      : []
    return (
      <tr
        key={s.id}
        ref={(el) => {
          if (el) rowRefs.current.set(s.id, el)
          else rowRefs.current.delete(s.id)
        }}
        className={`hover:bg-grey-dark transition-colors ${
          isSelected ? 'bg-info/15' : 'odd:bg-grey-dark/40'
        } ${draggingId === s.id ? 'opacity-40' : ''} ${
          overId === s.id && draggingId && draggingId !== s.id
            ? 'bg-info/15 ring-1 ring-inset ring-info'
            : ''
        }`}
      >
        <td className="px-4 py-2.5 align-top">
          <input
            type="checkbox"
            aria-label={`SELECT ${s.firstName} ${s.lastName}`}
            checked={isSelected}
            disabled={!manageable}
            title={
              !manageable
                ? s.shared
                  ? `SHARED FROM ${s.venue.name} - EDIT AT THE HOME VENUE`
                  : 'SELECT A VENUE IN THE LEFT PANEL'
                : undefined
            }
            onChange={() => toggleSelected(s.id)}
            className="accent-info"
          />
        </td>
        <td className="px-4 py-2.5 font-mono text-xs font-semibold text-white uppercase">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              aria-label={`DRAG TO REORDER ${s.firstName} ${s.lastName}`}
              title="DRAG TO REORDER"
              onPointerDown={(e) => onRowPointerDown(e, s.id)}
              onPointerMove={onRowPointerMove}
              onPointerUp={onRowPointerUp}
              onPointerCancel={onRowPointerCancel}
              className={`touch-none cursor-grab select-none font-mono text-xs font-normal text-grey-light ${
                draggingId === s.id ? 'cursor-grabbing' : ''
              }`}
            >
              ⠿
            </span>
            <span>{s.firstName} {s.lastName}</span>
            {normaliseWorkProfile(s.workProfile) === 'ADMIN_ONLY' && (
              <span title={WORK_PROFILE_LABELS.ADMIN_ONLY}>
                <Badge variant="warning">{workProfileBadgeLabel(s.workProfile)}</Badge>
              </span>
            )}
            {s.shared && (
              <span
                title={`SHARED FROM ${s.venue.name}`}
                className="font-mono text-2xs uppercase tracking-wider text-info border border-info px-1 py-0.5"
              >
                SHARED · {s.venue.name}
              </span>
            )}
            {s.payHidden && (
              <Badge variant="warning">PAY HIDDEN</Badge>
            )}
          </div>
        </td>
        <td className="px-4 py-2.5">
          <div className="flex flex-col gap-0.5">
            <span className="font-mono text-xs uppercase text-white">
              {(s.accessRoleByVenue ?? []).map((a) => a.roleName).filter(Boolean).join(', ') || 'NO ACCESS ROLE'}
            </span>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {(s.workerProfileByVenue ?? []).map((a) => a.profileName).filter(Boolean).join(', ') || 'NO WORKER PROFILE'}
            </span>
          </div>
        </td>
        <td className="px-4 py-2.5">
          {contactLines.length === 0 ? (
            <span className="font-mono text-xs text-grey-light">—</span>
          ) : (
            <div className="flex flex-col gap-0.5">
              {contactLines.map((line, index) => (
                <span key={`${s.id}-contact-${index}`} className="font-mono text-2xs uppercase text-grey-light">
                  {line}
                </span>
              ))}
            </div>
          )}
        </td>
        <td className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(s.positions ?? []).length === 0 ? (
              <span className="font-mono text-xs text-grey-light">—</span>
            ) : (
              (s.positions ?? []).map((p) => (
                <span
                  key={p.positionId}
                  className={`font-mono text-sm font-semibold uppercase text-white bg-grey-dark border border-grey-mid px-2 py-1 ${
                    p.position.colour ? 'border-l-2' : ''
                  }`}
                  style={p.position.colour ? { borderLeftColor: p.position.colour } : undefined}
                >
                  {p.position.name}
                </span>
              ))
            )}
          </div>
        </td>
        <td className="px-4 py-2.5 font-mono text-xs text-grey-light">
          <div className="flex flex-wrap items-center gap-1">
            <span>{s.venue.name}</span>
            {(s.staffVenues ?? [])
              .filter((v) => v.venueId !== s.venueId)
              .map((v) => {
                const venueName =
                  v.venue?.name ??
                  venues.find((venue) => venue.id === v.venueId)?.name ??
                  v.venueId
                return (
                  <span
                    key={v.venueId}
                    title={`SHARED VENUE · ${venueName}`}
                    className="font-mono text-2xs uppercase tracking-wider text-info border border-grey-mid px-1 py-0.5"
                  >
                    + {venueName}
                  </span>
                )
              })}
          </div>
        </td>
        <td className="px-4 py-2.5 font-mono text-xs text-grey-light">{s.department?.name ?? '—'}</td>
        <td className="px-4 py-2.5">
          <Badge variant={s.isActive ? 'success' : 'danger'}>
            {s.isActive ? 'ACTIVE' : 'INACTIVE'}
          </Badge>
        </td>
        <td className="px-4 py-2.5">
          <div className="flex gap-3">
            <button onClick={() => setSummaryFor(s)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
              SUMMARY
            </button>
            <button onClick={() => setGuidesFor(s)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
              GUIDES
            </button>
            {canViewLicences && (
              <button onClick={() => setLicencesFor(s)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                LICENCES
              </button>
            )}
            {manageable && (
              <button onClick={() => toggleActive(s)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                {s.isActive ? 'DEACTIVATE' : 'ACTIVATE'}
              </button>
            )}
            {manageable && (
              <>
                <button onClick={() => openEdit(s)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                  EDIT
                </button>
                <button onClick={() => handleDelete(s.id)} className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">
                  DELETE
                </button>
              </>
            )}
            {!manageable && (
              <span
                title={
                  s.shared
                    ? `SHARED FROM ${s.venue.name} - EDIT AT THE HOME VENUE`
                    : 'SELECT A VENUE IN THE LEFT PANEL'
                }
                className="font-mono text-xs uppercase text-grey-light"
              >
                {s.shared ? 'EDIT AT HOME VENUE' : 'SELECT A VENUE'}
              </span>
            )}
          </div>
        </td>
      </tr>
    )
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">STAFF</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="SEARCH STAFF"
            placeholder="SEARCH NAME, PHONE OR EMAIL"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-56"
          />
          <div className="flex items-center gap-1" role="group" aria-label="Work profile filter">
            {PROFILE_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={profileFilter === f.value}
                onClick={() => setProfileFilter(f.value)}
                className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
                  profileFilter === f.value
                    ? 'bg-white text-black border-white'
                    : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-pressed={groupByPosition}
            onClick={() => setGroupByPosition((v) => !v)}
            className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
              groupByPosition
                ? 'bg-white text-black border-white'
                : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            GROUP BY POSITION
          </button>
          {isAdmin && (
            <Button
              onClick={() => setRolesOpen(true)}
              size="sm"
              variant="ghost"
            >
              ACCESS ROLES
            </Button>
          )}
          {canManageWorkerProfiles && (
            <Button
              onClick={() => setWorkerProfilesOpen(true)}
              size="sm"
              variant="ghost"
            >
              WORKER PROFILES
            </Button>
          )}
          <Button onClick={toggleShowDeleted} size="sm" variant="ghost">
            {showDeleted ? 'HIDE DELETED' : 'SHOW DELETED'}
          </Button>
          <Button onClick={openCreate} size="sm" disabled={!getActiveVenueId(role, sessionVenueId, defaultVenueId)} title={!getActiveVenueId(role, sessionVenueId, defaultVenueId) ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ NEW STAFF</Button>
        </div>
      </div>

      {reorderError && <p className="font-mono text-xs text-danger">{reorderError}</p>}

      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-info bg-grey-dark px-3 py-2">
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-white">
            {selectedIds.size} SELECTED
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
              CLEAR SELECTION
            </Button>
            <Button
              size="sm"
              onClick={() => setBulkOpen(true)}
              disabled={!activeVenueId || selectedStaff.length === 0}
            >
              BULK EDIT
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border border-grey-mid">
            <thead>
              <tr className="bg-grey-dark border-b-2 border-grey-mid">
                <th className="px-4 py-2 w-10">
                  <input
                    type="checkbox"
                    aria-label="SELECT ALL STAFF"
                    checked={allVisibleSelected}
                    disabled={selectableVisibleIds.length === 0}
                    ref={(el) => {
                      if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected
                    }}
                    onChange={toggleSelectAllVisible}
                    className="accent-info"
                  />
                </th>
                {['NAME', 'ACCESS ROLE / WORKER PROFILE', 'CONTACT', 'POSITIONS', 'VENUE', 'DEPARTMENT', 'STATUS', 'ACTIONS'].map((h) => (
                  <th key={h} className="px-4 py-2 font-mono text-xs uppercase text-grey-light text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-grey-mid">
              {groupByPosition ? (
                visibleGroups.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-4 font-mono text-xs text-grey-light">
                      NO STAFF FOUND.
                    </td>
                  </tr>
                ) : (
                  visibleGroups.map((g) => {
                    const canDrag = Boolean(g.positionId) && canReorderGroups
                    const duplicateLabel = groupPositions.filter((p) => p.name === g.label).length > 1
                    const venueName = duplicateLabel && g.positionId
                      ? venues.find((v) => v.id === positions.find((p) => p.id === g.positionId)?.venueId)?.name
                      : null
                    const label = venueName ? `${g.label} · ${venueName}` : g.label
                    const groupSelectableIds = g.items.filter(canManageRow).map((s) => s.id)
                    const groupAllSelected =
                      groupSelectableIds.length > 0 &&
                      groupSelectableIds.every((id) => selectedIds.has(id))
                    return (
                      <Fragment key={g.key}>
                        <tr
                          ref={(el) => {
                            if (el) groupHeaderRefs.current.set(g.key, el)
                            else groupHeaderRefs.current.delete(g.key)
                          }}
                          className={`bg-grey-dark border-y-2 border-grey-mid ${
                            draggingGroup === g.key ? 'opacity-40' : ''
                          } ${
                            overGroup === g.key && draggingGroup && draggingGroup !== g.key
                              ? 'ring-1 ring-inset ring-info'
                              : ''
                          }`}
                        >
                          <td colSpan={9} className="px-4 py-2.5">
                            <div className="flex items-center gap-3">
                              <input
                                type="checkbox"
                                aria-label={`SELECT GROUP ${label}`}
                                checked={groupAllSelected}
                                disabled={groupSelectableIds.length === 0}
                                onChange={() => toggleGroupSelection(groupSelectableIds)}
                                className="accent-info"
                              />
                              <div
                                aria-label={canDrag ? `DRAG TO REORDER GROUP ${label}` : undefined}
                                onPointerDown={canDrag ? (e) => onGroupPointerDown(e, g.key) : undefined}
                                onPointerMove={canDrag ? onGroupPointerMove : undefined}
                                onPointerUp={canDrag ? onGroupPointerUp : undefined}
                                onPointerCancel={canDrag ? onGroupPointerCancel : undefined}
                                className={`inline-flex items-center gap-2 ${
                                  canDrag
                                    ? `cursor-grab select-none touch-none ${draggingGroup === g.key ? 'cursor-grabbing' : ''}`
                                    : ''
                                }`}
                              >
                                {canDrag && <span className="font-mono text-xs text-grey-light">⠿</span>}
                                <span
                                  aria-hidden="true"
                                  className="inline-block w-1 h-5 shrink-0"
                                  style={{ backgroundColor: g.colour ?? 'var(--color-grey-mid)' }}
                                />
                                <span className="font-mono text-sm font-bold uppercase tracking-wider text-white">{label}</span>
                                <span className="font-mono text-xs uppercase text-white border border-grey-mid px-1.5 py-0.5">{g.items.length}</span>
                              </div>
                            </div>
                          </td>
                        </tr>
                        {g.items.map((s) => renderStaffRow(s))}
                      </Fragment>
                    )
                  })
                )
              ) : visibleStaff.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-4 font-mono text-xs text-grey-light">
                    NO STAFF FOUND.
                  </td>
                </tr>
              ) : (
                visibleStaff.map((s) => renderStaffRow(s))
              )}
            </tbody>
          </table>
        </div>
      )}

      {showDeleted && (
        <div className="border border-grey-mid">
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-grey-dark/30 border-b border-grey-mid">
            <span className="font-mono text-xs uppercase text-grey-light tracking-wider">DELETED STAFF</span>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {deletedStaff.length} DELETED
            </span>
          </div>
          {deletedError && !purgeTarget && (
            <p className="px-3 py-2 font-mono text-xs text-danger">{deletedError}</p>
          )}
          {deletedStaff.length === 0 ? (
            <p className="px-3 py-4 font-mono text-xs text-grey-light">NO DELETED STAFF.</p>
          ) : (
            <div className="divide-y divide-grey-mid">
              {deletedStaff.map((s) => {
                const venueName = s.venue?.name ?? venues.find((v) => v.id === s.venueId)?.name ?? s.venueId
                const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
                const canManageRow =
                  Boolean(activeVenueId) && !s.shared && s.venueId === activeVenueId
                return (
                  <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-white uppercase">
                        {s.firstName} {s.lastName}
                      </span>
                      <Badge variant="danger">DELETED</Badge>
                      {s.shared && (
                        <span
                          title={`SHARED FROM ${s.venue.name}`}
                          className="font-mono text-2xs uppercase tracking-wider text-info border border-info px-1 py-0.5"
                        >
                          SHARED · {s.venue.name}
                        </span>
                      )}
                      <span className="font-mono text-xs text-grey-light">{venueName}</span>
                      {s.deletedAt && (
                        <span className="font-mono text-xs text-grey-light">
                          DELETED {formatDateDMY(String(s.deletedAt).slice(0, 10))}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canManageRow ? (
                        <button
                          onClick={() => void restoreStaff(s)}
                          disabled={deletedBusyId === s.id}
                          className="font-mono text-xs uppercase text-success hover:text-white transition-colors border border-grey-mid px-1.5 py-0.5 disabled:opacity-40"
                        >
                          RESTORE
                        </button>
                      ) : (
                        <span
                          title={
                            s.shared
                              ? `SHARED FROM ${s.venue.name} - RESTORE AT THE HOME VENUE`
                              : 'SELECT A VENUE IN THE LEFT PANEL'
                          }
                          className="font-mono text-xs uppercase text-grey-light"
                        >
                          {s.shared ? 'RESTORE AT HOME VENUE' : 'SELECT A VENUE'}
                        </span>
                      )}
                      {isAdmin && (
                        <button
                          onClick={() => openPurge(s)}
                          className="font-mono text-xs uppercase text-danger hover:text-white transition-colors border border-grey-mid px-1.5 py-0.5"
                        >
                          PERMANENT DELETE
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'EDIT STAFF' : 'NEW STAFF'} size="md">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="First Name"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              placeholder="JANE"
            />
            <Input
              label="Last Name"
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              placeholder="SMITH"
            />
          </div>

          {isAdmin ? (
            <div className="space-y-2">
              <Select
                label="Work Profile"
                value={form.workProfile}
                onChange={(e) => setForm({ ...form, workProfile: e.target.value })}
                options={WORK_PROFILE_OPTIONS}
              />
              <p className="font-mono text-2xs uppercase text-grey-light">
                {isAdminAccess
                  ? 'ADMIN PANEL ONLY — NOT ROSTERED. EXCLUDED FROM ROSTER, AVAILABILITY, CLOCKS, PAYROLL, TRAINING, TASKS, TIPS, STAFF EVENTS AND THE WORKER APP. EXISTING RECORDS ARE KEPT BUT FUTURE PICKERS AND AUTO-ADDS WILL SKIP THIS PERSON.'
                  : 'ROSTERED STAFF — APPEARS IN ROSTER, AVAILABILITY, CLOCKS, PAYROLL, TRAINING, TASKS AND THE WORKER APP.'}
              </p>
            </div>
          ) : (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Work Profile</div>
              <div className="font-mono text-xs text-white uppercase">{WORK_PROFILE_LABELS[normaliseWorkProfile(form.workProfile)]}</div>
            </div>
          )}
          {canViewContacts && (
            <>
              <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
                <p className="font-mono text-xs uppercase tracking-wider text-grey-light">CONTACT DETAILS</p>
                {canEditContacts ? (
                  <>
                    <Input label="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="021 555 0100" />
                    <Input label="Contact Email" type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} placeholder="name@example.com" />
                    <Input label="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="STREET, CITY" />
                  </>
                ) : (
                  <div className="space-y-1 font-mono text-xs uppercase text-grey-light">
                    <div>PHONE: <span className="text-white">{form.phone || '—'}</span></div>
                    <div>CONTACT EMAIL: <span className="text-white">{form.contactEmail || '—'}</span></div>
                    <div>ADDRESS: <span className="text-white">{form.address || '—'}</span></div>
                  </div>
                )}
              </div>
              <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
                <p className="font-mono text-xs uppercase tracking-wider text-grey-light">EMERGENCY CONTACT</p>
                {canEditContacts ? (
                  <>
                    <Input label="Contact Name" value={form.emergencyContactName} onChange={(e) => setForm({ ...form, emergencyContactName: e.target.value })} placeholder="CONTACT NAME" />
                    <Input label="Contact Phone" value={form.emergencyContactPhone} onChange={(e) => setForm({ ...form, emergencyContactPhone: e.target.value })} placeholder="021 555 0101" />
                    <Input label="Relationship" value={form.emergencyContactRelationship} onChange={(e) => setForm({ ...form, emergencyContactRelationship: e.target.value })} placeholder="PARTNER" />
                  </>
                ) : (
                  <div className="space-y-1 font-mono text-xs uppercase text-grey-light">
                    <div>NAME: <span className="text-white">{form.emergencyContactName || '—'}</span></div>
                    <div>PHONE: <span className="text-white">{form.emergencyContactPhone || '—'}</span></div>
                    <div>RELATIONSHIP: <span className="text-white">{form.emergencyContactRelationship || '—'}</span></div>
                  </div>
                )}
              </div>
            </>
          )}
          {(isAdmin || !editing) && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Venue</div>
              <div className="font-mono text-xs text-white uppercase">
                {venues.find((v) => v.id === form.venueId)?.name ?? 'SELECT A VENUE IN THE LEFT PANEL'}
              </div>
            </div>
          )}
          {isAdmin && venues.length > 1 && (
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">SHARED VENUES (OPTIONAL)</label>
              <div className="flex flex-wrap gap-1">
                {venues.filter((v) => v.id !== form.venueId).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setForm((f) => ({
                      ...f,
                      sharedVenueIds: f.sharedVenueIds.includes(v.id)
                        ? f.sharedVenueIds.filter((id) => id !== v.id)
                        : [...f.sharedVenueIds, v.id],
                    }))}
                    className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                      form.sharedVenueIds.includes(v.id)
                        ? 'bg-white text-black border-white'
                        : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                    }`}
                  >
                    {v.name}
                  </button>
                ))}
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {isAdminAccess
                  ? 'ADMIN ACCESS VENUES DO NOT NEED VENUE SHARING ENABLED. VENUE ACCESS UPDATES AT NEXT LOGIN.'
                  : 'VENUE SHARING MUST BE ENABLED FOR THE HOME VENUE TO SHARE OPERATIONAL STAFF.'}
              </p>
            </div>
          )}
          {!isAdminAccess && (
            <Select
              label="Department"
              value={form.departmentId}
              onChange={(e) => setDepartment(e.target.value)}
              options={deptOptions}
            />
          )}

          {formVenueIds.map((venueId) => {
            const venueName = venues.find((v) => v.id === venueId)?.name ?? venueId
            const roleOptions = [
              { value: '', label: 'NO ACCESS ROLE' },
              ...accessRoles.filter((r) => r.venueId === venueId).map((r) => ({ value: r.id, label: r.name })),
            ]
            const profileOptions = [
              { value: '', label: 'NO WORKER PROFILE' },
              ...workerProfiles.filter((p) => p.venueId === venueId).map((p) => ({ value: p.id, label: p.name })),
            ]
            return (
              <div key={`access-${venueId}`} className="grid grid-cols-2 gap-3">
                <Select
                  label={`Access Role — ${venueName}`}
                  value={form.accessRoleByVenue[venueId] ?? ''}
                  onChange={(e) => setForm((f) => ({
                    ...f,
                    accessRoleByVenue: { ...f.accessRoleByVenue, [venueId]: e.target.value },
                  }))}
                  options={roleOptions}
                  disabled={!isAdmin}
                />
                <Select
                  label={`Worker Profile — ${venueName}`}
                  value={form.workerProfileByVenue[venueId] ?? ''}
                  onChange={(e) => setForm((f) => ({
                    ...f,
                    workerProfileByVenue: { ...f.workerProfileByVenue, [venueId]: e.target.value },
                  }))}
                  options={profileOptions}
                  disabled={!isAdmin}
                />
              </div>
            )
          })}

          {formPositions.length > 0 && (
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">
                Positions{form.departmentId ? ' in this department' : ''} (optional)
              </label>
              <div className="flex flex-wrap gap-1">
                {formPositions.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => togglePosition(p.id)}
                    className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                      form.positionIds.includes(p.id)
                        ? 'bg-white text-black border-white'
                        : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                    }`}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              {form.positionIds.length > 0 && (
                <div className="space-y-1.5 mt-2 border-t border-grey-mid pt-2">
                  {hidePay ? (
                    <div className="font-mono text-xs uppercase text-grey-light">PAY HIDDEN — POSITION RATES KEPT AS STORED</div>
                  ) : (
                    <>
                      <div className="font-mono text-xs uppercase text-grey-light">
                        Per-position rate (blank = position rate, then base rate)
                      </div>
                      {form.positionIds.map((pid) => {
                        const p = positions.find((x) => x.id === pid)
                        if (!p) return null
                        return (
                          <div key={pid} className="flex items-center gap-2">
                            <span className="font-mono text-xs uppercase text-grey-light w-36 truncate" title={p.name}>{p.name}</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={form.positionRates[pid] ?? ''}
                              onChange={(e) => setForm((f) => ({ ...f, positionRates: { ...f.positionRates, [pid]: e.target.value } }))}
                              placeholder={p.hourlyRate != null ? String(p.hourlyRate) : 'BASE'}
                              className="w-24 bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 text-right outline-none focus:border-white placeholder:text-grey-light"
                            />
                            <span className="font-mono text-xs text-grey-light">/HR</span>
                          </div>
                        )
                      })}
                    </>
                  )}
                </div>
              )}
              <p className="font-mono text-xs text-grey-light">
                ONE PERSON CAN HOLD SEVERAL POSITIONS. POSITIONS DRIVE GUIDE REQUIREMENTS AND PAY RATES.
              </p>
            </div>
          )}

          {!isAdminAccess && (
          <div className="grid grid-cols-2 gap-3">
            {hidePay ? (
              <div>
                <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Hourly Rate ($)</div>
                <div className="font-mono text-xs uppercase text-white border border-grey-mid px-2 py-1.5">PAY HIDDEN</div>
              </div>
            ) : (
              <Input
                label="Hourly Rate ($)"
                type="number"
                min="0"
                step="0.01"
                value={form.hourlyRate}
                onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })}
                placeholder="23.50"
              />
            )}
            <Select
              label="Employment Type"
              value={form.employmentType}
              onChange={(e) => setForm({ ...form, employmentType: e.target.value })}
              options={[
                { value: '', label: 'NOT SET' },
                { value: 'FULL_TIME', label: 'FULL TIME' },
                { value: 'PART_TIME', label: 'PART TIME' },
                { value: 'CASUAL', label: 'CASUAL' },
              ]}
            />
          </div>
          )}

          {!isAdminAccess && canToggleHiddenPay && (
            <div className="border-l-4 border-l-grey-mid pl-3 space-y-1">
              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.payHidden}
                  onChange={(e) => setForm({ ...form, payHidden: e.target.checked })}
                  className="accent-white"
                />
                HIDE PAY
              </label>
              <p className="font-mono text-2xs uppercase text-grey-light">
                HIDES THIS PERSON&apos;S RATE AND PER-PERSON PAY FROM VIEWERS WITHOUT HIDDEN-PAY ACCESS. TOTALS STILL INCLUDE THE REAL RATE.
              </p>
            </div>
          )}

          {!isAdminAccess && (
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">ROSTER HOURS PER WEEK</p>
            <div className="grid grid-cols-3 gap-3">
              <Input label="Contract Min" type="number" min="0" step="0.5" value={form.minHoursPerWeek} onChange={(e) => setForm({ ...form, minHoursPerWeek: e.target.value })} placeholder="20" />
              <Input label="Wanted (Casual)" type="number" min="0" step="0.5" value={form.wantedHoursPerWeek} onChange={(e) => setForm({ ...form, wantedHoursPerWeek: e.target.value })} placeholder="30" />
              <Input label="Admin Target" type="number" min="0" step="0.5" value={form.targetHoursPerWeek} onChange={(e) => setForm({ ...form, targetHoursPerWeek: e.target.value })} placeholder="40" />
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">PLANNING ONLY — THESE DO NOT AFFECT PAYROLL.</p>
          </div>
          )}

          {!isAdminAccess && (
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">NZ PAYROLL</p>
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Tax Code"
                value={form.taxCode}
                onChange={(e) => setForm({ ...form, taxCode: e.target.value })}
                options={[{ value: '', label: 'VENUE DEFAULT' }, ...TAX_CODE_OPTIONS]}
              />
              <Select
                label="KiwiSaver"
                value={form.kiwiSaverRate}
                onChange={(e) => setForm({ ...form, kiwiSaverRate: e.target.value })}
                options={KIWISAVER_OPTIONS}
              />
            </div>
            <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer">
              <input type="checkbox" checked={form.studentLoan} onChange={(e) => setForm({ ...form, studentLoan: e.target.checked })} className="accent-white" />
              STUDENT LOAN (12% WITHHELD)
            </label>
          </div>
          )}

          {formSections.length > 0 && (
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Sections worked (optional)</label>
              <div className="flex flex-wrap gap-1">
                {formSections.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSection(s.id)}
                    className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                      form.sectionIds.includes(s.id)
                        ? 'bg-white text-black border-white'
                        : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Web login (an Access Role grants admin-panel login) */}
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">WEB LOGIN</p>
            <Input
              label="Email"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="name@venue.com"
              autoComplete="off"
              disabled={!isAdmin}
            />
            <Input
              label={editing ? 'New Password (leave blank to keep)' : 'Password (min 8 chars)'}
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="••••••••"
              autoComplete="new-password"
            />
          </div>

          {/* Worker PIN (QR login / ADMIN_ONLY worker view with a profile) */}
          <div className="space-y-2">
            <Input
              label={
                hasAccessRole
                  ? editing
                    ? 'Floor PIN — optional (leave blank to keep)'
                    : 'Floor PIN — optional (2-4 digits)'
                  : editing
                    ? 'New PIN (leave blank to keep)'
                    : 'PIN (2-4 digits)'
              }
              type="password"
              value={form.pin}
              onChange={(e) => {
                setForm({ ...form, pin: e.target.value })
                setGeneratedPin('')
              }}
              placeholder="••••"
              maxLength={4}
              pattern="\d{2,4}"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  const generated = generateStaffPin()
                  setForm({ ...form, pin: generated })
                  setGeneratedPin(generated)
                }}
              >
                GENERATE
              </Button>
              {isAdmin && editing?.pinSet && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  loading={revealBusy}
                  onClick={() => void revealPin(editing.id)}
                >
                  REVEAL
                </Button>
              )}
              {revealedPin && (
                <p className="font-mono text-xs uppercase text-grey-light">
                  CURRENT PIN <span className="tracking-[0.2em] text-white">{revealedPin}</span>
                </p>
              )}
            </div>
            {generatedPin && (
              <p className="font-mono text-xs uppercase text-success" aria-live="polite">
                GENERATED PIN: <span className="tracking-widest text-white">{generatedPin}</span>
              </p>
            )}
            {isAdmin && editing?.pinSet && !revealedPin && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                REVEAL SHOWS THE CURRENT PIN. A PIN SET BEFORE THIS FEATURE SHOWS SET A NEW PIN TO
                REVEAL — THE OLD PIN STILL WORKS.
              </p>
            )}
          </div>

          {/* One profile, linked across systems */}
          <div className="border-l-4 border-l-grey-mid pl-3 space-y-3">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-grey-light">STAFF SYNC IDS</p>
              <p className="font-mono text-xs text-grey-light mt-0.5">
                LINK THIS PROFILE ACROSS SYSTEMS. AUTO-SYNC COMING SOON — SET MANUALLY FOR NOW.
              </p>
            </div>
            <Input
              label="SwiftPOS ID"
              value={form.swiftPosId}
              onChange={(e) => setForm({ ...form, swiftPosId: e.target.value })}
              placeholder="SWIFTPOS STAFF ID"
            />
            <Input
              label="MyHR ID"
              value={form.myHrId}
              onChange={(e) => setForm({ ...form, myHrId: e.target.value })}
              placeholder="MYHR ID"
            />
            <Input
              label="LoadedReports ID"
              value={form.loadedReportsId}
              onChange={(e) => setForm({ ...form, loadedReportsId: e.target.value })}
              placeholder="LOADEDREPORTS ID"
            />
          </div>

          {error && <p className="font-mono text-xs text-danger">{error}</p>}
          {!editing && isAdmin && existingStaff && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-mono text-2xs uppercase text-grey-light">
                EXISTING STAFF: {existingStaff.name}
                {existingStaff.venueName ? ` · ${existingStaff.venueName}` : ''}
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setModalOpen(false)
                  setExistingEditId(existingStaff.id)
                }}
              >
                OPEN EXISTING STAFF
              </Button>
            </div>
          )}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleSave} loading={saving}>SAVE</Button>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {existingEditId && (
        <StaffEditModal
          staffId={existingEditId}
          role={role}
          canManageAccess={isAdmin}
          onClose={() => setExistingEditId(null)}
          onSaved={() => {
            setExistingEditId(null)
            load()
          }}
        />
      )}

      {guidesFor && (
        <StaffGuidesModal
          staffId={guidesFor.id}
          staffName={`${guidesFor.firstName} ${guidesFor.lastName}`}
          onClose={() => setGuidesFor(null)}
        />
      )}

      {licencesFor && (
        <StaffLicencesModal
          staffId={licencesFor.id}
          staffName={`${licencesFor.firstName} ${licencesFor.lastName}`}
          role={role}
          sessionVenueId={sessionVenueId}
          defaultVenueId={defaultVenueId}
          canEdit={canEditLicences}
          onClose={() => setLicencesFor(null)}
        />
      )}

      {summaryFor && (
        <StaffSummaryModal
          staffId={summaryFor.id}
          staffName={`${summaryFor.firstName} ${summaryFor.lastName}`}
          venueId={getActiveVenueId(role, sessionVenueId, defaultVenueId) || summaryFor.venueId}
          onClose={() => setSummaryFor(null)}
        />
      )}

      {rolesOpen && (
        <AccessRolesPanel
          venueId={getActiveVenueId(role, sessionVenueId, defaultVenueId) || null}
          venues={venues}
          onClose={() => setRolesOpen(false)}
        />
      )}

      {workerProfilesOpen && (
        <WorkerProfilesPanel
          venueId={getActiveVenueId(role, sessionVenueId, defaultVenueId) || null}
          venues={venues}
          onClose={() => setWorkerProfilesOpen(false)}
        />
      )}

      <Modal
        isOpen={!!purgeTarget}
        onClose={() => {
          if (purging) return
          setDeletedError('')
          setPurgeTarget(null)
        }}
        title="PERMANENTLY DELETE STAFF"
        size="md"
      >
        {purgeTarget && (() => {
          const name = `${purgeTarget.firstName} ${purgeTarget.lastName}`
          const venueName = purgeTarget.venue?.name ?? venues.find((v) => v.id === purgeTarget.venueId)?.name ?? purgeTarget.venueId
          return (
            <div className="space-y-4">
              <div className="border border-danger/60 p-3 space-y-1">
                <p className="font-mono text-xs uppercase text-white">{name}</p>
                <p className="font-mono text-2xs uppercase text-grey-light"></p>
                <p className="font-mono text-2xs uppercase text-grey-light">{purgeTarget.email ?? 'NO EMAIL'}</p>
              </div>
              <p className="font-mono text-xs uppercase text-danger leading-relaxed">
                THIS PERMANENTLY DELETES {name}. IT CANNOT BE UNDONE. THEIR EMAIL BECOMES AVAILABLE AGAIN. IF ANY HISTORY RECORDS REFERENCE THEM (SHIFTS, CLOCKS, PAYROLL, TASKS, TRAINING, GUIDES, NOTICES, LICENCES, BREACHES, PARKING, MEETINGS, ETC.) THE DELETE IS BLOCKED AND NOTHING IS REMOVED.
              </p>
              {deletedError && <p className="font-mono text-xs text-danger">{deletedError}</p>}
              <div className="flex gap-2">
                <Button variant="danger" loading={purging} onClick={() => void purgeStaff()}>
                  PERMANENT DELETE
                </Button>
                <Button
                  variant="ghost"
                  disabled={purging}
                  onClick={() => {
                    setDeletedError('')
                    setPurgeTarget(null)
                  }}
                >
                  CANCEL
                </Button>
              </div>
            </div>
          )
        })()}
      </Modal>

      {bulkOpen && selectedStaff.length > 0 && (
        <StaffBulkEditModal
          selected={selectedStaff}
          isAdmin={isAdmin}
          venueId={activeVenueId}
          venues={venues}
          departments={departments.filter((d) => d.venueId === activeVenueId)}
          positions={positions.filter((p) => p.venueId === activeVenueId)}
          accessRoles={accessRoles}
          workerProfiles={workerProfiles}
          onClose={() => setBulkOpen(false)}
          onDone={({ allOk, failedIds }) => {
            if (allOk) {
              setBulkOpen(false)
              setSelectedIds(new Set())
            } else {
              setSelectedIds(new Set(failedIds))
            }
            void load()
          }}
        />
      )}

      <InUseBlockersModal
        open={!!blockersFor}
        title="STAFF IS STILL IN USE"
        name={blockersFor?.name ?? ''}
        summary={blockersFor ? summariseStaffBlockers(blockersFor.blockers) : ''}
        blockers={blockersFor?.blockers ?? []}
        onClose={() => setBlockersFor(null)}
      />
    </div>
  )
}
