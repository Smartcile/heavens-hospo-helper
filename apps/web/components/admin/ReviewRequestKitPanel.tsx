'use client'

import { useEffect, useMemo, useState } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Panel } from '@/components/ui/Panel'
import { buildReviewKitEmailCopy } from '@/lib/review-requests'

interface ReviewKitQrResponse {
  venueId?: string
  url?: string
  qrDataUrl?: string
  error?: string
}

function slugifyVenueName(value: string): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'venue'
}

function copyToClipboard(text: string): Promise<void> {
  const promise = navigator.clipboard?.writeText?.(text)
  if (promise && typeof promise.then === 'function') return promise
  return Promise.reject(new Error('CLIPBOARD UNAVAILABLE'))
}

/**
 * Read-only Google review quick-share kit (#616) mounted at the top of the
 * Feedback REQUESTS tab: a server-rendered QR of the venue's Google review
 * URL (large display + PNG download + copy link) and a copyable neutral email
 * template. Never creates or sends a tracked ReviewRequest.
 */
export function ReviewRequestKitPanel({
  venueId,
  venueName,
  googleReviewUrl,
  loading = false,
}: {
  venueId: string
  venueName?: string | null
  googleReviewUrl?: string | null
  loading?: boolean
}) {
  const singleVenue = Boolean(venueId && venueId !== 'all')
  const reviewUrl = googleReviewUrl?.trim() ?? ''
  const venueLabel = venueName?.trim() || venueId || 'VENUE'

  const [qrDataUrl, setQrDataUrl] = useState('')
  const [qrLoading, setQrLoading] = useState(false)
  const [qrError, setQrError] = useState('')
  const [largeOpen, setLargeOpen] = useState(false)
  const [copyNotice, setCopyNotice] = useState('')
  const [copyError, setCopyError] = useState('')

  const emailCopy = useMemo(
    () => buildReviewKitEmailCopy({ venueName: venueLabel, reviewUrl }),
    [venueLabel, reviewUrl],
  )
  const downloadName = `${slugifyVenueName(venueLabel)}-google-review-qr.png`

  useEffect(() => {
    setCopyNotice('')
    setCopyError('')
    if (!singleVenue || loading || !reviewUrl) {
      setQrDataUrl('')
      setQrLoading(false)
      setQrError('')
      setLargeOpen(false)
      return
    }
    let cancelled = false
    setQrDataUrl('')
    setQrError('')
    setQrLoading(true)
    fetch(`/api/admin/feedback/review-request-qr?venueId=${encodeURIComponent(venueId)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as ReviewKitQrResponse
        if (!res.ok) throw new Error(data.error || 'COULD NOT LOAD REVIEW KIT QR CODE')
        if (!data.qrDataUrl) throw new Error('COULD NOT LOAD REVIEW KIT QR CODE')
        return data
      })
      .then((data) => {
        if (cancelled) return
        setQrDataUrl(data.qrDataUrl ?? '')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setQrError(
          err instanceof Error && err.message ? err.message : 'COULD NOT CONNECT - TRY AGAIN',
        )
      })
      .finally(() => {
        if (!cancelled) setQrLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [singleVenue, loading, venueId, reviewUrl])

  async function copyValue(value: string) {
    setCopyNotice('')
    setCopyError('')
    try {
      await copyToClipboard(value)
      setCopyNotice('COPIED')
    } catch {
      setCopyError('COULD NOT COPY - SELECT THE TEXT MANUALLY')
    }
  }

  function downloadPng() {
    if (!qrDataUrl) return
    const anchor = document.createElement('a')
    anchor.href = qrDataUrl
    anchor.download = downloadName
    anchor.click()
  }

  return (
    <Panel padding="lg" className="space-y-3" data-testid="review-request-kit-panel">
      <div>
        <h3 className="font-mono text-sm uppercase tracking-widest text-white">REVIEW KIT</h3>
        <p className="font-mono text-2xs uppercase text-grey-light">
          QUICK SHARE FOR IN-PERSON OR EMAIL - NEUTRAL COPY ONLY, NO REVIEW GATING OR
          INCENTIVE-CONDITIONAL WORDING. DOES NOT CREATE OR SEND A TRACKED REQUEST.
        </p>
      </div>

      {!singleVenue ? (
        <p
          data-testid="review-kit-select-venue"
          className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning"
        >
          SELECT A SINGLE VENUE IN THE LEFT PANEL TO USE THE REVIEW KIT. AGGREGATE VIEW IS READ-ONLY.
        </p>
      ) : loading ? (
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">
          LOADING REVIEW KIT
        </p>
      ) : !reviewUrl ? (
        <div
          data-testid="review-kit-url-missing"
          className="border border-warning px-3 py-2 space-y-1.5"
        >
          <p className="font-mono text-xs uppercase text-warning">GOOGLE REVIEW URL NOT SET</p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ADD THE VENUE&apos;S GOOGLE REVIEW URL IN SETTINGS - GENERAL - REVIEW REQUESTS TO
            GENERATE THE QR CODE AND EMAIL TEMPLATE.
          </p>
          <Link
            href="/admin/settings?tab=general"
            className="inline-block font-mono text-2xs uppercase text-white underline hover:text-grey-light"
          >
            OPEN SETTINGS - GENERAL - REVIEW REQUESTS
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {copyError && (
            <p
              role="alert"
              data-testid="review-kit-copy-error"
              className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger"
            >
              {copyError}
            </p>
          )}
          {copyNotice && (
            <p
              role="status"
              data-testid="review-kit-copy-notice"
              className="font-mono text-xs uppercase border border-success px-3 py-2 text-success"
            >
              {copyNotice}
            </p>
          )}

          <Panel variant="outline" padding="md" className="space-y-3" data-testid="review-kit-qr">
            {qrError && (
              <p
                role="alert"
                data-testid="review-kit-qr-error"
                className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger"
              >
                {qrError}
              </p>
            )}
            <div className="flex flex-wrap items-start gap-4">
              <div
                className="bg-white p-3 border border-grey-mid"
                data-testid="review-kit-qr-card"
              >
                {qrDataUrl ? (
                  <Image
                    src={qrDataUrl}
                    alt={`GOOGLE REVIEW QR CODE FOR ${venueLabel}`}
                    width={200}
                    height={200}
                  />
                ) : (
                  <div className="w-[200px] h-[200px] flex items-center justify-center p-2">
                    <span className="font-mono text-2xs uppercase text-black text-center">
                      {qrLoading ? 'GENERATING QR CODE' : 'QR CODE NOT AVAILABLE'}
                    </span>
                  </div>
                )}
              </div>
              <div className="space-y-2 min-w-0 flex-1">
                <div>
                  <p className="font-mono text-xs uppercase text-white">{venueLabel}</p>
                  <p
                    data-testid="review-kit-url"
                    className="font-mono text-2xs uppercase text-grey-light break-all"
                  >
                    {reviewUrl}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => setLargeOpen(true)}
                    disabled={!qrDataUrl}
                  >
                    DISPLAY LARGE
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={downloadPng}
                    disabled={!qrDataUrl}
                  >
                    DOWNLOAD PNG
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void copyValue(reviewUrl)}
                  >
                    COPY LINK
                  </Button>
                </div>
              </div>
            </div>
          </Panel>

          <Panel variant="outline" padding="md" className="space-y-3" data-testid="review-kit-email">
            <div>
              <p className="font-mono text-2xs uppercase text-grey-light">COPYABLE EMAIL TEMPLATE</p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                SEND IT YOURSELF FROM YOUR OWN EMAIL - THIS KIT DOES NOT LOG OR SEND A REQUEST.
              </p>
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-2xs uppercase text-grey-light">SUBJECT</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyValue(emailCopy.subject)}
                >
                  COPY SUBJECT
                </Button>
              </div>
              <p
                data-testid="review-kit-email-subject"
                className="font-mono text-xs text-white"
              >
                {emailCopy.subject}
              </p>
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-2xs uppercase text-grey-light">BODY</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyValue(emailCopy.body)}
                >
                  COPY BODY
                </Button>
              </div>
              <p
                data-testid="review-kit-email-body"
                className="font-mono text-xs text-grey-light whitespace-pre-wrap"
              >
                {emailCopy.body}
              </p>
            </div>
          </Panel>
        </div>
      )}

      <Modal
        isOpen={largeOpen}
        onClose={() => setLargeOpen(false)}
        title={`GOOGLE REVIEW - ${venueLabel}`}
        size="full"
      >
        <div
          className="flex flex-col items-center justify-center gap-4 min-h-full"
          data-testid="review-kit-large-display"
        >
          <div className="bg-white p-4">
            {qrDataUrl && (
              <Image
                src={qrDataUrl}
                alt="LARGE GOOGLE REVIEW QR CODE"
                width={560}
                height={560}
              />
            )}
          </div>
          <p className="font-mono text-sm uppercase text-white text-center">{venueLabel}</p>
          <p className="font-mono text-xs text-grey-light text-center break-all max-w-2xl">
            {reviewUrl}
          </p>
          <div className="flex flex-wrap gap-2 justify-center">
            <Button onClick={downloadPng} disabled={!qrDataUrl}>
              DOWNLOAD PNG
            </Button>
            <Button variant="ghost" onClick={() => setLargeOpen(false)}>
              CLOSE
            </Button>
          </div>
        </div>
      </Modal>
    </Panel>
  )
}
