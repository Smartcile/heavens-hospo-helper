import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { WorkerTipsClient } from '@/components/worker/WorkerTipsClient'

const PERIOD = {
  id: 'p1',
  label: 'FEBRUARY 2026',
  fromDate: '2026-02-01T00:00:00.000Z',
  toDate: '2026-02-28T00:00:00.000Z',
  notes: null,
  fullyIssuedAt: null,
  poolTotal: 100,
  progress: {
    total: 2,
    planned: 0,
    approved: 1,
    issued: 1,
    fullyIssued: 0,
    issuedCount: 1,
    percent: 50,
    approvedPercent: 100,
    stage: 'ISSUED',
    complete: false,
  },
  shares: [
    {
      id: 'r1',
      staffId: 's1',
      name: 'LIAM SMITH',
      hours: 10,
      shareWeight: 1,
      sortOrder: 0,
      status: 'ISSUED',
      amount: 50,
      hoursShare: 1,
      suggestedWeight: 1,
      suggestedAmount: 100,
      departmentName: 'FOH',
    },
    {
      id: 'r2',
      staffId: 's2',
      name: 'SHAYLA JONES',
      hours: 5,
      shareWeight: 1,
      sortOrder: 1,
      status: 'APPROVED',
      amount: 50,
      hoursShare: 1,
      suggestedWeight: 1,
      suggestedAmount: 100,
      departmentName: 'KITCHEN',
    },
  ],
}

const PLANNED_PERIOD = {
  ...PERIOD,
  progress: {
    total: 2,
    planned: 2,
    approved: 0,
    issued: 0,
    fullyIssued: 0,
    issuedCount: 0,
    percent: 0,
    approvedPercent: 0,
    stage: 'PLANNED',
    complete: false,
  },
  shares: [
    {
      id: 'r3',
      staffId: 's3',
      name: 'NOAH KING',
      hours: 8,
      shareWeight: 1,
      sortOrder: 0,
      status: 'PLANNED',
      amount: 50,
      hoursShare: 1,
      suggestedWeight: 1,
      suggestedAmount: 50,
      departmentName: 'FOH',
    },
    {
      id: 'r4',
      staffId: 's4',
      name: 'MIA LEE',
      hours: 8,
      shareWeight: 1,
      sortOrder: 1,
      status: 'PLANNED',
      amount: 50,
      hoursShare: 1,
      suggestedWeight: 1,
      suggestedAmount: 50,
      departmentName: 'FOH',
    },
  ],
}

const json = (data: unknown, ok = true, status = 200) =>
  Promise.resolve({ ok, status, json: () => Promise.resolve(data) } as Response)

