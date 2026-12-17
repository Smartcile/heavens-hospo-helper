'use client'

import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import {
  MPI_REGISTER_LINKS,
  MPI_REGISTER_LAYOUT_ERROR,
  registerNameLabel,
  registerResultToCertificate,
  type MpiRegisterDiagnostic,
  type MpiRegisterName,
  type MpiRegisterRow,
  type RegisterResponseStatus,
} from '@/lib/mpi-register'

interface LookupRegisterGroup {
  register: MpiRegisterName
  results: MpiRegisterRow[]
  error?: string
  status?: RegisterResponseStatus
  fetchedAt?: string
  cached?: boolean
}

interface LookupResponse {
  query: string
  registers: LookupRegisterGroup[]
  diagnostics?: MpiRegisterDiagnostic[]
  links: { fcpRegister: string; importerRegister: string }
}

function formatDiagnosticTime(value: string | null | undefined): string {
  if (!value) return 'NEVER'
  return value.slice(0, 16).replace('T', ' ')
}

interface Props {
  venueId: string | null | undefined
  supplierId?: string | null
  supplierName?: string | null
  supplierOptions?: { id: string; name: string }[]
  onClose: () => void
  onAdded: () => void
}

function resultKey(register: MpiRegisterName, row: MpiRegisterRow): string {
  return `${register}:${row.registrationNumber}`
}

