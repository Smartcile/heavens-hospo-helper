'use client'

import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import {
  SUPPLIER_DELIVERY_EXCEPTION_KINDS,
  SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS,
  SUPPLIER_DELIVERY_NOTE_MAX,
  isDateKey,
  parseExceptionInput,
  validateExceptionPair,
  weekdayOfDayKey,
  type SupplierDeliveryExceptionKind,
  type SupplierDeliveryExceptionSource,
} from '@/lib/supplier-deliveries'

export interface SupplierDeliveryModalSupplier {
  id: string
  name: string
  deliveryDays?: readonly number[] | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
}

export interface SupplierDeliveryExceptionRow {
  id: string
  venueId?: string
  supplierId: string
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
  note: string | null
  source: SupplierDeliveryExceptionSource
}

interface Props {
  venueId: string
  suppliers: readonly SupplierDeliveryModalSupplier[]
  /** Fixed supplier (supplier screen, chip edit). Omitted = supplier picker. */
  supplierId?: string
  /** Prefilled date (chip click, day modal, supplier panel). */
  date?: string
  /** Existing exception to edit or revert. */
  exception?: SupplierDeliveryExceptionRow | null
  /** Quick reschedule actions for a regular delivery day (calendar chip click). */
  quick?: boolean
  /** Default kind for a new exception. */
  defaultKind?: SupplierDeliveryExceptionKind
  /** Allow adding several dates at once (supplier screen add). */
  allowMultiDate?: boolean
  onClose: () => void
  onSaved: () => void
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function weekdayFor(dateKey: string): string {
  return isDateKey(dateKey) ? WEEKDAYS[weekdayOfDayKey(dateKey)] ?? '' : ''
}

export function SupplierDeliveryExceptionModal({
  venueId,
  suppliers,
  supplierId,
  date,
  exception,
  quick = false,
  defaultKind = 'SPECIAL_DELIVERY',
  allowMultiDate = false,
  onClose,
  onSaved,
}: Props) {
  const editing = Boolean(exception)
  const fixedSupplierId = exception?.supplierId ?? supplierId ?? ''

  const [chosenSupplierId, setChosenSupplierId] = useState(
    fixedSupplierId || (suppliers.length === 1 ? suppliers[0].id : ''),
  )
  const [primaryDate, setPrimaryDate] = useState(exception?.date ?? date ?? '')
  const [extraDates, setExtraDates] = useState<string[]>([])
  const [kind, setKind] = useState<SupplierDeliveryExceptionKind>(
    exception?.kind ?? (quick ? 'NO_DELIVERY' : defaultKind),
  )
  const [timeFrom, setTimeFrom] = useState(exception?.timeFrom ?? '')
  const [timeTo, setTimeTo] = useState(exception?.timeTo ?? '')
  const [replacementDate, setReplacementDate] = useState(exception?.replacementDate ?? '')
  const [note, setNote] = useState(exception?.note ?? '')
  const [moveDate, setMoveDate] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const selectedSupplier =
    suppliers.find((supplier) => supplier.id === (fixedSupplierId || chosenSupplierId)) ?? null
  const allDates = [primaryDate, ...extraDates].map((value) => value.trim()).filter(Boolean)
  const showReplacement = kind === 'NO_DELIVERY' && (editing || allDates.length <= 1)
  const showWindow = kind !== 'NO_DELIVERY'

  function supplierWindowDefaults() {
    const from = selectedSupplier?.deliveryWindowFrom ?? ''
    const to = selectedSupplier?.deliveryWindowTo ?? ''
    if (from && to && to > from) {
      setTimeFrom(from)
      setTimeTo(to)
    }
  }

  async function send(
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body?: Record<string, unknown>,
  ): Promise<boolean> {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as
          | { error?: unknown; conflicts?: unknown }
          | null
        const message = String(payload?.error ?? 'COULD NOT SAVE THE DELIVERY EXCEPTION').toUpperCase()
        const conflicts = Array.isArray(payload?.conflicts)
          ? ` (${(payload?.conflicts as string[]).join(', ')})`
          : ''
        setError(`${message}${conflicts}`)
        return false
      }
      return true
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function quickSubmit(action: 'move' | 'change' | 'none') {
    if (!fixedSupplierId || !primaryDate) {
      setError('SUPPLIER AND DATE ARE REQUIRED')
      return
    }
    let body: Record<string, unknown>
    if (action === 'move') {
      const nextDate = moveDate.trim()
      if (!isDateKey(nextDate)) {
        setError('PICK A NEW DATE TO MOVE TO')
        return
      }
      const checked = validateExceptionPair({
        date: primaryDate,
        kind: 'NO_DELIVERY',
        replacementDate: nextDate,
      })
      if (!checked.ok) {
        setError(checked.error)
        return
      }
      body = {
        venueId,
        supplierId: fixedSupplierId,
        dates: [primaryDate],
        kind: 'NO_DELIVERY',
        replacementDate: checked.value.replacementDate,
        note,
      }
    } else if (action === 'change') {
      const checked = validateExceptionPair({
        date: primaryDate,
        kind: 'CHANGED_TIME',
        timeFrom,
        timeTo,
      })
      if (!checked.ok) {
        setError(checked.error)
        return
      }
      body = {
        venueId,
        supplierId: fixedSupplierId,
        dates: [primaryDate],
        kind: 'CHANGED_TIME',
        timeFrom: checked.value.timeFrom,
        timeTo: checked.value.timeTo,
        note,
      }
    } else {
      body = {
        venueId,
        supplierId: fixedSupplierId,
        dates: [primaryDate],
        kind: 'NO_DELIVERY',
        note,
      }
    }
    if (await send('/api/admin/supplier-delivery-exceptions', 'POST', body)) onSaved()
  }

  async function submitNew() {
    const selectedId = fixedSupplierId || chosenSupplierId
    if (!selectedId) {
      setError('PICK A SUPPLIER')
      return
    }
    if (allDates.length === 0) {
      setError('PICK A DATE')
      return
    }
    const parsed = parseExceptionInput({
      dates: allDates,
      kind,
      timeFrom: showWindow ? timeFrom : null,
      timeTo: showWindow ? timeTo : null,
      replacementDate: showReplacement ? replacementDate : null,
      note,
    })
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    if (
      await send('/api/admin/supplier-delivery-exceptions', 'POST', {
        venueId,
        supplierId: selectedId,
        ...parsed.value,
      })
    ) {
      onSaved()
    }
  }

  async function submitEdit() {
    if (!exception) return
    const checked = validateExceptionPair({
      date: exception.date,
      kind,
      timeFrom: showWindow ? timeFrom : null,
      timeTo: showWindow ? timeTo : null,
      replacementDate: showReplacement ? replacementDate : null,
    })
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    const ok = await send(`/api/admin/supplier-delivery-exceptions/${exception.id}`, 'PUT', {
      venueId,
      kind: checked.value.kind,
      timeFrom: checked.value.timeFrom,
      timeTo: checked.value.timeTo,
      replacementDate: checked.value.replacementDate,
      note,
    })
    if (ok) onSaved()
  }

  async function revert() {
    if (!exception) return
    const ok = await send(
      `/api/admin/supplier-delivery-exceptions/${exception.id}?venueId=${encodeURIComponent(venueId)}`,
      'DELETE',
    )
    if (ok) onSaved()
  }

  const title = editing
    ? 'EDIT DELIVERY EXCEPTION'
    : quick
      ? 'CHANGE DELIVERY'
      : 'ADD DELIVERY EXCEPTION'

  // --- Quick reschedule mode: regular delivery day chip clicked ---
  if (quick && !editing) {
    return (
      <Modal isOpen onClose={onClose} title={title} size="md">
        <div className="space-y-3">
          <div className="font-mono text-xs text-white">
            {selectedSupplier?.name ?? 'SUPPLIER'} · {weekdayFor(primaryDate)} {primaryDate}
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <div className="font-mono text-xs uppercase text-grey-light">MOVE TO DATE</div>
            <input
              type="date"
              aria-label="MOVE TO DATE"
              value={moveDate}
              onChange={(e) => setMoveDate(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              MARKS THIS DAY NO DELIVERY AND MOVES IT — A DAY THAT ALREADY HAS A DELIVERY SHOWS BOTH
            </p>
            <Button size="sm" onClick={() => void quickSubmit('move')} loading={busy}>
              MOVE TO DATE
            </Button>
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <div className="font-mono text-xs uppercase text-grey-light">CHANGE TIME</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="font-mono text-2xs uppercase text-grey-light block mb-1">FROM</span>
                <input
                  type="time"
                  aria-label="FROM"
                  value={timeFrom}
                  onChange={(e) => setTimeFrom(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="block">
                <span className="font-mono text-2xs uppercase text-grey-light block mb-1">TO</span>
                <input
                  type="time"
                  aria-label="TO"
                  value={timeTo}
                  onChange={(e) => setTimeTo(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
            </div>
            <Button size="sm" variant="ghost" onClick={supplierWindowDefaults}>
              USE SUPPLIER WINDOW
            </Button>
            <div>
              <Button size="sm" onClick={() => void quickSubmit('change')} loading={busy}>
                CHANGE TIME
              </Button>
            </div>
          </div>

          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">NOTE (OPTIONAL)</span>
            <input
              aria-label="NOTE"
              value={note}
              maxLength={SUPPLIER_DELIVERY_NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </label>

          {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

          <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
            <Button size="sm" variant="danger" onClick={() => void quickSubmit('none')} loading={busy}>
              NO DELIVERY
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              CANCEL
            </Button>
          </div>
        </div>
      </Modal>
    )
  }

  // --- New / edit form ---
  const saveLabel = editing ? 'SAVE CHANGES' : 'ADD EXCEPTION'
  return (
    <Modal isOpen onClose={onClose} title={title} size="md">
      <div className="space-y-3">
        <div className="font-mono text-xs text-white">
          {selectedSupplier?.name ?? 'SELECT A SUPPLIER'}
          {editing || date ? ` · ${weekdayFor(editing ? exception!.date : primaryDate)} ${editing ? exception!.date : primaryDate}` : ''}
        </div>

        {!fixedSupplierId && (
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">SUPPLIER</span>
            <select
              aria-label="SUPPLIER"
              value={chosenSupplierId}
              onChange={(e) => setChosenSupplierId(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">— SELECT SUPPLIER —</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {!editing && (
          <div className="space-y-2">
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">DATE</span>
              <input
                type="date"
                aria-label="DATE"
                value={primaryDate}
                onChange={(e) => setPrimaryDate(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            {allowMultiDate &&
              extraDates.map((value, index) => (
                <div key={index} className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label={`DATE ${index + 2}`}
                    value={value}
                    onChange={(e) =>
                      setExtraDates((current) =>
                        current.map((entry, i) => (i === index ? e.target.value : entry)),
                      )
                    }
                    className="flex-1 bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setExtraDates((current) => current.filter((_, i) => i !== index))}
                  >
                    REMOVE
                  </Button>
                </div>
              ))}
            {allowMultiDate && (
              <Button size="sm" variant="ghost" onClick={() => setExtraDates((current) => [...current, ''])}>
                + ADD ANOTHER DATE
              </Button>
            )}
          </div>
        )}

        <label className="block">
          <span className="font-mono text-xs uppercase text-grey-light block mb-1">KIND</span>
          <select
            aria-label="KIND"
            value={kind}
            onChange={(e) => setKind(e.target.value as SupplierDeliveryExceptionKind)}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
          >
            {SUPPLIER_DELIVERY_EXCEPTION_KINDS.map((option) => (
              <option key={option} value={option}>
                {SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS[option]}
              </option>
            ))}
          </select>
        </label>

        {showWindow && (
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                FROM {kind === 'CHANGED_TIME' ? '' : '(OPTIONAL)'}
              </span>
              <input
                type="time"
                aria-label="FROM"
                value={timeFrom}
                onChange={(e) => setTimeFrom(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                TO {kind === 'CHANGED_TIME' ? '' : '(OPTIONAL)'}
              </span>
              <input
                type="time"
                aria-label="TO"
                value={timeTo}
                onChange={(e) => setTimeTo(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
          </div>
        )}

        {showReplacement && (
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">
              REPLACEMENT DATE (OPTIONAL)
            </span>
            <input
              type="date"
              aria-label="REPLACEMENT DATE"
              value={replacementDate}
              onChange={(e) => setReplacementDate(e.target.value)}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
            <span className="font-mono text-2xs uppercase text-grey-light">
              MOVES THE DELIVERY TO THIS DAY — A DAY THAT ALREADY HAS A DELIVERY SHOWS BOTH
            </span>
          </label>
        )}

        <label className="block">
          <span className="font-mono text-xs uppercase text-grey-light block mb-1">NOTE (OPTIONAL)</span>
          <input
            aria-label="NOTE"
            value={note}
            maxLength={SUPPLIER_DELIVERY_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
          />
        </label>

        {exception && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            SOURCE: {exception.source}
          </p>
        )}

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
          {editing ? (
            <>
              <Button onClick={() => void submitEdit()} loading={busy}>
                {saveLabel}
              </Button>
              <Button variant="danger" size="sm" onClick={() => void revert()} loading={busy}>
                REVERT TO REGULAR
              </Button>
            </>
          ) : (
            <Button onClick={() => void submitNew()} loading={busy}>
              {saveLabel}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            CANCEL
          </Button>
        </div>
      </div>
    </Modal>
  )
}
