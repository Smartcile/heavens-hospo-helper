'use client'

// SwiftPOS menu-item mapping — every SwiftPOS product grouped by its POS
// category, with the local products that carry that `swiftPosId`. Orphans and
// duplicate codes are surfaced rather than silently resolved. See MENUS.md §8.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SearchSelect } from '@/components/ui/SearchSelect'
import { pushToast } from '@/components/ui/Toast'
import { SwiftPosBulkLinkModal } from '@/components/admin/SwiftPosBulkLinkModal'
import { SwiftPosCreateProductModal } from '@/components/admin/SwiftPosCreateProductModal'
import { SwiftPosCreateRecipeModal } from '@/components/admin/SwiftPosCreateRecipeModal'
import { MenuItemDetailsModal } from '@/components/admin/MenuItemDetailsModal'
import {
  SwiftPosImportModal,
  type SwiftPosImportContext,
} from '@/components/admin/SwiftPosImportModal'
import {
  UNCATEGORISED,
  groupProductsByCategory,
  linkedMenuItemLabel,
  type CodeGroup,
  type LinkedMenuItem,
  type MenuItemRef,
  type ProductLinkRow,
} from '@/lib/swiftpos-products'
import {
  menuLinkCsvFilename,
  orphanCodesCsv,
  suggestProductLinks,
  unmatchedProductsCsv,
  type ProductSuggestion,
} from '@/lib/swiftpos-link-planner'

interface Payload {
  venueName: string
  baseUrl: string
  total: number
  truncated: boolean
  rows: ProductLinkRow[]
  orphans: CodeGroup[]
  orphansSuppressed?: boolean
  duplicates: CodeGroup[]
  linkedCount: number
  unlinkedCount: number
  menuItems: MenuItemRef[]
  canLink?: boolean
  import?: SwiftPosImportContext
}

