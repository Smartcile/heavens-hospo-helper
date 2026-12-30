'use client'

// Admin panel for the per-supplier private portal link (#681). The raw link is
// only returned once by POST and kept in component state (hash-only at rest);
// after a reload the admin can preview (always) or regenerate a new link.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { SupplierPortalDashboard } from '@/components/SupplierPortalDashboard'
import type { SupplierPortalView } from '@/lib/supplier-portal'

interface Props {
  venueId: string | null | undefined
  supplierId: string
  portalEnabled: boolean
  portalSharedAt: string | null
  onChanged?: () => void
}

interface LinkResponse {
  portalUrl?: unknown
  portalEnabled?: unknown
  portalSharedAt?: unknown
}

export function SupplierPortalPanel({
  venueId,
  supplierId,
  portalEnabled,
  portalSharedAt,
  onChanged,
}: Props) {
  const [enabled, setEnabled] = useState(portalEnabled)
  const [sharedAt, setSharedAt] = useState<string | null>(portalSharedAt)
  const [canEdit, setCanEdit] = useState(true)
  const [linkUrl, setLinkUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [previewView, setPreviewView] = useState<SupplierPortalView | null>(null)

  const loadedSupplierId = useRef(supplierId)
  useEffect(() => {
    const supplierChanged = loadedSupplierId.current !== supplierId
    loadedSupplierId.current = supplierId
    setEnabled(portalEnabled)
    setSharedAt(portalSharedAt)
    if (!supplierChanged) return
    // A link kept in session state must never follow the admin to another supplier.
    setLinkUrl(null)
    setCopied(false)
    setMessage('')
    setError('')
    setCanEdit(true)
    setPreviewOpen(false)
    setPreviewLoading(false)
    setPreviewError('')
    setPreviewView(null)
  }, [supplierId, portalEnabled, portalSharedAt])

  const copyLink = useCallback(async () => {
    if (!linkUrl) return
    try {
      if (!navigator.clipboard?.writeText) throw new Error('NO CLIPBOARD')
      await navigator.clipboard.writeText(linkUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setError('COPY FAILED — SELECT THE LINK MANUALLY')
    }
  }, [linkUrl])

  async function generateLink() {
    if (!venueId || busy) return
    if (
      enabled &&
      !window.confirm(
        'REGENERATE THE SUPPLIER PORTAL LINK? THE OLD LINK WILL STOP WORKING.',
      )
    ) {
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    setCopied(false)
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}/portal-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId }),
      })
      const body = (await res.json().catch(() => null)) as (LinkResponse & { error?: unknown }) | null
      if (!res.ok) {
        if (res.status === 403) setCanEdit(false)
        setError(String(body?.error ?? 'COULD NOT CREATE THE PORTAL LINK').toUpperCase())
        return
      }
      if (typeof body?.portalUrl !== 'string' || !body.portalUrl) {
        setError('COULD NOT CREATE THE PORTAL LINK')
        return
      }
      setLinkUrl(body.portalUrl)
      setEnabled(true)
      setSharedAt(typeof body.portalSharedAt === 'string' ? body.portalSharedAt : null)
      setMessage('LINK GENERATED — COPY IT NOW, IT IS ONLY SHOWN ONCE')
      onChanged?.()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  async function revokeLink() {
    if (!venueId || busy) return
    if (!window.confirm('REVOKE THE SUPPLIER PORTAL LINK? ANYONE WITH THE LINK WILL LOSE ACCESS.')) {
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    setCopied(false)
    try {
      const params = new URLSearchParams({ venueId })
      const res = await fetch(`/api/admin/suppliers/${supplierId}/portal-link?${params.toString()}`, {
        method: 'DELETE',
      })
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null
      if (!res.ok) {
        if (res.status === 403) setCanEdit(false)
        setError(String(body?.error ?? 'COULD NOT REVOKE THE PORTAL LINK').toUpperCase())
        return
      }
      setEnabled(false)
      setSharedAt(null)
      setLinkUrl(null)
      setMessage('LINK REVOKED')
      onChanged?.()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  async function openPreview() {
    if (!venueId) return
    setPreviewOpen(true)
    setPreviewLoading(true)
    setPreviewError('')
    setPreviewView(null)
    try {
      const params = new URLSearchParams({ venueId })
      const res = await fetch(
        `/api/admin/suppliers/${supplierId}/portal-preview?${params.toString()}`,
        { cache: 'no-store' },
      )
      const body = (await res.json().catch(() => null)) as
        | (SupplierPortalView & { error?: unknown })
        | null
      if (!res.ok || !body) {
        setPreviewError(String(body?.error ?? 'COULD NOT LOAD THE PORTAL PREVIEW').toUpperCase())
        return
      }
      setPreviewView(body)
    } catch {
      setPreviewError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setPreviewLoading(false)
    }
  }

  return (
    <div className="border border-grey-mid p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            SUPPLIER PORTAL
          </h3>
          <p className="font-mono text-2xs uppercase text-grey-light">
            PRIVATE READ-ONLY DASHBOARD · NO LOGIN · LINK HASHED AT REST
          </p>
        </div>
        <span
          className={`font-mono text-xs uppercase ${
            enabled ? 'text-success' : 'text-grey-light'
          }`}
        >
          {enabled ? 'ACTIVE' : 'OFF'}
        </span>
      </div>

      <p className="font-mono text-xs uppercase text-grey-light leading-tight">
        SHARE THIS SUPPLIER&rsquo;S TERMS, SPECIAL DELIVERY DAYS, ORDERS, RECEIVED DELIVERIES AND
        DELIVERY INSTRUCTIONS — NOTHING FROM OTHER SUPPLIERS OR INTERNAL NOTES.
      </p>

      {sharedAt && (
        <p className="font-mono text-xs uppercase text-grey-light">
          LINK GENERATED {sharedAt.slice(0, 10)}
        </p>
      )}

      {linkUrl && (
        <div className="border border-grey-mid p-2 space-y-1.5">
          <p className="font-mono text-xs text-white break-all">{linkUrl}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => void copyLink()}>
              {copied ? 'COPIED' : 'COPY LINK'}
            </Button>
            <a
              href={linkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-xs uppercase border border-grey-mid px-2.5 py-1.5 text-white hover:border-white"
            >
              OPEN
            </a>
          </div>
        </div>
      )}

      {enabled && !linkUrl && (
        <p className="font-mono text-xs uppercase text-grey-light">
          REGENERATE TO COPY A NEW LINK.
        </p>
      )}

      <p className="font-mono text-xs uppercase text-warning">
        THE LINK IS SHOWN ONCE — COPY IT RIGHT AWAY.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {canEdit &&
          (enabled ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void generateLink()}
                disabled={!venueId || busy}
              >
                REGENERATE LINK
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => void revokeLink()}
                disabled={!venueId || busy}
              >
                REVOKE
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              onClick={() => void generateLink()}
              disabled={!venueId || busy}
            >
              GENERATE LINK
            </Button>
          ))}
        <Button size="sm" variant="ghost" onClick={() => void openPreview()} disabled={!venueId}>
          PREVIEW
        </Button>
      </div>

      {message && <p className="font-mono text-xs uppercase text-accent">{message}</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
      {!canEdit && (
        <p className="font-mono text-xs uppercase text-warning">
          EDIT ACCESS REQUIRED — ASK AN ADMIN TO MANAGE THE PORTAL LINK.
        </p>
      )}

      {previewOpen && (
        <Modal
          isOpen
          onClose={() => setPreviewOpen(false)}
          title="SUPPLIER PORTAL PREVIEW"
          size="xl"
        >
          <div className="p-1">
            {previewLoading && (
              <p className="font-mono text-xs uppercase text-grey-light">LOADING PREVIEW</p>
            )}
            {!previewLoading && previewError && (
              <p className="font-mono text-xs uppercase text-danger">{previewError}</p>
            )}
            {!previewLoading && previewView && (
              <SupplierPortalDashboard view={previewView} preview />
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
