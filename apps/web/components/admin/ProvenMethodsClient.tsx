'use client'

import { useCallback, useEffect, useState } from 'react'
import { getActiveVenueId } from '@/lib/active-venue'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import {
  FOOD_SAFETY_METHOD_TYPES,
  METHOD_TYPE_DEFS,
  defaultRecordTypeForMethod,
  describeMethodProof,
  isFoodSafetyMethodType,
  methodTypeLabel,
  type FoodSafetyMethodType,
  type MethodProofState,
} from '@/lib/food-safety-methods'
import {
  FoodSafetyRecordFormModal,
  type FoodSafetyRecordOptionsLike,
} from '@/components/admin/FoodSafetyRecordFormModal'

interface MethodRow {
  id: string
  name: string
  methodType: string
  description: string | null
  menuItemId: string | null
  menuItemName: string | null
  recipeId: string | null
  isActive: boolean
  proof: MethodProofState
}

interface MethodsPayload {
  methods: MethodRow[]
  options: FoodSafetyRecordOptionsLike
  today: string
  canEdit: boolean
}

interface Props {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
}

function proofBadgeClass(proof: MethodProofState): string {
  if (proof.status === 'DUE_WEEKLY') return 'text-danger border-danger/50'
  if (proof.attention) return 'text-warning border-warning/50'
  if (proof.status === 'PROVEN') return 'text-success border-success/50'
  return 'text-grey-light border-grey-mid'
}