describe('WorkerTipsClient', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows amounts to the manager and marks an approved share issued', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/tips') return json({ periods: [PERIOD] })
      if (String(url).includes('/issue')) return json({ share: {}, fullyIssued: false })
      return json({})
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.getAllByText('$50.00').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByLabelText('Issue note for SHAYLA JONES'), {
      target: { value: 'CASH HANDED' },
    })
    fireEvent.click(screen.getByText('MARK ISSUED'))

    await waitFor(() => {
      const issueCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/issue'))
      expect(issueCall).toBeTruthy()
      expect(String(issueCall![0])).toBe('/api/worker/tips/r2/issue')
      const body = JSON.parse((issueCall![1] as RequestInit).body as string)
      expect(body.note).toBe('CASH HANDED')
    })
    // A successful transition reloads the desk.
    expect(fetchMock.mock.calls.filter(([u]) => String(u) === '/api/worker/tips').length).toBeGreaterThanOrEqual(2)
  })

  it('shows the per-status counts on the period', async () => {
    globalThis.fetch = vi.fn(() => json({ periods: [PERIOD] })) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.getByText(/0 PLANNED · 1 APPROVED · 1 ISSUED/)).toBeTruthy()
  })

  it('approves a planned share and posts the optional note to the approve route', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/tips') return json({ periods: [PLANNED_PERIOD] })
      if (String(url).includes('/approve')) return json({ share: {} })
      return json({})
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())

    fireEvent.change(screen.getByLabelText('Approval note for NOAH KING'), {
      target: { value: 'CHECKED HOURS' },
    })
    fireEvent.click(screen.getAllByText('APPROVE')[0])

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/approve'))
      expect(call).toBeTruthy()
      expect(String(call![0])).toBe('/api/worker/tips/r3/approve')
      const body = JSON.parse((call![1] as RequestInit).body as string)
      expect(body.note).toBe('CHECKED HOURS')
    })
    // A successful transition reloads the desk.
    expect(fetchMock.mock.calls.filter(([u]) => String(u) === '/api/worker/tips').length).toBeGreaterThanOrEqual(2)
  })

  it('requires confirmation for APPROVE ALL and posts the bulk note', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/tips') return json({ periods: [PLANNED_PERIOD] })
      if (String(url).includes('/approve-all')) return json({ approved: 2, skipped: 0 })
      return json({})
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('APPROVE ALL (2)')).toBeTruthy())

    fireEvent.click(screen.getByText('APPROVE ALL (2)'))
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/approve-all'))).toBe(false)

    fireEvent.change(screen.getByLabelText('Bulk approval note'), { target: { value: 'ALL GOOD' } })
    fireEvent.click(screen.getByText('CONFIRM'))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/approve-all'))
      expect(call).toBeTruthy()
      expect(String(call![0])).toBe('/api/worker/tips/periods/p1/approve-all')
      const body = JSON.parse((call![1] as RequestInit).body as string)
      expect(body.note).toBe('ALL GOOD')
    })
    await waitFor(() => expect(screen.getByText('2 APPROVED · 0 SKIPPED')).toBeTruthy())
  })

  it('hides APPROVE ALL when the period is locked by a payout', async () => {
    const lockedPeriod = {
      ...PLANNED_PERIOD,
      progress: { ...PLANNED_PERIOD.progress, planned: 1, issued: 1, issuedCount: 1, stage: 'ISSUED' },
      shares: [
        PLANNED_PERIOD.shares[0],
        { ...PLANNED_PERIOD.shares[1], status: 'ISSUED' },
      ],
    }
    globalThis.fetch = vi.fn(() =>
      json({ periods: [lockedPeriod] }),
    ) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.queryByText(/APPROVE ALL/)).toBeNull()
    // The stray PLANNED row also loses per-person approval while locked.
    expect(screen.queryByText('APPROVE')).toBeNull()
  })

  it('hides APPROVE ALL when the manager cannot approve', async () => {
    globalThis.fetch = vi.fn(() =>
      json({ periods: [PLANNED_PERIOD] }),
    ) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove={false} canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.queryByText(/APPROVE ALL/)).toBeNull()
  })

  it('hides APPROVE ALL when no share is planned', async () => {
    globalThis.fetch = vi.fn(() => json({ periods: [PERIOD] })) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.queryByText(/APPROVE ALL/)).toBeNull()
  })

  it('gates MARK ISSUED on canIssue independently of canApprove', async () => {
    const mixedPeriod = {
      ...PLANNED_PERIOD,
      progress: { ...PLANNED_PERIOD.progress, planned: 1, approved: 1 },
      shares: [PLANNED_PERIOD.shares[0], PERIOD.shares[1]],
    }
    globalThis.fetch = vi.fn(() => json({ periods: [mixedPeriod] })) as unknown as typeof fetch

    const issueOnly = render(<WorkerTipsClient canApprove={false} canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.getByText('MARK ISSUED')).toBeTruthy()
    expect(screen.queryByText('APPROVE')).toBeNull()
    issueOnly.unmount()

    const approveOnly = render(<WorkerTipsClient canApprove canIssue={false} />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.queryByText('MARK ISSUED')).toBeNull()
    expect(screen.getByText('APPROVE')).toBeTruthy()
    approveOnly.unmount()
  })

  it('shows a fully-issued banner', async () => {
    globalThis.fetch = vi.fn(() =>
      json({
        periods: [
          {
            ...PERIOD,
            fullyIssuedAt: '2026-03-01T00:00:00.000Z',
            progress: { ...PERIOD.progress, stage: 'FULLY_ISSUED', complete: true, fullyIssued: 2, issuedCount: 2, percent: 100 },
            shares: PERIOD.shares.map((s) => ({ ...s, status: 'FULLY_ISSUED' })),
          },
        ],
      }),
    ) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getAllByText(/FULLY ISSUED/).length).toBeGreaterThan(0))
    expect(screen.queryByText('MARK ISSUED')).toBeNull()
  })

  it('shows each person\u2019s department on the issuance desk', async () => {
    globalThis.fetch = vi.fn(() => json({ periods: [PERIOD] })) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.getByText(/FOH/)).toBeTruthy()
    expect(screen.getByText(/KITCHEN/)).toBeTruthy()
  })

  it('shows access denied when the route refuses floor staff', async () => {
    globalThis.fetch = vi.fn(() => json({ error: 'ACCESS DENIED' }, false, 403)) as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('ACCESS DENIED — MANAGERS ONLY')).toBeTruthy())
  })

  it('shows REVERT TO APPROVED on issued rows only, and only with canIssue', async () => {
    globalThis.fetch = vi.fn(() => json({ periods: [PERIOD] })) as unknown as typeof fetch

    const withIssue = render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.getAllByText('REVERT TO APPROVED')).toHaveLength(1)
    withIssue.unmount()

    const withoutIssue = render(<WorkerTipsClient canApprove canIssue={false} />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(screen.queryByText('REVERT TO APPROVED')).toBeNull()
    withoutIssue.unmount()
  })

  it('requires a reason in the revert modal and posts it to the revert route', async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (String(url) === '/api/worker/tips') return json({ periods: [PERIOD] })
      if (String(url).includes('/revert-issue')) return json({ share: { id: 'r1', status: 'APPROVED' } })
      return json({})
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('REVERT TO APPROVED')).toBeTruthy())
    fireEvent.click(screen.getByText('REVERT TO APPROVED'))

    // The confirmation names the person and the amount.
    expect(screen.getByText('REVERT LIAM SMITH · $50.00?')).toBeTruthy()
    expect(screen.getByText(/ONLY IF THE MONEY WAS NOT HANDED OUT/)).toBeTruthy()

    fireEvent.click(screen.getByText('REVERT'))
    await waitFor(() => expect(screen.getByText('A REASON IS REQUIRED')).toBeTruthy())
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/revert-issue'))).toBe(false)

    fireEvent.change(screen.getByLabelText('Revert reason'), { target: { value: 'WRONG TAP' } })
    fireEvent.click(screen.getByText('REVERT'))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/revert-issue'))
      expect(call).toBeTruthy()
      expect(String(call![0])).toBe('/api/worker/tips/r1/revert-issue')
      const body = JSON.parse((call![1] as RequestInit).body as string)
      expect(body.reason).toBe('WRONG TAP')
    })
    // A successful revert reloads the desk.
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u) === '/api/worker/tips').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows per-person notes only after SHOW NOTES is toggled', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (String(url) === '/api/worker/tips?notes=1') {
        return json({
          periods: [
            {
              ...PERIOD,
              shares: PERIOD.shares.map((s) => ({
                ...s,
                notes: [{ id: `n-${s.id}`, body: `${s.name} NOTE`, createdAt: '2026-11-12T03:00:00.000Z' }],
              })),
            },
          ],
        })
      }
      if (String(url) === '/api/worker/tips') return json({ periods: [PERIOD] })
      return json({})
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(<WorkerTipsClient canApprove canIssue />)
    await waitFor(() => expect(screen.getByText('FEBRUARY 2026')).toBeTruthy())
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/worker/tips?notes=1')).toBe(false)
    expect(screen.queryByText('LIAM SMITH NOTE')).toBeNull()

    fireEvent.click(screen.getByText('SHOW NOTES'))

    await waitFor(() => expect(screen.getByText('LIAM SMITH NOTE')).toBeTruthy())
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/worker/tips?notes=1')).toBe(true)
  })
})
