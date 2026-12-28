'use client'

// Settings → SWIFT POS → PRINT GROUPS (#630). HOSPO owns the print-group
// records and which SwiftPOS product categories belong to each; SwiftDOSnet's
// `GET /api/print-groups` is shown alongside so its groups + category mapping
// can be copied in (idempotent; manual category moves always win). Printers are
// attached locally for future device/screen routing — SwiftPOS exposes no
// reliable printer mapping, and no printing driver exists yet.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { pushToast } from '@/components/ui/Toast'
import { DOCKET_PRINTER_MAPPING_UNAVAILABLE_NOTE } from '@/lib/docket-print-groups'
import {
  SWIFTPOS_PRINT_GROUP_NAME_MAX,
  SWIFTPOS_PRINTER_NAME_MAX,
  type SwiftPosPrintGroupInfo,
  type SwiftPosPrinterMappingInfo,
} from '@/lib/swiftpos-print-groups'

interface CategoryRow {
  id: string
  categoryKey: string
  label: string | null
  swiftPosCategoryNumber: number | null
}

interface PrintGroupRow {
  id: string
  name: string
  swiftPosPrintGroupNumber: number | null
  sortOrder: number
  categories: CategoryRow[]
  printerIds: string[]
}

interface PrinterRow {
  id: string
  name: string
  printGroupIds: string[]
}

interface SwiftPosPreview {
  available: boolean
  source: 'print-groups' | 'fallback' | null
  printGroups: SwiftPosPrintGroupInfo[]
  printerMapping: SwiftPosPrinterMappingInfo | null
  truncated: boolean
  error: string | null
}

interface Payload {
  venueId: string
  canEdit: boolean
  printGroups: PrintGroupRow[]
  printers: PrinterRow[]
  swiftpos: SwiftPosPreview
}

function categoryLabel(category: CategoryRow): string {
  return category.label?.trim() || category.categoryKey
}

