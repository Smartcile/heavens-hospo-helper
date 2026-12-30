'use client'

import { useMemo, useState } from 'react'
import {
  describeDeliveryMethod,
  describeDeliveryWindow,
  describeFreightTerms,
  describeLeadTime,
  describeOrderCutoff,
  describeOrderingMethods,
  describeWeekdays,
  formatSupplierMoney,
  formatSupplierQty,
} from '@/lib/supplier-terms'
import {
  filterSupplierDirectory,
  groupSuppliers,
  supplierGroupChips,
  type SupplierDirectoryRow,
  type SupplierGroupRef,
} from '@/lib/supplier-groups'

interface SupplierDirectoryTableProps {
  suppliers: readonly SupplierDirectoryRow[]
  groups: readonly SupplierGroupRef[]
  onEdit: (supplierId: string) => void
}

function contactLines(row: SupplierDirectoryRow): string[] {
  return [row.contact, row.phone, row.email].filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  )
}

function repLines(row: SupplierDirectoryRow): string[] {
  const lines: string[] = []
  const name = [row.repName, row.repRole]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(' · ')
  if (name) lines.push(name)
  if (row.repPhone && row.repPhone.trim()) lines.push(row.repPhone)
  if (row.repEmail && row.repEmail.trim()) lines.push(row.repEmail)
  return lines
}

function deliveryLines(row: SupplierDirectoryRow): string[] {
  const lines: string[] = []
  if (row.deliveryDays && row.deliveryDays.length > 0) {
    lines.push(describeWeekdays(row.deliveryDays))
  }
  const window = describeDeliveryWindow(row.deliveryWindowFrom, row.deliveryWindowTo)
  if (window) lines.push(window)
  const method = describeDeliveryMethod(row.deliveryMethod)
  if (method) lines.push(method)
  return lines
}

function orderingLines(row: SupplierDirectoryRow): string[] {
  const lines: string[] = []
  if (row.orderingDays && row.orderingDays.length > 0) {
    lines.push(describeWeekdays(row.orderingDays))
  }
  const cutoff = describeOrderCutoff(row.orderCutoffDay, row.orderCutoffTime)
  if (cutoff) lines.push(`BY ${cutoff}`)
  const methods = describeOrderingMethods(row.orderingMethods)
  if (methods) lines.push(`VIA ${methods}`)
  return lines
}

function LinesCell({ lines }: { lines: string[] }) {
  if (lines.length === 0) return <>-</>
  return (
    <>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </>
  )
}

export function SupplierDirectoryTable({
  suppliers,
  groups,
  onEdit,
}: SupplierDirectoryTableProps) {
  const [query, setQuery] = useState('')
  const [groupId, setGroupId] = useState('ALL')

  const filtered = useMemo(
    () => filterSupplierDirectory(suppliers, { query, groupId }),
    [suppliers, query, groupId],
  )
  const sectionGroups = useMemo<readonly SupplierGroupRef[]>(() => {
    if (groupId === 'ALL') return groups
    if (groupId === 'UNGROUPED') return []
    return groups.filter((group) => group.id === groupId)
  }, [groups, groupId])
  const sections = useMemo(
    () => groupSuppliers(filtered, sectionGroups, { includeInactive: true }),
    [filtered, sectionGroups],
  )

  return (
    <div className="border border-grey-mid p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 className="font-mono text-xs font-bold text-white uppercase">
          SUPPLIER DIRECTORY ({filtered.length}/{suppliers.length})
        </h2>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="SEARCH SUPPLIERS"
          placeholder="SEARCH SUPPLIER, CONTACT, REP"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white flex-1 min-w-[200px]"
        />
        <select
          aria-label="MASTER GROUP FILTER"
          value={groupId}
          onChange={(e) => setGroupId(e.target.value)}
          className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
        >
          <option value="ALL">ALL GROUPS</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
              {group.isActive === false ? ' [INACTIVE]' : ''}
            </option>
          ))}
          <option value="UNGROUPED">UNGROUPED</option>
        </select>
      </div>

      {suppliers.length === 0 ? (
        <p className="font-mono text-xs text-grey-light uppercase">NO SUPPLIERS YET</p>
      ) : filtered.length === 0 ? (
        <p className="font-mono text-xs text-grey-light uppercase">NO SUPPLIERS MATCH</p>
      ) : (
        <div className="space-y-5 overflow-x-auto">
          {sections.map((section) => (
            <div key={section.key} className="space-y-2">
              <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
                {section.label} ({section.suppliers.length})
              </h3>
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-grey-mid text-grey-light uppercase">
                    <th className="py-1.5 pr-3">SUPPLIER</th>
                    <th className="py-1.5 pr-3">MASTER GROUP</th>
                    <th className="py-1.5 pr-3">CONTACT</th>
                    <th className="py-1.5 pr-3">REP</th>
                    <th className="py-1.5 pr-3">LEAD TIME</th>
                    <th className="py-1.5 pr-3">DELIVERS</th>
                    <th className="py-1.5 pr-3">ORDERS</th>
                    <th className="py-1.5 pr-3">MIN SPEND</th>
                    <th className="py-1.5 pr-3">MIN QTY</th>
                    <th className="py-1.5 pr-3">FREIGHT</th>
                    <th className="py-1.5 pr-3">DROP-OFF</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {section.suppliers.map((row) => {
                    const chips = supplierGroupChips(row)
                    return (
                      <tr key={row.id} className="border-b border-grey-mid/50 align-top">
                        <td className="py-2 pr-3 text-white whitespace-nowrap">
                          {row.name}
                          {row.isActive === false ? ' [INACTIVE]' : ''}
                        </td>
                        <td className="py-2 pr-3">
                          {chips.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {chips.map((chip) => (
                                <span
                                  key={chip.id}
                                  className="border border-grey-mid px-1.5 py-0.5 whitespace-nowrap"
                                >
                                  {chip.label}
                                </span>
                              ))}
                            </div>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <LinesCell lines={contactLines(row)} />
                        </td>
                        <td className="py-2 pr-3">
                          <LinesCell lines={repLines(row)} />
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {describeLeadTime(row.leadTimeDays) ?? '-'}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <LinesCell lines={deliveryLines(row)} />
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          <LinesCell lines={orderingLines(row)} />
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {row.minimumDeliverySpend != null
                            ? formatSupplierMoney(row.minimumDeliverySpend)
                            : '-'}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {row.minimumOrderQty != null
                            ? formatSupplierQty(row.minimumOrderQty)
                            : '-'}
                        </td>
                        <td className="py-2 pr-3">{describeFreightTerms(row) ?? '-'}</td>
                        <td className="py-2 pr-3">
                          {row.dropOffGuide
                            ? `${row.dropOffGuide.title ?? ''}${row.dropOffGuide.status ? ` · ${row.dropOffGuide.status}` : ''}`
                            : '-'}
                        </td>
                        <td className="py-2 whitespace-nowrap">
                          <button
                            type="button"
                            aria-label={`EDIT ${row.name}`}
                            onClick={() => onEdit(row.id)}
                            className="font-mono text-xs font-semibold uppercase tracking-wider border border-white bg-white text-black px-2 py-1 hover:bg-grey-light"
                          >
                            EDIT
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
