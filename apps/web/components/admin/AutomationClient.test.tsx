import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AutomationClient } from './AutomationClient'

const JOB = {
  id: 'j1',
  name: 'BIDFOOD INVOICES',
  description: 'MONTHLY CAPTURE',
  status: 'DRAFT',
  scope: { from: '2026-11-01', to: '2026-11-30' },
  lastRunAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  runs: [{ id: 'r1', status: 'SUCCEEDED', createdAt: '2026-12-02T00:00:00.000Z', finishedAt: null }],
  _count: { runs: 1, changeSets: 1 },
}

const RUN = {
  id: 'r1',
  jobId: 'j1',
  status: 'SUCCEEDED',
  mode: 'PLAN',
  startedAt: '2026-12-02T00:00:00.000Z',
  finishedAt: '2026-12-02T00:01:00.000Z',
  errorCode: null,
  errorMessage: null,
  logJson: null,
  screenshotPath: null,
  createdAt: '2026-12-02T00:00:00.000Z',
  job: { id: 'j1', name: 'BIDFOOD INVOICES' },
  changeSet: { id: 'cs1', title: 'MANUAL IMPORT — ACME FOODS INV-7', status: 'PENDING_APPROVAL' },
}

const CHANGE_SET = {
  id: 'cs1',
  title: 'MANUAL IMPORT — ACME FOODS INV-7',
  status: 'PENDING_APPROVAL',
  source: 'MANUAL_IMPORT',
  createdAt: '2026-12-03T00:00:00.000Z',
  submittedAt: '2026-12-03T00:00:00.000Z',
  summary: { supplierName: 'ACME FOODS', number: 'INV-7', total: 115, lineCount: 2 },
  job: null,
  _count: { changes: 3 },
}

const PARENT_CHANGE = {
  id: 'ch1',
  changeSetId: 'cs1',
  parentChangeId: null,
  targetKind: 'SUPPLIER_INVOICE',
  action: 'CREATE',
  summary: 'INVOICE INV-7 · ACME FOODS · $115.00',
  beforeJson: null,
  afterJson: { number: 'INV-7', total: 115, lines: [{ qty: 1 }, { qty: 2 }] },
  status: 'PENDING',
  exceptionCode: null,
  exceptionMessage: null,
  sortOrder: 0,
}

const PRICE_CHILD = {
  ...PARENT_CHANGE,
  id: 'ch2',
  parentChangeId: 'ch1',
  targetKind: 'INVENTORY_PRICE',
  action: 'UPDATE',
  summary: 'COST 10.00 → 11.00',
  beforeJson: { costPrice: 10 },
  afterJson: { costPrice: 11 },
  sortOrder: 1,
}

const STOCK_CHILD = {
  ...PARENT_CHANGE,
  id: 'ch3',
  parentChangeId: 'ch1',
  targetKind: 'INVENTORY_STOCK',
  action: 'ADJUST',
  summary: '+2 BAGS',
  beforeJson: { totalQty: 4 },
  afterJson: { totalQty: 6 },
  sortOrder: 2,
}

const CHANGE_SET_DETAIL = {
  ...CHANGE_SET,
  changes: [PARENT_CHANGE, PRICE_CHILD, STOCK_CHILD],
}

const AUDIT = [
  {
    id: 'a1',
    action: 'CHANGE_SET_CREATED',
    actorId: 'u1',
    jobId: null,
    runId: null,
    changeSetId: 'cs1',
    changeId: 'ch1',
    field: null,
    note: 'SAVED FROM MANUAL INVOICE IMPORT',
    createdAt: '2026-12-03T00:00:00.000Z',
  },
]

let posts: Record<string, unknown>[] = []
let puts: Record<string, unknown>[] = []

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
}

function mockFetch() {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url)
    if (href === '/api/admin/automation/jobs/j1' && init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)))
      return json({ ...JOB, ...JSON.parse(String(init.body)) })
    }
    if (href.includes('/api/admin/automation/jobs/j1')) {
      return json({ ...JOB, runs: [RUN], changeSets: [CHANGE_SET] })
    }
    if (href.includes('/api/admin/automation/change-sets/cs1')) return json(CHANGE_SET_DETAIL)
    if (href.includes('/api/admin/automation/jobs?')) return json([JOB])
    if (href.includes('/api/admin/automation/runs?')) return json([RUN])
    if (href.includes('/api/admin/automation/change-sets?')) return json([CHANGE_SET])
    if (href.includes('/api/admin/automation/audit?')) return json(AUDIT)
    if (href === '/api/admin/automation/jobs' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      return json({ id: 'new-job', name: 'WEEKLY CAPTURE', status: 'ACTIVE' }, 201)
    }
    return json(null)
  }) as unknown as typeof fetch
}

