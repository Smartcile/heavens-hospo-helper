'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Drawer } from '@/components/ui/Drawer'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { getActiveVenueId } from '@/lib/active-venue'
import {
  changeActionLabel,
  defaultApprovalSelection,
  diffChange,
  formatDiffValue,
  groupChangesForReview,
  summariseChangeSet,
  targetKindLabel,
  type ChangeAction,
  type ChangeSetStatus,
  type ChangeStatus,
  type GroupedChild,
  type TargetKind,
} from '@/lib/automation/change-set'
import { describeAuditAction, sortAuditNewestFirst } from '@/lib/automation/audit'

interface JobRunSummary {
  id: string
  status: string
  createdAt: string
  finishedAt: string | null
}

interface JobRow {
  id: string
  name: string
  description: string | null
  status: string
  scope: unknown
  lastRunAt: string | null
  createdAt: string
  runs?: JobRunSummary[]
  _count?: { runs: number; changeSets: number }
}

interface RunRow {
  id: string
  jobId: string
  status: string
  mode: string
  startedAt: string | null
  finishedAt: string | null
  errorCode: string | null
  errorMessage: string | null
  logJson: unknown
  screenshotPath: string | null
  createdAt: string
  job?: { id: string; name: string } | null
  changeSet?: { id: string; title: string; status: string } | null
}

interface ChangeRow {
  id: string
  changeSetId: string
  parentChangeId: string | null
  targetKind: TargetKind
  action: ChangeAction
  summary: string | null
  beforeJson: unknown
  afterJson: unknown
  status: ChangeStatus
  exceptionCode: string | null
  exceptionMessage: string | null
  approvedAt?: string | null
  appliedAt?: string | null
  sortOrder: number
}

interface ChangeSetSummaryJson {
  supplierName?: string
  number?: string
  total?: number
  lineCount?: number
}

interface ChangeSetRow {
  id: string
  title: string
  status: ChangeSetStatus
  source: string
  createdAt: string
  submittedAt: string | null
  approvedAt?: string | null
  rejectedAt?: string | null
  appliedAt?: string | null
  summary: ChangeSetSummaryJson | null
  job?: { id: string; name: string } | null
  _count?: { changes: number }
  changes?: ChangeRow[]
  runs?: RunRow[]
}

/** Shape returned by the apply route; kept local so the client never imports the
 *  Prisma-backed `apply.server.ts`. */
interface ApplyResultView {
  changeId: string
  status: 'APPLIED' | 'FAILED' | 'BLOCKED'
  verified: boolean
  idempotent?: boolean
  invoiceId?: string
  error?: string
  mismatches?: string[]
}

type DecisionKind = 'APPROVE' | 'REJECT' | 'APPLY'

interface DecisionConfirm {
  kind: DecisionKind
  ids: string[]
}

interface JobDetail extends JobRow {
  runs: RunRow[]
  changeSets: ChangeSetRow[]
}

interface AuditRow {
  id: string
  action: string
  actorId: string | null
  jobId: string | null
  runId: string | null
  changeSetId: string | null
  changeId: string | null
  field: string | null
  note: string | null
  createdAt: string
}

const JOB_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED']

function statusClass(status: string): string {
  switch (status) {
    case 'APPROVED':
    case 'APPLIED':
    case 'SUCCEEDED':
      return 'text-success'
    case 'REJECTED':
    case 'FAILED':
      return 'text-danger'
    case 'PENDING_APPROVAL':
    case 'PARTIALLY_APPROVED':
    case 'RUNNING':
    case 'QUEUED':
      return 'text-warning'
    default:
      return 'text-grey-light'
  }
}

function shortDate(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : '—'
}

function scopeDates(scope: unknown): { from: string; to: string } {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return { from: '', to: '' }
  const value = scope as { from?: unknown; to?: unknown }
  return {
    from: typeof value.from === 'string' ? value.from.slice(0, 10) : '',
    to: typeof value.to === 'string' ? value.to.slice(0, 10) : '',
  }
}

function displayValue(value: unknown): string {
  if (Array.isArray(value)) return `${value.length} LINE(S)`
  return formatDiffValue(value)
}

