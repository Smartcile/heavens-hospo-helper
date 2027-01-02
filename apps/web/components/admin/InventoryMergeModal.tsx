'use client'

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import {
  INVENTORY_MERGE_SUM_SOURCE,
  INVENTORY_MERGE_TABLE_LABELS,
  summariseInventoryMergeReferences,
} from '@/lib/inventory-merge'

export interface InventoryMergeCandidate {
  id: string
  name: string
  venueId?: string | null
}

export interface InventoryMergeModalProps {
  isOpen: boolean
  onClose: () => void
  items: InventoryMergeCandidate[]
  initialMasterId?: string | null
  /** Same-venue items offered in a duplicate picker (edit-form launch). */
  availableItems?: InventoryMergeCandidate[]
  venueId?: string | null
  onMerged?: (result: { masterId: string; eventId: string }) => void
}

interface PreviewField {
  key: string
  label: string
  kind: string
  nullable: boolean
  defaultRule: string
  values: Record<string, unknown>
  sourceId: string
  value: unknown
  autoFilled: boolean
  changed: boolean
  sumValue?: number
}

interface MergeIssue {
  code: string
  message: string
  table?: string
  recordId?: string
}

interface MergePreview {
  master: Record<string, unknown>
  duplicates: Record<string, unknown>[]
  fields: PreviewField[]
  referenceCounts: { byTable: Record<string, number>; perDuplicate: Record<string, Record<string, number>> }
  conflicts: MergeIssue[]
  warnings: MergeIssue[]
  hardBlocks: MergeIssue[]
  fingerprint: string
}

interface MergeResult {
  ok: boolean
  masterId: string
  duplicateIds?: string[]
  moved: Record<string, number>
  conflicts: MergeIssue[]
  eventId: string
}

type Step = 'MASTER' | 'FIELDS' | 'CONFIRM' | 'DONE'

function formatMergeValue(kind: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (kind === 'BOOL' || typeof value === 'boolean') return value ? 'YES' : 'NO'
  if (Array.isArray(value)) return value.length ? value.map((entry) => String(entry)).join(', ') : '—'
  if (typeof value === 'object') return JSON.stringify(value)
  if (kind === 'DATE' && typeof value === 'string') return value.slice(0, 10)
  return String(value)
}

function countLabel(table: string, count: number): string {
  const label = INVENTORY_MERGE_TABLE_LABELS[table] ?? { one: table, many: `${table}s` }
  return `${count} ${count === 1 ? label.one : label.many}`
}

