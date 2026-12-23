'use client'

// Venue playbook guides attached to the Gift Cards area (#568 Phase 1).
//
// Lists the guides linked to GIFT_CARDS for the active venue and opens them in
// the shared GuidePopup. Attaching/detaching is gated by `training.playbook.edit`
// on the server (`canEdit` comes back from the GET); listing/opening is gated
// by `training.playbook.view`. A user without training permission gets a 403
// from the route and the panel renders nothing, so guides are never exposed.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import { GuidePopup } from '@/components/GuidePopup'
import {
  guideStatusLabel,
  type GiftCardGuideOption,
  type GiftCardGuideLinkRow,
  type GiftCardGuidesPayload,
} from '@/lib/gift-card-guides'

const PLAYBOOK_URL = '/admin/training?tab=playbook'

export function GiftCardGuidesPanel({ venueId, bare }: { venueId: string; bare?: boolean }) {
  // Remount per venue so a previous venue's guides can never render beside the
  // next venue's loading state.
  return <GiftCardGuidesPanelForVenue key={venueId} venueId={venueId} bare={bare} />
}

function GiftCardGuidesPanelForVenue({ venueId, bare = false }: { venueId: string; bare?: boolean }) {
  const [payload, setPayload] = useState<GiftCardGuidesPayload | null>(null)
  const [hidden, setHidden] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [openGuideId, setOpenGuideId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/guides?venueId=${encodeURIComponent(venueId)}`,
      )
      if (res.status === 401 || res.status === 403) {
        setHidden(true)
        setPayload(null)
        return
      }
      const body = (await res.json().catch(() => null)) as
        | (Partial<GiftCardGuidesPayload> & { error?: string })
        | null
      if (!res.ok) {
        setError(body?.error ?? `COULD NOT LOAD GIFT CARD GUIDES (${res.status})`)
        return
      }
      if (!body || !Array.isArray(body.guides) || !Array.isArray(body.availableGuides)) {
        setError('GIFT CARD GUIDES RETURNED AN UNEXPECTED RESPONSE')
        return
      }
      setHidden(false)
      setPayload({
        venueId: typeof body.venueId === 'string' ? body.venueId : venueId,
        canEdit: body.canEdit === true,
        guides: body.guides as GiftCardGuideLinkRow[],
        availableGuides: body.availableGuides as GiftCardGuideOption[],
      })
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function attach(guideId: string) {
    setBusyId(guideId)
    setActionError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/guides?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guideId, venueId }),
        },
      )
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setActionError(body?.error ?? `ATTACH FAILED (${res.status})`)
        return
      }
      setPickerOpen(false)
      await load()
    } catch {
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setBusyId(null)
    }
  }

  async function detach(link: GiftCardGuideLinkRow) {
    if (!window.confirm(`DETACH "${link.title}" FROM GIFT CARDS? THE GUIDE ITSELF IS KEPT.`)) {
      return
    }
    setBusyId(link.linkId)
    setActionError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/guides/${encodeURIComponent(link.linkId)}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setActionError(body?.error ?? `DETACH FAILED (${res.status})`)
        return
      }
      await load()
    } catch {
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setBusyId(null)
    }
  }

  if (hidden) return null

  const guides = payload?.guides ?? []
  const available = payload?.availableGuides ?? []
  const canEdit = payload?.canEdit === true

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            GIFT CARD GUIDES
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            VENUE PLAYBOOK GUIDES ATTACHED TO THIS PAGE. ATTACH MULTIPLE GUIDES — STAFF NEED
            TRAINING PLAYBOOK ACCESS TO OPEN THEM.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <a
            href={PLAYBOOK_URL}
            className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:text-white hover:border-white transition-colors"
          >
            MANAGE GUIDES
          </a>
          {canEdit && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setActionError('')
                setPickerOpen((open) => !open)
              }}
              disabled={loading}
            >
              {pickerOpen ? 'CLOSE PICKER' : '+ ATTACH GUIDE'}
            </Button>
          )}
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loading && !payload && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}

      {payload && guides.length === 0 && (
        <p className="font-mono text-xs text-grey-light">
          NO GUIDES ATTACHED YET.{' '}
          {canEdit
            ? 'USE + ATTACH GUIDE OR CREATE ONE IN THE PLAYBOOK.'
            : 'A MANAGER WITH PLAYBOOK EDIT ACCESS CAN ATTACH ONE.'}
        </p>
      )}

      {guides.length > 0 && (
        <div className="space-y-1">
          {guides.map((guide) => (
            <div
              key={guide.linkId}
              className="border border-grey-mid px-2 py-1.5 flex items-center justify-between gap-2 flex-wrap"
            >
              <span className="min-w-0 flex items-center gap-2 flex-wrap">
                <span className="font-mono text-xs uppercase text-white">{guide.title}</span>
                <span
                  className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                    guideStatusLabel(guide.status) === 'PUBLISHED'
                      ? 'border-success text-success'
                      : 'border-warning text-warning'
                  }`}
                >
                  {guideStatusLabel(guide.status)}
                </span>
                {guide.guideType && (
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {guide.guideType}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setOpenGuideId(guide.guideId)}>
                  OPEN
                </Button>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void detach(guide)}
                    disabled={busyId === guide.linkId}
                  >
                    {busyId === guide.linkId ? 'DETACHING' : 'DETACH'}
                  </Button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {canEdit && pickerOpen && (
        <div className="border-t border-grey-mid pt-2 space-y-1">
          <p className="font-mono text-2xs uppercase text-grey-light">
            ATTACH A VENUE PLAYBOOK GUIDE TO GIFT CARDS
          </p>
          {available.length === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO OTHER VENUE GUIDES TO ATTACH — CREATE ONE IN THE PLAYBOOK FIRST.
            </p>
          ) : (
            <div className="space-y-1 max-h-[220px] overflow-y-auto">
              {available.map((guide) => (
                <div
                  key={guide.id}
                  className="border border-grey-mid px-2 py-1 flex items-center justify-between gap-2"
                >
                  <span className="min-w-0 flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-xs uppercase text-white">{guide.title}</span>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {guideStatusLabel(guide.status)}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void attach(guide.id)}
                    disabled={busyId === guide.id}
                  >
                    {busyId === guide.id ? 'ATTACHING' : 'ATTACH'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {actionError && <p className="font-mono text-xs text-danger">{actionError}</p>}

      <GuidePopup
        guideId={openGuideId}
        variant="admin"
        onClose={() => setOpenGuideId(null)}
      />
    </>
  )

  if (bare) return <div className="space-y-3">{content}</div>

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      {content}
    </Panel>
  )
}
