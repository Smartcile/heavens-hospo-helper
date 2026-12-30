'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import {
  SupplierDeliveryExceptionModal,
  type SupplierDeliveryExceptionRow,
  type SupplierDeliveryModalSupplier,
} from '@/components/admin/SupplierDeliveryExceptionModal'
import {
  SUPPLIER_DELIVERY_EXCEPTION_KINDS,
  SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS,
  SUPPLIER_DELIVERY_EXCEPTION_SOURCE_LABELS,
  addDaysToKey,
  publicHolidaySuggestions,
  type PublicHolidaySuggestion,
  type SupplierDeliveryExceptionKind,
} from '@/lib/supplier-deliveries'

interface Props {
  venueId: string | null | undefined
  supplierId: string
}

interface PanelPayload {
  canEdit: boolean
  suppliers: SupplierDeliveryModalSupplier[]
  exceptions: SupplierDeliveryExceptionRow[]
}

interface IcsCandidate {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  note: string | null
  title: string
  allDay: boolean
  existing: boolean
}

interface IcsCandidateDraft extends IcsCandidate {
  selected: boolean
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function todayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function weekdayFor(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return ''
  return WEEKDAYS[date.getUTCDay()] ?? ''
}

function describeWindow(row: { timeFrom: string | null; timeTo: string | null }): string | null {
  if (row.timeFrom && row.timeTo) return `${row.timeFrom}\u2013${row.timeTo}`
  return null
}

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('READ FAILED'))
    reader.readAsText(file)
  })
}