export function InventoryMergeModal({
  isOpen,
  onClose,
  items,
  initialMasterId,
  availableItems,
  venueId,
  onMerged,
}: InventoryMergeModalProps) {
  const [step, setStep] = useState<Step>('MASTER')
  const [candidates, setCandidates] = useState<InventoryMergeCandidate[]>([])
  const [masterId, setMasterId] = useState('')
  const [preview, setPreview] = useState<MergePreview | null>(null)
  const [choiceSources, setChoiceSources] = useState<Record<string, string>>({})
  const [result, setResult] = useState<MergeResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [addDuplicateId, setAddDuplicateId] = useState('')

  const itemsKey = items.map((item) => item.id).join('|')

  useEffect(() => {
    if (!isOpen) return
    const next = items.map((item) => ({ ...item }))
    setCandidates(next)
    setMasterId(
      initialMasterId && next.some((item) => item.id === initialMasterId)
        ? initialMasterId
        : (next[0]?.id ?? ''),
    )
    setStep('MASTER')
    setPreview(null)
    setChoiceSources({})
    setResult(null)
    setError('')
    setBusy('')
    setAddDuplicateId('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, itemsKey, initialMasterId])

  const masterName = useMemo(() => {
    const candidate = candidates.find((item) => item.id === masterId)
    return candidate?.name ?? ''
  }, [candidates, masterId])

  const addableItems = useMemo(
    () => (availableItems ?? []).filter((item) => !candidates.some((candidate) => candidate.id === item.id)),
    [availableItems, candidates],
  )

  function addDuplicate(id: string) {
    if (!id) return
    const item = (availableItems ?? []).find((entry) => entry.id === id)
    if (!item) return
    setCandidates((prev) => (prev.some((entry) => entry.id === id) ? prev : [...prev, { ...item }]))
    setAddDuplicateId('')
  }

  function removeDuplicate(id: string) {
    if (id === masterId) return
    setCandidates((prev) => (prev.length > 2 ? prev.filter((item) => item.id !== id) : prev))
  }

  async function loadPreview() {
    if (candidates.length < 2 || !masterId) return
    setBusy('preview')
    setError('')
    try {
      const duplicateIds = candidates.filter((item) => item.id !== masterId).map((item) => item.id)
      const res = await fetch('/api/admin/inventory/merge/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          masterId,
          duplicateIds,
          ...(venueId ? { venueId } : {}),
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'PREVIEW FAILED')
        return
      }
      const nextPreview = data as MergePreview
      setPreview(nextPreview)
      const defaults: Record<string, string> = {}
      for (const field of nextPreview.fields ?? []) defaults[field.key] = field.sourceId
      setChoiceSources(defaults)
      setStep('FIELDS')
    } catch {
      setError('PREVIEW FAILED')
    } finally {
      setBusy('')
    }
  }

  async function applyMerge() {
    if (!preview || busy) return
    setBusy('apply')
    setError('')
    try {
      const duplicateIds = candidates.filter((item) => item.id !== masterId).map((item) => item.id)
      const choices: Record<string, { sourceId: string }> = {}
      for (const [field, sourceId] of Object.entries(choiceSources)) {
        choices[field] = { sourceId }
      }
      const res = await fetch('/api/admin/inventory/merge/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          masterId,
          duplicateIds,
          choices,
          fingerprint: preview.fingerprint,
          ...(venueId ? { venueId } : {}),
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'MERGE FAILED')
        return
      }
      const nextResult = data as MergeResult
      setResult(nextResult)
      setStep('DONE')
      onMerged?.({ masterId, eventId: nextResult.eventId })
    } catch {
      setError('MERGE FAILED')
    } finally {
      setBusy('')
    }
  }

  function renderMasterStep() {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            STEP 1 — MASTER
          </h3>
          <p className="font-mono text-xs text-grey-light mt-1">
            PICK WHICH RECORD TO KEEP. EVERYTHING LINKED TO THE OTHER RECORDS MOVES TO THE MASTER.
          </p>
        </div>
        <Panel variant="outline" padding="none" className="divide-y divide-grey-mid">
          {candidates.map((candidate) => {
            const isMaster = candidate.id === masterId
            return (
              <div key={candidate.id} className="flex items-center gap-3 px-3 py-2">
                <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                  <input
                    type="radio"
                    name="inventory-merge-master"
                    aria-label={`CHOOSE MASTER ${candidate.name}`}
                    checked={isMaster}
                    onChange={() => setMasterId(candidate.id)}
                    className="accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white truncate">
                    {candidate.name}
                  </span>
                  {isMaster && (
                    <span className="font-mono text-2xs uppercase text-gold border border-gold px-1">
                      MASTER
                    </span>
                  )}
                </label>
                {!isMaster && candidates.length > 2 && (
                  <button
                    type="button"
                    aria-label={`REMOVE ${candidate.name}`}
                    onClick={() => removeDuplicate(candidate.id)}
                    className="font-mono text-xs uppercase text-grey-light hover:text-danger"
                  >
                    REMOVE
                  </button>
                )}
              </div>
            )
          })}
        </Panel>
        {availableItems && addableItems.length > 0 && (
          <Select
            aria-label="ADD DUPLICATE"
            label="ADD DUPLICATE"
            value={addDuplicateId}
            onChange={(event) => {
              const value = event.target.value
              setAddDuplicateId(value)
              if (value) addDuplicate(value)
            }}
            options={[
              { value: '', label: '— ADD DUPLICATE —' },
              ...addableItems.map((item) => ({ value: item.id, label: item.name })),
            ]}
          />
        )}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="flex justify-between gap-2 pt-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            CANCEL
          </Button>
          <Button
            size="sm"
            onClick={loadPreview}
            disabled={candidates.length < 2 || !masterId || busy === 'preview'}
          >
            {busy === 'preview' ? 'LOADING' : 'NEXT: FIELDS'}
          </Button>
        </div>
      </div>
    )
  }

  function renderFieldsStep() {
    if (!preview) return null
    const records = [preview.master, ...preview.duplicates]
    const masterRecordId = String(preview.master.id)
    return (
      <div className="space-y-4">
        <div>
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            STEP 2 — FIELDS
          </h3>
          <p className="font-mono text-xs text-grey-light mt-1">
            THE MASTER VALUES ARE KEPT BY DEFAULT. BLANK FIELDS ARE FILLED FROM A DUPLICATE; OVERRIDE ANY
            FIELD BELOW. TOTAL QTY DEFAULTS TO THE SUM.
          </p>
        </div>
        <div className="border border-grey-mid divide-y divide-grey-mid">
          <div
            className="grid gap-2 px-3 py-2 bg-grey-dark/50 font-mono text-2xs uppercase text-grey-light"
            style={{ gridTemplateColumns: `minmax(9rem, 1fr) repeat(${records.length}, minmax(7rem, 1fr)) minmax(11rem, 1.2fr)` }}
          >
            <span>FIELD</span>
            {records.map((record) => (
              <span key={String(record.id)} className="truncate">
                {String(record.name ?? record.id)}
                {String(record.id) === masterRecordId ? ' (MASTER)' : ''}
              </span>
            ))}
            <span>KEEP</span>
          </div>
          {preview.fields.map((field) => {
            const selectedSource = choiceSources[field.key] ?? field.sourceId
            const autoFilledSource =
              field.autoFilled && selectedSource === field.sourceId
                ? records.find((record) => String(record.id) === selectedSource)
                : null
            const options = [
              ...(field.defaultRule === 'SUM'
                ? [{ value: INVENTORY_MERGE_SUM_SOURCE, label: `SUM (${field.sumValue ?? 0})` }]
                : []),
              ...records.map((record) => ({
                value: String(record.id),
                label: `${String(record.name ?? record.id)}${String(record.id) === masterRecordId ? ' (MASTER)' : ''}`,
              })),
            ]
            const chosenValue =
              selectedSource === INVENTORY_MERGE_SUM_SOURCE
                ? (field.sumValue ?? field.value)
                : field.values[selectedSource]
            return (
              <div
                key={field.key}
                className="grid gap-2 px-3 py-2 items-center"
                style={{ gridTemplateColumns: `minmax(9rem, 1fr) repeat(${records.length}, minmax(7rem, 1fr)) minmax(11rem, 1.2fr)` }}
              >
                <div className="min-w-0">
                  <div className="font-mono text-2xs uppercase text-grey-light">{field.label}</div>
                  {selectedSource === INVENTORY_MERGE_SUM_SOURCE && (
                    <div className="font-mono text-2xs uppercase text-accent">
                      SUM ({field.sumValue ?? 0})
                    </div>
                  )}
                  {autoFilledSource && (
                    <div className="font-mono text-2xs uppercase text-gold">
                      FILLED FROM {String(autoFilledSource.name ?? autoFilledSource.id)}
                    </div>
                  )}
                  <div className="font-mono text-2xs text-accent mt-0.5">
                    {formatMergeValue(field.kind, chosenValue)}
                  </div>
                </div>
                {records.map((record) => (
                  <div
                    key={`${field.key}-${String(record.id)}`}
                    className="font-mono text-xs text-white break-words"
                  >
                    {formatMergeValue(field.kind, field.values[String(record.id)])}
                  </div>
                ))}
                <Select
                  aria-label={`KEEP FOR ${field.label}`}
                  value={selectedSource}
                  onChange={(event) =>
                    setChoiceSources((prev) => ({ ...prev, [field.key]: event.target.value }))
                  }
                  options={options}
                />
              </div>
            )
          })}
        </div>
        <Panel variant="outline" padding="md" className="space-y-2">
          <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            WHAT WILL MOVE
          </h4>
          {preview.duplicates.map((duplicate) => {
            const id = String(duplicate.id)
            return (
              <div key={id} className="font-mono text-xs text-grey-light">
                <span className="text-white">{String(duplicate.name ?? id)}</span>
                {' — '}
                {summariseInventoryMergeReferences(preview.referenceCounts.perDuplicate[id])}
              </div>
            )
          })}
        </Panel>
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="flex justify-between gap-2 pt-2">
          <Button variant="ghost" size="sm" onClick={() => setStep('MASTER')}>
            BACK
          </Button>
          <Button size="sm" onClick={() => setStep('CONFIRM')}>
            NEXT: CONFIRM
          </Button>
        </div>
      </div>
    )
  }

  function renderConfirmStep() {
    if (!preview) return null
    const displayMaster = String(preview.master.name ?? masterName)
    const blocked = preview.hardBlocks.length > 0
    return (
      <div className="space-y-4">
        <div>
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            STEP 3 — CONFIRM
          </h3>
          <p className="font-mono text-xs text-grey-light mt-1">
            THIS MERGE MOVES EVERY LINKED RECORD TO THE MASTER AND HIDES THE DUPLICATES. IT CANNOT BE
            UNDONE.
          </p>
        </div>
        {blocked && (
          <Panel variant="outline" padding="md" className="border-danger/60 space-y-1">
            <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-danger">BLOCKED</h4>
            {preview.hardBlocks.map((block) => (
              <p key={block.code} className="font-mono text-xs text-white">
                {block.message}
              </p>
            ))}
          </Panel>
        )}
        <Panel variant="outline" padding="md" className="space-y-1">
          <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            CONFLICTS TO RESOLVE
          </h4>
          {preview.conflicts.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO CONFLICTS.</p>
          ) : (
            preview.conflicts.map((conflict, index) => (
              <p key={`${conflict.code}-${index}`} className="font-mono text-xs text-gold">
                {conflict.message}
              </p>
            ))
          )}
        </Panel>
        {preview.warnings.length > 0 && (
          <Panel variant="outline" padding="md" className="space-y-1">
            <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">WARNINGS</h4>
            {preview.warnings.map((warning, index) => (
              <p key={`${warning.code}-${index}`} className="font-mono text-xs text-grey-light">
                {warning.message}
              </p>
            ))}
          </Panel>
        )}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="flex justify-between gap-2 pt-2">
          <Button variant="ghost" size="sm" onClick={() => setStep('FIELDS')}>
            BACK
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={applyMerge}
            disabled={blocked || busy === 'apply'}
          >
            {busy === 'apply'
              ? 'MERGING'
              : `MERGE ${candidates.length} ITEMS INTO ${displayMaster}`}
          </Button>
        </div>
      </div>
    )
  }

  function renderDoneStep() {
    if (!result) return null
    const movedEntries = Object.entries(result.moved ?? {}).filter(([, count]) => count > 0)
    const displayMaster = String(preview?.master.name ?? masterName)
    return (
      <div className="space-y-4">
        <div>
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            STEP 4 — DONE
          </h3>
          <p className="font-mono text-xs text-grey-light mt-1">
            MERGED {result.duplicateIds?.length ?? Math.max(0, candidates.length - 1)} ITEMS INTO{' '}
            <span className="text-white">{displayMaster}</span>.
          </p>
        </div>
        <Panel variant="outline" padding="md" className="space-y-1">
          <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
            REFERENCES MOVED
          </h4>
          {movedEntries.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO LINKED RECORDS MOVED.</p>
          ) : (
            movedEntries.map(([table, count]) => (
              <p key={table} className="font-mono text-xs text-white">
                {countLabel(table, count)}
              </p>
            ))
          )}
          <p className="font-mono text-xs text-grey-light pt-1">
            CONFLICTS RESOLVED: {(result.conflicts ?? []).length}
          </p>
          <p className="font-mono text-xs text-grey-light">AUDIT ID: {result.eventId}</p>
        </Panel>
        <div className="flex justify-end gap-2 pt-2">
          <Button size="sm" onClick={onClose}>
            DONE
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={step === 'DONE' ? 'MERGE COMPLETE' : 'MERGE DUPLICATE ITEMS'}
      size="xl"
    >
      {step === 'MASTER' && renderMasterStep()}
      {step === 'FIELDS' && renderFieldsStep()}
      {step === 'CONFIRM' && renderConfirmStep()}
      {step === 'DONE' && renderDoneStep()}
    </Modal>
  )
}
