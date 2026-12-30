'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SupplierPurchasingPanel } from '@/components/admin/SupplierPurchasingPanel'
import { SupplierCertificatesPanel } from '@/components/admin/SupplierCertificatesPanel'
import { SupplierOrderingAccountsPanel } from '@/components/admin/SupplierOrderingAccountsPanel'
import { SupplierDeliveryExceptionsPanel } from '@/components/admin/SupplierDeliveryExceptionsPanel'
import { SupplierPortalPanel } from '@/components/admin/SupplierPortalPanel'
import { SupplierDirectoryTable } from '@/components/admin/SupplierDirectoryTable'
import { SupplierGroupsPanel } from '@/components/admin/SupplierGroupsPanel'
import type { SupplierGroupRef } from '@/lib/supplier-groups'
import {
  SUPPLIER_DELIVERY_METHOD_LABELS,
  SUPPLIER_DELIVERY_METHODS,
  SUPPLIER_ORDERING_METHODS,
  SUPPLIER_ORDERING_METHOD_LABELS,
  describeSupplierTerms,
  orderedWeekdaysMonFirst,
  parseDeliveryMethod,
  parseOptionalCutoffDay,
  parseOptionalHttpUrl,
  parseOptionalLeadTimeDays,
  parseOptionalMoney,
  parseOptionalQty,
  parseOptionalTimeHHmm,
  parseOrderingMethods,
  validateDeliveryWindow,
  validateOrderCutoff,
  weekdayLabel,
  type SupplierDeliveryMethod,
  type SupplierOrderingMethod,
} from '@/lib/supplier-terms'

interface SupplierDropOffGuide {
  id: string; title: string; status: string; guideType: string | null
  shareEnabled?: boolean; shareUrl?: string | null
}

interface Supplier {
  id: string; name: string; contact: string | null; email: string | null
  phone: string | null; notes: string | null; isActive: boolean; venueId: string
  deliveryDays?: number[] | null
  orderingDays?: number[] | null
  minimumDeliverySpend?: number | null
  minimumOrderQty?: number | null
  freightCharge?: number | null
  freightFreeThreshold?: number | null
  repName?: string | null
  repRole?: string | null
  repEmail?: string | null
  repPhone?: string | null
  leadTimeDays?: number | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
  deliveryMethod?: SupplierDeliveryMethod | null
  orderCutoffDay?: number | null
  orderCutoffTime?: string | null
  orderingMethods?: SupplierOrderingMethod[] | null
  orderingUrl?: string | null
  orderingNotes?: string | null
  groups?: SupplierGroupRef[]
  dropOffGuide: SupplierDropOffGuide | null
  portalEnabled?: boolean
  portalSharedAt?: string | null
}

interface GuideOption {
  id: string; title: string; status: string
}

function numberToInput(value: number | null | undefined): string {
  return value == null ? '' : String(value)
}

function parsedOrNull<T>(result: { ok: true; value: T | null } | { ok: false }): T | null {
  return result.ok ? result.value : null
}