export function MpiRegisterLookupModal({
  venueId,
  supplierId,
  supplierName,
  supplierOptions,
  onClose,
  onAdded,
}: Props) {
  const fixedSupplier = !!supplierId
  const [chosenSupplierId, setChosenSupplierId] = useState(supplierId ?? '')
  const [query, setQuery] = useState(supplierName ?? '')
  const [results, setResults] = useState<LookupResponse | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')

  async function search() {
    if (!venueId) return
    const q = query.trim()
    if (q.length < 2) {
      setError('ENTER AT LEAST 2 CHARACTERS TO SEARCH THE MPI REGISTERS')
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await fetch(
        `/api/admin/food-safety/mpi-lookup?q=${encodeURIComponent(q)}&venueId=${encodeURIComponent(venueId)}`,
      )
      const data = await r.json().catch(() => null)
      if (!r.ok) {
        setError(String(data?.error ?? 'MPI LOOKUP FAILED').toUpperCase())
        return
      }
      setResults(data as LookupResponse)
      setSelected([])
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }

  function toggle(key: string) {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  const allRows: { register: MpiRegisterName; row: MpiRegisterRow; key: string }[] = []
  if (results) {
    for (const group of results.registers) {
      for (const row of group.results) {
        allRows.push({ register: group.register, row, key: resultKey(group.register, row) })
      }
    }
  }
  const selectedRows = allRows.filter((item) => selected.includes(item.key))

  async function addSelected() {
    if (!venueId) return
    const targetSupplierId = fixedSupplier ? (supplierId ?? '') : chosenSupplierId
    if (!targetSupplierId) {
      setError('CHOOSE A SUPPLIER BEFORE ADDING CERTIFICATES')
      return
    }
    if (selectedRows.length === 0) return
    setAdding(true)
    setError('')
    let added = 0
    let failed = 0
    let lastError = ''
    try {
      for (const item of selectedRows) {
        const payload = registerResultToCertificate(item.row)
        const r = await fetch('/api/admin/supplier-certificates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId, supplierId: targetSupplierId, ...payload }),
        })
        if (r.ok) {
          added += 1
        } else {
          failed += 1
          const j = await r.json().catch(() => null)
          lastError = String(j?.error ?? 'CERTIFICATE COULD NOT BE ADDED').toUpperCase()
        }
      }
      if (added > 0) onAdded()
      if (failed > 0) {
        setError(`${failed} OF ${selectedRows.length} CERTIFICATE${selectedRows.length === 1 ? '' : 'S'} COULD NOT BE ADDED${lastError ? ` - ${lastError}` : ''}`)
        if (added === 0) return
      }
      onClose()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setAdding(false)
    }
  }

  return (
    <Modal isOpen onClose={onClose} title="MPI REGISTER LOOKUP" size="lg">
      <div className="space-y-3">
        <p className="font-mono text-xs uppercase text-grey-light">
          SEARCH THE MPI PUBLIC REGISTERS (FOOD IMPORTERS + FOOD CONTROL PLAN / NATIONAL PROGRAMME) AND ADD THE
          REGISTRATION AS A SUPPLIER CERTIFICATE. SOME SUPPLIERS HOLD BOTH - SELECT AS MANY AS APPLY.
        </p>

        {fixedSupplier ? (
          <p className="font-mono text-xs uppercase text-white">
            SUPPLIER: {supplierName || 'SELECTED SUPPLIER'}
          </p>
        ) : (
          <label className="block">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">SUPPLIER (CERTIFICATES ARE ADDED TO THIS SUPPLIER)</span>
            <select
              aria-label="SUPPLIER"
              value={chosenSupplierId}
              onChange={(e) => {
                const next = e.target.value
                setChosenSupplierId(next)
                if (!query.trim()) {
                  const name = supplierOptions?.find((s) => s.id === next)?.name ?? ''
                  if (name) setQuery(name)
                }
              }}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">— CHOOSE A SUPPLIER —</option>
              {(supplierOptions ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
        )}

        <div className="flex items-end gap-2 flex-wrap">
          <label className="flex-1 min-w-[200px]">
            <span className="font-mono text-xs uppercase text-grey-light block mb-1">BUSINESS NAME OR REGISTRATION KEYWORD</span>
            <input
              aria-label="SEARCH MPI REGISTERS"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="E.G. TASTI"
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </label>
          <Button onClick={search} disabled={loading || !venueId}>{loading ? 'SEARCHING...' : 'SEARCH'}</Button>
        </div>

        {results && (
          <div className="space-y-3 max-h-[45vh] overflow-y-auto">
            {results.registers.map((group) => {
              const diagnostic = results.diagnostics?.find((d) => d.register === group.register)
              const unexpected = group.status === 'UNEXPECTED'
              const failed = !!group.error || unexpected
              const statusLabel = failed
                ? 'ERROR'
                : group.status === 'EMPTY'
                  ? 'NO RESULTS'
                  : `${group.results.length} RESULT${group.results.length === 1 ? '' : 'S'}`
              return (
                <div key={group.register} className="border border-grey-mid">
                  <div className="px-2 py-1.5 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between gap-2">
                    <h3 className="font-mono text-xs uppercase text-white">{registerNameLabel(group.register)}</h3>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {statusLabel}
                      {group.cached ? ' · CACHED' : ''}
                    </span>
                  </div>
                  {group.error ? (
                    <p className="p-2 font-mono text-xs uppercase text-warning">{group.error}</p>
                  ) : unexpected ? (
                    <p className="p-2 font-mono text-xs uppercase text-warning">{MPI_REGISTER_LAYOUT_ERROR}</p>
                  ) : null}
                  {!failed && group.results.length === 0 && (
                    <p className="p-2 font-mono text-xs text-grey-light uppercase">NO MATCHES</p>
                  )}
                  {group.results.length > 0 && (
                    <div className="divide-y divide-grey-mid">
                      {group.results.map((row) => {
                        const key = resultKey(group.register, row)
                        const checked = selected.includes(key)
                        return (
                          <label key={key} className="flex items-start gap-2 p-2 cursor-pointer hover:bg-grey-dark/20">
                            <input
                              type="checkbox"
                              aria-label={`SELECT ${row.registrationNumber}`}
                              checked={checked}
                              onChange={() => toggle(key)}
                              className="mt-0.5 accent-white"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block font-mono text-xs uppercase text-white">
                                {row.registrationNumber}
                                {row.status ? ` · ${row.status}` : ''}
                              </span>
                              <span className="block font-mono text-xs text-grey-light">
                                {[row.legalName, row.tradingName && row.tradingName !== row.legalName ? `TRADING: ${row.tradingName}` : null]
                                  .filter(Boolean)
                                  .join(' · ') || 'NAME NOT LISTED'}
                              </span>
                              <span className="block font-mono text-2xs uppercase text-grey-light">
                                {[
                                  row.expiryDate ? `EXPIRES ${row.expiryDate}` : group.register === 'FOOD_CONTROL_PLAN' ? 'NO EXPIRY LISTED' : null,
                                  row.registrationType,
                                  row.fcpTemplateType,
                                  [row.physicalLocation, row.townCity].filter(Boolean).join(', '),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  )}
                  {diagnostic && (
                    <p className="px-2 py-1 border-t border-grey-mid font-mono text-2xs uppercase text-grey-light">
                      LAST SUCCESS {formatDiagnosticTime(diagnostic.lastSuccessAt)}
                      {' · '}LAST FAILURE {formatDiagnosticTime(diagnostic.lastErrorAt)}
                      {' · '}LAST STATUS {diagnostic.lastStatus ?? 'NEVER'}
                      {diagnostic.resultCount !== null ? ` · ${diagnostic.resultCount} RESULT${diagnostic.resultCount === 1 ? '' : 'S'}` : ''}
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        <div className="border-t border-grey-mid pt-3 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <a
              href={MPI_REGISTER_LINKS.fcpRegister}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-2xs uppercase text-grey-light hover:text-white underline"
            >
              FCP / NP REGISTER ↗
            </a>
            <a
              href={MPI_REGISTER_LINKS.importerRegister}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-2xs uppercase text-grey-light hover:text-white underline"
            >
              FOOD IMPORTER REGISTER ↗
            </a>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={addSelected}
              disabled={adding || selectedRows.length === 0 || (fixedSupplier ? !supplierId : !chosenSupplierId)}
            >
              {adding ? 'ADDING...' : `ADD SELECTED CERTIFICATES (${selectedRows.length})`}
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>CLOSE</Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
