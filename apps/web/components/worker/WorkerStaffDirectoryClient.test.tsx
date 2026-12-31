import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  buildStaffSummary,
  summaryBoxPermissions,
  type StaffDirectoryPayload,
  type StaffSummary,
} from '@/lib/staff-directory'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  immersive: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/components/worker/useWorkerImmersive', () => ({
  useWorkerImmersive: (value: boolean) => mocks.immersive(value),
}))

import { WorkerStaffDirectoryClient } from './WorkerStaffDirectoryClient'

const fetchMock = vi.fn()

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

const directory: StaffDirectoryPayload = {
  venueId: 'v1',
  venueName: 'MAIN',
  count: 2,
  positions: [
    { id: 'p1', name: 'DUTY MANAGER', colour: '#0F0' },
    { id: 'p2', name: 'BAR', colour: '#F00' },
  ],
  staff: [
    {
      id: 's1',
      firstName: 'BEA',
      lastName: 'LEE',
      name: 'BEA LEE',
      workProfile: 'OPERATIONAL',
      isActive: true,
      venueId: 'v1',
      venueName: 'MAIN',
      shared: false,
      positions: [{ id: 'p1', name: 'DUTY MANAGER', colour: '#0F0' }],
    },
    {
      id: 's2',
      firstName: 'ANN',
      lastName: 'ROB',
      name: 'ANN ROB',
      workProfile: 'OPERATIONAL',
      isActive: true,
      venueId: 'v2',
      venueName: 'OTHER',
      shared: true,
      positions: [{ id: 'p2', name: 'BAR', colour: '#F00' }],
    },
  ],
}

const summary: StaffSummary = buildStaffSummary({
  venueId: 'v1',
  venueName: 'MAIN',
  today: '2026-12-18',
  generatedAt: '2026-12-18T00:00:00.000Z',
  person: {
    id: 's1',
    firstName: 'BEA',
    lastName: 'LEE',
    name: 'BEA LEE',
    workProfile: 'OPERATIONAL',
    isActive: true,
    venueId: 'v1',
    venueName: 'MAIN',
    shared: false,
    positions: [{ id: 'p1', name: 'DUTY MANAGER', colour: '#0F0' }],
  },
  permissions: summaryBoxPermissions({
    viewerGrants: [
      'training.playbook.view',
      'team.roster.view',
      'team.availability.view',
      'performance.reports.view',
      'team.staffbreaches.view',
      'team.licences.view',
    ],
    staffParkingEnabled: false,
  }),
  shifts: { items: [], pendingClaims: 0, approvedClaims: 0 },
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  mocks.push.mockReset()
  mocks.immersive.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkerStaffDirectoryClient', () => {
  it('groups operational staff by position as square tiles and opens the summary with a back path', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/worker/staff-directory') return Promise.resolve(json(directory))
      if (url === '/api/worker/staff-directory/s1') return Promise.resolve(json(summary))
      return Promise.resolve(json({}, 404))
    })
    render(<WorkerStaffDirectoryClient />)

    expect(await screen.findByText('STAFF DIRECTORY')).toBeInTheDocument()
    expect(await screen.findByText('DUTY MANAGER')).toBeInTheDocument()
    expect(screen.getByText('BAR')).toBeInTheDocument()
    expect(screen.getByText('ANN ROB')).toBeInTheDocument()
    expect(screen.getByText('SHARED')).toBeInTheDocument()
    // Summary not open yet → immersive off.
    expect(mocks.immersive).toHaveBeenLastCalledWith(false)

    fireEvent.click(screen.getByRole('button', { name: /BEA LEE/ }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/worker/staff-directory/s1'),
    )
    expect(await screen.findByTestId('staff-summary-panel')).toBeInTheDocument()
    expect(screen.getByTestId('summary-box-training').getAttribute('href')).toBe(
      '/w/training-status?staffId=s1',
    )
    expect(mocks.immersive).toHaveBeenLastCalledWith(true)

    fireEvent.click(screen.getByRole('button', { name: '← BACK' }))
    await waitFor(() => expect(screen.queryByTestId('staff-summary-panel')).toBeNull())
    expect(screen.getByText('ANN ROB')).toBeInTheDocument()
    expect(mocks.immersive).toHaveBeenLastCalledWith(false)
  })

  it('shows the access-denied error for a 403 directory response', async () => {
    fetchMock.mockResolvedValue(json({ error: 'ACCESS DENIED' }, 403))
    render(<WorkerStaffDirectoryClient />)
    expect(await screen.findByText('ACCESS DENIED')).toBeInTheDocument()
  })

  it('redirects to the worker login on 401', async () => {
    fetchMock.mockResolvedValue(json({ error: 'Unauthorized' }, 401))
    render(<WorkerStaffDirectoryClient />)
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/w/login'))
  })

  it('logs a call and refreshes the open person summary', async () => {
    const contactPermissions = summaryBoxPermissions({
      viewerGrants: [],
      viewerWorkerKeys: ['worker.team.view', 'worker.team.contacts', 'worker.team.call'],
      staffParkingEnabled: false,
    })
    const draft = {
      venueId: 'v1',
      venueName: 'MAIN',
      today: '2026-12-18',
      generatedAt: '2026-12-18T00:00:00.000Z',
      person: summary.person,
      permissions: contactPermissions,
      canLogCall: true,
      contact: {
        phone: '021 555 0100',
        contactEmail: 'staff@example.com',
        address: '12 TEST ST',
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        calls: [],
      },
    }
    const beforeCall = buildStaffSummary(draft)
    const afterCall = buildStaffSummary({
      ...draft,
      contact: {
        ...draft.contact,
        calls: [
          {
            id: 'c1',
            staffId: 's1',
            calledById: 'm1',
            calledByName: 'BEA LEE',
            calledAt: '2026-12-18T09:30:00.000Z',
            note: 'Rang about shift',
          },
        ],
      },
    })
    let summaryLoads = 0
    const postBodies: unknown[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/worker/staff-directory') return Promise.resolve(json(directory))
      if (url === '/api/worker/staff-directory/s1') {
        summaryLoads += 1
        return Promise.resolve(json(summaryLoads === 1 ? beforeCall : afterCall))
      }
      if (url === '/api/worker/staff-directory/s1/calls' && init?.method === 'POST') {
        postBodies.push(JSON.parse(String(init.body)))
        return Promise.resolve(json({ id: 'c1' }, 201))
      }
      return Promise.resolve(json({}, 404))
    })
    render(<WorkerStaffDirectoryClient />)
    fireEvent.click(await screen.findByRole('button', { name: /BEA LEE/ }))
    await screen.findByTestId('staff-summary-panel')
    fireEvent.click(screen.getByTestId('log-call-button'))
    const modal = screen.getByTestId('log-call-modal')
    fireEvent.change(within(modal).getByPlaceholderText('OPTIONAL NOTE / OUTCOME'), {
      target: { value: 'Rang about shift' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'LOG CALL' }))

    await waitFor(() => expect(postBodies).toHaveLength(1))
    expect(postBodies[0]).toMatchObject({ note: 'Rang about shift' })
    await waitFor(() => expect(summaryLoads).toBe(2))
    await waitFor(() => expect(screen.queryByTestId('log-call-modal')).toBeNull())
    fireEvent.click(screen.getByTestId('summary-box-contact'))
    expect(await screen.findByText('Rang about shift')).toBeInTheDocument()
    expect(screen.getByText('BY BEA LEE')).toBeInTheDocument()
  })
})
