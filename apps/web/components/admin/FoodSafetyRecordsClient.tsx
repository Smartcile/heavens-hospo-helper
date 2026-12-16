'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { getActiveVenueId } from '@/lib/active-venue'
import { Button } from '@/components/ui/Button'
import { DateInput } from '@/components/ui/DateInput'
import { ImportModal } from '@/components/import/ImportModal'
import {
  FOOD_SAFETY_RECORD_TYPES,
  RECORD_CATEGORIES,
  filterRecordRows,
  recordTypeLabel,
  typesInCategory,
  type FoodSafetyRecordType,
  type RecordCategoryId,
} from '@/lib/food-safety-records'
import { MPI_RESOURCE_LINKS } from '@/lib/mpi-register'
import { FOOD_STANDARDS_GUIDANCE_NOTE, codeGuidanceTopics } from '@/lib/food-standards-guidance'
import {
  buildFoodSafetyImportPrompt,
  collectFoodSafetyImportIssues,
  foodSafetyImportRowSummary,
  foodSafetyRefsToExisting,
  matchFoodSafetyImportRows,
  parseFoodSafetyImportAnswer,
  resolveFoodSafetyImportRefs,
  type FoodSafetyImportRefsWithExisting,
  type FoodSafetyImportValues,
} from '@/lib/import/food-safety'
import {
  FoodSafetyRecordFormModal,
  type EditableRecordRow,
  type FoodSafetyRecordOptionsLike,
} from '@/components/admin/FoodSafetyRecordFormModal'
import { RecallWatchPanel } from '@/components/admin/RecallWatchPanel'

interface RecordsPayload {
  records: EditableRecordRow[]
  options: FoodSafetyRecordOptionsLike
  today: string
  canCreate: boolean
  canEdit: boolean
  canDelete: boolean
}

interface Props {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
}

function resultClass(result: string): string {
  if (result === 'PASS') return 'text-success border-success/50'
  if (result === 'FAIL') return 'text-danger border-danger/50'
  return 'text-grey-light border-grey-mid'
}

