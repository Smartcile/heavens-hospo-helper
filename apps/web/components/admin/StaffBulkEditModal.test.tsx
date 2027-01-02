import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StaffBulkEditModal, type BulkStaffMember } from './StaffBulkEditModal'

const VENUES = [
  { id: 'v1', name: 'MAIN' },
  { id: 'v2', name: 'OTHER' },
]
const DEPARTMENTS = [{ id: 'd1', name: 'BAR', venueId: 'v1' }]
const POSITIONS = [
  { id: 'p1', name: 'DUTY MANAGER', venueId: 'v1', departmentId: null, departmentIds: [] },
  { id: 'p2', name: 'BARISTA', venueId: 'v1', departmentId: 'd1', departmentIds: ['d1'] },
  { id: 'p3', name: 'CHAIRS', venueId: 'v1', departmentId: 'd2', departmentIds: ['d2'] },
]
const ACCESS_ROLES = [
  { id: 'r1', venueId: 'v1', name: 'MANAGER' },
  { id: 'r2', venueId: 'v2', name: 'FLOOR' },
]
const WORKER_PROFILES = [{ id: 'wp1', venueId: 'v1', name: 'KITCHEN' }]

const SELECTED: BulkStaffMember[] = [
  {
    id: 's1',
    firstName: 'ANN',
    lastName: 'ADAMS',
    email: 'ann@example.com',
    workProfile: 'OPERATIONAL',
    venueId: 'v1',
    departmentId: null,
    isActive: true,
    employmentType: null,
    pinSet: true,
    positions: [{ positionId: 'p2' }],
    staffVenues: [{ venueId: 'v2' }],
    accessRoleByVenue: [],
    workerProfileByVenue: [],
  },
  {
    id: 's2',
    firstName: 'BEN',
    lastName: 'BROWN',
    email: null,
    workProfile: 'ADMIN_ONLY',
    venueId: 'v1',
    departmentId: 'd1',
    isActive: true,
    employmentType: 'CASUAL',
    pinSet: false,
    positions: [],
    staffVenues: [],
    accessRoleByVenue: [],
    workerProfileByVenue: [],
  },
]

function renderModal(overrides: Partial<Parameters<typeof StaffBulkEditModal>[0]> = {}) {
  const onClose = vi.fn()
  const onDone = vi.fn()
  render(
    <StaffBulkEditModal
      selected={SELECTED}
      isAdmin
      venueId="v1"
      venues={VENUES}
      departments={DEPARTMENTS}
      positions={POSITIONS}
      accessRoles={ACCESS_ROLES}
      workerProfiles={WORKER_PROFILES}
      onClose={onClose}
      onDone={onDone}
      {...overrides}
    />,
  )
  return { onClose, onDone }
}

function selectFor(label: string): HTMLSelectElement {
  const labelEl = screen.getByText(label, { selector: 'label' })
  return labelEl.parentElement!.querySelector('select') as HTMLSelectElement
}

function changeSelect(label: string, value: string) {
  fireEvent.change(selectFor(label), { target: { value } })
}

function mockBulkFetch(response: unknown, ok = true, status = 200) {
  const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    calls.push({ url, method: init?.method ?? 'GET', body })
    return { ok, status, json: async () => response } as Response
  })
  return calls
}