export function AutomationClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canView = true,
  canCreate = true,
  canApprove = true,
  canApply = true,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  canView?: boolean
  canCreate?: boolean
  canApprove?: boolean
  canApply?: boolean
}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [tab, setTab] = useState<'JOBS' | 'CHANGE_SETS'>('JOBS')

  const [jobs, setJobs] = useState<JobRow[]>([])
  const [runs, setRuns] = useState<RunRow[]>([])
  const [changeSets, setChangeSets] = useState<ChangeSetRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [jobDetail, setJobDetail] = useState<JobDetail | null>(null)
  const [jobDetailLoading, setJobDetailLoading] = useState(false)

  const [selectedChangeSetId, setSelectedChangeSetId] = useState<string | null>(null)
  const [changeSetDetail, setChangeSetDetail] = useState<ChangeSetRow | null>(null)
  const [changeSetLoading, setChangeSetLoading] = useState(false)

  const [auditOpen, setAuditOpen] = useState(false)
  const [auditTitle, setAuditTitle] = useState('AUTOMATION AUDIT')
  const [auditEvents, setAuditEvents] = useState<AuditRow[]>([])
  const [auditLoading, setAuditLoading] = useState(false)

  const [jobModalOpen, setJobModalOpen] = useState(false)
  const [editingJobId, setEditingJobId] = useState<string | null>(null)
  const [jobName, setJobName] = useState('')
  const [jobDescription, setJobDescription] = useState('')
  const [jobStatus, setJobStatus] = useState('DRAFT')
  const [scopeFrom, setScopeFrom] = useState('')
  const [scopeTo, setScopeTo] = useState('')
  const [savingJob, setSavingJob] = useState(false)
  const [jobError, setJobError] = useState('')

  const [selectedChangeIds, setSelectedChangeIds] = useState<string[]>([])
  const [decisionNote, setDecisionNote] = useState('')
  const [deciding, setDeciding] = useState(false)
  const [actionError, setActionError] = useState('')
  const [confirm, setConfirm] = useState<DecisionConfirm | null>(null)
  const [applyResults, setApplyResults] = useState<Record<string, ApplyResultView>>({})

  const loadAll = useCallback(async () => {
    if (!venueId || !canView) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ venueId })
      const [jobsRes, runsRes, setsRes] = await Promise.all([
        fetch(`/api/admin/automation/jobs?${params.toString()}`),
        fetch(`/api/admin/automation/runs?${params.toString()}`),
        fetch(`/api/admin/automation/change-sets?${params.toString()}`),
      ])
      const [jobsBody, runsBody, setsBody] = await Promise.all([
        jobsRes.json().catch(() => []),
        runsRes.json().catch(() => []),
        setsRes.json().catch(() => []),
      ])
      if (!jobsRes.ok || !runsRes.ok || !setsRes.ok) {
        setError('COULD NOT LOAD AUTOMATION DATA')
        return
      }
      setJobs(Array.isArray(jobsBody) ? jobsBody : [])
      setRuns(Array.isArray(runsBody) ? runsBody : [])
      setChangeSets(Array.isArray(setsBody) ? setsBody : [])
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId, canView])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const loadJob = useCallback(
    async (id: string) => {
      if (!venueId) return
      setJobDetailLoading(true)
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(`/api/admin/automation/jobs/${id}?${params.toString()}`)
        const body = await res.json().catch(() => ({}))
        setJobDetail(res.ok ? (body as JobDetail) : null)
      } catch {
        setJobDetail(null)
      } finally {
        setJobDetailLoading(false)
      }
    },
    [venueId],
  )

  useEffect(() => {
    if (selectedJobId) void loadJob(selectedJobId)
    else setJobDetail(null)
  }, [selectedJobId, loadJob])

  const loadChangeSet = useCallback(
    async (id: string) => {
      if (!venueId) return
      setChangeSetLoading(true)
      try {
        const params = new URLSearchParams({ venueId })
        const res = await fetch(`/api/admin/automation/change-sets/${id}?${params.toString()}`)
        const body = await res.json().catch(() => ({}))
        setChangeSetDetail(res.ok ? (body as ChangeSetRow) : null)
      } catch {
        setChangeSetDetail(null)
      } finally {
        setChangeSetLoading(false)
      }
    },
    [venueId],
  )

  useEffect(() => {
    if (selectedChangeSetId) void loadChangeSet(selectedChangeSetId)
    else setChangeSetDetail(null)
  }, [selectedChangeSetId, loadChangeSet])

  useEffect(() => {
    if (!changeSetDetail) {
      setSelectedChangeIds([])
      return
    }
    setSelectedChangeIds(defaultApprovalSelection(changeSetDetail.changes ?? []))
    setDecisionNote('')
  }, [changeSetDetail])

  useEffect(() => {
    setApplyResults({})
    setActionError('')
  }, [selectedChangeSetId])

  const openAudit = useCallback(
    async (filter: { jobId?: string; changeSetId?: string }, title: string) => {
      if (!venueId) return
      setAuditOpen(true)
      setAuditTitle(title)
      setAuditEvents([])
      setAuditLoading(true)
      try {
        const params = new URLSearchParams({ venueId, limit: '100' })
        if (filter.jobId) params.set('jobId', filter.jobId)
        if (filter.changeSetId) params.set('changeSetId', filter.changeSetId)
        const res = await fetch(`/api/admin/automation/audit?${params.toString()}`)
        const body = await res.json().catch(() => [])
        setAuditEvents(res.ok && Array.isArray(body) ? (body as AuditRow[]) : [])
      } catch {
        setAuditEvents([])
      } finally {
        setAuditLoading(false)
      }
    },
    [venueId],
  )

  function openNewJob() {
    setEditingJobId(null)
    setJobName('')
    setJobDescription('')
    setJobStatus('DRAFT')
    setScopeFrom('')
    setScopeTo('')
    setJobError('')
    setJobModalOpen(true)
  }

  function openEditJob(job: JobRow) {
    const scope = scopeDates(job.scope)
    setEditingJobId(job.id)
    setJobName(job.name)
    setJobDescription(job.description ?? '')
    setJobStatus(job.status)
    setScopeFrom(scope.from)
    setScopeTo(scope.to)
    setJobError('')
    setJobModalOpen(true)
  }

  async function saveJob() {
    if (!venueId) return
    if (!jobName.trim()) {
      setJobError('NAME IS REQUIRED')
      return
    }
    setSavingJob(true)
    setJobError('')
    try {
      const payload = {
        venueId,
        name: jobName.trim(),
        description: jobDescription.trim() || null,
        status: jobStatus,
        scope: scopeFrom || scopeTo ? { from: scopeFrom || null, to: scopeTo || null } : null,
      }
      const res = await fetch(
        editingJobId
          ? `/api/admin/automation/jobs/${editingJobId}`
          : '/api/admin/automation/jobs',
        {
          method: editingJobId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setJobError(String(body.error ?? 'COULD NOT SAVE THE JOB'))
        return
      }
      setJobModalOpen(false)
      setNotice(editingJobId ? 'JOB UPDATED' : 'JOB CREATED')
      await loadAll()
      if (selectedJobId === editingJobId) await loadJob(editingJobId as string)
    } catch {
      setJobError('COULD NOT REACH THE SERVER')
    } finally {
      setSavingJob(false)
    }
  }

  const groupedChanges = useMemo(
    () =>
      changeSetDetail
        ? groupChangesForReview(changeSetDetail.changes ?? [])
        : { groups: [], orphans: [] },
    [changeSetDetail],
  )
  const changeSummary = useMemo(
    () => (changeSetDetail ? summariseChangeSet(changeSetDetail.changes ?? []) : null),
    [changeSetDetail],
  )
  const sortedAudit = useMemo(() => sortAuditNewestFirst(auditEvents), [auditEvents])
  const pendingChangeIds = useMemo(
    () =>
      (changeSetDetail?.changes ?? [])
        .filter((change) => change.status === 'PENDING')
        .map((change) => change.id),
    [changeSetDetail],
  )
  const approvedChangeIds = useMemo(
    () =>
      (changeSetDetail?.changes ?? [])
        .filter((change) => change.status === 'APPROVED' && !change.parentChangeId)
        .map((change) => change.id),
    [changeSetDetail],
  )
  const changeById = useMemo(
    () => new Map((changeSetDetail?.changes ?? []).map((change) => [change.id, change])),
    [changeSetDetail],
  )
  const selectedSet = useMemo(() => new Set(selectedChangeIds), [selectedChangeIds])
  const isPendingSet = changeSetDetail?.status === 'PENDING_APPROVAL'
  const isApprovedSet =
    changeSetDetail?.status === 'APPROVED' || changeSetDetail?.status === 'PARTIALLY_APPROVED'

  function includeDisabledReason(change: ChangeRow): string | null {
    if (change.status !== 'PENDING') return 'SETTLED'
    if (change.exceptionCode) return 'EXCEPTION'
    if (change.parentChangeId) {
      const parent = changeById.get(change.parentChangeId)
      if (!parent) return 'PARENT MISSING'
      if (parent.status !== 'APPROVED' && parent.status !== 'APPLIED') {
        const parentIncluded =
          parent.status === 'PENDING' && !parent.exceptionCode && selectedSet.has(parent.id)
        if (!parentIncluded) return 'APPROVE THE PARENT FIRST'
      }
    }
    return null
  }

  function toggleChange(change: ChangeRow) {
    setSelectedChangeIds((current) => {
      const next = new Set(current)
      if (next.has(change.id)) {
        next.delete(change.id)
        // Dropping a parent must drop its children too, or the batch would be
        // rejected as "child needs its parent" by the server.
        for (const other of changeSetDetail?.changes ?? []) {
          if (other.parentChangeId === change.id) next.delete(other.id)
        }
      } else {
        next.add(change.id)
      }
      return [...next]
    })
  }

  async function submitDecision() {
    if (!venueId || !changeSetDetail || !confirm || confirm.kind === 'APPLY') return
    const isApprove = confirm.kind === 'APPROVE'
    setDeciding(true)
    setActionError('')
    try {
      const res = await fetch(`/api/admin/automation/change-sets/${changeSetDetail.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          approve: isApprove ? confirm.ids : [],
          reject: isApprove ? [] : confirm.ids,
          note: decisionNote.trim() || null,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: unknown; errors?: unknown }
      if (!res.ok) {
        const details =
          Array.isArray(body.errors) && body.errors.length > 0
            ? ` — ${body.errors.join(' · ')}`
            : ''
        setConfirm(null)
        setActionError(`${String(body.error ?? 'COULD NOT SAVE THE DECISION')}${details}`)
        return
      }
      setConfirm(null)
      setNotice(isApprove ? 'DECISION SAVED' : 'CHANGE SET REJECTED')
      await loadChangeSet(changeSetDetail.id)
      await loadAll()
    } catch {
      setConfirm(null)
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setDeciding(false)
    }
  }

  async function submitApply() {
    if (!venueId || !changeSetDetail || confirm?.kind !== 'APPLY') return
    setDeciding(true)
    setActionError('')
    try {
      const res = await fetch(`/api/admin/automation/change-sets/${changeSetDetail.id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        error?: unknown
        results?: unknown
        message?: unknown
        status?: unknown
      }
      if (!res.ok) {
        setConfirm(null)
        setActionError(String(body.error ?? 'COULD NOT APPLY THE CHANGE SET'))
        return
      }
      const results = Array.isArray(body.results) ? (body.results as ApplyResultView[]) : []
      const next: Record<string, ApplyResultView> = {}
      for (const result of results) next[result.changeId] = result
      setApplyResults(next)
      const verified = results.filter((result) => result.status === 'APPLIED' && result.verified).length
      const failedApply = body.status === 'FAILED'
      setConfirm(null)
      await loadChangeSet(changeSetDetail.id)
      await loadAll()
      if (failedApply) {
        setActionError('APPLY FAILED — REVIEW THE RECORDS BELOW')
      } else {
        setNotice(body.message === 'ALREADY APPLIED' ? 'ALREADY APPLIED' : `APPLIED — ${verified} VERIFIED`)
      }
    } catch {
      setConfirm(null)
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setDeciding(false)
    }
  }

  const confirmTitle =
    confirm?.kind === 'APPLY'
      ? 'APPLY CHANGE SET'
      : confirm?.kind === 'APPROVE'
        ? 'APPROVE CHANGES'
        : 'REJECT CHANGE SET'
  const confirmMessage = confirm
    ? confirm.kind === 'APPLY'
      ? `APPLY ${
          changeSetDetail?.summary?.number ? `INVOICE ${changeSetDetail.summary.number}` : 'THIS CHANGE SET'
        }${
          typeof changeSetDetail?.summary?.total === 'number'
            ? ` · ${changeSetDetail.summary.supplierName ?? 'SUPPLIER'} · $${changeSetDetail.summary.total.toFixed(2)}`
            : ''
        }?`
      : `${confirm.kind} ${confirm.ids.length} CHANGE(S)?`
    : ''

  if (!venueId) {
    return <p className="font-mono text-xs text-grey-light uppercase">SELECT A VENUE.</p>
  }

  if (!canView) {
    return (
      <Panel padding="lg" variant="outline" className="space-y-2">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">AUTOMATION</h1>
        <p className="font-mono text-xs uppercase text-grey-light">
          YOU DO NOT HAVE ACCESS TO AUTOMATION. ASK AN ADMIN FOR THE OPS.AUTOMATION.VIEW GRANT.
        </p>
      </Panel>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">AUTOMATION</h1>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            SUPPLIER-DOCUMENT JOBS, PERSISTED CHANGE SETS AND AN APPEND-ONLY AUDIT.
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            PLAN → REVIEW → APPROVE → VERIFIED APPLY. EVERY WRITE IS RE-READ AND COMPARED WITH THE APPROVED VALUES.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && <Button onClick={openNewJob}>+ NEW JOB</Button>}
          <Button variant="ghost" onClick={() => void openAudit({}, 'AUTOMATION AUDIT')}>
            AUDIT LOG
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void loadAll()} loading={loading}>
            ↻ REFRESH
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(['JOBS', 'CHANGE_SETS'] as const).map((id) => (
          <Button
            key={id}
            size="sm"
            variant={tab === id ? 'primary' : 'ghost'}
            onClick={() => setTab(id)}
          >
            {id === 'JOBS' ? 'JOBS' : 'CHANGE SETS'}
          </Button>
        ))}
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}
      {notice && <p className="font-mono text-xs text-success border border-success p-2">{notice}</p>}

      {tab === 'JOBS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6">
            <Panel padding="none" className="overflow-x-auto">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="bg-grey-dark/40">
                    {['JOB', 'STATUS', 'RUNS', 'SETS', 'LAST RUN'].map((heading) => (
                      <th
                        key={heading}
                        className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr
                      key={job.id}
                      onClick={() => setSelectedJobId(job.id)}
                      className={`border-b border-grey-mid last:border-b-0 cursor-pointer ${
                        selectedJobId === job.id ? 'bg-grey-dark/60' : 'hover:bg-grey-dark/30'
                      }`}
                    >
                      <td className="px-3 py-2 text-white">
                        <div>{job.name}</div>
                        {job.description && (
                          <div className="font-mono text-2xs uppercase text-grey-light truncate max-w-[18rem]">
                            {job.description}
                          </div>
                        )}
                      </td>
                      <td className={`px-3 py-2 whitespace-nowrap ${statusClass(job.status)}`}>{job.status}</td>
                      <td className="px-3 py-2 text-grey-light tabular-nums">
                        {job._count?.runs ?? job.runs?.length ?? 0}
                      </td>
                      <td className="px-3 py-2 text-grey-light tabular-nums">
                        {job._count?.changeSets ?? 0}
                      </td>
                      <td className="px-3 py-2 text-grey-light whitespace-nowrap">
                        {shortDate(job.lastRunAt ?? job.runs?.[0]?.createdAt)}
                      </td>
                    </tr>
                  ))}
                  {!loading && jobs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-3 font-mono text-xs text-grey-light uppercase">
                        NO AUTOMATION JOBS YET. {canCreate ? 'CREATE ONE TO DEFINE A PLAN SCOPE.' : ''}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Panel>
          </div>

          <div className="lg:col-span-6">
            <Panel className="space-y-3">
              {!selectedJobId && (
                <p className="font-mono text-xs text-grey-light uppercase">
                  SELECT A JOB TO SEE ITS RUNS, CHANGE SETS AND AUDIT.
                </p>
              )}
              {selectedJobId && jobDetailLoading && (
                <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
              )}
              {selectedJobId && jobDetail && !jobDetailLoading && (
                <JobDetailView
                  job={jobDetail}
                  canCreate={canCreate}
                  onEdit={() => openEditJob(jobDetail)}
                  onAudit={() => void openAudit({ jobId: jobDetail.id }, `JOB · ${jobDetail.name}`)}
                  onOpenChangeSet={(id) => {
                    setSelectedChangeSetId(id)
                    setTab('CHANGE_SETS')
                  }}
                />
              )}
              {selectedJobId && !jobDetail && !jobDetailLoading && (
                <p className="font-mono text-xs text-danger uppercase">COULD NOT LOAD THE JOB.</p>
              )}
            </Panel>
          </div>
        </div>
      )}

      {tab === 'CHANGE_SETS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7">
            <Panel padding="none" className="overflow-x-auto">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="bg-grey-dark/40">
                    {['CHANGE SET', 'SOURCE', 'STATUS', 'RECORDS', 'CREATED'].map((heading) => (
                      <th
                        key={heading}
                        className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {changeSets.map((set) => (
                    <tr
                      key={set.id}
                      onClick={() => setSelectedChangeSetId(set.id)}
                      className={`border-b border-grey-mid last:border-b-0 cursor-pointer ${
                        selectedChangeSetId === set.id ? 'bg-grey-dark/60' : 'hover:bg-grey-dark/30'
                      }`}
                    >
                      <td className="px-3 py-2 text-white min-w-[16rem]">
                        <div>{set.title}</div>
                        {set.summary?.number && (
                          <div className="font-mono text-2xs uppercase text-grey-light">
                            {set.summary.supplierName ?? 'SUPPLIER'} · {set.summary.number}
                            {typeof set.summary.total === 'number' ? ` · $${set.summary.total.toFixed(2)}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-grey-light whitespace-nowrap">{set.source}</td>
                      <td className={`px-3 py-2 whitespace-nowrap ${statusClass(set.status)}`}>{set.status}</td>
                      <td className="px-3 py-2 text-grey-light tabular-nums">
                        {set._count?.changes ?? set.changes?.length ?? 0}
                      </td>
                      <td className="px-3 py-2 text-grey-light whitespace-nowrap">
                        {shortDate(set.createdAt)}
                      </td>
                    </tr>
                  ))}
                  {!loading && changeSets.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-3 font-mono text-xs text-grey-light uppercase">
                        NO CHANGE SETS YET. SAVE A MANUAL INVOICE PREVIEW AS A CHANGE SET FROM OPS → INVENTORY →
                        INVOICES.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Panel>

            <Panel className="mt-4 space-y-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">RECENT RUNS</h3>
              <RunRows runs={runs} />
            </Panel>
          </div>

          <div className="lg:col-span-5">
            <Panel className="space-y-3">
              {!selectedChangeSetId && (
                <p className="font-mono text-xs text-grey-light uppercase">
                  SELECT A CHANGE SET TO REVIEW ITS RECORDS.
                </p>
              )}
              {selectedChangeSetId && changeSetLoading && (
                <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
              )}
              {selectedChangeSetId && changeSetDetail && !changeSetLoading && (
                <div className="space-y-3">
                  <div>
                    <h2 className="font-mono text-sm uppercase tracking-wider text-white">
                      {changeSetDetail.title}
                    </h2>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {changeSetDetail.source} · {changeSetDetail.job?.name ?? 'NO JOB'} · SUBMITTED{' '}
                      {shortDate(changeSetDetail.submittedAt ?? changeSetDetail.createdAt)}
                    </p>
                    <p className={`font-mono text-xs uppercase mt-1 ${statusClass(changeSetDetail.status)}`}>
                      {changeSetDetail.status}
                    </p>
                  </div>

                  {changeSummary && (
                    <div className="grid grid-cols-3 gap-2 border-y border-grey-mid py-2">
                      <Stat label="RECORDS" value={String(changeSummary.total)} />
                      <Stat label="APPROVABLE" value={String(changeSummary.approvable)} />
                      <Stat label="EXCEPTIONS" value={String(changeSummary.exceptions)} />
                    </div>
                  )}

                  <div className="border-y border-grey-mid py-2 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void openAudit(
                            { changeSetId: changeSetDetail.id },
                            `CHANGE SET · ${changeSetDetail.title}`,
                          )
                        }
                      >
                        AUDIT
                      </Button>
                      {isPendingSet && canApprove && (
                        <>
                          <Button
                            size="sm"
                            onClick={() => setConfirm({ kind: 'APPROVE', ids: selectedChangeIds })}
                            disabled={selectedChangeIds.length === 0 || deciding}
                          >
                            APPROVE SELECTED ({selectedChangeIds.length})
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => setConfirm({ kind: 'REJECT', ids: pendingChangeIds })}
                            disabled={pendingChangeIds.length === 0 || deciding}
                          >
                            REJECT SET
                          </Button>
                        </>
                      )}
                      {isApprovedSet &&
                        (canApply ? (
                          <Button
                            size="sm"
                            onClick={() => setConfirm({ kind: 'APPLY', ids: [] })}
                            disabled={approvedChangeIds.length === 0 || deciding}
                          >
                            APPLY ({approvedChangeIds.length})
                          </Button>
                        ) : (
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            APPLY NEEDS OPS.AUTOMATION.RUN AND OPS.PURCHASING.EDIT
                          </span>
                        ))}
                      {isPendingSet && !canApprove && (
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          APPROVAL NEEDS THE OPS.AUTOMATION.APPROVE GRANT
                        </span>
                      )}
                      {changeSetDetail.status === 'APPLIED' && (
                        <span className="font-mono text-2xs uppercase text-success">
                          APPLIED — EVERY WRITE WAS RE-READ AND VERIFIED
                        </span>
                      )}
                    </div>
                    {isPendingSet && canApprove && (
                      <Textarea
                        label="DECISION NOTE"
                        aria-label="DECISION NOTE"
                        value={decisionNote}
                        onChange={(e) => setDecisionNote(e.target.value)}
                        rows={2}
                        placeholder="WHY (OPTIONAL)"
                      />
                    )}
                    {actionError && (
                      <p className="font-mono text-xs text-danger border border-danger p-2">{actionError}</p>
                    )}
                  </div>

                  <div className="space-y-2">
                    {groupedChanges.groups.map((group) => (
                      <ChangeGroupRow
                        key={group.change.id}
                        change={group.change}
                        childChanges={group.children}
                        showInclude={isPendingSet === true && canApprove}
                        selectedIds={selectedChangeIds}
                        disabledReasonFor={includeDisabledReason}
                        onToggle={toggleChange}
                        results={applyResults}
                      />
                    ))}
                    {groupedChanges.orphans.map((change) => (
                      <ChangeCard
                        key={change.id}
                        change={change}
                        orphan
                        showInclude={isPendingSet === true && canApprove}
                        selected={selectedChangeIds.includes(change.id)}
                        disabledReason={includeDisabledReason(change)}
                        onToggle={() => toggleChange(change)}
                        result={applyResults[change.id]}
                      />
                    ))}
                    {groupedChanges.groups.length === 0 && groupedChanges.orphans.length === 0 && (
                      <p className="font-mono text-xs text-grey-light uppercase">NO CHANGES IN THIS SET.</p>
                    )}
                  </div>
                </div>
              )}
              {selectedChangeSetId && !changeSetDetail && !changeSetLoading && (
                <p className="font-mono text-xs text-danger uppercase">COULD NOT LOAD THE CHANGE SET.</p>
              )}
            </Panel>
          </div>
        </div>
      )}

      <Modal
        isOpen={jobModalOpen}
        onClose={() => setJobModalOpen(false)}
        title={editingJobId ? 'EDIT AUTOMATION JOB' : 'NEW AUTOMATION JOB'}
        size="md"
      >
        <div className="space-y-3">
          <Input
            label="JOB NAME"
            aria-label="JOB NAME"
            value={jobName}
            onChange={(e) => setJobName(e.target.value)}
            placeholder="BIDFOOD INVOICES"
          />
          <Textarea
            label="DESCRIPTION"
            aria-label="JOB DESCRIPTION"
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
            placeholder="WHAT THIS JOB CAPTURES"
          />
          <Select
            label="STATUS"
            aria-label="JOB STATUS"
            value={jobStatus}
            onChange={(e) => setJobStatus(e.target.value)}
            options={JOB_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="SCOPE FROM"
              aria-label="SCOPE FROM"
              type="date"
              value={scopeFrom}
              onChange={(e) => setScopeFrom(e.target.value)}
            />
            <Input
              label="SCOPE TO"
              aria-label="SCOPE TO"
              type="date"
              value={scopeTo}
              onChange={(e) => setScopeTo(e.target.value)}
            />
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">
            A JOB NEVER STORES A PASSWORD, COOKIE, TOKEN OR OTHER SECRET VALUE.
          </p>
          {jobError && (
            <p className="font-mono text-xs text-danger border border-danger p-2">{jobError}</p>
          )}
          <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
            <Button onClick={() => void saveJob()} loading={savingJob}>
              {editingJobId ? 'SAVE JOB' : 'CREATE JOB'}
            </Button>
            <Button variant="ghost" onClick={() => setJobModalOpen(false)}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirmTitle}
        size="sm"
      >
        <div className="space-y-3">
          <p className="font-mono text-xs uppercase text-grey-light">{confirmMessage}</p>
          {confirm?.kind === 'REJECT' && (
            <p className="font-mono text-2xs uppercase text-danger">
              REJECTING IS FINAL FOR THE CHANGES YOU SELECT. IF ANY CHANGES REMAIN, THE SET STAYS PENDING FOR REVIEW.
              NOTHING IS WRITTEN.
            </p>
          )}
          {confirm?.kind === 'APPLY' && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              ONLY APPROVED INVOICE CREATES ARE WRITTEN. EACH WRITE IS RE-READ AND VERIFIED; A MISMATCH IS
              REPORTED AND NEVER RETRIED.
            </p>
          )}
          <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
            <Button
              onClick={() => (confirm?.kind === 'APPLY' ? void submitApply() : void submitDecision())}
              loading={deciding}
              variant={confirm?.kind === 'REJECT' ? 'danger' : 'primary'}
            >
              {confirm?.kind === 'APPLY'
                ? 'CONFIRM APPLY'
                : confirm?.kind === 'REJECT'
                  ? `CONFIRM REJECT (${confirm.ids.length})`
                  : `CONFIRM APPROVE (${confirm?.ids.length ?? 0})`}
            </Button>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>

      <Drawer
        isOpen={auditOpen}
        onClose={() => setAuditOpen(false)}
        title={auditTitle}
        width="lg"
      >
        <div className="space-y-2">
          {auditLoading && <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>}
          {!auditLoading && sortedAudit.length === 0 && (
            <p className="font-mono text-xs text-grey-light uppercase">NO AUDIT EVENTS YET.</p>
          )}
          {!auditLoading &&
            sortedAudit.map((event) => (
              <div key={event.id} className="border border-grey-mid p-2 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase text-white">
                    {describeAuditAction(event.action)}
                  </span>
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {event.createdAt.slice(0, 19).replace('T', ' ')}
                  </span>
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  ACTOR {event.actorId ?? 'SYSTEM'}
                  {event.field ? ` · FIELD ${event.field}` : ''}
                  {event.changeId ? ` · CHANGE ${event.changeId.slice(0, 8)}` : ''}
                </div>
                {event.note && <div className="font-mono text-xs text-grey-light">{event.note}</div>}
              </div>
            ))}
        </div>
      </Drawer>
    </div>
  )
}

function JobDetailView({
  job,
  canCreate,
  onEdit,
  onAudit,
  onOpenChangeSet,
}: {
  job: JobDetail
  canCreate: boolean
  onEdit: () => void
  onAudit: () => void
  onOpenChangeSet: (id: string) => void
}) {
  const scope = scopeDates(job.scope)
  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-mono text-sm uppercase tracking-wider text-white">{job.name}</h2>
        <p className="font-mono text-2xs uppercase text-grey-light">
          {job.status} · {job.description || 'NO DESCRIPTION'}
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light">
          SCOPE {scope.from || 'ANY'} → {scope.to || 'ANY'}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {canCreate && (
          <Button size="sm" variant="ghost" onClick={onEdit}>
            EDIT
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onAudit}>
          AUDIT
        </Button>
        <span className="font-mono text-2xs uppercase text-grey-light">
          NO CAPTURE ADAPTER IS CONFIGURED IN THIS PHASE
        </span>
      </div>

      <div className="space-y-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">RUNS</h3>
        <RunRows runs={job.runs} />
      </div>

      <div className="space-y-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">CHANGE SETS</h3>
        {job.changeSets.length === 0 && (
          <p className="font-mono text-xs text-grey-light uppercase">NO CHANGE SETS FOR THIS JOB.</p>
        )}
        {job.changeSets.map((set) => (
          <button
            key={set.id}
            type="button"
            onClick={() => onOpenChangeSet(set.id)}
            className="w-full text-left border border-grey-mid p-2 hover:border-white"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs text-white">{set.title}</span>
              <span className={`font-mono text-2xs uppercase ${statusClass(set.status)}`}>{set.status}</span>
            </div>
            <div className="font-mono text-2xs uppercase text-grey-light">
              {set.source} · {set._count?.changes ?? 0} RECORD(S) · {shortDate(set.createdAt)}
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

function RunRows({ runs }: { runs: RunRow[] }) {
  if (runs.length === 0) {
    return (
      <p className="font-mono text-xs text-grey-light uppercase">
        NO RUNS YET — CAPTURE ARRIVES IN A LATER PHASE.
      </p>
    )
  }
  return (
    <div className="space-y-1">
      {runs.map((run) => (
        <div key={run.id} className="border border-grey-mid p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={`font-mono text-xs uppercase ${statusClass(run.status)}`}>{run.status}</span>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {run.job?.name ?? run.mode} · {shortDate(run.startedAt ?? run.createdAt)}
            </span>
          </div>
          {(run.errorCode || run.errorMessage) && (
            <p className="font-mono text-2xs uppercase text-danger mt-0.5">
              {run.errorCode ?? 'ERROR'} {run.errorMessage ?? ''}
            </p>
          )}
          {run.changeSet && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              CHANGE SET: {run.changeSet.title} · {run.changeSet.status}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}

function ChangeGroupRow({
  change,
  childChanges,
  showInclude,
  selectedIds,
  disabledReasonFor,
  onToggle,
  results,
}: {
  change: ChangeRow
  childChanges: GroupedChild<ChangeRow>[]
  showInclude: boolean
  selectedIds: string[]
  disabledReasonFor: (change: ChangeRow) => string | null
  onToggle: (change: ChangeRow) => void
  results: Record<string, ApplyResultView>
}) {
  return (
    <div className="border border-grey-mid">
      <ChangeCard
        change={change}
        showInclude={showInclude}
        selected={selectedIds.includes(change.id)}
        disabledReason={disabledReasonFor(change)}
        onToggle={() => onToggle(change)}
        result={results[change.id]}
      />
      {childChanges.length > 0 && (
        <div className="border-l border-grey-mid ml-2 pl-2 space-y-2 py-2 pr-2">
          {childChanges.map(({ change: child, depth }) => (
            <ChangeCard
              key={child.id}
              change={child}
              child
              depth={depth}
              showInclude={showInclude}
              selected={selectedIds.includes(child.id)}
              disabledReason={disabledReasonFor(child)}
              onToggle={() => onToggle(child)}
              result={results[child.id]}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function ChangeCard({
  change,
  child = false,
  depth = 1,
  orphan = false,
  showInclude = false,
  selected = false,
  disabledReason = null,
  onToggle,
  result,
}: {
  change: ChangeRow
  child?: boolean
  depth?: number
  orphan?: boolean
  showInclude?: boolean
  selected?: boolean
  disabledReason?: string | null
  onToggle?: () => void
  result?: ApplyResultView
}) {
  const diffs = diffChange(change.beforeJson ?? {}, change.afterJson ?? {})
  const includeLabel = `INCLUDE ${targetKindLabel(change.targetKind)} ${
    change.summary ?? change.id
  }`
  return (
    <div className={`p-2 space-y-1 ${child ? 'bg-grey-dark/20' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <span className="font-mono text-xs uppercase text-white">
            {targetKindLabel(change.targetKind)} · {changeActionLabel(change.action)}
          </span>
          {change.summary && (
            <div className="font-mono text-2xs uppercase text-grey-light">{change.summary}</div>
          )}
          {orphan && (
            <div className="font-mono text-2xs uppercase text-danger">
              PARENT MISSING — SHOWN FOR REVIEW
            </div>
          )}
          {child && depth > 1 && (
            <div className="font-mono text-2xs uppercase text-warning">
              DEPTH {depth} — FLATTENED INTO THIS GROUP
            </div>
          )}
          {change.exceptionCode && (
            <div className="font-mono text-2xs uppercase text-warning">
              {change.exceptionCode}
              {change.exceptionMessage ? ` — ${change.exceptionMessage}` : ''}
            </div>
          )}
          {showInclude && (
            <label className="mt-1 flex flex-wrap items-center gap-1 font-mono text-2xs uppercase text-grey-light">
              <input
                type="checkbox"
                aria-label={includeLabel}
                checked={selected}
                disabled={!!disabledReason}
                onChange={() => onToggle?.()}
              />
              INCLUDE
              {disabledReason && <span className="text-warning">— {disabledReason}</span>}
            </label>
          )}
          {result && (
            <div
              className={`font-mono text-2xs uppercase ${
                result.status === 'APPLIED'
                  ? 'text-success'
                  : result.status === 'FAILED'
                    ? 'text-danger'
                    : 'text-warning'
              }`}
            >
              {result.status === 'APPLIED'
                ? `VERIFIED — APPLIED${result.idempotent ? ' (ALREADY WRITTEN)' : ''}`
                : result.status === 'FAILED'
                  ? `FAILED — ${result.error ?? 'NOT VERIFIED'}`
                  : `BLOCKED — ${result.error ?? 'RECORD CLAIMED'}`}
              {result.mismatches && result.mismatches.length > 0
                ? ` · ${result.mismatches.join(', ')}`
                : ''}
            </div>
          )}
        </div>
        <span className={`font-mono text-2xs uppercase ${statusClass(change.status)}`}>{change.status}</span>
      </div>

      {diffs.length > 0 && (
        <div className="max-h-44 overflow-auto space-y-0.5 border-t border-grey-mid pt-1">
          {diffs.map((diff) => (
            <div key={diff.field} className="font-mono text-2xs uppercase text-grey-light">
              <span className="text-white">{diff.field}</span>: {displayValue(diff.before)} →{' '}
              {displayValue(diff.after)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className="font-mono text-sm text-white">{value}</div>
    </div>
  )
}