export function FoodSafetyRecordsClient({ role, sessionVenueId, defaultVenueId }: Props) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const searchParams = useSearchParams()
  const methodFilter = (searchParams?.get('methodId') ?? '').trim()
  const [data, setData] = useState<RecordsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [category, setCategory] = useState<'' | RecordCategoryId>('')
  const [type, setType] = useState<'' | FoodSafetyRecordType>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [resultFilter, setResultFilter] = useState('')

  const [formOpen, setFormOpen] = useState(false)
  const [editingRecord, setEditingRecord] = useState<EditableRecordRow | null>(null)
  const [defaultType, setDefaultType] = useState<FoodSafetyRecordType | undefined>(undefined)

  const [importOpen, setImportOpen] = useState(false)
  const [importRefs, setImportRefs] = useState<FoodSafetyImportRefsWithExisting | null>(null)

  const load = useCallback(async () => {
    if (!venueId) { setLoading(false); return }
    setLoading(true)
    setError('')
    const r = await fetch(`/api/admin/food-safety/records?venueId=${encodeURIComponent(venueId)}`)
    if (r.ok) setData(await r.json())
    else {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'COULD NOT LOAD RECORDS').toUpperCase())
    }
    setLoading(false)
  }, [venueId])

  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    if (!data) return []
    return filterRecordRows(data.records, {
      ...(category ? { category } : {}),
      ...(type ? { type } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(resultFilter ? { result: resultFilter as 'PASS' | 'FAIL' | 'NA' } : {}),
      ...(methodFilter ? { methodId: methodFilter } : {}),
    })
  }, [data, category, type, from, to, resultFilter, methodFilter])

  const typeOptions = useMemo(() => {
    const types = category ? typesInCategory(category) : [...FOOD_SAFETY_RECORD_TYPES]
    return ([{ value: '', label: 'ALL TYPES' }] as { value: string; label: string }[])
      .concat(types.map((t) => ({ value: t, label: recordTypeLabel(t) })))
  }, [category])

  function openAdd() {
    setEditingRecord(null)
    setDefaultType(type || undefined)
    setFormOpen(true)
  }

  async function openImport() {
    if (!venueId) return
    setError('')
    const r = await fetch(`/api/admin/import/food-safety?venueId=${encodeURIComponent(venueId)}`)
    if (r.ok) {
      setImportRefs(await r.json())
      setImportOpen(true)
    } else {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'COULD NOT OPEN THE IMPORTER').toUpperCase())
    }
  }

  async function removeRecord(record: EditableRecordRow) {
    if (!venueId) return
    if (!window.confirm('DELETE THIS FOOD SAFETY RECORD?')) return
    const r = await fetch(`/api/admin/food-safety/records/${record.id}?venueId=${encodeURIComponent(venueId)}`, {
      method: 'DELETE',
    })
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'DELETE FAILED').toUpperCase())
      return
    }
    load()
  }

  const periodQuery = `venueId=${encodeURIComponent(venueId ?? '')}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`
  const codeGuidance = codeGuidanceTopics()

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest">FOOD SAFETY RECORDS</h1>
          <p className="font-mono text-xs text-grey-light mt-0.5">
            NZ MPI SIMPLY SAFE & SUITABLE RECORD BLANKS · TEMPERATURES, COOKING, CLEANING, HEALTH, TRACEABILITY
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" onClick={openAdd} disabled={!data?.canCreate || !venueId}>+ ADD RECORD</Button>
          <Button size="sm" variant="ghost" onClick={openImport} disabled={!data?.canCreate || !venueId}>⬆ IMPORT</Button>
          <a
            href={`/api/admin/food-safety/report/pdf?scope=full&${periodQuery}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-white bg-white text-black px-3 py-1.5 hover:bg-grey-light"
          >
            ⬇ FULL REPORT
          </a>
          <a
            href={`/api/admin/food-safety/report/export?format=csv&scope=full&${periodQuery}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
          >
            ⬇ CSV
          </a>
          <a
            href={`/api/admin/food-safety/report/export?format=json&scope=full&${periodQuery}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
          >
            ⬇ JSON
          </a>
        </div>
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex items-center gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">CATEGORY</span>
            <select
              aria-label="FILTER CATEGORY"
              value={category}
              onChange={(e) => { setCategory(e.target.value as '' | RecordCategoryId); setType('') }}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">ALL CATEGORIES</option>
              {RECORD_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">TYPE</span>
            <select
              aria-label="FILTER TYPE"
              value={type}
              onChange={(e) => setType(e.target.value as '' | FoodSafetyRecordType)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              {typeOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          <DateInput aria-label="FILTER FROM" value={from} onChange={(e) => setFrom(e.target.value)} className="w-36" />
          <DateInput aria-label="FILTER TO" value={to} onChange={(e) => setTo(e.target.value)} className="w-36" />
          <select
            aria-label="FILTER RESULT"
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value)}
            className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
          >
            <option value="">ALL RESULTS</option>
            <option value="PASS">PASS</option>
            <option value="FAIL">FAIL</option>
            <option value="NA">—</option>
          </select>
          {(category || type || from || to || resultFilter) && (
            <Button size="sm" variant="ghost" onClick={() => { setCategory(''); setType(''); setFrom(''); setTo(''); setResultFilter('') }}>
              CLEAR FILTERS
            </Button>
          )}
        </div>
        {methodFilter && (
          <p className="font-mono text-xs uppercase text-info">
            FILTERED TO METHOD {methodFilter}{' '}
            <a href="/admin/compliance?tab=records" className="underline hover:text-white">CLEAR METHOD FILTER</a>
          </p>
        )}
        <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-grey-mid">
          <span className="font-mono text-2xs uppercase text-grey-light mr-1">AREA PDFS:</span>
          {RECORD_CATEGORIES.map((c) => (
            <a
              key={c.id}
              href={`/api/admin/food-safety/report/pdf?scope=category&category=${c.id}&${periodQuery}`}
              download
              className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
            >
              ⬇ {c.label}
            </a>
          ))}
        </div>
      </div>

      <RecallWatchPanel venueId={venueId} />

      {loading && <p className="font-mono text-xs text-grey-light py-6 text-center">LOADING…</p>}
      {!loading && !data && <p className="font-mono text-xs text-danger py-6 text-center">SELECT A VENUE IN THE SIDEBAR</p>}

      {!loading && data && (
        <div className="border border-grey-mid">
          <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between gap-2">
            <h2 className="font-mono text-xs uppercase tracking-wider text-white">RECORDS ({filtered.length})</h2>
            <span className="font-mono text-2xs uppercase text-grey-light">FAIL RECORDS RAISE AN ALERT</span>
          </div>
          {filtered.length === 0 ? (
            <p className="font-mono text-xs text-grey-light p-4 uppercase">NO RECORDS MATCH THESE FILTERS</p>
          ) : (
            <div className="divide-y divide-grey-mid">
              {filtered.map((record) => (
                <div
                  key={record.id}
                  className={`p-2.5 flex items-start gap-3 flex-wrap ${record.result === 'FAIL' ? 'border-l-2 border-l-danger bg-danger/5' : ''}`}
                >
                  <div className="w-24 shrink-0 font-mono text-xs text-grey-light">
                    <div className="text-white">{record.recordDate}</div>
                    <div>{record.recordTime ?? ''}</div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs uppercase text-white">
                        {record.title || recordTypeLabel(record.type)}
                      </span>
                      <span className="font-mono text-2xs uppercase text-grey-light">{recordTypeLabel(record.type)}</span>
                      {record.isProof && (
                        <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">PROOF RUN</span>
                      )}
                      {record.result === 'FAIL' && (
                        <span className="font-mono text-2xs uppercase border border-danger/50 px-1 text-danger">ALERT RAISED</span>
                      )}
                    </div>
                    {record.summary && <div className="font-mono text-xs text-grey-light break-words">{record.summary}</div>}
                    <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                      {record.recordedByName ? `BY ${record.recordedByName}` : ''}
                      {record.methodName ? ` · METHOD ${record.methodName}` : ''}
                    </div>
                    {record.notes && <div className="font-mono text-2xs text-grey-light break-words">NOTE: {record.notes}</div>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`font-mono text-xs font-bold uppercase border px-1.5 py-0.5 ${resultClass(record.result)}`}>
                      {record.result === 'NA' ? '—' : record.result}
                    </span>
                    {data.canEdit && (
                      <Button size="sm" variant="ghost" onClick={() => { setEditingRecord(record); setDefaultType(undefined); setFormOpen(true) }}>
                        EDIT
                      </Button>
                    )}
                    {data.canDelete && (
                      <Button size="sm" variant="danger" onClick={() => removeRecord(record)}>DEL</Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="border border-grey-mid p-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">RESOURCES</h2>
        <div className="flex items-center gap-2 flex-wrap">
          {MPI_RESOURCE_LINKS.map((link) => (
            <a
              key={link.key}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
            >
              {link.label} ↗
            </a>
          ))}
        </div>
        <div className="border-t border-grey-mid mt-2 pt-2 space-y-1.5">
          <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
            FOOD STANDARDS CODE - GUIDANCE ONLY
          </h3>
          <div className="flex items-center gap-2 flex-wrap">
            {codeGuidance.map((topic) => (
              <a
                key={topic.key}
                href={topic.url}
                target="_blank"
                rel="noreferrer"
                title={topic.description}
                className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
              >
                {topic.label} ↗
              </a>
            ))}
          </div>
          <p className="font-mono text-2xs uppercase text-warning">{FOOD_STANDARDS_GUIDANCE_NOTE}</p>
        </div>
      </div>

      {formOpen && (
        <FoodSafetyRecordFormModal
          venueId={venueId}
          record={editingRecord}
          defaultType={defaultType}
          options={data?.options}
          today={data?.today}
          onClose={() => { setFormOpen(false); setEditingRecord(null) }}
          onSaved={load}
        />
      )}

      {importOpen && importRefs && (
        <ImportModal<FoodSafetyImportValues>
          title="IMPORT FOOD SAFETY RECORDS"
          prompt={buildFoodSafetyImportPrompt()}
          existing={foodSafetyRefsToExisting(importRefs)}
          endpoint="/api/admin/import/food-safety"
          venueId={venueId}
          renderSummary={foodSafetyImportRowSummary}
          parse={(text, existing) => {
            const parsed = parseFoodSafetyImportAnswer(text)
            if ('error' in parsed) return parsed
            let rows = matchFoodSafetyImportRows(parsed.rows, existing)
            rows = resolveFoodSafetyImportRefs(rows, importRefs)
            return { rows, issues: collectFoodSafetyImportIssues(rows) }
          }}
          onClose={() => setImportOpen(false)}
          onImported={load}
        />
      )}
    </div>
  )
}