describe('StaffBulkEditModal (#708)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('defaults every field to NO CHANGE, disables review and excludes non-bulk-editable fields', () => {
    renderModal()

    expect(selectFor('Work Profile').value).toBe('')
    expect(selectFor('Department').value).toBe('')
    expect(selectFor('Employment Type').value).toBe('')
    expect(selectFor('Status').value).toBe('')
    expect(selectFor('Access Role — MAIN').value).toBe('__no_change__')
    expect(selectFor('Worker Profile — MAIN').value).toBe('__no_change__')
    expect(selectFor('Access Role — OTHER').value).toBe('__no_change__')

    expect((screen.getByRole('button', { name: 'REVIEW CHANGES' }) as HTMLButtonElement).disabled).toBe(true)
    // Not offered in bulk: pay, credentials, identity, contacts, sections.
    expect(screen.queryByText(/Hourly Rate/, { selector: 'label' })).toBeNull()
    expect(screen.queryByText('Email', { selector: 'label' })).toBeNull()
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(screen.queryByText(/Sections worked/)).toBeNull()
    // No change preview is impossible before a change — the modal stays on the edit step.
    expect(screen.queryByRole('button', { name: 'APPLY' })).toBeNull()
  })

  it('hides admin-only fields for a non-admin manager', () => {
    renderModal({ isAdmin: false })
    expect(screen.queryByText('Work Profile', { selector: 'label' })).toBeNull()
    expect(screen.queryByText(/Access Role —/)).toBeNull()
    expect(screen.queryByText(/Worker Profile —/)).toBeNull()
    expect(screen.getByText('Department', { selector: 'label' })).toBeTruthy()
    expect(screen.getByText('Status', { selector: 'label' })).toBeTruthy()
  })

  it('filters the position chips by the chosen department', () => {
    renderModal()
    expect(screen.getByRole('button', { name: '+ CHAIRS' })).toBeTruthy()
    changeSelect('Department', 'd1')
    expect(screen.getByRole('button', { name: '+ DUTY MANAGER' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '+ BARISTA' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '+ CHAIRS' })).toBeNull()
  })

  it('hides the department field when the work profile is set to ADMIN_ONLY', () => {
    renderModal()
    changeSelect('Department', 'd1')
    expect(screen.getByText('Department', { selector: 'label' })).toBeTruthy()
    changeSelect('Work Profile', 'ADMIN_ONLY')
    expect(screen.queryByText('Department', { selector: 'label' })).toBeNull()
  })

  it('shows a per-person confirmation and posts only the changed fields', async () => {
    const calls = mockBulkFetch({
      ok: true,
      applied: 2,
      failed: 0,
      results: [
        { id: 's1', name: 'ANN ADAMS', ok: true },
        { id: 's2', name: 'BEN BROWN', ok: true },
      ],
    })
    const { onDone } = renderModal()

    changeSelect('Department', 'd1')
    changeSelect('Employment Type', 'FULL_TIME')
    changeSelect('Status', 'INACTIVE')
    changeSelect('Worker Profile — MAIN', 'wp1')
    fireEvent.click(screen.getByRole('button', { name: '+ DUTY MANAGER' }))
    fireEvent.click(screen.getByRole('button', { name: '− BARISTA' }))

    const review = screen.getByRole('button', { name: 'REVIEW CHANGES' }) as HTMLButtonElement
    expect(review.disabled).toBe(false)
    fireEvent.click(review)

    expect(screen.getByText(/2 STAFF · /)).toBeTruthy()
    expect(screen.getAllByText('DEPARTMENT → BAR').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('EMPLOYMENT TYPE → FULL TIME').length).toBe(2)
    expect(screen.getAllByText('STATUS → INACTIVE').length).toBe(2)
    expect(screen.getAllByText('ADD POSITION → DUTY MANAGER')).toHaveLength(2)
    expect(screen.getByText('REMOVE POSITION → BARISTA')).toBeTruthy()
    expect(screen.getAllByText('WORKER PROFILE (MAIN) → KITCHEN').length).toBe(2)
    expect(screen.getByText(/NO PIN — A WORKER PROFILE AT MAIN NEEDS A PIN/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].url).toBe('/api/admin/staff/bulk')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].body).toEqual({
      venueId: 'v1',
      staffIds: ['s1', 's2'],
      employmentType: 'FULL_TIME',
      isActive: false,
      positionsAdd: ['p1'],
      positionsRemove: ['p2'],
      departmentId: 'd1',
      workerProfileByVenue: [{ venueId: 'v1', profileId: 'wp1' }],
    })
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ allOk: true, failedIds: [] }))
  })

  it('warns about missed venues, missing email and missing passwords for access role grants', async () => {
    const calls = mockBulkFetch({
      ok: true,
      applied: 2,
      failed: 0,
      results: [
        { id: 's1', name: 'ANN ADAMS', ok: true },
        { id: 's2', name: 'BEN BROWN', ok: true },
      ],
    })
    renderModal()

    changeSelect('Access Role — MAIN', 'r1')
    changeSelect('Access Role — OTHER', 'r2')
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))

    // ANN belongs to MAIN + OTHER; BEN only MAIN and has no email.
    expect(screen.getAllByText('ACCESS ROLE (MAIN) → MANAGER')).toHaveLength(2)
    expect(screen.getByText('ACCESS ROLE (OTHER) → FLOOR')).toBeTruthy()
    expect(screen.getByText(/ACCESS ROLE AT OTHER SKIPPED — NOT AT THIS VENUE/)).toBeTruthy()
    expect(screen.getByText(/NO EMAIL — AN ACCESS ROLE AT MAIN NEEDS AN EMAIL/)).toBeTruthy()
    expect(screen.getByText(/AN ACCESS ROLE NEEDS AN EXISTING PASSWORD/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({
      venueId: 'v1',
      staffIds: ['s1', 's2'],
      accessRoleByVenue: [
        { venueId: 'v1', roleId: 'r1' },
        { venueId: 'v2', roleId: 'r2' },
      ],
    })
  })

  it('sends null when clearing an access role with NO ACCESS ROLE', async () => {
    const calls = mockBulkFetch({
      ok: true,
      applied: 1,
      failed: 0,
      results: [{ id: 's1', name: 'ANN ADAMS', ok: true }],
    })
    renderModal({
      selected: [
        {
          ...SELECTED[0],
          accessRoleByVenue: [{ venueId: 'v1', roleId: 'r1' }],
        },
      ],
    })
    changeSelect('Access Role — MAIN', '')
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))
    expect(screen.getByText('ACCESS ROLE (MAIN) → NO ACCESS ROLE')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({
      venueId: 'v1',
      staffIds: ['s1'],
      accessRoleByVenue: [{ venueId: 'v1', roleId: null }],
    })
  })

  it('keeps the modal open on partial failure, lists failures per person and retains failed ids', async () => {
    mockBulkFetch({
      ok: false,
      applied: 1,
      failed: 1,
      results: [
        { id: 's1', name: 'ANN ADAMS', ok: true },
        {
          id: 's2',
          name: 'BEN BROWN',
          ok: false,
          error: 'Email is required for an access role',
          skippedVenues: ['v2'],
        },
      ],
    })
    const { onDone, onClose } = renderModal()
    changeSelect('Status', 'INACTIVE')
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(screen.getByText('1 UPDATED · 1 FAILED')).toBeTruthy())
    expect(onDone).toHaveBeenCalledWith({ allOk: false, failedIds: ['s2'] })
    expect(screen.getByText('FAILED')).toBeTruthy()
    expect(screen.getByText('UPDATED')).toBeTruthy()
    expect(screen.getByText('Email is required for an access role')).toBeTruthy()
    expect(screen.getByText('SKIPPED AT OTHER')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'APPLY' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows a server error on the confirmation step and does not call onDone', async () => {
    mockBulkFetch({ error: 'NO CHANGES SELECTED' }, false, 422)
    const { onDone } = renderModal()
    changeSelect('Status', 'INACTIVE')
    fireEvent.click(screen.getByRole('button', { name: 'REVIEW CHANGES' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    expect(await screen.findByText('NO CHANGES SELECTED')).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'APPLY' })).toBeTruthy()
  })
})