export function ProvenMethodsClient({ role, sessionVenueId, defaultVenueId }: Props) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [data, setData] = useState<MethodsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [batchFor, setBatchFor] = useState<MethodRow | null>(null)

  const [methodModal, setMethodModal] = useState<null | 'new' | MethodRow>(null)
  const [formName, setFormName] = useState('')
  const [formType, setFormType] = useState<FoodSafetyMethodType>('COOK_POULTRY_MINCE_LIVER')
  const [formDescription, setFormDescription] = useState('')
  const [formMenuItemId, setFormMenuItemId] = useState('')
  const [formActive, setFormActive] = useState(true)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    if (!venueId) { setLoading(false); return }
    setLoading(true)
    setError('')
    const r = await fetch(`/api/admin/food-safety/methods?venueId=${encodeURIComponent(venueId)}`)
    if (r.ok) setData(await r.json())
    else {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'COULD NOT LOAD PROVEN METHODS').toUpperCase())
    }
    setLoading(false)
  }, [venueId])

  useEffect(() => { load() }, [load])

  function openNew() {
    setMethodModal('new')
    setFormName('')
    setFormType('COOK_POULTRY_MINCE_LIVER')
    setFormDescription('')
    setFormMenuItemId('')
    setFormActive(true)
    setFormError('')
  }

  function openEdit(method: MethodRow) {
    setMethodModal(method)
    setFormName(method.name)
    setFormType(isFoodSafetyMethodType(method.methodType) ? method.methodType : 'CUSTOM')
    setFormDescription(method.description ?? '')
    setFormMenuItemId(method.menuItemId ?? '')
    setFormActive(method.isActive)
    setFormError('')
  }

  async function saveMethod() {
    if (!venueId || !methodModal) return
    if (!formName.trim()) { setFormError('ADD A METHOD NAME'); return }
    setSaving(true)
    setFormError('')
    const editing = methodModal !== 'new'
    const body = {
      venueId,
      name: formName.trim(),
      methodType: formType,
      description: formDescription.trim() || null,
      menuItemId: formMenuItemId || null,
      isActive: formActive,
    }
    try {
      const r = await fetch(
        editing ? `/api/admin/food-safety/methods/${(methodModal as MethodRow).id}` : '/api/admin/food-safety/methods',
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      if (!r.ok) {
        const j = await r.json().catch(() => null)
        setFormError(String(j?.error ?? 'SAVE FAILED').toUpperCase())
        return
      }
      setMethodModal(null)
      load()
    } catch {
      setFormError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setSaving(false)
    }
  }

  async function deleteMethod(method: MethodRow) {
    if (!venueId) return
    if (!window.confirm(`DELETE PROVEN METHOD "${method.name}"? ITS RECORD HISTORY IS KEPT.`)) return
    const r = await fetch(
      `/api/admin/food-safety/methods/${method.id}?venueId=${encodeURIComponent(venueId)}`,
      { method: 'DELETE' },
    )
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setError(String(j?.error ?? 'DELETE FAILED').toUpperCase())
      return
    }
    load()
  }

  const menuItemOptions = data?.options.menuItems ?? []

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest">PROVEN METHODS</h1>
          <p className="font-mono text-xs text-grey-light mt-0.5">
            3 CONSECUTIVE PASS PROOF RUNS THEN ONE PASS BATCH CHECK EACH WEEK - ATTACH METHODS TO DISHES
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" onClick={openNew} disabled={!data?.canEdit || !venueId}>+ ADD METHOD</Button>
          <a
            href={`/api/admin/food-safety/report/pdf?scope=methods&venueId=${encodeURIComponent(venueId ?? '')}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-white bg-white text-black px-3 py-1.5 hover:bg-grey-light"
          >
            ⬇ PDF
          </a>
          <a
            href={`/api/admin/food-safety/report/export?format=csv&scope=methods&venueId=${encodeURIComponent(venueId ?? '')}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
          >
            ⬇ CSV
          </a>
          <a
            href={`/api/admin/food-safety/report/export?format=json&scope=methods&venueId=${encodeURIComponent(venueId ?? '')}`}
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid text-white px-3 py-1.5 hover:border-white"
          >
            ⬇ JSON
          </a>
        </div>
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
      {loading && <p className="font-mono text-xs text-grey-light py-6 text-center">LOADING…</p>}
      {!loading && !data && <p className="font-mono text-xs text-danger py-6 text-center">SELECT A VENUE IN THE SIDEBAR</p>}

      {!loading && data && (
        <div className="border border-grey-mid">
          <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30 flex items-center justify-between gap-2">
            <h2 className="font-mono text-xs uppercase tracking-wider text-white">METHODS ({data.methods.length})</h2>
            <span className="font-mono text-2xs uppercase text-grey-light">
              FAILURE OF A PROOF RUN RESETS TO 0/3 · WEEKLY CHECK DUE 7 DAYS AFTER THE LAST CHECK
            </span>
          </div>
          {data.methods.length === 0 ? (
            <p className="font-mono text-xs text-grey-light p-4 uppercase">NO PROVEN METHODS YET - ADD ONE AND ATTACH IT TO A DISH</p>
          ) : (
            <div className="divide-y divide-grey-mid">
              {data.methods.map((method) => (
                <div key={method.id} className="p-3 flex items-start gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs uppercase text-white">{method.name}</span>
                      <span className="font-mono text-2xs uppercase text-grey-light">{methodTypeLabel(method.methodType)}</span>
                      {!method.isActive && (
                        <span className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light">INACTIVE</span>
                      )}
                      {method.proof.attention && method.proof.status !== 'DUE_WEEKLY' && (
                        <span className="font-mono text-2xs uppercase text-warning">LATEST BATCH CHECK FAILED</span>
                      )}
                    </div>
                    <div className="font-mono text-xs text-grey-light mt-0.5">
                      DISH: {method.menuItemName ?? 'NO DISH LINKED'}
                    </div>
                    {method.description && (
                      <div className="font-mono text-2xs text-grey-light">{method.description}</div>
                    )}
                    <div className="font-mono text-2xs uppercase text-grey-light mt-1">
                      {describeMethodProof(method.proof)}
                      {method.proof.lastCheckOn ? ` · LAST CHECK ${method.proof.lastCheckOn}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    <span
                      className={`font-mono text-xs border px-1.5 py-0.5 ${
                        method.proof.proven ? 'text-success border-success/50' : 'text-grey-light border-grey-mid'
                      }`}
                    >
                      {method.proof.progress}/3
                    </span>
                    <span className={`font-mono text-xs font-bold uppercase border px-1.5 py-0.5 ${proofBadgeClass(method.proof)}`}>
                      {method.proof.proven
                        ? method.proof.status === 'DUE_WEEKLY'
                          ? 'DUE WEEKLY'
                          : 'PROVEN'
                        : 'NOT YET PROVEN'}
                    </span>
                  </div>

                  <div className="w-full flex items-center gap-1.5 flex-wrap pt-1">
                    <Button
                      size="sm"
                      onClick={() => setBatchFor(method)}
                      disabled={!data?.canEdit || !venueId}
                    >
                      + BATCH CHECK
                    </Button>
                    <a
                      href={`/admin/compliance?tab=records&methodId=${encodeURIComponent(method.id)}`}
                      className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white"
                    >
                      HISTORY
                    </a>
                    {data.canEdit && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => openEdit(method)}>EDIT</Button>
                        <Button size="sm" variant="danger" onClick={() => deleteMethod(method)}>DEL</Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {methodModal && (
        <Modal isOpen onClose={() => setMethodModal(null)} title={methodModal === 'new' ? 'ADD PROVEN METHOD' : 'EDIT PROVEN METHOD'} size="lg">
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">NAME</span>
                <input
                  aria-label="METHOD NAME"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="E.G. ROAST CHICKEN"
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="block">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">METHOD TYPE</span>
                <select
                  aria-label="METHOD TYPE"
                  value={formType}
                  onChange={(e) => setFormType(e.target.value as FoodSafetyMethodType)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                >
                  {FOOD_SAFETY_METHOD_TYPES.map((type) => (
                    <option key={type} value={type}>{METHOD_TYPE_DEFS[type].label}</option>
                  ))}
                </select>
              </label>
              <label className="block sm:col-span-2">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">ATTACH TO DISH (OPTIONAL)</span>
                <select
                  aria-label="ATTACH TO DISH (OPTIONAL)"
                  value={formMenuItemId}
                  onChange={(e) => setFormMenuItemId(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                >
                  <option value="">— NO DISH —</option>
                  {menuItemOptions.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </select>
              </label>
              <label className="block sm:col-span-2">
                <span className="font-mono text-xs uppercase text-grey-light block mb-1">DESCRIPTION / METHOD DETAILS (OPTIONAL)</span>
                <textarea
                  aria-label="DESCRIPTION / METHOD DETAILS (OPTIONAL)"
                  rows={3}
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer sm:col-span-2">
                <input
                  type="checkbox"
                  checked={formActive}
                  onChange={(e) => setFormActive(e.target.checked)}
                  className="accent-white"
                />
                <span className="font-mono text-xs uppercase text-white">ACTIVE</span>
              </label>
            </div>
            {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button onClick={saveMethod} disabled={saving || !venueId}>{saving ? 'SAVING...' : 'SAVE METHOD'}</Button>
              <Button variant="ghost" size="sm" onClick={() => setMethodModal(null)}>CANCEL</Button>
            </div>
          </div>
        </Modal>
      )}

      {batchFor && (
        <FoodSafetyRecordFormModal
          venueId={venueId}
          defaultType={defaultRecordTypeForMethod(batchFor.methodType)}
          lockType
          defaultMethodId={batchFor.id}
          defaultData={batchFor.methodType === 'COOL_SUSHI_RICE' ? { coolType: 'SUSHI_RICE' } : undefined}
          options={{
            ...(data?.options ?? {}),
            methods: data?.methods.map((m) => ({ id: m.id, name: m.name })) ?? data?.options.methods,
          }}
          today={data?.today}
          onClose={() => setBatchFor(null)}
          onSaved={load}
        />
      )}
    </div>
  )
}
