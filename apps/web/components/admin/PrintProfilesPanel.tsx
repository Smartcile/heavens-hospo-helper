'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { PdfCanvasViewer } from '@/components/ui/PdfCanvasViewer'
import { PrintBlockBuilder } from '@/components/admin/PrintBlockBuilder'
import type { PrintBlock } from '@/lib/print-blocks'
import {
  DEFAULT_PRINT_PROFILE,
  PRINT_ORIENTATIONS,
  PRINT_PAPERS,
  PRINT_PROFILE_LIMITS,
  PRINT_REMAINDER_KINDS,
  PRINT_STUB_SIDES,
  type PrintOrientation,
  type PrintPaper,
  type PrintRemainderKind,
  type PrintStubSide,
} from '@/lib/print-profiles'

interface PrintProfileRow {
  id: string
  name: string
  paper: PrintPaper
  orientation: PrintOrientation
  marginMm: number
  stubRatio: number
  stubSide: PrintStubSide
  remainderKind: PrintRemainderKind
  blocks: PrintBlock[]
  isDefault: boolean
}

interface DraftProfile {
  id?: string
  name: string
  paper: PrintPaper
  orientation: PrintOrientation
  marginMm: number
  stubRatio: number
  stubSide: PrintStubSide
  remainderKind: PrintRemainderKind
  blocks: PrintBlock[]
  isDefault: boolean
}

const SELECT_CLASS =
  'bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white w-full'

function toDraft(row: PrintProfileRow): DraftProfile {
  return {
    id: row.id,
    name: row.name,
    paper: row.paper,
    orientation: row.orientation,
    marginMm: Number(row.marginMm),
    stubRatio: Number(row.stubRatio),
    stubSide: row.stubSide,
    remainderKind: row.remainderKind,
    blocks: Array.isArray(row.blocks) ? row.blocks : [],
    isDefault: row.isDefault === true,
  }
}

function profilePayload(draft: DraftProfile) {
  return {
    name: draft.name,
    paper: draft.paper,
    orientation: draft.orientation,
    marginMm: draft.marginMm,
    stubRatio: draft.stubRatio,
    stubSide: draft.stubSide,
    remainderKind: draft.remainderKind,
    blocks: draft.blocks,
    isDefault: draft.isDefault,
  }
}

