'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { pushToast } from '@/components/ui/Toast'
import type { CustomerGroupRow } from '@/components/admin/member-types'
import {
  filterMemberTypeOptions,
  memberLookupFallbackNotice,
  memberStatusOptions,
  memberTypeOptions,
  parseSwiftPosMemberLookups,
  type MemberLookupOption,
  type SwiftPosMemberLookups,
} from '@/lib/swiftpos-member-lookups'

interface MappingDraft {
  typeActive: string
  statusActive: string
  typeRemoved: string
  statusRemoved: string
  exportEncoding: string
  groupCode: string
}

function groupCodeFromDraft(value: string): number | null {
  const text = value.trim()
  if (!text) return null
  const parsed = Number(text)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

interface MemberLookupView {
  loading: boolean
  state: string
  types: SwiftPosMemberLookups['types']
  statuses: SwiftPosMemberLookups['statuses']
  error: string
}

function draftFrom(group: CustomerGroupRow): MappingDraft {
  return {
    typeActive: String(group.mapping.typeActive),
    statusActive: String(group.mapping.statusActive),
    typeRemoved: String(group.mapping.typeRemoved),
    statusRemoved: String(group.mapping.statusRemoved),
    exportEncoding: group.mapping.exportEncoding,
    groupCode: group.mapping.groupCode == null ? '' : String(group.mapping.groupCode),
  }
}

export function SwiftPosMembersPanel({ venueId }: { venueId: string }) {
  const [groups, setGroups] = useState<CustomerGroupRow[]>([])
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [lookup, setLookup] = useState<MemberLookupView>({
    loading: true,
    state: '',
    types: [],
    statuses: [],
    error: '',
  })
  const [typeFilter, setTypeFilter] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (venueId) params.set('venueId', venueId)
      const res = await fetch(`/api/admin/swiftpos/members?${params.toString()}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT LOAD MEMBER DATABASES')
        return
      }
      const rows = (body.groups ?? []) as CustomerGroupRow[]
      setGroups(rows)
      setDrafts(Object.fromEntries(rows.map((group) => [group.id, draftFrom(group)])))
      setError('')
    } catch {
      setError('COULD NOT LOAD MEMBER DATABASES')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  // Lookups load independently: a lookup failure must never hide the groups or
  // block saving the mapping (the form falls back to number inputs).
  useEffect(() => {
    let cancelled = false
    async function loadLookups() {
      const params = new URLSearchParams()
      if (venueId) params.set('venueId', venueId)
      try {
        const res = await fetch(`/api/admin/swiftpos/members/lookups?${params.toString()}`)
        const body = await res.json().catch(() => ({}))
        if (cancelled) return
        const lookupError = typeof body.error === 'string' ? body.error : ''
        if (!res.ok) {
          setLookup({
            loading: false,
            state: 'UNAVAILABLE',
            types: [],
            statuses: [],
            error: lookupError || 'COULD NOT LOAD SWIFT POS MEMBER OPTIONS',
          })
          return
        }
        const parsed = parseSwiftPosMemberLookups(body)
        setLookup({
          loading: false,
          state: typeof body.state === 'string' ? body.state : 'UNAVAILABLE',
          types: parsed.types,
          statuses: parsed.statuses,
          error: lookupError,
        })
      } catch {
        if (cancelled) return
        setLookup({
          loading: false,
          state: 'UNAVAILABLE',
          types: [],
          statuses: [],
          error: 'COULD NOT LOAD SWIFT POS MEMBER OPTIONS',
        })
      }
    }
    void loadLookups()
    return () => {
      cancelled = true
    }
  }, [venueId])

  async function save(group: CustomerGroupRow) {
    const draft = drafts[group.id]
    if (!draft) return
    setBusy(group.id)
    setError('')
    try {
      const res = await fetch('/api/admin/swiftpos/members', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          groupId: group.id,
          swiftPosTypeActive: Number(draft.typeActive),
          swiftPosStatusActive: Number(draft.statusActive),
          swiftPosTypeRemoved: Number(draft.typeRemoved),
          swiftPosStatusRemoved: Number(draft.statusRemoved),
          swiftPosGroupCode: groupCodeFromDraft(draft.groupCode),
          exportEncoding: draft.exportEncoding,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'SAVE FAILED')
        return
      }
      pushToast(`${group.name} MAPPING SAVED`, 'success')
      await load()
    } catch {
      setError('SAVE FAILED')
    } finally {
      setBusy('')
    }
  }

  const lookupsOk = lookup.state === 'OK'
  const typesAvailable = lookupsOk && lookup.types.length > 0
  const statusesAvailable = lookupsOk && lookup.statuses.length > 0

  function typeOptionsFor(savedCode: string): MemberLookupOption[] {
    return filterMemberTypeOptions(
      memberTypeOptions(lookup.types, savedCode),
      typeFilter,
      savedCode,
    )
  }

  if (loading) return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>

  return (
    <div className="space-y-3">
      <div className="border border-grey-mid p-3 space-y-1">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">SWIFTPOS MEMBER EXPORT</h3>
        <p className="font-mono text-2xs uppercase text-grey-light">
          ACTIVE AND REMOVED TYPE COME FROM SWIFT POS MEMBER TYPES. STATUS LABELS ARE USED WHEN
          SWIFT POS PROVIDES THEM. GIFT CARDS CAN USE THEIR OWN CLASSIFICATION.
        </p>
      </div>

      {lookup.loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">
          LOADING SWIFT POS MEMBER OPTIONS
        </p>
      ) : !lookupsOk ? (
        <p className="font-mono text-2xs uppercase text-warning">
          {memberLookupFallbackNotice(lookup.state, lookup.error)}
        </p>
      ) : (
        <>
          {!typesAvailable && (
            <p className="font-mono text-2xs uppercase text-warning">
              NO MEMBER TYPES RETURNED BY SWIFT POS — ENTER THE CODE MANUALLY
            </p>
          )}
          {!statusesAvailable && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO MEMBER STATUS LABELS IN SWIFTPOS — ENTER THE CODE
            </p>
          )}
        </>
      )}

      {typesAvailable && (
        <Input
          label="FILTER MEMBER TYPES"
          placeholder="SEARCH TYPE OR DESCRIPTION"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        />
      )}

      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      {groups.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">
          NO CUSTOMER DATABASES YET. CREATE ONE IN OPS → CUSTOMERS → CUSTOMER DATABASES.
        </p>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => {
            const draft = drafts[group.id] ?? draftFrom(group)
            return (
              <div key={group.id} className="border border-grey-mid p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-mono text-sm uppercase text-white">{group.name}</div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {group.kind === 'GIFT_CARD' ? 'GIFT CARDS' : 'MEMBERS'} · {group.memberCount} RECORDS
                    </div>
                  </div>
                  <Button size="sm" loading={busy === group.id} onClick={() => void save(group)}>
                    SAVE MAPPING
                  </Button>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
                  {typesAvailable ? (
                    <Select
                      label="ACTIVE TYPE"
                      value={draft.typeActive}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, typeActive: e.target.value } })}
                      options={typeOptionsFor(draft.typeActive)}
                    />
                  ) : (
                    <Input
                      label="ACTIVE TYPE"
                      type="number"
                      value={draft.typeActive}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, typeActive: e.target.value } })}
                    />
                  )}
                  {statusesAvailable ? (
                    <Select
                      label="ACTIVE STATUS"
                      value={draft.statusActive}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, statusActive: e.target.value } })}
                      options={memberStatusOptions(lookup.statuses, draft.statusActive)}
                    />
                  ) : (
                    <Input
                      label="ACTIVE STATUS"
                      type="number"
                      value={draft.statusActive}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, statusActive: e.target.value } })}
                    />
                  )}
                  {typesAvailable ? (
                    <Select
                      label="REMOVED TYPE"
                      value={draft.typeRemoved}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, typeRemoved: e.target.value } })}
                      options={typeOptionsFor(draft.typeRemoved)}
                    />
                  ) : (
                    <Input
                      label="REMOVED TYPE"
                      type="number"
                      value={draft.typeRemoved}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, typeRemoved: e.target.value } })}
                    />
                  )}
                  {statusesAvailable ? (
                    <Select
                      label="REMOVED STATUS"
                      value={draft.statusRemoved}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, statusRemoved: e.target.value } })}
                      options={memberStatusOptions(lookup.statuses, draft.statusRemoved)}
                    />
                  ) : (
                    <Input
                      label="REMOVED STATUS"
                      type="number"
                      value={draft.statusRemoved}
                      onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, statusRemoved: e.target.value } })}
                    />
                  )}
                  <Input
                    label="GROUP CODE"
                    aria-label="GROUP CODE"
                    type="number"
                    min={0}
                    placeholder="ALL GROUPS"
                    value={draft.groupCode}
                    onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, groupCode: e.target.value } })}
                  />
                  <Select
                    label="ENCODING"
                    value={draft.exportEncoding}
                    onChange={(e) => setDrafts({ ...drafts, [group.id]: { ...draft, exportEncoding: e.target.value } })}
                    options={[
                      { value: 'UTF8_BOM', label: 'UTF-8 WITH BOM' },
                      { value: 'UTF8', label: 'UTF-8' },
                    ]}
                  />
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  GROUP CODE IS THE SWIFTPOS MEMBERSHIP_GROUP SCOPE — BLANK = ALL GROUPS, 0 IS A
                  VALID CODE (GIFT CARDS).
                </p>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