function DayToggles({
  kind,
  label,
  selected,
  onToggle,
}: {
  kind: 'delivery' | 'ordering'
  label: string
  selected: number[]
  onToggle: (day: number) => void
}) {
  return (
    <div>
      <label className="font-mono text-xs uppercase text-grey-light block mb-1">{label}</label>
      <div className="flex flex-wrap gap-1">
        {orderedWeekdaysMonFirst().map((day) => {
          const dayLabel = weekdayLabel(day)
          const active = selected.includes(day)
          return (
            <button
              key={day}
              type="button"
              aria-label={`${kind === 'delivery' ? 'DELIVERY' : 'ORDERING'} DAY ${dayLabel}`}
              aria-pressed={active}
              onClick={() => onToggle(day)}
              className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                active
                  ? 'bg-white text-black border-white'
                  : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
              }`}
            >
              {dayLabel}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function SuppliersClient() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [groups, setGroups] = useState<SupplierGroupRef[]>([])
  const [view, setView] = useState<'list' | 'table' | 'groups'>('list')
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)

  const [formName, setFormName] = useState('')
  const [formContact, setFormContact] = useState('')
  const [formEmail, setFormEmail] = useState('')
  const [formPhone, setFormPhone] = useState('')
  const [formNotes, setFormNotes] = useState('')
  const [formDeliveryDays, setFormDeliveryDays] = useState<number[]>([])
  const [formOrderingDays, setFormOrderingDays] = useState<number[]>([])
  const [formMinSpend, setFormMinSpend] = useState('')
  const [formMinQty, setFormMinQty] = useState('')
  const [formFreightCharge, setFormFreightCharge] = useState('')
  const [formFreightFreeThreshold, setFormFreightFreeThreshold] = useState('')
  const [formRepName, setFormRepName] = useState('')
  const [formRepRole, setFormRepRole] = useState('')
  const [formRepEmail, setFormRepEmail] = useState('')
  const [formRepPhone, setFormRepPhone] = useState('')
  const [formLeadTimeDays, setFormLeadTimeDays] = useState('')
  const [formDeliveryWindowFrom, setFormDeliveryWindowFrom] = useState('')
  const [formDeliveryWindowTo, setFormDeliveryWindowTo] = useState('')
  const [formDeliveryMethod, setFormDeliveryMethod] = useState('')
  const [formOrderCutoffDay, setFormOrderCutoffDay] = useState('')
  const [formOrderCutoffTime, setFormOrderCutoffTime] = useState('')
  const [formOrderingMethods, setFormOrderingMethods] = useState<SupplierOrderingMethod[]>([])
  const [formOrderingUrl, setFormOrderingUrl] = useState('')
  const [formOrderingNotes, setFormOrderingNotes] = useState('')
  const [formGroupIds, setFormGroupIds] = useState<string[]>([])
  const [formDropOffGuideId, setFormDropOffGuideId] = useState('')
  const [guideOptions, setGuideOptions] = useState<GuideOption[]>([])
  const [guideError, setGuideError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [savingGuide, setSavingGuide] = useState(false)

  const selectedSupplier = suppliers.find((s) => s.id === selectedId) ?? null
  const selectedGuide = selectedSupplier?.dropOffGuide ?? null
  const shareActive = !!selectedGuide && selectedGuide.status === 'PUBLISHED' && !!selectedGuide.shareUrl

  function resetForm() {
    setFormName(''); setFormContact(''); setFormEmail(''); setFormPhone(''); setFormNotes('')
    setFormDeliveryDays([]); setFormOrderingDays([])
    setFormMinSpend(''); setFormMinQty(''); setFormFreightCharge(''); setFormFreightFreeThreshold('')
    setFormRepName(''); setFormRepRole(''); setFormRepEmail(''); setFormRepPhone('')
    setFormLeadTimeDays(''); setFormDeliveryWindowFrom(''); setFormDeliveryWindowTo('')
    setFormDeliveryMethod(''); setFormOrderCutoffDay(''); setFormOrderCutoffTime('')
    setFormOrderingMethods([]); setFormOrderingUrl(''); setFormOrderingNotes('')
    setFormGroupIds([])
    setFormDropOffGuideId(''); setGuideError(''); setSaveError('')
  }

  function populateForm(s: Supplier) {
    setFormName(s.name); setFormContact(s.contact ?? ''); setFormEmail(s.email ?? '')
    setFormPhone(s.phone ?? ''); setFormNotes(s.notes ?? '')
    setFormDeliveryDays([...(s.deliveryDays ?? [])])
    setFormOrderingDays([...(s.orderingDays ?? [])])
    setFormMinSpend(numberToInput(s.minimumDeliverySpend))
    setFormMinQty(numberToInput(s.minimumOrderQty))
    setFormFreightCharge(numberToInput(s.freightCharge))
    setFormFreightFreeThreshold(numberToInput(s.freightFreeThreshold))
    setFormRepName(s.repName ?? ''); setFormRepRole(s.repRole ?? '')
    setFormRepEmail(s.repEmail ?? ''); setFormRepPhone(s.repPhone ?? '')
    setFormLeadTimeDays(numberToInput(s.leadTimeDays))
    setFormDeliveryWindowFrom(s.deliveryWindowFrom ?? '')
    setFormDeliveryWindowTo(s.deliveryWindowTo ?? '')
    setFormDeliveryMethod(s.deliveryMethod ?? '')
    setFormOrderCutoffDay(s.orderCutoffDay == null ? '' : String(s.orderCutoffDay))
    setFormOrderCutoffTime(s.orderCutoffTime ?? '')
    setFormOrderingMethods([...(s.orderingMethods ?? [])])
    setFormOrderingUrl(s.orderingUrl ?? '')
    setFormOrderingNotes(s.orderingNotes ?? '')
    setFormGroupIds((s.groups ?? []).map((group) => group.id))
    setFormDropOffGuideId(s.dropOffGuide?.id ?? '')
    setGuideError(''); setSaveError('')
  }

  async function load(showLoading = true) {
    if (showLoading) setLoading(true)
    const r = await fetch('/api/admin/suppliers')
    if (r.ok) setSuppliers(await r.json())
    if (showLoading) setLoading(false)
  }

  async function loadGroups() {
    const r = await fetch('/api/admin/supplier-groups')
    if (r.ok) {
      const data = await r.json().catch(() => [])
      setGroups(Array.isArray(data) ? data : [])
    }
  }

  async function loadGuideOptions() {
    const r = await fetch('/api/admin/suppliers/dropoff-guide-options')
    if (r.ok) setGuideOptions(await r.json())
  }

  async function saveDropOffGuide(guideId: string | null) {
    if (!selectedId || isCreating) return
    setSavingGuide(true)
    setGuideError('')
    const r = await fetch(`/api/admin/suppliers/${selectedId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dropOffGuideId: guideId }),
    })
    setSavingGuide(false)
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setGuideError(j?.error ?? 'COULD NOT SAVE THE DROP-OFF GUIDE')
      return
    }
    setFormDropOffGuideId(guideId ?? '')
    load()
  }

  useEffect(() => { load(); loadGroups(); loadGuideOptions() }, [])

  useEffect(() => {
    if (selectedId && !isCreating) {
      const s = suppliers.find((x) => x.id === selectedId)
      if (s) populateForm(s)
    }
  }, [selectedId])

  function toggleDay(kind: 'delivery' | 'ordering', day: number) {
    const setter = kind === 'delivery' ? setFormDeliveryDays : setFormOrderingDays
    setter((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    )
  }

  function toggleOrderingMethod(method: SupplierOrderingMethod) {
    setFormOrderingMethods((prev) =>
      prev.includes(method)
        ? prev.filter((m) => m !== method)
        : SUPPLIER_ORDERING_METHODS.filter((m) => m === method || prev.includes(m)),
    )
  }

  const previewLeadTime = parseOptionalLeadTimeDays(formLeadTimeDays)
  const previewWindowFrom = parseOptionalTimeHHmm(formDeliveryWindowFrom)
  const previewWindowTo = parseOptionalTimeHHmm(formDeliveryWindowTo)
  const previewWindow =
    previewWindowFrom.ok && previewWindowTo.ok
      ? validateDeliveryWindow(previewWindowFrom.value, previewWindowTo.value)
      : null
  const previewCutoffDay = parseOptionalCutoffDay(formOrderCutoffDay)
  const previewCutoffTime = parseOptionalTimeHHmm(formOrderCutoffTime)
  const previewCutoff =
    previewCutoffDay.ok && previewCutoffTime.ok
      ? validateOrderCutoff(previewCutoffDay.value, previewCutoffTime.value)
      : null
  const previewOrderingMethods = parseOrderingMethods(formOrderingMethods)
  const previewOrderingUrl = parseOptionalHttpUrl(formOrderingUrl)
  const summaryLines = describeSupplierTerms({
    deliveryDays: formDeliveryDays,
    orderingDays: formOrderingDays,
    minimumDeliverySpend: parsedOrNull(parseOptionalMoney(formMinSpend)),
    minimumOrderQty: parsedOrNull(parseOptionalQty(formMinQty)),
    freightCharge: parsedOrNull(parseOptionalMoney(formFreightCharge)),
    freightFreeThreshold: parsedOrNull(parseOptionalMoney(formFreightFreeThreshold)),
    leadTimeDays: parsedOrNull(previewLeadTime),
    deliveryWindowFrom: previewWindow?.ok ? previewWindow.value.from : null,
    deliveryWindowTo: previewWindow?.ok ? previewWindow.value.to : null,
    deliveryMethod: parsedOrNull(parseDeliveryMethod(formDeliveryMethod)),
    orderCutoffDay: previewCutoff?.ok ? previewCutoff.value.day : null,
    orderCutoffTime: previewCutoff?.ok ? previewCutoff.value.time : null,
    orderingMethods: previewOrderingMethods.ok ? previewOrderingMethods.value : [],
    orderingUrl: parsedOrNull(previewOrderingUrl),
    orderingNotes: formOrderingNotes.trim() || null,
  })

  async function handleSave() {
    if (!formName.trim()) return
    if (!isCreating && !selectedId) return
    setSaveError('')

    const minimumDeliverySpend = parseOptionalMoney(formMinSpend, 'MINIMUM DELIVERY SPEND')
    if (!minimumDeliverySpend.ok) { setSaveError(minimumDeliverySpend.error); return }
    const minimumOrderQty = parseOptionalQty(formMinQty, 'MINIMUM ORDER QTY')
    if (!minimumOrderQty.ok) { setSaveError(minimumOrderQty.error); return }
    const freightCharge = parseOptionalMoney(formFreightCharge, 'FREIGHT CHARGE')
    if (!freightCharge.ok) { setSaveError(freightCharge.error); return }
    const freightFreeThreshold = parseOptionalMoney(formFreightFreeThreshold, 'FREIGHT-FREE THRESHOLD')
    if (!freightFreeThreshold.ok) { setSaveError(freightFreeThreshold.error); return }
    const leadTimeDays = parseOptionalLeadTimeDays(formLeadTimeDays)
    if (!leadTimeDays.ok) { setSaveError(leadTimeDays.error); return }
    const deliveryWindowFrom = parseOptionalTimeHHmm(formDeliveryWindowFrom, 'DELIVERY WINDOW FROM')
    if (!deliveryWindowFrom.ok) { setSaveError(deliveryWindowFrom.error); return }
    const deliveryWindowTo = parseOptionalTimeHHmm(formDeliveryWindowTo, 'DELIVERY WINDOW TO')
    if (!deliveryWindowTo.ok) { setSaveError(deliveryWindowTo.error); return }
    const deliveryWindow = validateDeliveryWindow(deliveryWindowFrom.value, deliveryWindowTo.value)
    if (!deliveryWindow.ok) { setSaveError(deliveryWindow.error); return }
    const deliveryMethod = parseDeliveryMethod(formDeliveryMethod)
    if (!deliveryMethod.ok) { setSaveError(deliveryMethod.error); return }
    const orderCutoffDay = parseOptionalCutoffDay(formOrderCutoffDay)
    if (!orderCutoffDay.ok) { setSaveError(orderCutoffDay.error); return }
    const orderCutoffTime = parseOptionalTimeHHmm(formOrderCutoffTime, 'ORDER CUT-OFF TIME')
    if (!orderCutoffTime.ok) { setSaveError(orderCutoffTime.error); return }
    const orderCutoff = validateOrderCutoff(orderCutoffDay.value, orderCutoffTime.value)
    if (!orderCutoff.ok) { setSaveError(orderCutoff.error); return }
    const orderingMethods = parseOrderingMethods(formOrderingMethods)
    if (!orderingMethods.ok) { setSaveError(orderingMethods.error); return }
    const orderingUrl = parseOptionalHttpUrl(formOrderingUrl)
    if (!orderingUrl.ok) { setSaveError(orderingUrl.error); return }

    const body: Record<string, unknown> = {
      name: formName.trim().toUpperCase(),
      contact: formContact || null,
      email: formEmail || null,
      phone: formPhone || null,
      notes: formNotes || null,
      deliveryDays: formDeliveryDays,
      orderingDays: formOrderingDays,
      minimumDeliverySpend: minimumDeliverySpend.value,
      minimumOrderQty: minimumOrderQty.value,
      freightCharge: freightCharge.value,
      freightFreeThreshold: freightFreeThreshold.value,
      repName: formRepName.trim() || null,
      repRole: formRepRole.trim() || null,
      repEmail: formRepEmail.trim() || null,
      repPhone: formRepPhone.trim() || null,
      leadTimeDays: leadTimeDays.value,
      deliveryWindowFrom: deliveryWindow.value.from,
      deliveryWindowTo: deliveryWindow.value.to,
      deliveryMethod: deliveryMethod.value,
      orderCutoffDay: orderCutoff.value.day,
      orderCutoffTime: orderCutoff.value.time,
      orderingMethods: orderingMethods.value,
      orderingUrl: orderingUrl.value,
      orderingNotes: formOrderingNotes.trim() || null,
      groupIds: formGroupIds,
    }
    const url = isCreating ? '/api/admin/suppliers' : `/api/admin/suppliers/${selectedId}`
    const r = await fetch(url, {
      method: isCreating ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!r.ok) {
      const j = await r.json().catch(() => null)
      setSaveError(String(j?.error ?? 'COULD NOT SAVE THE SUPPLIER'))
      return
    }
    setSelectedId(null); setIsCreating(false); resetForm(); load()
  }

  async function handleDelete() {
    if (!selectedId) return
    await fetch(`/api/admin/suppliers/${selectedId}`, { method: 'DELETE' })
    setSelectedId(null); resetForm(); load()
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64"><p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p></div>
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">SUPPLIERS</h1>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex border border-grey-mid" role="group" aria-label="SUPPLIER VIEW">
            {(['list', 'table', 'groups'] as const).map((option) => {
              const active = view === option
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setView(option)}
                  className={`font-mono text-xs font-semibold uppercase tracking-wider px-3 py-1.5 border-r border-grey-mid last:border-r-0 transition-colors ${
                    active
                      ? 'bg-white text-black'
                      : 'bg-transparent text-grey-light hover:text-white'
                  }`}
                >
                  {option.toUpperCase()}
                </button>
              )
            })}
          </div>
          <a
            href="/api/admin/suppliers/pdf"
            download
            className="font-mono text-xs font-semibold uppercase tracking-wider border border-white bg-white text-black px-3 py-1.5 hover:bg-grey-light"
          >
            ⬇ PDF
          </a>
        </div>
      </div>

      {view === 'groups' ? (
        <SupplierGroupsPanel onChanged={() => { loadGroups(); load() }} />
      ) : view === 'table' ? (
        <SupplierDirectoryTable
          suppliers={suppliers}
          groups={groups}
          onEdit={(id) => { setIsCreating(false); setSelectedId(id); setView('list') }}
        />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4">
          <div className="border border-grey-mid p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-mono text-xs font-bold text-white uppercase">SUPPLIERS ({suppliers.length})</h2>
              <Button size="sm" onClick={() => { setSelectedId(null); setIsCreating(true); resetForm() }}>+ ADD</Button>
            </div>
            <div className="space-y-0.5 max-h-[60vh] overflow-y-auto">
              {suppliers.map((s) => (
                <button key={s.id} onClick={() => { setIsCreating(false); setSelectedId(s.id) }}
                  className={`w-full text-left px-2 py-1.5 font-mono text-xs uppercase border ${selectedId === s.id && !isCreating ? 'border-white text-white' : 'border-transparent text-grey-light hover:border-grey-mid hover:text-white'}`}>
                  <span className="block truncate">{s.name}</span>
                  {s.contact && <span className="block text-xs text-grey-light normal-case">{s.contact}</span>}
                  <span className={`block text-xs truncate ${s.dropOffGuide ? (s.dropOffGuide.status === 'PUBLISHED' ? 'text-success' : 'text-warning') : 'text-grey-light'}`}>
                    {s.dropOffGuide ? `DROP-OFF: ${s.dropOffGuide.title}` : 'NO DROP-OFF GUIDE'}
                  </span>
                </button>
              ))}
              {suppliers.length === 0 && <p className="font-mono text-xs text-grey-light px-2 py-1">No suppliers yet.</p>}
            </div>
          </div>
        </div>

        <div className="lg:col-span-8">
          <div className="border border-grey-mid p-4 space-y-4">
            {(!selectedId && !isCreating) ? (
              <p className="font-mono text-xs text-grey-light uppercase">SELECT A SUPPLIER OR CLICK + ADD</p>
            ) : (
              <>
                <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider">
                  {isCreating ? 'NEW SUPPLIER' : 'PROPERTIES'}
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">NAME</label>
                    <Input value={formName} onChange={(e) => setFormName(e.target.value.toUpperCase())} placeholder="SUPPLIER NAME" />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">CONTACT</label>
                    <Input value={formContact} onChange={(e) => setFormContact(e.target.value)} placeholder="CONTACT NAME" />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">EMAIL</label>
                    <Input value={formEmail} onChange={(e) => setFormEmail(e.target.value)} placeholder="EMAIL" />
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">PHONE</label>
                    <Input value={formPhone} onChange={(e) => setFormPhone(e.target.value)} placeholder="PHONE" />
                  </div>
                </div>
                <div>
                  <label className="font-mono text-xs uppercase text-grey-light block mb-1">NOTES</label>
                  <Input value={formNotes} onChange={(e) => setFormNotes(e.target.value)} placeholder="NOTES" />
                </div>

                <div className="border border-grey-mid p-3 space-y-2">
                  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">MASTER GROUPS</h3>
                  {groups.filter((g) => g.isActive !== false || formGroupIds.includes(g.id)).length === 0 ? (
                    <p className="font-mono text-xs text-grey-light uppercase">
                      NO MASTER GROUPS YET — CREATE ONE UNDER GROUPS.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {groups
                        .filter((g) => g.isActive !== false || formGroupIds.includes(g.id))
                        .map((group) => {
                          const selected = formGroupIds.includes(group.id)
                          const label = `${group.name}${group.isActive === false ? ' [INACTIVE]' : ''}`
                          return (
                            <button
                              key={group.id}
                              type="button"
                              aria-label={`MASTER GROUP ${group.name}`}
                              aria-pressed={selected}
                              onClick={() =>
                                setFormGroupIds((prev) =>
                                  prev.includes(group.id)
                                    ? prev.filter((id) => id !== group.id)
                                    : [...prev, group.id],
                                )
                              }
                              className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                                selected
                                  ? 'bg-white text-black border-white'
                                  : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                              }`}
                            >
                              {label}
                            </button>
                          )
                        })}
                    </div>
                  )}
                </div>

                <div className="border border-grey-mid p-3 space-y-3">
                  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">ORDERING &amp; DELIVERY TERMS</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <DayToggles kind="delivery" label="DELIVERY DAYS" selected={formDeliveryDays} onToggle={(day) => toggleDay('delivery', day)} />
                    <DayToggles kind="ordering" label="ORDERING DAYS" selected={formOrderingDays} onToggle={(day) => toggleDay('ordering', day)} />
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">LEAD TIME (DAYS)</label>
                      <Input aria-label="LEAD TIME (DAYS)" value={formLeadTimeDays} onChange={(e) => setFormLeadTimeDays(e.target.value)} inputMode="numeric" placeholder="0 = SAME DAY" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">DELIVERY WINDOW FROM</label>
                      <Input aria-label="DELIVERY WINDOW FROM" type="time" value={formDeliveryWindowFrom} onChange={(e) => setFormDeliveryWindowFrom(e.target.value)} />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">DELIVERY WINDOW TO</label>
                      <Input aria-label="DELIVERY WINDOW TO" type="time" value={formDeliveryWindowTo} onChange={(e) => setFormDeliveryWindowTo(e.target.value)} />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">DELIVERY METHOD</label>
                      <select
                        aria-label="DELIVERY METHOD"
                        value={formDeliveryMethod}
                        onChange={(e) => setFormDeliveryMethod(e.target.value)}
                        className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                      >
                        <option value="">— NONE —</option>
                        {SUPPLIER_DELIVERY_METHODS.map((method) => (
                          <option key={method} value={method}>{SUPPLIER_DELIVERY_METHOD_LABELS[method]}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">ORDER CUT-OFF DAY</label>
                      <select
                        aria-label="ORDER CUT-OFF DAY"
                        value={formOrderCutoffDay}
                        onChange={(e) => setFormOrderCutoffDay(e.target.value)}
                        className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                      >
                        <option value="">— NONE —</option>
                        {orderedWeekdaysMonFirst().map((day) => (
                          <option key={day} value={String(day)}>{weekdayLabel(day)}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">ORDER CUT-OFF TIME</label>
                      <Input aria-label="ORDER CUT-OFF TIME" type="time" value={formOrderCutoffTime} onChange={(e) => setFormOrderCutoffTime(e.target.value)} />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">ORDERING LINK (URL)</label>
                      <Input aria-label="ORDERING LINK (URL)" value={formOrderingUrl} onChange={(e) => setFormOrderingUrl(e.target.value)} placeholder="https://PORTAL..." />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">ORDERING NOTES</label>
                      <Input aria-label="ORDERING NOTES" value={formOrderingNotes} onChange={(e) => setFormOrderingNotes(e.target.value)} placeholder="EMAIL / PHONE / NOTES" />
                    </div>
                  </div>
                  <div>
                    <label className="font-mono text-xs uppercase text-grey-light block mb-1">ORDERING METHODS</label>
                    <div className="flex flex-wrap gap-1">
                      {SUPPLIER_ORDERING_METHODS.map((method) => {
                        const active = formOrderingMethods.includes(method)
                        const label = SUPPLIER_ORDERING_METHOD_LABELS[method]
                        return (
                          <button
                            key={method}
                            type="button"
                            aria-label={`ORDERING METHOD ${label}`}
                            aria-pressed={active}
                            onClick={() => toggleOrderingMethod(method)}
                            className={`font-mono text-xs px-2 py-1.5 border transition-colors ${
                              active
                                ? 'bg-white text-black border-white'
                                : 'bg-transparent text-grey-light border-grey-mid hover:border-white hover:text-white'
                            }`}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">MINIMUM DELIVERY SPEND ($)</label>
                      <Input aria-label="MINIMUM DELIVERY SPEND ($)" value={formMinSpend} onChange={(e) => setFormMinSpend(e.target.value)} inputMode="decimal" placeholder="0.00" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">MINIMUM ORDER QTY</label>
                      <Input aria-label="MINIMUM ORDER QTY" value={formMinQty} onChange={(e) => setFormMinQty(e.target.value)} inputMode="decimal" placeholder="0" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">FREIGHT CHARGE ($)</label>
                      <Input aria-label="FREIGHT CHARGE ($)" value={formFreightCharge} onChange={(e) => setFormFreightCharge(e.target.value)} inputMode="decimal" placeholder="0.00" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">FREIGHT-FREE THRESHOLD ($)</label>
                      <Input aria-label="FREIGHT-FREE THRESHOLD ($)" value={formFreightFreeThreshold} onChange={(e) => setFormFreightFreeThreshold(e.target.value)} inputMode="decimal" placeholder="0.00" />
                    </div>
                  </div>
                </div>

                <div className="border border-grey-mid p-3 space-y-3">
                  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">REPRESENTATIVE</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">REP NAME</label>
                      <Input aria-label="REP NAME" value={formRepName} onChange={(e) => setFormRepName(e.target.value)} placeholder="REP NAME" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">REP ROLE</label>
                      <Input aria-label="REP ROLE" value={formRepRole} onChange={(e) => setFormRepRole(e.target.value)} placeholder="REP ROLE" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">REP EMAIL</label>
                      <Input aria-label="REP EMAIL" value={formRepEmail} onChange={(e) => setFormRepEmail(e.target.value)} placeholder="REP EMAIL" />
                    </div>
                    <div>
                      <label className="font-mono text-xs uppercase text-grey-light block mb-1">REP PHONE</label>
                      <Input aria-label="REP PHONE" value={formRepPhone} onChange={(e) => setFormRepPhone(e.target.value)} placeholder="REP PHONE" />
                    </div>
                  </div>
                </div>

                <div className="border border-grey-mid p-3 space-y-1">
                  <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">TERMS SUMMARY</h3>
                  {summaryLines.length > 0 ? (
                    summaryLines.map((line) => (
                      <p key={line} className="font-mono text-xs uppercase text-white">{line}</p>
                    ))
                  ) : (
                    <p className="font-mono text-xs uppercase text-grey-light">NO TERMS SET</p>
                  )}
                </div>

                {!isCreating && (
                  <div className="border border-grey-mid p-3 space-y-2">
                    <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">DROP-OFF GUIDE</h3>
                    {selectedSupplier?.dropOffGuide ? (
                      <p className="font-mono text-xs text-white">
                        DROP-OFF GUIDE: {selectedSupplier.dropOffGuide.title} · {selectedSupplier.dropOffGuide.status}
                      </p>
                    ) : (
                      <p className="font-mono text-xs text-grey-light">NO DROP-OFF GUIDE</p>
                    )}
                    {selectedSupplier?.dropOffGuide?.status === 'DRAFT' && (
                      <p className="font-mono text-xs text-warning">PUBLISH TO SHOW WORKERS</p>
                    )}
                    {selectedGuide && (
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-mono text-xs text-white">
                            SHARE LINK: {shareActive ? 'SHARED' : 'NOT SHARED'}
                          </p>
                          {shareActive && selectedGuide.shareUrl && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => navigator.clipboard?.writeText(selectedGuide.shareUrl ?? '')}
                            >
                              COPY LINK
                            </Button>
                          )}
                        </div>
                        {shareActive && selectedGuide.shareUrl && (
                          <p className="font-mono text-xs text-grey-light break-all">{selectedGuide.shareUrl}</p>
                        )}
                        {selectedGuide.status === 'DRAFT' && selectedGuide.shareEnabled && (
                          <p className="font-mono text-xs text-warning">LINK PAUSED — PUBLISH THE GUIDE TO MAKE IT LIVE</p>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        aria-label="DROP-OFF GUIDE"
                        value={formDropOffGuideId}
                        onChange={(e) => setFormDropOffGuideId(e.target.value)}
                        className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white flex-1 min-w-[180px]"
                      >
                        <option value="">— NONE —</option>
                        {guideOptions.map((g) => (
                          <option key={g.id} value={g.id}>{g.title} ({g.status})</option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        onClick={() => saveDropOffGuide(formDropOffGuideId || null)}
                        disabled={savingGuide || !formDropOffGuideId || formDropOffGuideId === (selectedSupplier?.dropOffGuide?.id ?? '')}
                      >
                        {selectedSupplier?.dropOffGuide ? 'CHANGE' : 'ASSIGN'}
                      </Button>
                      {selectedSupplier?.dropOffGuide && (
                        <Button variant="ghost" size="sm" onClick={() => saveDropOffGuide(null)} disabled={savingGuide}>CLEAR</Button>
                      )}
                    </div>
                    {guideOptions.length === 0 && (
                      <p className="font-mono text-xs text-grey-light">
                        No SUPPLIER INFO guides yet — create one under Training → Playbook with Type SUPPLIER INFO.
                      </p>
                    )}
                    {guideError && <p className="font-mono text-xs text-danger">{guideError}</p>}
                  </div>
                )}
                {saveError && <p className="font-mono text-xs text-danger">{saveError}</p>}
                <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
                  <Button onClick={handleSave} disabled={!formName.trim()}>{isCreating ? 'CREATE' : 'SAVE'}</Button>
                  {!isCreating && <Button variant="danger" size="sm" onClick={handleDelete}>DELETE</Button>}
                  <Button variant="ghost" size="sm" onClick={() => { setSelectedId(null); setIsCreating(false); resetForm() }}>CANCEL</Button>
                </div>
                {!isCreating && selectedId && (
                  <SupplierCertificatesPanel
                    key={`certs-${selectedId}`}
                    venueId={suppliers.find((s) => s.id === selectedId)?.venueId ?? null}
                    fixedSupplierId={selectedId}
                    fixedSupplierName={selectedSupplier?.name ?? ''}
                  />
                )}
                {!isCreating && selectedId && (
                  <SupplierPurchasingPanel
                    key={selectedId}
                    supplierId={selectedId}
                    venueId={suppliers.find((s) => s.id === selectedId)?.venueId}
                  />
                )}
                {!isCreating && selectedId && (
                  <SupplierOrderingAccountsPanel
                    key={`accounts-${selectedId}`}
                    venueId={suppliers.find((s) => s.id === selectedId)?.venueId ?? null}
                    supplierId={selectedId}
                  />
                )}
                {!isCreating && selectedId && (
                  <SupplierDeliveryExceptionsPanel
                    key={`delivery-exceptions-${selectedId}`}
                    venueId={suppliers.find((s) => s.id === selectedId)?.venueId ?? null}
                    supplierId={selectedId}
                  />
                )}
                {!isCreating && selectedId && (
                  <SupplierPortalPanel
                    key={`portal-${selectedId}`}
                    venueId={suppliers.find((s) => s.id === selectedId)?.venueId ?? null}
                    supplierId={selectedId}
                    portalEnabled={selectedSupplier?.portalEnabled === true}
                    portalSharedAt={selectedSupplier?.portalSharedAt ?? null}
                    onChanged={() => { void load(false) }}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  )
}