function renderClient(overrides: { canView?: boolean; canCreate?: boolean } = {}) {
  return render(
    <AutomationClient
      role="ADMIN"
      sessionVenueId="v1"
      defaultVenueId="v1"
      canView={overrides.canView ?? true}
      canCreate={overrides.canCreate ?? true}
    />,
  )
}

describe('AutomationClient', () => {
  beforeEach(() => {
    posts = []
    puts = []
    globalThis.fetch = mockFetch()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists jobs and creates a job with a scope', async () => {
    renderClient()
    await screen.findByText('BIDFOOD INVOICES')
    expect(screen.getByText('MONTHLY CAPTURE')).toBeTruthy()

    fireEvent.click(screen.getByText('+ NEW JOB'))
    fireEvent.change(screen.getByLabelText('JOB NAME'), { target: { value: 'WEEKLY CAPTURE' } })
    fireEvent.change(screen.getByLabelText('JOB STATUS'), { target: { value: 'ACTIVE' } })
    fireEvent.change(screen.getByLabelText('SCOPE FROM'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getByText('CREATE JOB'))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({
      venueId: 'v1',
      name: 'WEEKLY CAPTURE',
      description: null,
      status: 'ACTIVE',
      scope: { from: '2026-12-01', to: null },
    })
    await screen.findByText('JOB CREATED')
  })

  it('shows a job run history and opens the audit drawer', async () => {
    renderClient()
    await screen.findByText('BIDFOOD INVOICES')
    fireEvent.click(screen.getByText('BIDFOOD INVOICES'))

    await screen.findByText('RUNS')
    await screen.findByText('SUCCEEDED')
    expect(screen.getByText('NO CAPTURE ADAPTER IS CONFIGURED IN THIS PHASE')).toBeTruthy()

    fireEvent.click(screen.getByText('AUDIT'))
    await screen.findByText('CHANGE SET CREATED')
    expect(screen.getByText('SAVED FROM MANUAL INVOICE IMPORT')).toBeTruthy()
  })

  it('edits an existing job from its detail panel', async () => {
    renderClient()
    await screen.findByText('BIDFOOD INVOICES')
    fireEvent.click(screen.getByText('BIDFOOD INVOICES'))

    await screen.findByText('NO CAPTURE ADAPTER IS CONFIGURED IN THIS PHASE')
    fireEvent.click(screen.getByText('EDIT'))
    fireEvent.change(screen.getByLabelText('JOB NAME'), { target: { value: 'BIDFOOD MONTHLY' } })
    fireEvent.change(screen.getByLabelText('JOB STATUS'), { target: { value: 'ACTIVE' } })
    fireEvent.change(screen.getByLabelText('SCOPE FROM'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('SCOPE TO'), { target: { value: '' } })
    fireEvent.click(screen.getByText('SAVE JOB'))

    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toMatchObject({
      venueId: 'v1',
      name: 'BIDFOOD MONTHLY',
      status: 'ACTIVE',
      scope: null,
    })
    await screen.findByText('JOB UPDATED')
  })

  it('renders a change set with parent and child cost/stock rows', async () => {
    renderClient()
    await screen.findByText('BIDFOOD INVOICES')

    fireEvent.click(screen.getByText('CHANGE SETS'))
    await screen.findByText('MANUAL IMPORT — ACME FOODS INV-7')
    fireEvent.click(screen.getByText('MANUAL IMPORT — ACME FOODS INV-7'))

    await screen.findByText(/INVOICE · CREATE/)
    expect(screen.getByText(/COST PRICE · UPDATE/)).toBeTruthy()
    expect(screen.getByText(/STOCK ADJUSTMENT · ADJUST/)).toBeTruthy()
    expect(screen.getByText(/COST 10.00 → 11.00/)).toBeTruthy()
  })

  it('shows a locked state without the view grant', () => {
    renderClient({ canView: false })
    expect(screen.getByText(/OPS\.AUTOMATION\.VIEW/)).toBeTruthy()
  })

  it('hides job creation without the create grant', async () => {
    renderClient({ canCreate: false })
    await screen.findByText('BIDFOOD INVOICES')
    expect(screen.queryByText('+ NEW JOB')).toBeNull()
  })
})
