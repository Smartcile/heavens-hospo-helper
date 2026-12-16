'use client'

// BEO panel for one iVvy booking (#233). Opened from a booking's calendar
// detail. Cached documents open in the in-app viewer; IMPORT TO BEO PLANNER is
// the ONLY path that creates an Event and it always asks where first.

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { inlinePdfUrl } from '@/lib/pdf-actions'

interface BeoView {
  id: string
  beoNumber: string
  beoType: string | null
  templateName: string | null
  status: number | null
  statusLabel: string | null
  version: string | null
  filename: string
  downloadedAt: string | null
}

interface PanelData {
  booking: {
    id: number
    name: string
    code: string | null
    status: string | null
    contact: string | null
    pax: number | null
    date: string
    startTime: string | null
    endTime: string | null
    areaName: string | null
    beoNumbers: string[]
  }
  beos: BeoView[]
  importedEventId: string | null
  /** True when the booking is only visible through a shared-in room (#456). */
  sharedRoom?: boolean
  canImport: boolean
  canRefresh: boolean
  refreshErrors?: string[]
}

export function IvvyBeoPanel({
  role,
  venueId,
  bookingId,
  onClose,
}: {
  role: string
  venueId: string
  bookingId: number
  onClose: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [data, setData] = useState<PanelData | null>(null)
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [venues, setVenues] = useState<Array<{ id: string; name: string }>>([])
  const [destination, setDestination] = useState(venueId)
  const [importing, setImporting] = useState(false)
  const [importMessage, setImportMessage] = useState('')

  const load = useCallback(
    async (refresh = false) => {
      setLoading(!refresh)
      setRefreshing(refresh)
      setError('')
      const params = new URLSearchParams({
        bookingId: String(bookingId),
        venueId,
      })
      if (refresh) params.set('refresh', '1')
      const res = await fetch(`/api/admin/ivvy/beos?${params.toString()}`)
      const body = (await res.json().catch(() => ({}))) as PanelData & { error?: string }
      setLoading(false)
      setRefreshing(false)
      if (!res.ok) {
        setError(body.error ?? 'COULD NOT LOAD THE BEO')
        return
      }
      setData(body)
      if (body.refreshErrors?.length) setError(body.refreshErrors.join(' · '))
    },
    [bookingId, venueId],
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    fetch('/api/admin/venues')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: Array<{ id: string; name: string }>) => {
        setVenues(rows.map((v) => ({ id: v.id, name: v.name })))
      })
      .catch(() => setVenues([]))
  }, [])

  async function doImport() {
    setImporting(true)
    setImportMessage('')
    const res = await fetch('/api/admin/ivvy/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId, venueId: destination }),
    })
    const body = (await res.json().catch(() => ({}))) as {
      error?: string
      created?: boolean
      eventId?: string
      pdfAttached?: boolean
    }
    setImporting(false)
    if (!res.ok) {
      setImportMessage(body.error ?? 'IMPORT FAILED')
      return
    }
    setImportMessage(
      `${body.created ? 'CREATED' : 'UPDATED'} IN THE BEO PLANNER${body.pdfAttached ? ' · PDF ATTACHED' : ''}`,
    )
    setData((prev) => (prev ? { ...prev, importedEventId: body.eventId ?? prev.importedEventId } : prev))
    setImportOpen(false)
  }

  const booking = data?.booking
  return (
    <>
      <Modal isOpen onClose={onClose} title={`BEO — ${booking?.name ?? 'LOADING'}`} size="lg">
        <div className="space-y-4" data-testid="ivvy-beo-panel">
          {loading ? (
            <p className="font-mono text-xs text-grey-light">LOADING</p>
          ) : error ? (
            <p className="font-mono text-xs text-danger">{error}</p>
          ) : null}

          {data?.sharedRoom && (
            <p className="border border-grey-mid p-2 font-mono text-2xs uppercase text-info">
              SHARED ROOM — SHOWING THE OWNER&apos;S CACHED BEOs READ-ONLY. CONTACT DETAILS ARE
              HIDDEN AND REFRESHING FROM IVVY IS DISABLED. IMPORTING CREATES AN EVENT ON THIS
              VENUE&apos;S PLANNER.
            </p>
          )}

          {booking && (
            <div className="grid grid-cols-2 gap-2 border border-grey-mid p-3 md:grid-cols-4">
              <div>
                <div className="font-mono text-2xs uppercase text-grey-light">BOOKING</div>
                <div className="font-mono text-xs text-white">{booking.code ?? booking.id}</div>
              </div>
              <div>
                <div className="font-mono text-2xs uppercase text-grey-light">STATUS</div>
                <div className="font-mono text-xs text-white">{booking.status ?? '—'}</div>
              </div>
              <div>
                <div className="font-mono text-2xs uppercase text-grey-light">DATE</div>
                <div className="font-mono text-xs text-white">
                  {booking.date} {booking.startTime ?? ''}
                  {booking.endTime ? `–${booking.endTime}` : ''}
                </div>
              </div>
              <div>
                <div className="font-mono text-2xs uppercase text-grey-light">PAX</div>
                <div className="font-mono text-xs text-white">{booking.pax ?? '—'}</div>
              </div>
              <div className="col-span-2 md:col-span-4">
                <div className="font-mono text-2xs uppercase text-grey-light">CONTACT · ROOM</div>
                <div className="font-mono text-xs text-white">
                  {[booking.contact, booking.areaName].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">DOCUMENTS</h3>
            {data?.canRefresh && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => load(true)}
                loading={refreshing}
              >
                REFRESH FROM IVVY
              </Button>
            )}
          </div>

          {!data || data.beos.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">
              NO BEO PDF YET. IVVY MAY STILL BE BUILDING IT — REFRESH LATER.
            </p>
          ) : (
            <div className="divide-y divide-grey-mid border border-grey-mid">
              {data.beos.map((beo) => {
                const downloadUrl = `/api/admin/ivvy/beos/${beo.id}/pdf`
                return (
                  <div key={beo.id} className="flex flex-wrap items-center gap-2 p-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs text-white">
                        {beo.beoNumber}
                        {beo.beoType ? ` · ${beo.beoType}` : ''}
                        {beo.statusLabel ? ` · ${beo.statusLabel}` : ''}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {beo.templateName ?? 'BEO'}
                        {beo.version ? ` · V${beo.version}` : ''}
                        {beo.downloadedAt ? ` · ${beo.downloadedAt.slice(0, 10)}` : ''}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setPdfTarget({
                          url: inlinePdfUrl(`${downloadUrl}?v=${encodeURIComponent(beo.version ?? beo.downloadedAt ?? beo.id)}`),
                          downloadUrl,
                          filename: beo.filename,
                          title: `BEO ${beo.beoNumber}`,
                        })
                      }
                    >
                      OPEN PDF
                    </Button>
                  </div>
                )
              })}
            </div>
          )}

          {data?.canImport && (
            <div className="border-t border-grey-mid pt-3 space-y-3">
              {!importOpen ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm" onClick={() => setImportOpen(true)}>
                    IMPORT TO BEO PLANNER
                  </Button>
                  {data.importedEventId && (
                    <span className="font-mono text-2xs uppercase text-success">
                      ALREADY IN THIS VENUE&apos;S PLANNER — RE-IMPORT UPDATES IT
                    </span>
                  )}
                  {importMessage && (
                    <span className="font-mono text-2xs uppercase text-success">{importMessage}</span>
                  )}
                </div>
              ) : (
                <div className="space-y-2" data-testid="ivvy-import-form">
                  <p className="font-mono text-xs uppercase text-grey-light">
                    CHOOSE THE DESTINATION VENUE — ONE EVENT PER BOOKING PER VENUE.
                  </p>
                  {role === 'ADMIN' ? (
                    <Select
                      label="Destination venue"
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      options={venues.map((v) => ({ value: v.id, label: v.name }))}
                    />
                  ) : (
                    <div>
                      <div className="mb-1 font-mono text-xs uppercase text-grey-light">Destination venue</div>
                      <div className="border border-grey-mid bg-black px-2 py-1.5 font-mono text-xs text-white">
                        {venues.find((v) => v.id === venueId)?.name ?? 'THIS VENUE'}
                      </div>
                    </div>
                  )}
                  {importMessage && <p className="font-mono text-xs text-danger">{importMessage}</p>}
                  <div className="flex gap-2">
                    <Button size="sm" onClick={doImport} loading={importing}>
                      IMPORT
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setImportOpen(false)}>
                      CANCEL
                    </Button>
                  </div>
                </div>
              )}
              {data.importedEventId && !importOpen && (
                <a
                  href="/admin/events?tab=events"
                  className="inline-block border border-grey-mid px-3 py-1.5 font-mono text-2xs uppercase tracking-wider text-white hover:border-white"
                >
                  OPEN BEO PLANNER →
                </a>
              )}
            </div>
          )}
        </div>
      </Modal>
      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
    </>
  )
}
