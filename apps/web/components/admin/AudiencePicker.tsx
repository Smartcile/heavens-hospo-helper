'use client'

import { useState } from 'react'

export type AudienceKind = 'DEPARTMENT' | 'SECTION' | 'POSITION'

export interface AudienceRow {
  kind: AudienceKind
  targetId: string
}

export type AudienceOptions = Record<AudienceKind, { value: string; label: string }[]>

const AUDIENCE_KINDS: { value: AudienceKind; label: string }[] = [
  { value: 'DEPARTMENT', label: 'DEPARTMENT' },
  { value: 'SECTION', label: 'SECTION' },
  { value: 'POSITION', label: 'ROLE' },
]

// Module-level so it isn't remounted on every parent render (keeps focus).
function AddAudience({
  options,
  onAdd,
}: {
  options: AudienceOptions
  onAdd: (kind: AudienceKind, targetId: string) => void
}) {
  const [kind, setKind] = useState<AudienceKind>('DEPARTMENT')
  const [targetId, setTargetId] = useState('')
  const opts = options[kind] ?? []
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={kind}
        onChange={(e) => { setKind(e.target.value as AudienceKind); setTargetId('') }}
        className="bg-black border border-grey-mid text-white font-mono text-xs uppercase px-2 py-1.5 outline-none focus:border-white"
      >
        {AUDIENCE_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </select>
      <select
        value={targetId}
        onChange={(e) => setTargetId(e.target.value)}
        className="flex-1 min-w-[10rem] bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
      >
        <option value="">{opts.length ? 'SELECT…' : 'NONE AVAILABLE'}</option>
        {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <button
        type="button"
        disabled={!targetId}
        onClick={() => { onAdd(kind, targetId); setTargetId('') }}
        className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-40"
      >
        + ADD
      </button>
    </div>
  )
}

/**
 * Shared APPLIES TO control — departments, sections and job roles. Third call
 * site: Notices, Staff Events and Calendar Notifications all target the same
 * AudienceKind rows, so the picker lives here instead of a fourth copy.
 */
export function AudiencePicker({
  audiences,
  onChange,
  options,
  label = 'Applies to',
  wholeVenueHint = 'WHOLE VENUE — ADD TARGETS TO NARROW IT.',
}: {
  audiences: readonly AudienceRow[]
  onChange: (audiences: AudienceRow[]) => void
  options: AudienceOptions
  label?: string
  wholeVenueHint?: string
}) {
  const audienceLabel = (a: AudienceRow) =>
    options[a.kind]?.find((o) => o.value === a.targetId)?.label ?? 'REMOVED'

  function addAudience(kind: AudienceKind, targetId: string) {
    if (!targetId) return
    if (audiences.some((x) => x.kind === kind && x.targetId === targetId)) return
    onChange([...audiences, { kind, targetId }])
  }

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <label className="font-mono text-xs uppercase text-grey-light tracking-wider">{label}</label>
      {audiences.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {audiences.map((a) => (
            <span
              key={`${a.kind}:${a.targetId}`}
              className="inline-flex items-center gap-1.5 border border-grey-mid px-2 py-0.5 font-mono text-xs uppercase text-white"
            >
              <span className="text-grey-light">{a.kind}</span>
              {audienceLabel(a)}
              <button
                type="button"
                onClick={() => onChange(audiences.filter((x) => !(x.kind === a.kind && x.targetId === a.targetId)))}
                className="text-grey-light hover:text-danger transition-colors"
                aria-label={`Remove ${audienceLabel(a)}`}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="font-mono text-xs uppercase text-grey-light">{wholeVenueHint}</p>
      )}
      <AddAudience options={options} onAdd={addAudience} />
    </div>
  )
}