export function SwiftPosMenuLinks({ venueId }: { venueId: string }) {
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('ALL')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [bulkOpen, setBulkOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [createProductRow, setCreateProductRow] = useState<ProductLinkRow | null>(null)
  const [createRecipeRow, setCreateRecipeRow] = useState<ProductLinkRow | null>(null)
  const [detailsItem, setDetailsItem] = useState<LinkedMenuItem | null>(null)
  const [unmatchedOpen, setUnmatchedOpen] = useState(true)

  const load = useCallback(async () => {
    if (!venueId) {
      setLoading(false)
      setData(null)
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/swiftpos/menu-links?venueId=${encodeURIComponent(venueId)}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setData(null)
        setError(String(body.error ?? 'COULD NOT LOAD SWIFTPOS PRODUCTS'))
        return
      }
      setData(body as Payload)
    } catch {
      setData(null)
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => { load() }, [load])

  async function setLink(menuItemId: string, swiftPosId: string | null) {
    setBusy(`${swiftPosId ?? 'UNLINK'}:${menuItemId}`)
    try {
      const res = await fetch('/api/admin/swiftpos/menu-links', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, menuItemId, swiftPosId }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        pushToast(String(body.error ?? 'ACTION FAILED'), 'error')
        return
      }
      pushToast(swiftPosId ? 'PRODUCT LINKED' : 'PRODUCT UNLINKED', 'success')
      await load()
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setBusy('')
    }
  }

  const categories = useMemo(() => {
    const names = new Set<string>()
    for (const row of data?.rows ?? []) names.add(row.category.trim() || UNCATEGORISED)
    return [{ value: 'ALL', label: 'ALL CATEGORIES' }].concat(
      [...names].sort().map((name) => ({ value: name, label: name })),
    )
  }, [data])

  const groups = useMemo(() => {
    const needle = search.trim().toUpperCase()
    const filtered = (data?.rows ?? []).filter((row) => {
      const rowCategory = row.category.trim() || UNCATEGORISED
      if (category !== 'ALL' && rowCategory !== category) return false
      if (!needle) return true
      return [row.inventoryCode, row.description, row.printGroupName, row.masterGroupName]
        .some((value) => value.toUpperCase().includes(needle))
    })
    return groupProductsByCategory(filtered)
  }, [data, search, category])

  const unlinkedItems = useMemo(
    () => (data?.menuItems ?? []).filter((m) => !m.swiftPosId),
    [data],
  )
  const unlinkedItemIds = useMemo(
    () => new Set(unlinkedItems.map((m) => m.id)),
    [unlinkedItems],
  )
  const itemOptions = unlinkedItems.map((m) => ({ value: m.id, label: m.name }))

  const suggestionByCode = useMemo(() => {
    const list = suggestProductLinks(data?.rows ?? [], data?.menuItems ?? [], {
      truncated: data?.truncated === true,
    })
    return new Map<string, ProductSuggestion>(list.map((s) => [s.inventoryCode, s]))
  }, [data])

  const unmatchedRows = useMemo(
    () => (data?.rows ?? []).filter((row) => row.linked.length === 0),
    [data],
  )

  const importInfo: SwiftPosImportContext = data?.import ?? {
    canCreateRecipe: false,
    canCreateStock: false,
    canCreateRetail: false,
    canCreateProduct: false,
    recipes: [],
    inventoryItems: [],
    categories: [],
    uoms: [],
    ingredientReferences: [],
  }
  const canImport = Boolean(
    data && (importInfo.canCreateRecipe || importInfo.canCreateStock),
  )
  // The new create-and-link actions also require `ops.menus.edit`.
  const canLink = data?.canLink === true
  const canCreateProduct = canLink && importInfo.canCreateProduct === true
  const canCreateRecipe = canLink && importInfo.canCreateRecipe
  const filteredRows = useMemo(
    () => groups.flatMap((group) => group.rows),
    [groups],
  )

  function downloadCsv(filename: string, content: string) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  if (!venueId) {
    return <p className="font-mono text-xs text-grey-light uppercase">SELECT A VENUE.</p>
  }

  if (loading && !data) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm uppercase tracking-widest text-white">SWIFTPOS MENU LINKS</h2>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            EVERY SWIFTPOS PRODUCT BY CATEGORY — LINK IT TO THE LOCAL PRODUCT THAT CARRIES ITS CODE.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setBulkOpen(true)} disabled={!data}>
            BULK LINK
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setImportOpen(true)}
            disabled={!canImport}
          >
            IMPORT
          </Button>
          <Button size="sm" variant="ghost" onClick={load} loading={loading}>↻ REFRESH</Button>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border border-grey-mid p-3">
            <Stat label="PRODUCTS" value={String(data.total)} />
            <Stat label="LINKED" value={String(data.linkedCount)} />
            <Stat label="UNLINKED" value={String(data.unlinkedCount)} />
            <Stat label="ISSUES" value={`${data.orphans.length} ORPHAN · ${data.duplicates.length} DUPLICATE`} />
          </div>

          {data.truncated && (
            <p className="font-mono text-xs text-warning border border-warning p-2">
              SHOWING THE FIRST {data.rows.length} PRODUCTS — THE CATALOGUE EXCEEDS THE 2,000-ROW CAP.
            </p>
          )}

          <div className="border border-grey-mid">
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-grey-mid bg-grey-dark/30">
              <button
                type="button"
                onClick={() => setUnmatchedOpen((open) => !open)}
                aria-label={`${unmatchedOpen ? 'COLLAPSE' : 'EXPAND'} UNMATCHED SWIFT POS PRODUCTS`}
                className="font-mono text-xs uppercase tracking-wider text-white text-left"
              >
                {unmatchedOpen ? '▾' : '▸'} UNMATCHED SWIFT POS PRODUCTS ({unmatchedRows.length})
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadCsv(menuLinkCsvFilename('unmatched'), unmatchedProductsCsv(data.rows))
                }
                disabled={unmatchedRows.length === 0}
                aria-label="DOWNLOAD UNMATCHED PRODUCTS CSV"
                className="font-mono text-2xs uppercase tracking-wider text-grey-light hover:text-white disabled:opacity-40 whitespace-nowrap"
              >
                ⬇ CSV
              </button>
            </div>
            {unmatchedOpen && (
              unmatchedRows.length === 0 ? (
                <p className="font-mono text-2xs uppercase text-grey-light p-3">NONE.</p>
              ) : (
                <div className="max-h-64 overflow-y-auto divide-y divide-grey-mid">
                  {unmatchedRows.map((row) => (
                    <div key={row.inventoryCode} className="px-3 py-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono text-2xs">
                      <span className="text-white">{row.inventoryCode}</span>
                      <span className="text-grey-light uppercase">{row.description || '—'}</span>
                      <span className="text-grey-light uppercase">
                        {row.category || UNCATEGORISED}
                      </span>
                      <span className="text-grey-light uppercase">
                        {[row.printGroupName, row.masterGroupName].filter(Boolean).join(' · ') || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>

          {(data.duplicates.length > 0 || data.orphans.length > 0 || data.orphansSuppressed) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <IssueBox
                title={`DUPLICATE CODES (${data.duplicates.length})`}
                hint="More than one local product claims the same POS code — a sale maps to only one."
                groups={data.duplicates}
              />
              <IssueBox
                title={data.orphansSuppressed ? 'ORPHAN CODES (HIDDEN)' : `ORPHAN CODES (${data.orphans.length})`}
                hint={
                  data.orphansSuppressed
                    ? 'THE SWIFTPOS CATALOGUE IS TRUNCATED — ORPHANS CANNOT BE DETERMINED RELIABLY.'
                    : 'Local products whose code no longer exists in the SwiftPOS master.'
                }
                groups={data.orphans}
                suppressed={data.orphansSuppressed}
                csv={{
                  ariaLabel: 'DOWNLOAD ORPHAN CODES CSV',
                  onClick: () =>
                    downloadCsv(menuLinkCsvFilename('orphans'), orphanCodesCsv(data.orphans)),
                  disabled: data.orphansSuppressed || data.orphans.length === 0,
                  disabledTitle: data.orphansSuppressed
                    ? 'THE SWIFTPOS CATALOGUE IS TRUNCATED — ORPHANS CANNOT BE DETERMINED RELIABLY.'
                    : undefined,
                }}
              />
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3 border border-grey-mid p-3">
            <Input
              aria-label="SEARCH SWIFTPOS PRODUCTS"
              placeholder="SEARCH CODE / DESCRIPTION / GROUP"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="flex-1 min-w-[14rem]"
            />
            <div className="min-w-[14rem]">
              <SearchSelect
                aria-label="FILTER BY CATEGORY"
                value={category}
                onChange={(v) => setCategory(v || 'ALL')}
                options={categories}
              />
            </div>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {groups.reduce((sum, g) => sum + g.rows.length, 0)} SHOWN
            </span>
          </div>

          {groups.length === 0 ? (
            <p className="font-mono text-xs text-grey-light border border-grey-mid p-3 uppercase">
              NO PRODUCTS MATCH THIS FILTER.
            </p>
          ) : (
            groups.map((group) => {
              const isCollapsed = collapsed[group.category] === true
              const linked = group.rows.filter((r) => r.linked.length > 0).length
              return (
                <div key={group.category} className="border border-grey-mid">
                  <button
                    type="button"
                    onClick={() => setCollapsed({ ...collapsed, [group.category]: !isCollapsed })}
                    className="w-full px-3 py-2 border-b border-grey-mid bg-grey-dark/30 text-left flex flex-wrap items-center justify-between gap-2"
                    aria-label={`${isCollapsed ? 'EXPAND' : 'COLLAPSE'} ${group.category}`}
                  >
                    <span className="font-mono text-xs uppercase tracking-wider text-white">
                      {isCollapsed ? '▸' : '▾'} {group.category}
                    </span>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {group.rows.length} PRODUCTS · {linked} LINKED
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse font-mono text-xs">
                        <thead>
                          <tr className="bg-grey-dark/40">
                            {['CODE', 'DESCRIPTION', 'GROUPS', 'STATUS', 'ACTION'].map((h) => (
                              <th key={h} className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => {
                            const explicit = selected[row.inventoryCode] ?? ''
                            const suggestion = suggestionByCode.get(row.inventoryCode)
                            const suggestedId =
                              suggestion &&
                              !suggestion.ambiguous &&
                              suggestion.menuItemId &&
                              unlinkedItemIds.has(suggestion.menuItemId)
                                ? suggestion.menuItemId
                                : ''
                            const value = explicit || suggestedId
                            const showSuggested = !explicit && Boolean(suggestedId)
                            const showAmbiguous = !explicit && Boolean(suggestion?.ambiguous)
                            return (
                              <tr key={row.inventoryCode} className="border-b border-grey-mid last:border-b-0 text-white align-top">
                                <td className="px-3 py-2 whitespace-nowrap">{row.inventoryCode}</td>
                                <td className="px-3 py-2">
                                  {row.description || '—'}
                                  {row.discontinued && <span className="ml-2 text-danger uppercase">DISCONTINUED</span>}
                                </td>
                                <td className="px-3 py-2 text-grey-light">
                                  {[row.printGroupName, row.masterGroupName].filter(Boolean).join(' · ') || '—'}
                                </td>
                                <td className="px-3 py-2">
                                  <Status row={row} />
                                </td>
                                <td className="px-3 py-2 min-w-[20rem]">
                                  {row.linked.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5">
                                      {row.linked.map((item) => {
                                        const label = linkedMenuItemLabel(item)
                                        const key = item.serveId
                                          ? `${item.id}:serve:${item.serveId}`
                                          : item.id
                                        return (
                                          <div key={key} className="flex flex-wrap items-center gap-1.5">
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              aria-label={`OPEN PRODUCT FOR ${row.inventoryCode} — ${label}`}
                                              onClick={() => setDetailsItem(item)}
                                            >
                                              PRODUCT INFO
                                            </Button>
                                            <a
                                              href={`/admin/ops?tab=inventory&sub=menu-items&product=${encodeURIComponent(item.id)}`}
                                              aria-label={`OPEN IN MENU ITEMS FOR ${row.inventoryCode} — ${label}`}
                                              className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid px-3 py-1.5 text-white hover:border-white"
                                            >
                                              OPEN IN MENU ITEMS
                                            </a>
                                            {item.serveId ? (
                                              <span
                                                title="Serve code — edit it on the product's serving options"
                                                className="font-mono text-2xs uppercase tracking-wider border border-grey-mid px-2 py-1 text-grey-light"
                                              >
                                                SERVE CODE — {label}
                                              </span>
                                            ) : (
                                              <Button
                                                size="sm"
                                                variant="danger"
                                                aria-label={`UNLINK ${row.inventoryCode} FROM ${label}`}
                                                onClick={() => setLink(item.id, null)}
                                                loading={busy === `UNLINK:${item.id}`}
                                              >
                                                UNLINK {label}
                                              </Button>
                                            )}
                                          </div>
                                        )
                                      })}
                                    </div>
                                  ) : (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <SearchSelect
                                        aria-label={`LOCAL PRODUCT FOR ${row.inventoryCode}`}
                                        value={value}
                                        onChange={(v) => setSelected({ ...selected, [row.inventoryCode]: v })}
                                        options={itemOptions}
                                        placeholder="CHOOSE PRODUCT"
                                        className="min-w-[12rem]"
                                      />
                                      {showSuggested && (
                                        <span className="font-mono text-2xs uppercase text-grey-light">SUGGESTED</span>
                                      )}
                                      {showAmbiguous && (
                                        <span className="font-mono text-2xs uppercase text-warning">AMBIGUOUS — PICK ONE</span>
                                      )}
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={`LINK ${row.inventoryCode}`}
                                        disabled={!value}
                                        onClick={() => setLink(value, row.inventoryCode)}
                                        loading={busy === `${row.inventoryCode}:${value}`}
                                      >
                                        LINK
                                      </Button>
                                      {canCreateProduct && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          aria-label={`CREATE PRODUCT FOR ${row.inventoryCode}`}
                                          onClick={() => setCreateProductRow(row)}
                                        >
                                          CREATE PRODUCT
                                        </Button>
                                      )}
                                      {canCreateRecipe && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          aria-label={`CREATE RECIPE FOR ${row.inventoryCode}`}
                                          onClick={() => setCreateRecipeRow(row)}
                                        >
                                          CREATE RECIPE
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )
            })
          )}

          <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
            LINKING WRITES <span className="text-white">MENUITEM.SWIFTPOSID</span> ONLY — IT DOES NOT PUSH TO
            WOOCOMMERCE. SERVE CODES ARE EDITED ON THE PRODUCT&apos;S SERVING OPTIONS AND ARE
            REPORTED HERE TOO. A CODE CAN BELONG TO ONE LOCAL PRODUCT OR SERVE; BULK LINK REPLACES
            AN ITEM&apos;S EXISTING CODE EXPLICITLY.
          </p>
        </>
      )}

      {data && (
        <>
          <SwiftPosBulkLinkModal
            isOpen={bulkOpen}
            onClose={() => setBulkOpen(false)}
            venueId={venueId}
            rows={data.rows}
            menuItems={data.menuItems}
            truncated={data.truncated}
            onApplied={async () => {
              setBulkOpen(false)
              await load()
            }}
          />
          <SwiftPosImportModal
            isOpen={importOpen}
            onClose={() => setImportOpen(false)}
            venueId={venueId}
            rows={filteredRows}
            menuItems={data.menuItems}
            importContext={importInfo}
            onApplied={async () => {
              setImportOpen(false)
              await load()
            }}
          />
          {createProductRow && (
            <SwiftPosCreateProductModal
              key={createProductRow.inventoryCode}
              isOpen
              onClose={() => setCreateProductRow(null)}
              venueId={venueId}
              row={createProductRow}
              menuItems={data.menuItems}
              importContext={importInfo}
              onApplied={async () => {
                setCreateProductRow(null)
                await load()
              }}
            />
          )}
          {createRecipeRow && (
            <SwiftPosCreateRecipeModal
              key={createRecipeRow.inventoryCode}
              isOpen
              onClose={() => setCreateRecipeRow(null)}
              venueId={venueId}
              row={createRecipeRow}
              menuItems={data.menuItems}
              importContext={importInfo}
              onApplied={async () => {
                setCreateRecipeRow(null)
                await load()
              }}
            />
          )}
          {detailsItem && (
            <MenuItemDetailsModal
              menuItemId={detailsItem.id}
              menuItemName={detailsItem.name}
              venueId={venueId}
              readOnly={!canLink}
              ledgerCategories={data.menuItems
                .map((item) => item.ledgerCategory?.trim().toUpperCase() ?? '')
                .filter((name) => name.length > 0)
                .filter((name, index, all) => all.indexOf(name) === index)
                .sort()}
              onClose={() => setDetailsItem(null)}
              onSaved={load}
            />
          )}
        </>
      )}
    </div>
  )
}

function Status({ row }: { row: ProductLinkRow }) {
  if (row.linked.length === 0) {
    return <span className="uppercase text-grey-light">UNLINKED</span>
  }
  if (row.linked.length > 1) {
    return (
      <span className="uppercase text-danger">
        DUPLICATE ×{row.linked.length}
        <span className="block text-2xs text-grey-light normal-case">
          {row.linked.map((l) => linkedMenuItemLabel(l)).join(' · ')}
        </span>
      </span>
    )
  }
  return (
    <span className="uppercase text-success">
      LINKED
      <span className="block text-2xs text-white normal-case">
        {linkedMenuItemLabel(row.linked[0])}
      </span>
    </span>
  )
}

function IssueBox({
  title,
  hint,
  groups,
  suppressed,
  csv,
}: {
  title: string
  hint: string
  groups: CodeGroup[]
  suppressed?: boolean
  csv?: {
    ariaLabel: string
    onClick: () => void
    disabled?: boolean
    disabledTitle?: string
  }
}) {
  return (
    <div className={`border p-3 ${groups.length > 0 ? 'border-danger' : 'border-grey-mid'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-xs uppercase tracking-wider text-white">{title}</div>
          <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">{hint}</div>
        </div>
        {csv && (
          <button
            type="button"
            onClick={csv.onClick}
            disabled={csv.disabled}
            aria-label={csv.ariaLabel}
            title={csv.disabledTitle}
            className="font-mono text-2xs uppercase tracking-wider text-grey-light hover:text-white disabled:opacity-40 whitespace-nowrap"
          >
            ⬇ CSV
          </button>
        )}
      </div>
      {groups.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light mt-2">
          {suppressed ? 'HIDDEN.' : 'NONE.'}
        </p>
      ) : (
        <div className="mt-2 space-y-1">
          {groups.map((group) => (
            <div key={group.code} className="font-mono text-xs text-danger">
              {group.code}
              <span className="text-grey-light">
                {' '}
                — {group.items.map((i) => linkedMenuItemLabel(i)).join(' · ')}
              </span>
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