export function SupplierDeliveryExceptionsPanel({ venueId, supplierId }: Props) {
  const [payload, setPayload] = useState<PanelPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [modal, setModal] = useState<
    { mode: 'add' } | { mode: 'edit'; exception: SupplierDeliveryExceptionRow } | null
  >(null)

  // Apply public holidays
  const [holidayOpen, setHolidayOpen] = useState(false)
  const [holidayLoading, setHolidayLoading] = useState(false)
  const [holidayError, setHolidayError] = useState('')
  const [holidaySuggestions, setHolidaySuggestions] = useState<PublicHolidaySuggestion[]>([])
  const [holidaySelected, setHolidaySelected] = useState<string[]>([])
  const [holidayBusy, setHolidayBusy] = useState(false)

  // .ics import preview
  const [icsOpen, setIcsOpen] = useState(false)
  const [icsText, setIcsText] = useState('')
  const [icsError, setIcsError] = useState('')
  const [icsBusy, setIcsBusy] = useState(false)
  const [icsPreviewBusy, setIcsPreviewBusy] = useState(false)
  const [icsCandidates, setIcsCandidates] = useState<IcsCandidateDraft[]>([])

  const load = useCallback(async () => {
    if (!venueId || !supplierId) {
      setPayload(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const today = todayKey()
      const params = new URLSearchParams({
        venueId,
        supplierId,
        from: today,
        to: addDaysToKey(today, 364),
      })
      const res = await fetch(`/api/admin/supplier-delivery-exceptions?${params.toString()}`)
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok) {
        setPayload(null)
        setError(String(body?.error ?? 'COULD NOT LOAD DELIVERY EXCEPTIONS').toUpperCase())
        return
      }
      if (!body || !Array.isArray(body.exceptions)) {
        setPayload({ canEdit: false, suppliers: [], exceptions: [] })
        return
      }
      setPayload({
        canEdit: Boolean(body.canEdit),
        suppliers: Array.isArray(body.suppliers)
          ? (body.suppliers as SupplierDeliveryModalSupplier[])
          : [],
        exceptions: body.exceptions as SupplierDeliveryExceptionRow[],
      })
    } catch {
      setPayload(null)
      setError('COULD NOT LOAD DELIVERY EXCEPTIONS')
    } finally {
      setLoading(false)
    }
  }, [venueId, supplierId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setPayload(null)
    setModal(null)
    setHolidayOpen(false)
    setIcsOpen(false)
    setError('')
  }, [venueId, supplierId])

  const supplier = useMemo(
    () => payload?.suppliers.find((entry) => entry.id === supplierId) ?? null,
    [payload, supplierId],
  )

  const exceptions = useMemo(
    () =>
      (payload?.exceptions ?? [])
        .filter((row) => row.supplierId === supplierId)
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date)),
    [payload, supplierId],
  )

  async function removeException(row: SupplierDeliveryExceptionRow) {
    if (!venueId) return
    if (!window.confirm(`DELETE THE DELIVERY EXCEPTION FOR ${row.date}?`)) return
    setError('')
    try {
      const res = await fetch(
        `/api/admin/supplier-delivery-exceptions/${row.id}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null
        setError(String(body?.error ?? 'COULD NOT DELETE THE DELIVERY EXCEPTION').toUpperCase())
        return
      }
      await load()
    } catch {
      setError('COULD NOT DELETE THE DELIVERY EXCEPTION')
    }
  }

  async function openHolidays() {
    if (!venueId) return
    setHolidayOpen(true)
    setHolidayError('')
    setHolidaySuggestions([])
    setHolidaySelected([])
    setHolidayLoading(true)
    try {
      const today = todayKey()
      const params = new URLSearchParams({
        venueId,
        from: today,
        to: addDaysToKey(today, 364),
      })
      const res = await fetch(
        `/api/admin/supplier-delivery-exceptions/holidays?${params.toString()}`,
      )
      const body = (await res.json().catch(() => null)) as
        | { holidays?: unknown; error?: unknown }
        | null
      if (!res.ok || !Array.isArray(body?.holidays)) {
        setHolidayError(String(body?.error ?? 'COULD NOT LOAD PUBLIC HOLIDAYS').toUpperCase())
        return
      }
      const existing = (payload?.exceptions ?? [])
        .filter((row) => row.supplierId === supplierId)
        .map((row) => ({ date: row.date }))
      const suggestions = publicHolidaySuggestions(
        body.holidays as { date: string; name: string; isRegional?: boolean | null }[],
        { deliveryDays: supplier?.deliveryDays ?? [] },
        existing,
      )
      setHolidaySuggestions(suggestions)
      setHolidaySelected(suggestions.map((suggestion) => suggestion.date))
    } catch {
      setHolidayError('COULD NOT LOAD PUBLIC HOLIDAYS')
    } finally {
      setHolidayLoading(false)
    }
  }

  async function applyHolidays() {
    if (!venueId || holidaySelected.length === 0) return
    setHolidayBusy(true)
    setHolidayError('')
    try {
      const res = await fetch('/api/admin/supplier-delivery-exceptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          supplierId,
          dates: holidaySelected,
          kind: 'NO_DELIVERY',
          source: 'PUBLIC_HOLIDAY',
        }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null
        setHolidayError(String(body?.error ?? 'COULD NOT APPLY PUBLIC HOLIDAYS').toUpperCase())
        return
      }
      setHolidayOpen(false)
      await load()
    } catch {
      setHolidayError('COULD NOT APPLY PUBLIC HOLIDAYS')
    } finally {
      setHolidayBusy(false)
    }
  }

  function openIcs() {
    setIcsOpen(true)
    setIcsText('')
    setIcsError('')
    setIcsCandidates([])
  }

  async function previewIcs() {
    if (!venueId) return
    if (!icsText.trim()) {
      setIcsError('PASTE OR CHOOSE AN .ICS FILE FIRST')
      return
    }
    setIcsPreviewBusy(true)
    setIcsError('')
    setIcsCandidates([])
    try {
      const res = await fetch('/api/admin/supplier-delivery-exceptions/ics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, supplierId, icsText }),
      })
      const body = (await res.json().catch(() => null)) as
        | { candidates?: unknown; error?: unknown }
        | null
      if (!res.ok || !Array.isArray(body?.candidates)) {
        setIcsError(String(body?.error ?? 'COULD NOT PREVIEW THE .ICS FILE').toUpperCase())
        return
      }
      setIcsCandidates(
        (body.candidates as IcsCandidate[]).map((candidate) => ({
          ...candidate,
          selected: !candidate.existing,
        })),
      )
    } catch {
      setIcsError('COULD NOT PREVIEW THE .ICS FILE')
    } finally {
      setIcsPreviewBusy(false)
    }
  }

  function updateCandidate(date: string, patch: Partial<IcsCandidateDraft>) {
    setIcsCandidates((current) =>
      current.map((candidate) => (candidate.date === date ? { ...candidate, ...patch } : candidate)),
    )
  }

  async function commitIcs() {
    if (!venueId) return
    const chosen = icsCandidates.filter((candidate) => candidate.selected)
    if (chosen.length === 0) {
      setIcsError('SELECT AT LEAST ONE DELIVERY')
      return
    }
    setIcsBusy(true)
    setIcsError('')
    try {
      for (const candidate of chosen) {
        const res = await fetch('/api/admin/supplier-delivery-exceptions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venueId,
            supplierId,
            dates: [candidate.date],
            kind: candidate.kind,
            timeFrom: candidate.kind === 'NO_DELIVERY' ? null : candidate.timeFrom,
            timeTo: candidate.kind === 'NO_DELIVERY' ? null : candidate.timeTo,
            note: candidate.note,
            source: 'ICS',
          }),
        })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null
          setIcsError(
            String(body?.error ?? `COULD NOT SAVE ${candidate.date}`).toUpperCase(),
          )
          return
        }
      }
      setIcsOpen(false)
      await load()
    } catch {
      setIcsError('COULD NOT SAVE THE .ICS DELIVERIES')
    } finally {
      setIcsBusy(false)
    }
  }

  return (
    <div className="border border-grey-mid p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            DELIVERY EXCEPTIONS
          </h3>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SPECIAL DAYS, NO-DELIVERY DAYS AND TIME CHANGES OVERRIDE THE WEEKLY PATTERN
          </p>
        </div>
        {payload?.canEdit && (
          <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" onClick={() => setModal({ mode: 'add' })} disabled={!venueId}>
              + ADD EXCEPTION
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openHolidays()} disabled={!venueId}>
              APPLY PUBLIC HOLIDAYS
            </Button>
            <Button size="sm" variant="ghost" onClick={openIcs} disabled={!venueId}>
              IMPORT .ICS
            </Button>
          </div>
        )}
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading && (
        <p className="font-mono text-xs text-grey-light uppercase">LOADING DELIVERY EXCEPTIONS</p>
      )}

      {!loading && payload && exceptions.length === 0 && (
        <p className="font-mono text-xs text-grey-light uppercase">NO DELIVERY EXCEPTIONS</p>
      )}

      {!loading && payload && exceptions.length > 0 && (
        <div className="divide-y divide-grey-mid border border-grey-mid">
          {exceptions.map((row) => {
            const window = describeWindow(row)
            return (
              <div key={row.id} className="p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span
                    className={`font-mono text-xs uppercase ${
                      row.kind === 'NO_DELIVERY' ? 'text-danger line-through' : 'text-white'
                    }`}
                  >
                    {weekdayFor(row.date)} {row.date} · {SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS[row.kind] ?? row.kind}
                    {window ? ` · ${window}` : ''}
                    {row.replacementDate ? ` · MOVED TO ${row.replacementDate}` : ''}
                  </span>
                  {payload.canEdit && (
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setModal({ mode: 'edit', exception: row })}>
                        EDIT
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void removeException(row)}>
                        DEL
                      </Button>
                    </div>
                  )}
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  SOURCE: {SUPPLIER_DELIVERY_EXCEPTION_SOURCE_LABELS[row.source] ?? row.source}
                  {row.note ? ` · ${row.note}` : ''}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {modal && venueId && (
        <SupplierDeliveryExceptionModal
          venueId={venueId}
          suppliers={
            payload && payload.suppliers.length > 0 ? payload.suppliers : supplier ? [supplier] : []
          }
          supplierId={supplierId}
          date={modal.mode === 'add' ? todayKey() : undefined}
          exception={modal.mode === 'edit' ? modal.exception : null}
          allowMultiDate={modal.mode === 'add'}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null)
            void load()
          }}
        />
      )}

      {holidayOpen && (
        <Modal
          isOpen
          onClose={() => setHolidayOpen(false)}
          title="APPLY PUBLIC HOLIDAYS"
          size="md"
        >
          <div className="space-y-3">
            <p className="font-mono text-xs text-grey-light">
              NZ public holidays that fall on this supplier&apos;s delivery weekdays. Applying adds a
              NO DELIVERY exception for each picked date — nothing is changed automatically.
            </p>
            {holidayLoading && (
              <p className="font-mono text-xs text-grey-light uppercase">LOADING PUBLIC HOLIDAYS</p>
            )}
            {holidayError && <p className="font-mono text-xs uppercase text-danger">{holidayError}</p>}
            {!holidayLoading && !holidayError && holidaySuggestions.length === 0 && (
              <p className="font-mono text-xs uppercase text-grey-light">
                NO PUBLIC HOLIDAY SUGGESTIONS ON THIS SUPPLIER&apos;S DELIVERY DAYS
              </p>
            )}
            {!holidayLoading && holidaySuggestions.length > 0 && (
              <div className="divide-y divide-grey-mid border border-grey-mid">
                {holidaySuggestions.map((suggestion) => (
                  <label key={suggestion.date} className="flex items-center gap-2 p-2 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label={`HOLIDAY ${suggestion.date}`}
                      checked={holidaySelected.includes(suggestion.date)}
                      onChange={(e) =>
                        setHolidaySelected((current) =>
                          e.target.checked
                            ? [...current, suggestion.date]
                            : current.filter((date) => date !== suggestion.date),
                        )
                      }
                      className="accent-white"
                    />
                    <span className="font-mono text-xs uppercase text-white">
                      {weekdayFor(suggestion.date)} {suggestion.date} · {suggestion.name}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button
                onClick={() => void applyHolidays()}
                loading={holidayBusy}
                disabled={holidayLoading || holidaySelected.length === 0}
              >
                APPLY SELECTED
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setHolidayOpen(false)}>
                CANCEL
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {icsOpen && (
        <Modal isOpen onClose={() => setIcsOpen(false)} title="IMPORT .ICS" size="lg">
          <div className="space-y-3">
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                PASTE .ICS TEXT
              </span>
              <textarea
                aria-label="ICS TEXT"
                rows={5}
                value={icsText}
                onChange={(e) => setIcsText(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                OR CHOOSE AN .ICS FILE
              </span>
              <input
                type="file"
                aria-label="ICS FILE"
                accept=".ics,text/calendar"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  void readFileText(file)
                    .then((text) => setIcsText(text))
                    .catch(() => setIcsError('COULD NOT READ THE FILE'))
                }}
                className="font-mono text-xs text-grey-light"
              />
            </label>
            {icsError && <p className="font-mono text-xs uppercase text-danger">{icsError}</p>}
            <div className="flex items-center gap-2">
              <Button onClick={() => void previewIcs()} loading={icsPreviewBusy} disabled={icsPreviewBusy}>
                PREVIEW
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setIcsOpen(false)}>
                CANCEL
              </Button>
            </div>

            {icsCandidates.length > 0 && (
              <div className="space-y-2">
                <div className="font-mono text-xs uppercase text-grey-light">
                  {icsCandidates.length} CANDIDATE{icsCandidates.length === 1 ? '' : 'S'} — UNCHECK ANYTHING
                  YOU DO NOT WANT, THEN COMMIT
                </div>
                <div className="divide-y divide-grey-mid border border-grey-mid max-h-80 overflow-auto">
                  {icsCandidates.map((candidate) => (
                    <div key={candidate.date} className="p-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            aria-label={`SELECT ${candidate.date}`}
                            checked={candidate.selected}
                            disabled={candidate.existing}
                            onChange={(e) =>
                              updateCandidate(candidate.date, { selected: e.target.checked })
                            }
                            className="accent-white"
                          />
                          <span className="font-mono text-xs uppercase text-white">
                            {weekdayFor(candidate.date)} {candidate.date} · {candidate.title}
                          </span>
                        </label>
                        {candidate.existing && (
                          <span className="font-mono text-2xs uppercase text-warning">
                            ALREADY HAS EXCEPTION
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <select
                          aria-label={`KIND ${candidate.date}`}
                          value={candidate.kind}
                          onChange={(e) =>
                            updateCandidate(candidate.date, {
                              kind: e.target.value as SupplierDeliveryExceptionKind,
                            })
                          }
                          className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1"
                        >
                          {SUPPLIER_DELIVERY_EXCEPTION_KINDS.map((option) => (
                            <option key={option} value={option}>
                              {SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS[option]}
                            </option>
                          ))}
                        </select>
                        {candidate.kind !== 'NO_DELIVERY' && (
                          <>
                            <input
                              type="time"
                              aria-label={`FROM ${candidate.date}`}
                              value={candidate.timeFrom ?? ''}
                              onChange={(e) =>
                                updateCandidate(candidate.date, {
                                  timeFrom: e.target.value || null,
                                })
                              }
                              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1"
                            />
                            <input
                              type="time"
                              aria-label={`TO ${candidate.date}`}
                              value={candidate.timeTo ?? ''}
                              onChange={(e) =>
                                updateCandidate(candidate.date, {
                                  timeTo: e.target.value || null,
                                })
                              }
                              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1"
                            />
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <Button onClick={() => void commitIcs()} loading={icsBusy} disabled={icsBusy}>
                  COMMIT SELECTED
                </Button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