/** A5 print profiles + block page builder + debounced live A5 preview (#538). */
export function PrintProfilesPanel({ venueId }: { venueId: string }) {
  const [profiles, setProfiles] = useState<PrintProfileRow[]>([])
  const [draft, setDraft] = useState<DraftProfile | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState('')
  const loadSeq = useRef(0)
  const previewSeq = useRef(0)
  const previewUrlRef = useRef<string | null>(null)

  useEffect(() => {
    previewUrlRef.current = previewUrl
  }, [previewUrl])
  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    },
    [],
  )

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/print-profiles?venueId=${encodeURIComponent(venueId)}`)
      if (seq !== loadSeq.current) return
      if (!res.ok) return
      const rows = await res.json().catch(() => null)
      if (seq !== loadSeq.current || !Array.isArray(rows)) return
      setProfiles(rows as PrintProfileRow[])
    } catch {
      // Keep the last good list on a transient failure.
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (profiles.length === 0) return
    setDraft((prev) => {
      if (prev) return prev
      const initial = profiles.find((p) => p.isDefault) ?? profiles[0]
      return toDraft(initial)
    })
  }, [profiles])

  // Debounced live preview of the draft profile (sample card + venue branding).
  useEffect(() => {
    if (!draft) {
      setPreviewUrl(null)
      setPreviewError('')
      return
    }
    const seq = ++previewSeq.current
    setPreviewError('')
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/admin/print-profiles/preview?venueId=${encodeURIComponent(venueId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(profilePayload(draft)),
          },
        )
        if (seq !== previewSeq.current) return
        if (!res.ok) {
          const data = await res.json().catch(() => null)
          setPreviewUrl((old) => {
            if (old) URL.revokeObjectURL(old)
            return null
          })
          setPreviewError(data?.error ?? 'PREVIEW UNAVAILABLE')
          return
        }
        const blob = await res.blob()
        if (seq !== previewSeq.current) return
        setPreviewError('')
        setPreviewUrl((old) => {
          if (old) URL.revokeObjectURL(old)
          return URL.createObjectURL(blob)
        })
      } catch {
        if (seq === previewSeq.current) {
          setPreviewUrl(null)
          setPreviewError('PREVIEW FAILED')
        }
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [draft, venueId])

  function startNewProfile() {
    setError('')
    setNotice('')
    setDraft({
      ...DEFAULT_PRINT_PROFILE,
      name: 'NEW A5 PROFILE',
      blocks: [],
      isDefault: profiles.length === 0,
    })
  }

  function editProfile(profile: PrintProfileRow) {
    setError('')
    setNotice('')
    setDraft(toDraft(profile))
  }

  async function saveProfile() {
    if (!draft) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const url = draft.id
        ? `/api/admin/print-profiles/${draft.id}?venueId=${encodeURIComponent(venueId)}`
        : `/api/admin/print-profiles?venueId=${encodeURIComponent(venueId)}`
      const res = await fetch(url, {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profilePayload(draft)),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? 'SAVE FAILED')
        return
      }
      setNotice(draft.id ? 'PROFILE SAVED' : 'PROFILE CREATED')
      if (data && typeof data.id === 'string') setDraft(toDraft(data as PrintProfileRow))
      await load()
    } catch {
      setError('SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  async function setDefault(profile: PrintProfileRow) {
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/print-profiles/${profile.id}?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isDefault: true }),
        },
      )
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? 'SET DEFAULT FAILED')
        return
      }
      setNotice(`DEFAULT: ${profile.name}`)
      setDraft((prev) =>
        prev
          ? { ...prev, isDefault: prev.id ? prev.id === profile.id : prev.isDefault }
          : prev,
      )
      await load()
    } catch {
      setError('SET DEFAULT FAILED')
    }
  }

  async function deleteProfile(profile: PrintProfileRow) {
    if (!window.confirm(`DELETE PRINT PROFILE "${profile.name}"?`)) return
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/print-profiles/${profile.id}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setError(data?.error ?? 'DELETE FAILED')
        return
      }
      setNotice(`DELETED: ${profile.name}`)
      setDraft((prev) => (prev?.id === profile.id ? null : prev))
      await load()
    } catch {
      setError('DELETE FAILED')
    }
  }

  function updateDraft(patch: Partial<DraftProfile>) {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
  }

  return (
    <Panel variant="outline" padding="lg" className="space-y-4" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            A5 PRINT PROFILES
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light mt-1">
            REUSABLE VOUCHER + DETACHABLE STUB SHEETS. RENDERED ON THE FLY — THE STORED CARD PDF IS NEVER OVERWRITTEN.
          </p>
        </div>
        <Button size="sm" onClick={startNewProfile} disabled={saving}>
          + NEW PROFILE
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {notice && <p className="font-mono text-xs text-success">{notice}</p>}

      <div className="grid grid-cols-1 xl:grid-cols-[250px_minmax(0,1fr)_minmax(320px,440px)] gap-4">
        {/* Profile list */}
        <div className="space-y-2">
          {loading && profiles.length === 0 && (
            <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING</p>
          )}
          {!loading && profiles.length === 0 && (
            <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-grey-light">
              NO PRINT PROFILES YET — CREATE ONE TO PRINT A5 VOUCHERS WITH AN ADVERT AREA.
            </p>
          )}
          {profiles.map((profile) => (
            <Panel
              key={profile.id}
              variant="outline"
              padding="sm"
              className={`space-y-1.5 ${draft?.id === profile.id ? 'border-white' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs text-white truncate" title={profile.name}>
                  {profile.name}
                </span>
                {profile.isDefault && (
                  <span className="font-mono text-2xs uppercase border border-info text-info px-1 py-0.5 shrink-0">
                    DEFAULT
                  </span>
                )}
              </div>
              <div className="font-mono text-2xs uppercase text-grey-light">
                {profile.paper} · {profile.orientation} · STUB {profile.stubSide} · {profile.remainderKind}
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                <Button size="sm" variant="ghost" onClick={() => editProfile(profile)}>
                  EDIT
                </Button>
                {!profile.isDefault && (
                  <Button size="sm" variant="ghost" onClick={() => setDefault(profile)}>
                    SET DEFAULT
                  </Button>
                )}
                <Button size="sm" variant="danger" onClick={() => deleteProfile(profile)}>
                  DELETE
                </Button>
              </div>
            </Panel>
          ))}
        </div>

        {/* Builder */}
        <div className="space-y-3 min-w-0">
          {!draft ? (
            <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-grey-light">
              SELECT A PROFILE OR CREATE A NEW ONE TO EDIT ITS LAYOUT.
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs uppercase tracking-wider text-white">
                  {draft.id ? 'EDIT PROFILE' : 'NEW PROFILE'}
                </h3>
              </div>
              <Input
                label="Profile name"
                aria-label="Profile name"
                value={draft.name}
                onChange={(e) => updateDraft({ name: e.target.value })}
                placeholder="A5 VOUCHER"
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-mono text-2xs uppercase text-grey-light block mb-1">PAPER</label>
                  <select
                    aria-label="Paper"
                    value={draft.paper}
                    onChange={(e) => updateDraft({ paper: e.target.value as PrintPaper })}
                    className={SELECT_CLASS}
                  >
                    {PRINT_PAPERS.map((p) => (
                      <option key={p.value} value={p.value}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-mono text-2xs uppercase text-grey-light block mb-1">ORIENTATION</label>
                  <select
                    aria-label="Orientation"
                    value={draft.orientation}
                    onChange={(e) => updateDraft({ orientation: e.target.value as PrintOrientation })}
                    className={SELECT_CLASS}
                  >
                    {PRINT_ORIENTATIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-mono text-2xs uppercase text-grey-light block mb-1">STUB SIDE</label>
                  <select
                    aria-label="Stub side"
                    value={draft.stubSide}
                    onChange={(e) => updateDraft({ stubSide: e.target.value as PrintStubSide })}
                    className={SELECT_CLASS}
                  >
                    {PRINT_STUB_SIDES.map((s) => (
                      <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-mono text-2xs uppercase text-grey-light block mb-1">REMAINDER</label>
                  <select
                    aria-label="Remainder kind"
                    value={draft.remainderKind}
                    onChange={(e) => updateDraft({ remainderKind: e.target.value as PrintRemainderKind })}
                    className={SELECT_CLASS}
                  >
                    {PRINT_REMAINDER_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>{k.label}</option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Margin (mm)"
                  aria-label="Margin (mm)"
                  type="number"
                  min={PRINT_PROFILE_LIMITS.marginMin}
                  max={PRINT_PROFILE_LIMITS.marginMax}
                  step="0.5"
                  value={String(draft.marginMm)}
                  onChange={(e) => updateDraft({ marginMm: Number(e.target.value) })}
                />
                <Input
                  label="Stub ratio (0.15–0.50)"
                  aria-label="Stub ratio"
                  type="number"
                  min={PRINT_PROFILE_LIMITS.stubRatioMin}
                  max={PRINT_PROFILE_LIMITS.stubRatioMax}
                  step="0.01"
                  value={String(draft.stubRatio)}
                  onChange={(e) => updateDraft({ stubRatio: Number(e.target.value) })}
                />
              </div>

              <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
                <input
                  type="checkbox"
                  aria-label="Default profile"
                  checked={draft.isDefault}
                  onChange={(e) => updateDraft({ isDefault: e.target.checked })}
                  className="accent-white"
                />
                DEFAULT PROFILE FOR THIS VENUE
              </label>

              {draft.remainderKind === 'ADVERT' ? (
                <PrintBlockBuilder
                  blocks={draft.blocks}
                  onChange={(blocks) => updateDraft({ blocks })}
                  venueId={venueId}
                  onError={setError}
                />
              ) : (
                <p className="border border-grey-mid p-3 font-mono text-xs uppercase text-grey-light">
                  {draft.remainderKind === 'VOUCHER'
                    ? 'THE REMAINDER PRINTS A DUPLICATE VOUCHER DETAILS PANEL.'
                    : draft.remainderKind === 'MESSAGE'
                      ? 'THE REMAINDER PRINTS THE CARD MESSAGE WITH VENUE BRANDING.'
                      : 'THE REMAINDER IS LEFT BLANK.'}
                </p>
              )}

              <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
                <Button size="sm" onClick={saveProfile} disabled={saving}>
                  {saving ? 'SAVING' : 'SAVE PROFILE'}
                </Button>
              </div>
            </>
          )}
        </div>

        {/* Live preview */}
        <Panel variant="outline" padding="none" className="flex flex-col min-h-[360px] min-w-0">
          <div className="px-3 py-2 border-b border-grey-mid flex items-center justify-between gap-2">
            <span className="font-mono text-xs uppercase tracking-widest text-white">LIVE A5 PREVIEW</span>
            <span className="font-mono text-2xs uppercase text-grey-light">REFRESHES AS YOU EDIT</span>
          </div>
          {previewUrl ? (
            <div className="flex-1 min-h-[320px] flex flex-col">
              <PdfCanvasViewer url={previewUrl} title="A5 PRINT PREVIEW" />
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center p-4">
              <p className={`font-mono text-xs uppercase ${previewError ? 'text-danger' : 'text-grey-light'}`}>
                {draft ? (previewError || 'PREPARING PREVIEW...') : 'SELECT OR CREATE A PROFILE'}
              </p>
            </div>
          )}
          {previewError && previewUrl && (
            <p className="px-3 py-2 font-mono text-xs uppercase text-danger border-t border-grey-mid">
              {previewError}
            </p>
          )}
        </Panel>
      </div>
    </Panel>
  )
}
