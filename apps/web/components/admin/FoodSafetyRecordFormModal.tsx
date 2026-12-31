'use client'

import { useMemo, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import {
  FOOD_SAFETY_RECORD_TYPES,
  RECORD_TYPE_DEFS,
  buildRecordSummary,
  evaluateRecordVerdict,
  isFoodSafetyRecordType,
  normalizeRecordData,
  recordTypeDef,
  recordTypeLabel,
  type FoodSafetyRecordType,
  type RecordFieldDef,
} from '@/lib/food-safety-records'
import { FOOD_STANDARDS_GUIDANCE_NOTE, guidanceForRecordType } from '@/lib/food-standards-guidance'
import { SupplierSettingsLink } from '@/components/admin/SupplierSettingsLink'

export interface FoodSafetyRecordOption {
  id: string
  name: string
}

export interface FoodSafetyRecordOptionsLike {
  suppliers?: FoodSafetyRecordOption[]
  staff?: FoodSafetyRecordOption[]
  menuItems?: FoodSafetyRecordOption[]
  inventoryItems?: FoodSafetyRecordOption[]
  methods?: FoodSafetyRecordOption[]
}

export interface EditableRecordRow {
  id: string
  type: string
  recordDate: string
  recordTime: string | null
  title: string | null
  summary: string | null
  result: string
  isProof: boolean
  notes: string | null
  data: Record<string, unknown> | null
  methodId: string | null
  methodName?: string | null
  supplierId: string | null
  deliveryId?: string | null
  staffId: string | null
  menuItemId: string | null
  inventoryItemId: string | null
  recordedByName: string | null
}

interface Props {
  venueId: string | null | undefined
  record?: EditableRecordRow | null
  defaultType?: FoodSafetyRecordType
  /** Fix the type picker (used by the DELIVERIES manual-note shortcut). */
  lockType?: boolean
  defaultMethodId?: string | null
  defaultData?: Record<string, unknown>
  options?: FoodSafetyRecordOptionsLike
  today?: string
  onClose: () => void
  onSaved: () => void
}

function localTodayKey(): string {
  const date = new Date()
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function initialType(record?: EditableRecordRow | null, defaultType?: FoodSafetyRecordType): FoodSafetyRecordType {
  if (record && isFoodSafetyRecordType(record.type)) return record.type
  return defaultType ?? 'FRIDGE_TEMP'
}

export function FoodSafetyRecordFormModal({
  venueId,
  record,
  defaultType,
  lockType,
  defaultMethodId,
  defaultData,
  options,
  today,
  onClose,
  onSaved,
}: Props) {
  const editing = !!record
  const startType = initialType(record, defaultType)
  const [type, setType] = useState<FoodSafetyRecordType>(startType)
  const [recordDate, setRecordDate] = useState(record?.recordDate ?? today ?? localTodayKey())
  const [recordTime, setRecordTime] = useState(record?.recordTime ?? '')
  const [title, setTitle] = useState(record?.title ?? '')
  const [notes, setNotes] = useState(record?.notes ?? '')
  const [isProof, setIsProof] = useState(record?.isProof ?? false)
  const [data, setData] = useState<Record<string, unknown>>(() =>
    record?.data
      ? normalizeRecordData(startType, record.data)
      : normalizeRecordData(startType, defaultData ?? {}),
  )
  const [methodId, setMethodId] = useState(record?.methodId ?? defaultMethodId ?? '')
  const [supplierId, setSupplierId] = useState(record?.supplierId ?? '')
  const [staffId, setStaffId] = useState(record?.staffId ?? '')
  const [menuItemId, setMenuItemId] = useState(record?.menuItemId ?? '')
  const [inventoryItemId, setInventoryItemId] = useState(record?.inventoryItemId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const def = recordTypeDef(type)
  const typeLocked = editing || lockType
  const previewData = useMemo(() => normalizeRecordData(type, data), [type, data])
  const liveVerdict = useMemo(() => evaluateRecordVerdict(type, previewData), [type, previewData])
  const liveSummary = useMemo(() => buildRecordSummary(type, previewData), [type, previewData])
  // Keep the modal compact: at most three guidance links for the selected type.
  const guidance = guidanceForRecordType(type).slice(0, 3)

  function changeType(next: string) {
    if (!isFoodSafetyRecordType(next)) return
    setType(next)
    setData({})
    setError('')
  }

  function setField(field: RecordFieldDef, value: unknown) {
    setData((prev) => ({ ...prev, [field.key]: value }))
  }

  async function handleSave() {
    if (!venueId) return
    setSaving(true)
    setError('')
    const body = {
      venueId,
      type,
      recordDate,
      recordTime: recordTime.trim() || null,
      title: title.trim() || null,
      notes: notes.trim() || null,
      isProof,
      data: normalizeRecordData(type, data),
      methodId: methodId || null,
      supplierId: supplierId || null,
      deliveryId: record?.deliveryId ?? null,
      staffId: staffId || null,
      menuItemId: menuItemId || null,
      inventoryItemId: inventoryItemId || null,
      recordedByName: record?.recordedByName ?? undefined,
    }
    try {
      const url = editing
        ? `/api/admin/food-safety/records/${record!.id}`
        : '/api/admin/food-safety/records'
      const r = await fetch(url, {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok) {
        const j = await r.json().catch(() => null)
        setError(String(j?.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
      onSaved()
      onClose()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setSaving(false)
    }
  }

  const linkSelect = (
    label: string,
    value: string,
    onChange: (next: string) => void,
    items: FoodSafetyRecordOption[] | undefined,
  ) => (
    <label className="block">
      <span className="font-mono text-xs uppercase text-grey-light block mb-1">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
      >
        <option value="">— NONE —</option>
        {(items ?? []).map((item) => (
          <option key={item.id} value={item.id}>{item.name}</option>
        ))}
      </select>
    </label>
  )

  return (
    <Modal isOpen onClose={onClose} title={editing ? 'EDIT RECORD' : 'ADD RECORD'} size="lg">
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">RECORD TYPE</span>
            {typeLocked ? (
              <p className="font-mono text-xs text-white border border-grey-mid px-2 py-1.5">{recordTypeLabel(type)}</p>
            ) : (
              <select
                aria-label="RECORD TYPE"
                value={type}
                onChange={(e) => changeType(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              >
                {FOOD_SAFETY_RECORD_TYPES.map((optionType) => (
                  <option key={optionType} value={optionType}>
                    {RECORD_TYPE_DEFS[optionType].label}
                  </option>
                ))}
              </select>
            )}
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">DATE</span>
              <input
                aria-label="DATE"
                type="date"
                value={recordDate}
                onChange={(e) => setRecordDate(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">TIME (OPTIONAL)</span>
              <input
                aria-label="TIME (OPTIONAL)"
                type="time"
                value={recordTime}
                onChange={(e) => setRecordTime(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
          </div>
        </div>

        <p className="font-mono text-2xs uppercase text-grey-light">{def.description}</p>

        {guidance.length > 0 && (
          <div className="border border-grey-mid px-3 py-2 space-y-1.5">
            <p className="font-mono text-2xs uppercase text-grey-light">FOOD STANDARDS CODE GUIDANCE</p>
            <div className="flex items-center gap-1.5 flex-wrap">
              {guidance.map((topic) => (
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
        )}

        {def.fields.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-grey-mid p-3">
            {def.fields.map((field) => {
              const raw = data[field.key]
              if (field.kind === 'checkbox') {
                return (
                  <label key={field.key} className="flex items-center gap-2 cursor-pointer sm:col-span-2">
                    <input
                      type="checkbox"
                      aria-label={field.label}
                      checked={raw === true}
                      onChange={(e) => setField(field, e.target.checked)}
                      className="bg-black border border-grey-mid accent-white"
                    />
                    <span className="font-mono text-xs uppercase text-white">{field.label}</span>
                  </label>
                )
              }
              if (field.kind === 'select') {
                return (
                  <label key={field.key} className="block">
                    <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                      {field.label}{field.required ? ' *' : ''}
                    </span>
                    <select
                      aria-label={field.label}
                      value={raw == null ? '' : String(raw)}
                      onChange={(e) => setField(field, e.target.value)}
                      className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                    >
                      <option value="">— SELECT —</option>
                      {(field.options ?? []).map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                )
              }
              if (field.kind === 'textarea') {
                return (
                  <label key={field.key} className="block sm:col-span-2">
                    <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                      {field.label}{field.required ? ' *' : ''}
                    </span>
                    <textarea
                      aria-label={field.label}
                      rows={2}
                      value={raw == null ? '' : String(raw)}
                      onChange={(e) => setField(field, e.target.value)}
                      className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                    />
                  </label>
                )
              }
              const inputType = field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : field.kind === 'time' ? 'time' : 'text'
              return (
                <label key={field.key} className="block">
                  <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                    {field.label}{field.unit ? ` (${field.unit})` : ''}{field.required ? ' *' : ''}
                  </span>
                  <input
                    aria-label={field.label}
                    type={inputType}
                    step={field.kind === 'number' ? 'any' : undefined}
                    value={raw == null ? '' : String(raw)}
                    onChange={(e) => setField(field, e.target.value)}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  />
                </label>
              )
            })}
          </div>
        )}

        {def.proofCapable && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              aria-label="PROOF RUN"
              checked={isProof}
              onChange={(e) => setIsProof(e.target.checked)}
              className="bg-black border border-grey-mid accent-white"
            />
            <span className="font-mono text-xs uppercase text-white">
              PROOF RUN (COUNTS TOWARD 3 CONSECUTIVE PROVEN RUNS - LEAVE OFF FOR WEEKLY BATCH CHECKS)
            </span>
          </label>
        )}

        <div className="border border-grey-mid p-3 space-y-3">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">LINKS (OPTIONAL)</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {linkSelect('LINKED METHOD', methodId, setMethodId, options?.methods)}
            {linkSelect('LINKED SUPPLIER', supplierId, setSupplierId, options?.suppliers)}
            {linkSelect('LINKED STAFF', staffId, setStaffId, options?.staff)}
            {linkSelect('LINKED MENU ITEM', menuItemId, setMenuItemId, options?.menuItems)}
            {linkSelect('LINKED INVENTORY ITEM', inventoryItemId, setInventoryItemId, options?.inventoryItems)}
          </div>
          <SupplierSettingsLink />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">TITLE (OPTIONAL)</span>
            <input
              aria-label="TITLE (OPTIONAL)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </label>
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">NOTES (OPTIONAL)</span>
            <input
              aria-label="NOTES (OPTIONAL)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </label>
        </div>

        <div className="border border-grey-mid p-2 flex items-center gap-3 flex-wrap">
          <span className="font-mono text-xs uppercase text-grey-light">LIVE VERDICT</span>
          <span
            className={`font-mono text-xs font-bold uppercase border px-1.5 py-0.5 ${
              liveVerdict === 'PASS'
                ? 'text-success border-success/50'
                : liveVerdict === 'FAIL'
                  ? 'text-danger border-danger/50'
                  : 'text-grey-light border-grey-mid'
            }`}
          >
            {liveVerdict === 'NA' ? '—' : liveVerdict}
          </span>
          {liveSummary && <span className="font-mono text-xs text-grey-light truncate">{liveSummary}</span>}
        </div>

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
          <Button onClick={handleSave} disabled={saving || !venueId}>{saving ? 'SAVING...' : 'SAVE RECORD'}</Button>
          <Button variant="ghost" size="sm" onClick={onClose}>CANCEL</Button>
        </div>
      </div>
    </Modal>
  )
}
