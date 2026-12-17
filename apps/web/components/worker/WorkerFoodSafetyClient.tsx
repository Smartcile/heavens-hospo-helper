'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import {
  RECORD_TYPE_DEFS,
  buildRecordSummary,
  evaluateRecordVerdict,
  normalizeRecordData,
  recordTypeLabel,
  verdictLabel,
  workerRecordTypesByCategory,
  type FoodSafetyRecordType,
  type RecordFieldDef,
} from '@/lib/food-safety-records'
import {
  quickTemperatureValues,
  resolveTemperaturePickerSetting,
  temperaturePickerFor,
  type FoodSafetyTemperaturePickerSetting,
  type TemperaturePickerRange,
} from '@/lib/food-safety-temperature'
import { cn } from '@/lib/utils'

interface WorkerFoodSafetyRecord {
  id: string
  type: string
  recordDate: string
  recordTime: string | null
  title: string | null
  summary: string | null
  result: string
  recordedByName: string | null
}

interface PickerOption {
  id: string
  name: string
}

interface WorkerFoodSafetyOptions {
  suppliers?: PickerOption[]
  staff?: PickerOption[]
  menuItems?: PickerOption[]
  inventoryItems?: PickerOption[]
  methods?: PickerOption[]
}

interface WorkerFoodSafetyData {
  records: WorkerFoodSafetyRecord[]
  types: string[]
  today: string
  options: WorkerFoodSafetyOptions
  temperaturePicker?: FoodSafetyTemperaturePickerSetting | null
}

const EMPTY_OPTIONS: WorkerFoodSafetyOptions = {}

function verdictTone(result: string): string {
  if (result === 'PASS') return 'text-success border-success/50'
  if (result === 'FAIL') return 'text-danger border-danger/50'
  return 'text-grey-light border-grey-mid'
}

function parseTemperatureValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function roundTemperature(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Phone-first food-safety records screen (#406). Only the floor allow-list
 * returned by the worker GET is offered; venue/actor attribution comes from
 * the session and there is no PROOF RUN control on the phone.
 */
export function WorkerFoodSafetyClient() {
  const [data, setData] = useState<WorkerFoodSafetyData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [open, setOpen] = useState(false)
  const [type, setType] = useState<FoodSafetyRecordType | ''>('')
  const [recordDate, setRecordDate] = useState('')
  const [recordTime, setRecordTime] = useState('')
  const [notes, setNotes] = useState('')
  const [fields, setFields] = useState<Record<string, unknown>>({})
  const [methodId, setMethodId] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [staffId, setStaffId] = useState('')
  const [menuItemId, setMenuItemId] = useState('')
  const [inventoryItemId, setInventoryItemId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useWorkerImmersive(open)

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/worker/food-safety/records')
      if (!r.ok) {
        const j = await r.json().catch(() => null)
        setLoadError(String(j?.error ?? 'LOAD FAILED').toUpperCase())
      } else {
        setData(await r.json())
        setLoadError('')
      }
    } catch {
      setLoadError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const allowedTypes = useMemo(() => new Set(data?.types ?? []), [data])
  // Resolved venue picker setting (#498) — the server block, never a local default.
  const pickerSetting = useMemo<FoodSafetyTemperaturePickerSetting>(
    () => resolveTemperaturePickerSetting(data?.temperaturePicker),
    [data],
  )

  const typeGroups = useMemo(
    () =>
      workerRecordTypesByCategory()
        .map((category) => ({
          ...category,
          types: category.types.filter((option) => allowedTypes.has(option)),
        }))
        .filter((category) => category.types.length > 0),
    [allowedTypes],
  )

  const def = type ? RECORD_TYPE_DEFS[type] : null
  const previewData = useMemo(
    () => (type ? normalizeRecordData(type, fields) : {}),
    [type, fields],
  )
  const liveVerdict = useMemo(
    () => (type ? evaluateRecordVerdict(type, previewData) : 'NA'),
    [type, previewData],
  )
  const liveSummary = useMemo(
    () => (type ? buildRecordSummary(type, previewData) : ''),
    [type, previewData],
  )

  function openCheck() {
    setType('')
    setRecordDate(data?.today ?? '')
    setRecordTime('')
    setNotes('')
    setFields({})
    setMethodId('')
    setSupplierId('')
    setStaffId('')
    setMenuItemId('')
    setInventoryItemId('')
    setError('')
    setOpen(true)
  }

  function chooseType(next: FoodSafetyRecordType) {
    setType(next)
    // Seed a new FRIDGE_TEMP record with the chilled default (#498) so a normal
    // fridge check is one tap; every other type starts empty.
    const nextFields: Record<string, unknown> = {}
    const tempField = RECORD_TYPE_DEFS[next].fields.find((field) => field.key === 'temperatureC')
    if (tempField) {
      const picker = temperaturePickerFor(next, tempField, {}, pickerSetting)
      if (picker) nextFields.temperatureC = picker.defaultValueC
    }
    setFields(nextFields)
    setRecordDate(data?.today ?? '')
    setRecordTime('')
    setNotes('')
    setError('')
  }

  function changeType() {
    setType('')
    setFields({})
    setError('')
  }

  function setField(field: RecordFieldDef, value: unknown) {
    if (type === 'FRIDGE_TEMP' && field.key === 'storageKind') {
      setFields((prev) => {
        const tempField = RECORD_TYPE_DEFS.FRIDGE_TEMP.fields.find((fd) => fd.key === 'temperatureC')
        if (!tempField) return { ...prev, storageKind: value }
        const prevPicker = temperaturePickerFor('FRIDGE_TEMP', tempField, prev, pickerSetting)
        const nextPicker = temperaturePickerFor('FRIDGE_TEMP', tempField, { ...prev, storageKind: value }, pickerSetting)
        const current = parseTemperatureValue(prev.temperatureC)
        // Swap CHILLED <-> FREEZER bands only while the value is still the
        // previous band's default (or blank) — never overwrite a typed reading.
        const stillDefault =
          current == null || (prevPicker != null && Math.abs(current - prevPicker.defaultValueC) < 1e-9)
        if (prevPicker && nextPicker && stillDefault) {
          return { ...prev, storageKind: value, temperatureC: nextPicker.defaultValueC }
        }
        return { ...prev, storageKind: value }
      })
      return
    }
    setFields((prev) => ({ ...prev, [field.key]: value }))
  }

  function stepTemperature(field: RecordFieldDef, picker: TemperaturePickerRange, direction: 1 | -1) {
    const current = parseTemperatureValue(fields[field.key]) ?? picker.defaultValueC
    const clamped = Math.min(picker.maxC, Math.max(picker.minC, current + direction * picker.stepC))
    setField(field, roundTemperature(clamped))
  }

  async function submit() {
    if (!type) return
    setSaving(true)
    setError('')
    try {
      const r = await fetch('/api/worker/food-safety/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          recordDate,
          recordTime: recordTime.trim() || null,
          notes: notes.trim() || null,
          data: normalizeRecordData(type, fields),
          methodId: methodId || null,
          supplierId: supplierId || null,
          staffId: staffId || null,
          menuItemId: menuItemId || null,
          inventoryItemId: inventoryItemId || null,
        }),
      })
      if (!r.ok) {
        const j = await r.json().catch(() => null)
        setError(String(j?.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
      setOpen(false)
      setType('')
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setSaving(false)
    }
  }

  const options = data?.options ?? EMPTY_OPTIONS
  const linkSelect = (
    label: string,
    value: string,
    onChange: (next: string) => void,
    items: PickerOption[] | undefined,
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
    <div className="min-h-screen bg-black">
      <div className="px-4 pt-6 pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-mono text-xl font-bold uppercase tracking-widest">FOOD SAFETY</h1>
            <p className="font-mono text-xs text-grey-light mt-0.5">TEMPERATURE &amp; DAILY CHECKS</p>
          </div>
          <Button size="sm" onClick={openCheck}>+ LOG A CHECK</Button>
        </div>
      </div>

      <div className="px-4 py-4 space-y-3">
        {loading && <p className="font-mono text-xs text-grey-light text-center py-8">LOADING…</p>}
        {loadError && <p className="font-mono text-xs uppercase text-danger">{loadError}</p>}

        {!loading && !loadError && (data?.records.length ?? 0) === 0 && (
          <div className="border border-grey-mid p-8 text-center font-mono text-xs text-grey-light">
            NO FOOD SAFETY RECORDS YET — TAP + LOG A CHECK
          </div>
        )}

        {data?.records.map((record) => (
          <div key={record.id} className="border border-grey-mid">
            <div className="px-3 py-2 bg-grey-dark/30 border-b border-grey-mid flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-xs text-white uppercase truncate">{recordTypeLabel(record.type)}</div>
                <div className="font-mono text-xs text-grey-light">
                  {record.recordDate}{record.recordTime ? ` · ${record.recordTime}` : ''}
                </div>
              </div>
              <span className={cn('font-mono text-xs font-bold border px-1.5 py-0.5 shrink-0', verdictTone(record.result))}>
                {verdictLabel(record.result)}
              </span>
            </div>
            <div className="px-3 py-2 space-y-0.5">
              {record.summary && <div className="font-mono text-xs text-white">{record.summary}</div>}
              <div className="font-mono text-xs text-grey-light">
                {record.recordedByName ? `RECORDED BY ${record.recordedByName}` : 'RECORDED'}
              </div>
            </div>
          </div>
        ))}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 bg-black flex flex-col">
          <div className="flex items-center justify-between px-4 py-4 border-b border-grey-mid">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-3 py-2 hover:border-white transition-colors"
            >
              ← BACK
            </button>
            <span className="font-mono text-xs text-grey-light">LOG A CHECK</span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {!type ? (
              <div className="space-y-4">
                <p className="font-mono text-xs text-grey-light uppercase">CHOOSE A CHECK</p>
                {typeGroups.map((group) => (
                  <div key={group.id} className="space-y-1">
                    <div className="font-mono text-xs uppercase tracking-wider text-grey-light">{group.label}</div>
                    <div className="border border-grey-mid divide-y divide-grey-mid">
                      {group.types.map((option) => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => chooseType(option)}
                          className="w-full text-left px-3 py-3 font-mono text-xs uppercase text-white hover:bg-grey-dark transition-colors"
                        >
                          {recordTypeLabel(option)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-sm font-bold uppercase text-white">{recordTypeLabel(type)}</div>
                    <p className="font-mono text-xs text-grey-light mt-1 uppercase">{def?.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={changeType}
                    className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1 hover:border-white transition-colors shrink-0"
                  >
                    CHANGE
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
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

                <div className="space-y-3 border border-grey-mid p-3">
                  {(def?.fields ?? []).map((field) => {
                    const raw = fields[field.key]
                    if (field.kind === 'checkbox') {
                      return (
                        <label key={field.key} className="flex items-center gap-2 cursor-pointer">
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
                        <label key={field.key} className="block">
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
                    // Quick temperature picker (#498) — FRIDGE_TEMP temperatureC only.
                    const picker = temperaturePickerFor(type, field, fields, pickerSetting)
                    if (picker) {
                      const numeric = parseTemperatureValue(raw)
                      const chips = quickTemperatureValues(picker)
                      return (
                        <div key={field.key} className="space-y-2">
                          <div className="flex items-end gap-2">
                            <label className="block flex-1 min-w-0">
                              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                                {field.label}{field.unit ? ` (${field.unit})` : ''}{field.required ? ' *' : ''}
                              </span>
                              <input
                                aria-label={field.label}
                                type="number"
                                inputMode="decimal"
                                step="any"
                                value={raw == null ? '' : String(raw)}
                                onChange={(e) => setField(field, e.target.value)}
                                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                              />
                            </label>
                            <button
                              type="button"
                              aria-label="Decrease temperature"
                              onClick={() => stepTemperature(field, picker, -1)}
                              className="h-9 w-11 border border-grey-mid text-white font-mono text-base leading-none hover:border-white transition-colors"
                            >
                              −
                            </button>
                            <button
                              type="button"
                              aria-label="Increase temperature"
                              onClick={() => stepTemperature(field, picker, 1)}
                              className="h-9 w-11 border border-grey-mid text-white font-mono text-base leading-none hover:border-white transition-colors"
                            >
                              +
                            </button>
                          </div>
                          <div
                            className="flex gap-1.5 overflow-x-auto pb-1"
                            role="group"
                            aria-label="Quick temperature values"
                          >
                            {chips.map((value) => {
                              const selected = numeric != null && Math.abs(numeric - value) < 1e-9
                              return (
                                <button
                                  key={value}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => setField(field, value)}
                                  className={cn(
                                    'shrink-0 min-w-11 px-2.5 py-2 font-mono text-xs border transition-colors',
                                    selected
                                      ? 'border-success text-success bg-success/10'
                                      : 'border-grey-mid text-grey-light hover:border-white hover:text-white',
                                  )}
                                >
                                  {value}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    }
                    const inputType =
                      field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : field.kind === 'time' ? 'time' : 'text'
                    return (
                      <label key={field.key} className="block">
                        <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                          {field.label}{field.unit ? ` (${field.unit})` : ''}{field.required ? ' *' : ''}
                        </span>
                        <input
                          aria-label={field.label}
                          type={inputType}
                          inputMode={field.kind === 'number' ? 'decimal' : undefined}
                          step={field.kind === 'number' ? 'any' : undefined}
                          value={raw == null ? '' : String(raw)}
                          onChange={(e) => setField(field, e.target.value)}
                          className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                        />
                      </label>
                    )
                  })}
                </div>

                <label className="block">
                  <span className="font-mono text-xs uppercase text-grey-light block mb-1">NOTES (OPTIONAL)</span>
                  <input
                    aria-label="NOTES (OPTIONAL)"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  />
                </label>

                <details className="border border-grey-mid p-3">
                  <summary className="font-mono text-xs uppercase text-grey-light tracking-wider cursor-pointer">
                    LINKS (OPTIONAL)
                  </summary>
                  <div className="space-y-3 pt-3">
                    {linkSelect('LINKED METHOD', methodId, setMethodId, options.methods)}
                    {linkSelect('LINKED SUPPLIER', supplierId, setSupplierId, options.suppliers)}
                    {linkSelect('LINKED STAFF', staffId, setStaffId, options.staff)}
                    {linkSelect('LINKED MENU ITEM', menuItemId, setMenuItemId, options.menuItems)}
                    {linkSelect('LINKED INVENTORY ITEM', inventoryItemId, setInventoryItemId, options.inventoryItems)}
                  </div>
                </details>

                <div className="border border-grey-mid p-2 flex items-center gap-3 flex-wrap">
                  <span className="font-mono text-xs uppercase text-grey-light">LIVE VERDICT</span>
                  <span
                    className={cn(
                      'font-mono text-xs font-bold uppercase border px-1.5 py-0.5',
                      verdictTone(liveVerdict),
                    )}
                  >
                    {verdictLabel(liveVerdict)}
                  </span>
                  {liveSummary && <span className="font-mono text-xs text-grey-light truncate">{liveSummary}</span>}
                </div>

                {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
              </div>
            )}
          </div>

          {type && (
            <div className="px-4 pb-8 pt-4 border-t border-grey-mid">
              <button
                type="button"
                onClick={submit}
                disabled={saving}
                className="w-full h-14 bg-success text-black font-mono font-bold text-sm uppercase tracking-widest hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {saving ? 'SAVING_' : 'SAVE CHECK'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
