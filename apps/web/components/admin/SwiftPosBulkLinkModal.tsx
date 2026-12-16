'use client'

// Bulk-link SwiftPOS products to local menu items. Previews every row through
// the shared pure planner, gates APPLY on zero conflicts, and never writes
// until the user confirms. See MENUS.md §8.

import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { pushToast } from '@/components/ui/Toast'
import {
  MAX_BULK_LINKS,
  planBulkLinks,
  suggestProductLinks,
  codeKey,
  type BulkLinkConflict,
  type ProductSuggestion,
  type SuggestionReason,
} from '@/lib/swiftpos-link-planner'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'

const REASON_LABEL: Record<SuggestionReason, string> = {
  CODE_AS_NAME: 'CODE AS NAME',
  NAME: 'NAME MATCH',
  SIMILAR: 'SIMILAR',
}

interface SwiftPosBulkLinkModalProps {
  isOpen: boolean
  onClose: () => void
  venueId: string
  rows: ProductLinkRow[]
  menuItems: MenuItemRef[]
  truncated?: boolean
  onApplied?: () => void | Promise<void>
}

export function SwiftPosBulkLinkModal({
  isOpen,
  onClose,
  venueId,
  rows,
  menuItems,
  truncated = false,
  onApplied,
}: SwiftPosBulkLinkModalProps) {
  const [search, setSearch] = useState('')
  const [picks, setPicks] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [serverConflicts, setServerConflicts] = useState<BulkLinkConflict[]>([])

  useEffect(() => {
    if (!isOpen) return
    setSearch('')
    setPicks({})
    setSubmitting(false)
    setError('')
    setServerConflicts([])
  }, [isOpen, venueId])

  const unlinkedRows = useMemo(() => rows.filter((row) => row.linked.length === 0), [rows])

  const filteredRows = useMemo(() => {
    const needle = search.trim().toUpperCase()
    if (!needle) return unlinkedRows
    return unlinkedRows.filter((row) =>
      [
        row.inventoryCode,
        row.description,
        row.category,
        row.printGroupName,
        row.masterGroupName,
      ].some((value) => value.toUpperCase().includes(needle)),
    )
  }, [unlinkedRows, search])

  const suggestionByCode = useMemo(() => {
    const list = suggestProductLinks(rows, menuItems, { truncated })
    return new Map<string, ProductSuggestion>(list.map((s) => [s.inventoryCode, s]))
  }, [rows, menuItems, truncated])

  const itemOptions = useMemo(
    () =>
      menuItems.map((item) => ({
        value: item.id,
        label: item.swiftPosId ? `${item.name} — CURRENT CODE ${item.swiftPosId}` : item.name,
      })),
    [menuItems],
  )

  const itemNameById = useMemo(
    () => new Map(menuItems.map((item) => [item.id, item.name])),
    [menuItems],
  )

  const selectedRows = useMemo(
    () => unlinkedRows.filter((row) => Boolean(picks[row.inventoryCode])),
    [unlinkedRows, picks],
  )

  const pairs = useMemo(
    () =>
      selectedRows.map((row) => ({
        menuItemId: picks[row.inventoryCode],
        inventoryCode: row.inventoryCode,
      })),
    [selectedRows, picks],
  )

  const plan = useMemo(() => planBulkLinks(pairs, menuItems), [pairs, menuItems])
  const planByCode = useMemo(
    () => new Map(plan.rows.map((row) => [row.inventoryCode, row])),
    [plan],
  )
  const serverConflictByCode = useMemo(() => {
    const map = new Map<string, string>()
    for (const conflict of serverConflicts) {
      map.set(codeKey(conflict.inventoryCode), conflict.message)
    }
    return map
  }, [serverConflicts])

  const overCap = pairs.length > MAX_BULK_LINKS
  const hasServerConflict = serverConflicts.length > 0
  const canApply = plan.canApply && !submitting && !overCap && !hasServerConflict

  function handlePick(inventoryCode: string, menuItemId: string) {
    setPicks((prev) => ({ ...prev, [inventoryCode]: menuItemId }))
    if (serverConflicts.length > 0) setServerConflicts([])
    if (error) setError('')
  }

  function applySuggestions() {
    setPicks((prev) => {
      const next = { ...prev }
      for (const row of unlinkedRows) {
        if (next[row.inventoryCode]) continue
        const suggestion = suggestionByCode.get(row.inventoryCode)
        if (suggestion && !suggestion.ambiguous && suggestion.menuItemId) {
          next[row.inventoryCode] = suggestion.menuItemId
        }
      }
      return next
    })
    if (serverConflicts.length > 0) setServerConflicts([])
    if (error) setError('')
  }

  async function apply() {
    if (!canApply) return
    setSubmitting(true)
    setError('')
    setServerConflicts([])
    try {
      const res = await fetch('/api/admin/swiftpos/menu-links/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, pairs }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (Array.isArray(body.conflicts)) {
          setServerConflicts(body.conflicts as BulkLinkConflict[])
        }
        setError(String(body.error ?? 'BULK LINK FAILED'))
        return
      }
      const parts: string[] = []
      if (body.applied) parts.push(`${body.applied} LINKED`)
      if (body.replaced) parts.push(`${body.replaced} REPLACED`)
      if (body.noop) parts.push(`${body.noop} ALREADY LINKED`)
      if (body.skipped) parts.push(`${body.skipped} SKIPPED`)
      pushToast(`BULK LINK APPLIED${parts.length ? ` — ${parts.join(' · ')}` : ''}`, 'success')
      await onApplied?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="BULK LINK" size="xl">
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            aria-label="SEARCH UNLINKED SWIFTPOS PRODUCTS"
            placeholder="SEARCH CODE / DESCRIPTION / CATEGORY"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 min-w-[14rem]"
          />
          <Button size="sm" variant="ghost" onClick={applySuggestions}>
            SUGGEST MATCHES
          </Button>
        </div>

        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          PICK A LOCAL PRODUCT PER SWIFTPOS ROW. REPLACING AN ITEM&apos;S EXISTING CODE IS EXPLICIT;
          NOTHING IS WRITTEN UNTIL APPLY.
        </p>

        {filteredRows.length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light border border-grey-mid p-3">
            {unlinkedRows.length === 0
              ? 'NO UNLINKED SWIFTPOS PRODUCTS.'
              : 'NO UNLINKED PRODUCTS MATCH THIS SEARCH.'}
          </p>
        ) : (
          <div className="border border-grey-mid divide-y divide-grey-mid max-h-[50vh] overflow-y-auto">
            {filteredRows.map((row) => {
              const suggestion = suggestionByCode.get(row.inventoryCode)
              const picked = picks[row.inventoryCode] ?? ''
              const planRow = planByCode.get(row.inventoryCode)
              const serverMessage = serverConflictByCode.get(codeKey(row.inventoryCode))
              const conflictMessage =
                serverMessage ??
                (planRow?.status === 'CONFLICT' ? planRow.message ?? 'CONFLICT' : null)

              return (
                <div key={row.inventoryCode} className="p-3 flex flex-wrap items-start gap-3">
                  <div className="min-w-[12rem] flex-1">
                    <div className="font-mono text-xs text-white">{row.inventoryCode}</div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {row.description || '—'} · {row.category || 'UNCATEGORISED'}
                    </div>
                  </div>

                  <div className="min-w-[16rem] flex-[2] space-y-1">
                    <SearchSelect
                      aria-label={`LOCAL PRODUCT FOR ${row.inventoryCode}`}
                      value={picked}
                      onChange={(v) => handlePick(row.inventoryCode, v)}
                      options={itemOptions}
                      placeholder="CHOOSE LOCAL PRODUCT"
                      className="w-full"
                    />
                    {conflictMessage ? (
                      <p className="font-mono text-2xs uppercase text-danger">{conflictMessage}</p>
                    ) : picked && planRow?.status === 'REPLACE' ? (
                      <p className="font-mono text-2xs uppercase text-warning">
                        REPLACE — REPLACES CURRENT CODE {planRow.currentCode ?? ''}
                      </p>
                    ) : picked && planRow?.status === 'NOOP' ? (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        ALREADY LINKED — NO CHANGE
                      </p>
                    ) : picked && planRow?.status === 'READY' ? (
                      <p className="font-mono text-2xs uppercase text-success">READY TO LINK</p>
                    ) : null}

                    {picked && suggestion && !suggestion.ambiguous && suggestion.menuItemId === picked ? (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        SUGGESTED · {suggestion.reason ? REASON_LABEL[suggestion.reason] : ''}
                      </p>
                    ) : !picked && suggestion?.ambiguous ? (
                      <p className="font-mono text-2xs uppercase text-warning">
                        AMBIGUOUS — PICK MANUALLY
                        {suggestion.candidates.length > 0
                          ? ` (${suggestion.candidates.map((c) => c.name).join(' · ')})`
                          : ''}
                      </p>
                    ) : !picked && suggestion?.menuItemId ? (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        SUGGESTED —{' '}
                        {itemNameById.get(suggestion.menuItemId) ?? suggestion.menuItemId}
                        {suggestion.reason ? ` · ${REASON_LABEL[suggestion.reason]}` : ''}
                      </p>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <div className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-2xs uppercase text-grey-light">
            {plan.counts.ready} READY · {plan.counts.replace} REPLACE · {plan.counts.conflict} CONFLICT
          </span>
          {overCap && (
            <span className="font-mono text-2xs uppercase text-danger">
              MAX {MAX_BULK_LINKS} LINKS PER BATCH — REMOVE {pairs.length - MAX_BULK_LINKS}
            </span>
          )}
          {plan.counts.noop > 0 && (
            <span className="font-mono text-2xs uppercase text-grey-light">
              {plan.counts.noop} NO CHANGE
            </span>
          )}
        </div>

        {error && (
          <div className="border border-danger p-2 space-y-1">
            <p className="font-mono text-xs uppercase text-danger">{error}</p>
            {serverConflicts.map((conflict) => (
              <p key={`${conflict.index}-${conflict.inventoryCode}`} className="font-mono text-2xs uppercase text-danger">
                {conflict.inventoryCode} — {conflict.message}
              </p>
            ))}
          </div>
        )}

        <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            CLOSE
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canApply}
            loading={submitting}
            onClick={apply}
          >
            APPLY
          </Button>
        </div>
      </div>
    </Modal>
  )
}
