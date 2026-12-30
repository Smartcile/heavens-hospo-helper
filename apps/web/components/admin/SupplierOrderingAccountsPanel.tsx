'use client'

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'

interface OrderingAccountRow {
  id: string
  supplierId: string
  label: string
  sortOrder: number
  hasUsername: boolean
  hasPassword: boolean
  /** Present only when the caller holds ops.inventory.credentials. */
  url?: string | null
  username?: string | null
  notes?: string | null
}

interface AccountListPayload {
  items: OrderingAccountRow[]
  canManage: boolean
}

interface Props {
  venueId: string | null | undefined
  supplierId: string
  onChanged?: () => void
}

const MASKED_PASSWORD = '••••••••'

export function SupplierOrderingAccountsPanel({ venueId, supplierId, onChanged }: Props) {
  const [data, setData] = useState<AccountListPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [revealedId, setRevealedId] = useState<string | null>(null)
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null)
  const [revealBusy, setRevealBusy] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<OrderingAccountRow | null>(null)
  const [formLabel, setFormLabel] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formUsername, setFormUsername] = useState('')
  const [formPassword, setFormPassword] = useState('')
  const [formNotes, setFormNotes] = useState('')
  const [formClearPassword, setFormClearPassword] = useState(false)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  const clearRevealed = useCallback(() => {
    setRevealedId(null)
    setRevealedPassword(null)
    setCopiedKey(null)
  }, [])

  const load = useCallback(async () => {
    if (!venueId || !supplierId) {
      setData(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    clearRevealed()
    try {
      const params = new URLSearchParams({ venueId, supplierId })
      const res = await fetch(`/api/admin/supplier-accounts?${params.toString()}`)
      const body = (await res.json().catch(() => null)) as
        | { items?: unknown; canManage?: unknown; error?: unknown }
        | null
      if (!res.ok) {
        setData(null)
        setError(String(body?.error ?? 'COULD NOT LOAD ORDERING ACCOUNTS').toUpperCase())
      } else if (body && Array.isArray(body.items)) {
        setData({
          items: body.items as OrderingAccountRow[],
          canManage: Boolean(body.canManage),
        })
      } else {
        setData({ items: [], canManage: false })
      }
    } catch {
      setData(null)
      setError('COULD NOT LOAD ORDERING ACCOUNTS')
    } finally {
      setLoading(false)
    }
  }, [venueId, supplierId, clearRevealed])

  useEffect(() => {
    void load()
  }, [load])

  // A password revealed for one supplier/venue must never linger when the
  // selection changes.
  useEffect(() => {
    clearRevealed()
    setData(null)
    setModalOpen(false)
    setEditing(null)
    setError('')
  }, [venueId, supplierId, clearRevealed])

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current))
      }, 1500)
    } catch {
      setError('COPY FAILED — SELECT THE TEXT MANUALLY')
    }
  }

  async function fetchPassword(account: OrderingAccountRow): Promise<string | null> {
    if (!venueId) return null
    try {
      const res = await fetch(`/api/admin/supplier-accounts/${account.id}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId }),
      })
      const body = (await res.json().catch(() => null)) as
        | { password?: unknown; error?: unknown }
        | null
      if (!res.ok || typeof body?.password !== 'string') {
        setError(String(body?.error ?? 'COULD NOT REVEAL THE PASSWORD').toUpperCase())
        return null
      }
      return body.password
    } catch {
      setError('COULD NOT REVEAL THE PASSWORD')
      return null
    }
  }

  async function toggleReveal(account: OrderingAccountRow) {
    if (revealedId === account.id) {
      setRevealedId(null)
      setRevealedPassword(null)
      return
    }
    setRevealBusy(true)
    setError('')
    const password = await fetchPassword(account)
    setRevealBusy(false)
    if (password === null) return
    setRevealedId(account.id)
    setRevealedPassword(password)
  }

  async function copyPassword(account: OrderingAccountRow) {
    setError('')
    const password = await fetchPassword(account)
    if (password === null) return
    await copyText(`password:${account.id}`, password)
  }

  async function copyUsername(account: OrderingAccountRow) {
    if (!account.username) return
    setError('')
    await copyText(`username:${account.id}`, account.username)
  }

  function openNew() {
    clearRevealed()
    setEditing(null)
    setFormLabel('')
    setFormUrl('')
    setFormUsername('')
    setFormPassword('')
    setFormNotes('')
    setFormClearPassword(false)
    setFormError('')
    setModalOpen(true)
  }

  function openEdit(account: OrderingAccountRow) {
    clearRevealed()
    setEditing(account)
    setFormLabel(account.label)
    setFormUrl(account.url ?? '')
    setFormUsername(account.username ?? '')
    setFormPassword('')
    setFormNotes(account.notes ?? '')
    setFormClearPassword(false)
    setFormError('')
    setModalOpen(true)
  }

  function closeModal() {
    clearRevealed()
    setModalOpen(false)
    setEditing(null)
    setFormError('')
  }

  async function saveAccount() {
    if (!venueId) return
    if (!formLabel.trim()) {
      setFormError('LABEL IS REQUIRED')
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const payload: Record<string, unknown> = {
        venueId,
        label: formLabel.trim(),
        url: formUrl.trim() || null,
        username: formUsername.trim() || null,
        notes: formNotes.trim() || null,
      }
      if (formPassword) payload.password = formPassword
      if (editing) {
        if (formClearPassword) payload.clearPassword = true
      } else {
        payload.supplierId = supplierId
      }
      const res = await fetch(
        editing ? `/api/admin/supplier-accounts/${editing.id}` : '/api/admin/supplier-accounts',
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null
      if (!res.ok) {
        setFormError(String(body?.error ?? 'COULD NOT SAVE THE ACCOUNT').toUpperCase())
        return
      }
      setModalOpen(false)
      setEditing(null)
      await load()
      onChanged?.()
    } catch {
      setFormError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setSaving(false)
    }
  }

  async function deleteAccount(account: OrderingAccountRow) {
    if (!venueId) return
    if (!window.confirm(`DELETE ORDERING ACCOUNT "${account.label}"?`)) return
    setError('')
    try {
      const params = new URLSearchParams({ venueId })
      const res = await fetch(
        `/api/admin/supplier-accounts/${account.id}?${params.toString()}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null
        setError(String(body?.error ?? 'COULD NOT DELETE THE ACCOUNT').toUpperCase())
        return
      }
      if (revealedId === account.id) {
        setRevealedId(null)
        setRevealedPassword(null)
      }
      await load()
      onChanged?.()
    } catch {
      setError('COULD NOT DELETE THE ACCOUNT')
    }
  }

  const canManage = data?.canManage === true
  const items = data?.items ?? []

  return (
    <div className="border border-grey-mid p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            ORDERING ACCOUNTS
          </h3>
          <p className="font-mono text-2xs uppercase text-grey-light">
            PORTAL LOGINS · PASSWORDS ENCRYPTED AT REST
          </p>
        </div>
        {canManage && (
          <Button size="sm" onClick={openNew} disabled={!venueId}>
            + ADD ACCOUNT
          </Button>
        )}
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading && (
        <p className="font-mono text-xs text-grey-light uppercase">LOADING ORDERING ACCOUNTS</p>
      )}

      {!loading && data && items.length === 0 && (
        <p className="font-mono text-xs text-grey-light uppercase">NO ORDERING ACCOUNTS</p>
      )}

      {!loading && data && items.length > 0 && !canManage && (
        <>
          <p className="font-mono text-xs uppercase text-warning">
            CREDENTIALS HIDDEN — OWNER ACCESS REQUIRED
          </p>
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {items.map((account) => (
              <div key={account.id} className="p-2.5">
                <span className="font-mono text-xs uppercase text-white">{account.label}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {!loading && canManage && items.length > 0 && (
        <div className="divide-y divide-grey-mid border border-grey-mid">
          {items.map((account) => {
            const revealed = revealedId === account.id
            const passwordKey = `password:${account.id}`
            const usernameKey = `username:${account.id}`
            return (
              <div key={account.id} className="p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono text-xs uppercase text-white">{account.label}</span>
                  <div className="flex items-center gap-1.5">
                    {account.url && (
                      <a
                        href={account.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light hover:border-white hover:text-white"
                      >
                        OPEN PORTAL
                      </a>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => openEdit(account)}>
                      EDIT
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void deleteAccount(account)}>
                      DELETE
                    </Button>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase">
                  <span className="text-grey-light">USERNAME</span>
                  {account.username ? (
                    <>
                      <span className="text-white break-all">{account.username}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copyUsername(account)}
                      >
                        {copiedKey === usernameKey ? 'COPIED' : 'COPY USERNAME'}
                      </Button>
                    </>
                  ) : (
                    <span className="text-grey-light">NOT SET</span>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase">
                  <span className="text-grey-light">PASSWORD</span>
                  {account.hasPassword ? (
                    <>
                      <span className="text-white break-all">
                        {revealed && revealedPassword !== null ? revealedPassword : MASKED_PASSWORD}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={revealBusy && !revealed}
                        onClick={() => void toggleReveal(account)}
                      >
                        {revealed ? 'HIDE' : 'REVEAL'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copyPassword(account)}
                      >
                        {copiedKey === passwordKey ? 'COPIED' : 'COPY PASSWORD'}
                      </Button>
                    </>
                  ) : (
                    <span className="text-grey-light">NOT SET</span>
                  )}
                </div>

                {account.notes && (
                  <p className="font-mono text-2xs text-grey-light break-words">{account.notes}</p>
                )}
              </div>
            )
          })}
        </div>
      )}

      {modalOpen && (
        <Modal
          isOpen
          onClose={closeModal}
          title={editing ? 'EDIT ORDERING ACCOUNT' : 'ADD ORDERING ACCOUNT'}
          size="md"
        >
          <div className="space-y-3">
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">LABEL</span>
              <input
                aria-label="LABEL"
                value={formLabel}
                onChange={(e) => setFormLabel(e.target.value.toUpperCase())}
                placeholder="E.G. BIDFOOD PORTAL"
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                PORTAL URL (OPTIONAL)
              </span>
              <input
                aria-label="URL"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                placeholder="https://PORTAL..."
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                USERNAME (OPTIONAL)
              </span>
              <input
                aria-label="USERNAME"
                value={formUsername}
                onChange={(e) => setFormUsername(e.target.value)}
                autoComplete="off"
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                PASSWORD (OPTIONAL)
              </span>
              <input
                aria-label="PASSWORD"
                type="password"
                value={formPassword}
                onChange={(e) => setFormPassword(e.target.value)}
                disabled={formClearPassword}
                autoComplete="new-password"
                placeholder={editing ? 'LEAVE BLANK TO KEEP EXISTING' : 'OPTIONAL'}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
              />
            </label>
            {editing?.hasPassword && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={formClearPassword}
                  onChange={(e) => {
                    setFormClearPassword(e.target.checked)
                    if (e.target.checked) setFormPassword('')
                  }}
                  className="accent-white"
                />
                <span className="font-mono text-2xs uppercase text-grey-light">CLEAR PASSWORD</span>
              </label>
            )}
            <label className="block">
              <span className="font-mono text-xs uppercase text-grey-light block mb-1">
                NOTES (OPTIONAL)
              </span>
              <textarea
                aria-label="NOTES"
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
            </label>

            {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}

            <div className="border-t border-grey-mid pt-3 flex items-center gap-2">
              <Button onClick={() => void saveAccount()} disabled={saving || !venueId}>
                {saving ? 'SAVING...' : 'SAVE ACCOUNT'}
              </Button>
              <Button variant="ghost" size="sm" onClick={closeModal}>
                CANCEL
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