export function SwiftPosPrintGroups({ venueId }: { venueId: string }) {
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [newName, setNewName] = useState('')
  const [newNumber, setNewNumber] = useState('')
  const [newPrinterName, setNewPrinterName] = useState('')

  const load = useCallback(async () => {
    if (!venueId) {
      setData(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/swiftpos/print-groups?venueId=${encodeURIComponent(venueId)}`,
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setData(null)
        setError(String((body as { error?: unknown }).error ?? 'COULD NOT LOAD PRINT GROUPS'))
        return
      }
      setData(body as Payload)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function run(
    key: string,
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body: Record<string, unknown> | undefined,
    successMessage: string,
  ): Promise<boolean> {
    if (busy) return false
    setBusy(key)
    try {
      const res = await fetch(url, {
        method,
        ...(body
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      })
      const reply = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        pushToast(String(reply.error ?? 'ACTION FAILED'), 'error')
        return false
      }
      pushToast(successMessage, 'success')
      await load()
      return true
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
      return false
    } finally {
      setBusy('')
    }
  }

  async function addGroup() {
    const name = newName.trim()
    if (!name) {
      pushToast('PRINT GROUP NAME IS REQUIRED', 'error')
      return
    }
    const ok = await run(
      'add-group',
      '/api/admin/swiftpos/print-groups',
      'POST',
      {
        venueId,
        name,
        swiftPosPrintGroupNumber: newNumber.trim() || null,
      },
      'PRINT GROUP ADDED',
    )
    if (ok) {
      setNewName('')
      setNewNumber('')
    }
  }

  async function importFromSwiftPos() {
    await run(
      'import',
      '/api/admin/swiftpos/print-groups/import',
      'POST',
      { venueId },
      'SWIFTPOS PRINT GROUPS COPIED',
    )
  }

  async function addPrinter() {
    const name = newPrinterName.trim()
    if (!name) {
      pushToast('PRINTER NAME IS REQUIRED', 'error')
      return
    }
    const ok = await run(
      'add-printer',
      '/api/admin/swiftpos/printers',
      'POST',
      { venueId, name, printGroupIds: [] },
      'PRINTER ADDED',
    )
    if (ok) setNewPrinterName('')
  }

  if (!venueId) {
    return <p className="font-mono text-xs text-grey-light uppercase">SELECT A VENUE.</p>
  }
  if (loading && !data) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  const canEdit = data?.canEdit === true
  const groups = data?.printGroups ?? []
  const printers = data?.printers ?? []
  const preview = data?.swiftpos ?? null

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm uppercase tracking-widest text-white">
            SWIFTPOS PRINT GROUPS
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            HOSPO PRINT GROUPS SCOPE THE LIVE KITCHEN DOCKETS; A CATEGORY MOVE WINS OVER THE
            LINE&apos;S SWIFTPOS PRINT GROUP NUMBER. PRINTER ASSIGNMENTS ARE LOCAL.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void load()} loading={loading}>
          ↻ REFRESH
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}
      {data && !canEdit && (
        <p className="font-mono text-2xs uppercase text-grey-light border border-grey-mid p-2">
          VIEW ONLY — EDITING PRINT GROUPS NEEDS THE MENUS EDIT PERMISSION (ops.menus.edit).
        </p>
      )}

      {data && (
        <>
          {/* Copy from SwiftPOS */}
          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                COPY FROM SWIFTPOS
              </h3>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {preview?.available
                  ? preview.source === 'fallback'
                    ? 'OLD BUILD — LOOKUPS + PRODUCTS'
                    : `SOURCE: /API/PRINT-GROUPS${
                        preview.truncated ? ' · TRUNCATED' : ''
                      }`
                  : 'UNAVAILABLE'}
              </span>
            </div>
            {preview?.error && (
              <p className="font-mono text-2xs uppercase text-warning">
                SWIFTPOS PRINT GROUPS UNAVAILABLE — {preview.error}
              </p>
            )}
            <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
              {preview?.printerMapping?.note || DOCKET_PRINTER_MAPPING_UNAVAILABLE_NOTE}
            </p>
            <Button
              size="sm"
              onClick={() => void importFromSwiftPos()}
              loading={busy === 'import'}
              disabled={!canEdit || !preview?.available || busy !== ''}
            >
              IMPORT / COPY FROM SWIFTPOS
            </Button>
            {preview?.available && preview.printGroups.length === 0 && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                SWIFTPOS RETURNED NO PRINT GROUPS.
              </p>
            )}
            {preview && preview.printGroups.length > 0 && (
              <div className="divide-y divide-grey-mid border border-grey-mid">
                {preview.printGroups.map((group) => (
                  <div key={group.printGroupNumber} className="px-2 py-1.5">
                    <div className="font-mono text-xs uppercase text-white">
                      #{group.printGroupNumber} {group.printGroupName || 'UNNAMED'}
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {group.categories.length === 0
                        ? 'NO CATEGORIES'
                        : group.categories
                            .map(
                              (category) =>
                                `${category.categoryNumber ?? '—'} ${
                                  category.categoryName || ''
                                }`.trim(),
                            )
                            .join(' · ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Local HOSPO print groups */}
          <div className="border border-grey-mid p-3 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                PRINT GROUPS
              </h3>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {groups.length} {groups.length === 1 ? 'GROUP' : 'GROUPS'}
              </span>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Input
                label="NEW PRINT GROUP NAME"
                aria-label="NEW PRINT GROUP NAME"
                value={newName}
                maxLength={SWIFTPOS_PRINT_GROUP_NAME_MAX}
                disabled={!canEdit}
                onChange={(e) => setNewName(e.target.value)}
                className="w-52"
              />
              <Input
                label="SWIFTPOS PRINT GROUP NUMBER"
                aria-label="NEW PRINT GROUP NUMBER"
                value={newNumber}
                disabled={!canEdit}
                placeholder="optional"
                onChange={(e) => setNewNumber(e.target.value)}
                className="w-36"
              />
              <Button
                size="sm"
                onClick={() => void addGroup()}
                loading={busy === 'add-group'}
                disabled={!canEdit || busy !== ''}
              >
                ADD PRINT GROUP
              </Button>
            </div>
            {groups.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO PRINT GROUPS YET — ADD ONE OR COPY THEM FROM SWIFTPOS.
              </p>
            ) : (
              <div className="space-y-2">
                {groups.map((group) => (
                  <GroupRow
                    key={group.id}
                    venueId={venueId}
                    group={group}
                    groups={groups}
                    canEdit={canEdit}
                    busy={busy}
                    onRun={run}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Printers */}
          <div className="border border-grey-mid p-3 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                PRINTERS
              </h3>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {printers.length} {printers.length === 1 ? 'PRINTER' : 'PRINTERS'}
              </span>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
              CAPTURED FOR FUTURE DEVICE / SCREEN ROUTING — NO PRINT DRIVER YET. SWIFTPOS DOES
              NOT EXPOSE A RELIABLE PRINT-GROUP TO KITCHEN-PRINTER MAPPING.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Input
                label="NEW PRINTER NAME"
                aria-label="NEW PRINTER NAME"
                value={newPrinterName}
                maxLength={SWIFTPOS_PRINTER_NAME_MAX}
                disabled={!canEdit}
                onChange={(e) => setNewPrinterName(e.target.value)}
                className="w-52"
              />
              <Button
                size="sm"
                onClick={() => void addPrinter()}
                loading={busy === 'add-printer'}
                disabled={!canEdit || busy !== ''}
              >
                ADD PRINTER
              </Button>
            </div>
            {printers.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">NO PRINTERS YET.</p>
            ) : (
              <div className="space-y-2">
                {printers.map((printer) => (
                  <PrinterRow
                    key={printer.id}
                    venueId={venueId}
                    printer={printer}
                    groups={groups}
                    canEdit={canEdit}
                    busy={busy}
                    onRun={run}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

type RunAction = (
  key: string,
  url: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: Record<string, unknown> | undefined,
  successMessage: string,
) => Promise<boolean>

function GroupRow({
  venueId,
  group,
  groups,
  canEdit,
  busy,
  onRun,
}: {
  venueId: string
  group: PrintGroupRow
  groups: PrintGroupRow[]
  canEdit: boolean
  busy: string
  onRun: RunAction
}) {
  const [name, setName] = useState(group.name)
  const [number, setNumber] = useState(
    group.swiftPosPrintGroupNumber === null ? '' : String(group.swiftPosPrintGroupNumber),
  )
  const [categoryName, setCategoryName] = useState('')
  const [categoryNumber, setCategoryNumber] = useState('')
  const [categoryLabelInput, setCategoryLabelInput] = useState('')

  useEffect(() => {
    setName(group.name)
    setNumber(
      group.swiftPosPrintGroupNumber === null
        ? ''
        : String(group.swiftPosPrintGroupNumber),
    )
  }, [group.name, group.swiftPosPrintGroupNumber])

  const base = `/api/admin/swiftpos/print-groups/${group.id}`

  async function saveGroup() {
    await onRun(
      `save-${group.id}`,
      base,
      'PUT',
      {
        venueId,
        name,
        swiftPosPrintGroupNumber: number.trim() || null,
      },
      'PRINT GROUP SAVED',
    )
  }

  async function deleteGroup() {
    if (
      !window.confirm(
        `DELETE PRINT GROUP "${group.name}"? ITS CATEGORY ASSIGNMENTS AND PRINTER LINKS ARE REMOVED.`,
      )
    ) {
      return
    }
    await onRun(
      `delete-${group.id}`,
      `${base}?venueId=${encodeURIComponent(venueId)}`,
      'DELETE',
      { venueId },
      'PRINT GROUP DELETED',
    )
  }

  async function assignCategory() {
    if (!categoryName.trim() && !categoryNumber.trim()) {
      pushToast('CATEGORY NAME OR NUMBER IS REQUIRED', 'error')
      return
    }
    const ok = await onRun(
      `assign-${group.id}`,
      `${base}/categories`,
      'POST',
      {
        venueId,
        categoryKey: categoryName.trim(),
        swiftPosCategoryNumber: categoryNumber.trim() || null,
        label: categoryLabelInput.trim() || categoryName.trim() || null,
      },
      'CATEGORY ASSIGNED',
    )
    if (ok) {
      setCategoryName('')
      setCategoryNumber('')
      setCategoryLabelInput('')
    }
  }

  async function moveCategory(category: CategoryRow, targetGroupId: string) {
    if (!targetGroupId) return
    await onRun(
      `move-${category.id}`,
      `/api/admin/swiftpos/print-groups/${targetGroupId}/categories`,
      'POST',
      {
        venueId,
        categoryKey: category.categoryKey,
        swiftPosCategoryNumber: category.swiftPosCategoryNumber,
        label: category.label,
      },
      'CATEGORY MOVED',
    )
  }

  async function removeCategory(category: CategoryRow) {
    await onRun(
      `remove-${category.id}`,
      `${base}/categories/${category.id}?venueId=${encodeURIComponent(venueId)}`,
      'DELETE',
      { venueId },
      'CATEGORY REMOVED',
    )
  }

  const otherGroups = groups.filter((other) => other.id !== group.id)

  return (
    <div className="border border-grey-mid p-2.5 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="PRINT GROUP NAME"
          aria-label={`PRINT GROUP NAME ${group.id}`}
          value={name}
          maxLength={SWIFTPOS_PRINT_GROUP_NAME_MAX}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          className="w-48"
        />
        <Input
          label="SWIFTPOS NUMBER"
          aria-label={`SWIFTPOS NUMBER ${group.id}`}
          value={number}
          disabled={!canEdit}
          onChange={(e) => setNumber(e.target.value)}
          className="w-28"
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void saveGroup()}
          loading={busy === `save-${group.id}`}
          disabled={!canEdit || busy !== ''}
        >
          SAVE GROUP
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void deleteGroup()}
          loading={busy === `delete-${group.id}`}
          disabled={!canEdit || busy !== ''}
        >
          DELETE GROUP
        </Button>
      </div>

      <div className="space-y-1">
        {group.categories.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">NO CATEGORIES ASSIGNED.</p>
        ) : (
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {group.categories.map((category) => (
              <div
                key={category.id}
                className="flex flex-wrap items-center gap-2 px-2 py-1.5"
              >
                <span className="font-mono text-2xs uppercase text-white">
                  {categoryLabel(category)}
                </span>
                <span className="font-mono text-2xs uppercase text-grey-light">
                  {category.swiftPosCategoryNumber !== null
                    ? `#${category.swiftPosCategoryNumber}`
                    : category.categoryKey}
                </span>
                <span className="flex-1" />
                {otherGroups.length > 0 && (
                  <select
                    aria-label={`MOVE ${categoryLabel(category)} TO`}
                    value=""
                    disabled={!canEdit || busy !== ''}
                    onChange={(e) => void moveCategory(category, e.target.value)}
                    className="bg-black border border-grey-mid text-white font-mono text-2xs px-1.5 py-1 outline-none focus:border-white"
                  >
                    <option value="">MOVE TO…</option>
                    {otherGroups.map((other) => (
                      <option key={other.id} value={other.id}>
                        {other.name}
                      </option>
                    ))}
                  </select>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void removeCategory(category)}
                  loading={busy === `remove-${category.id}`}
                  disabled={!canEdit || busy !== ''}
                >
                  REMOVE CATEGORY
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="CATEGORY NAME"
          aria-label={`CATEGORY NAME ${group.id}`}
          value={categoryName}
          disabled={!canEdit}
          onChange={(e) => setCategoryName(e.target.value)}
          className="w-40"
        />
        <Input
          label="CATEGORY NUMBER"
          aria-label={`CATEGORY NUMBER ${group.id}`}
          value={categoryNumber}
          disabled={!canEdit}
          onChange={(e) => setCategoryNumber(e.target.value)}
          className="w-24"
        />
        <Input
          label="CATEGORY LABEL"
          aria-label={`CATEGORY LABEL ${group.id}`}
          value={categoryLabelInput}
          disabled={!canEdit}
          onChange={(e) => setCategoryLabelInput(e.target.value)}
          className="w-36"
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void assignCategory()}
          loading={busy === `assign-${group.id}`}
          disabled={!canEdit || busy !== ''}
        >
          ASSIGN CATEGORY
        </Button>
      </div>
    </div>
  )
}

function PrinterRow({
  venueId,
  printer,
  groups,
  canEdit,
  busy,
  onRun,
}: {
  venueId: string
  printer: PrinterRow
  groups: PrintGroupRow[]
  canEdit: boolean
  busy: string
  onRun: RunAction
}) {
  const [name, setName] = useState(printer.name)

  useEffect(() => {
    setName(printer.name)
  }, [printer.name])

  const base = `/api/admin/swiftpos/printers/${printer.id}`

  async function saveName() {
    await onRun(
      `save-printer-${printer.id}`,
      base,
      'PUT',
      { venueId, name },
      'PRINTER SAVED',
    )
  }

  async function toggleGroup(groupId: string) {
    const next = printer.printGroupIds.includes(groupId)
      ? printer.printGroupIds.filter((id) => id !== groupId)
      : [...printer.printGroupIds, groupId]
    await onRun(
      `group-${printer.id}-${groupId}`,
      base,
      'PUT',
      { venueId, printGroupIds: next },
      'PRINTER PRINT GROUPS SAVED',
    )
  }

  async function deletePrinter() {
    if (!window.confirm(`DELETE PRINTER "${printer.name}"?`)) return
    await onRun(
      `delete-printer-${printer.id}`,
      `${base}?venueId=${encodeURIComponent(venueId)}`,
      'DELETE',
      { venueId },
      'PRINTER DELETED',
    )
  }

  return (
    <div className="border border-grey-mid p-2.5 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="PRINTER NAME"
          aria-label={`PRINTER NAME ${printer.id}`}
          value={name}
          maxLength={SWIFTPOS_PRINTER_NAME_MAX}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          className="w-48"
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void saveName()}
          loading={busy === `save-printer-${printer.id}`}
          disabled={!canEdit || busy !== ''}
        >
          SAVE PRINTER
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void deletePrinter()}
          loading={busy === `delete-printer-${printer.id}`}
          disabled={!canEdit || busy !== ''}
        >
          DELETE PRINTER
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-2xs uppercase text-grey-light">PRINT GROUPS</span>
        {groups.length === 0 ? (
          <span className="font-mono text-2xs uppercase text-grey-light">NONE YET</span>
        ) : (
          groups.map((group) => {
            const attached = printer.printGroupIds.includes(group.id)
            return (
              <button
                key={group.id}
                type="button"
                aria-pressed={attached}
                aria-label={`TOGGLE ${group.name} ON ${printer.name}`}
                disabled={!canEdit || busy !== ''}
                onClick={() => void toggleGroup(group.id)}
                className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider disabled:opacity-40 ${
                  attached
                    ? 'border-white bg-white text-black'
                    : 'border-grey-mid text-white hover:border-white'
                }`}
              >
                {group.name}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
