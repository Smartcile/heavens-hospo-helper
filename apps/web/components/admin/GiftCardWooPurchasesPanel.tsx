'use client'

// WooCommerce gift-card purchases (#609, phase 2 of #605).
//
// The WordPress plugin pushes paid/unpaid gift-card orders to the app
// (`POST /api/public/woocommerce/gift-card-orders`). Staff issue a premade
// card from a PAID pending purchase (one card for the summed gift lines), or
// VOID it. SwiftPOS controls the credit (Q1=B): an issued card shows the
// expected face amount and AWAITING SWIFT POS CREDIT until the existing
// SwiftPOS activity sync records a balance snapshot on it (SWIFT POS
// CONFIRMED), and HHH card actions stay blocked for Woo-linked cards.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'

interface WooCardState {
  creditState: string
  awaitingSwiftPosCredit: boolean
  swiftPosConfirmed: boolean
  blocked: boolean
  expectedAmount: number
  swiftPosBalance: number | null
  drift: boolean
  label: string
  detail: string
  badge: string
  warning: string | null
}

interface WooPurchaseRow {
  id: string
  wooOrderId: string
  orderNumber: string | null
  status: string
  paid: boolean
  paidAt: string | null
  customerName: string | null
  customerEmail: string | null
  message: string | null
  amount: number
  refundedTotal: number
  currency: string | null
  warning: string | null
  giftCardId: string | null
  issuedAt: string | null
  cancelledAt: string | null
  voidedAt: string | null
  createdAt: string | null
  updatedAt: string | null
  card: {
    id: string
    number: string
    status: string
    amount: number
    redeemedAmount: number | null
  } | null
  wooCreditState: WooCardState | null
}

interface PurchasesPayload {
  venueId: string
  purchases: WooPurchaseRow[]
  canIssue: boolean
  canVoid: boolean
}

function money(value: number): string {
  const abs = Math.abs(Number(value) || 0).toFixed(2)
  return Number(value) < 0 ? `-$${abs}` : `$${abs}`
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString()
}

function statusLabel(row: WooPurchaseRow): string {
  if (row.status === 'PENDING') return row.paid ? 'PAID — READY TO ISSUE' : 'UNPAID'
  if (row.status === 'ISSUED') return row.wooCreditState?.label ?? 'ISSUED — AWAITING SWIFT POS CREDIT'
  return row.status
}

function statusClass(row: WooPurchaseRow): string {
  if (row.status === 'ISSUED') {
    return row.wooCreditState?.swiftPosConfirmed
      ? 'border-success text-success'
      : 'border-warning text-warning'
  }
  if (row.status === 'PENDING') {
    return row.paid ? 'border-info text-info' : 'border-grey-mid text-grey-light'
  }
  if (row.status === 'VOIDED') return 'border-danger text-danger'
  return 'border-grey-mid text-grey-light'
}

export function GiftCardWooPurchasesPanel({
  venueId,
  bare,
  onChanged,
}: {
  venueId: string
  bare?: boolean
  onChanged?: () => void
}) {
  return (
    <GiftCardWooPurchasesPanelForVenue
      key={venueId}
      venueId={venueId}
      bare={bare}
      onChanged={onChanged}
    />
  )
}

function GiftCardWooPurchasesPanelForVenue({
  venueId,
  bare = false,
  onChanged,
}: {
  venueId: string
  bare?: boolean
  onChanged?: () => void
}) {
  const [rows, setRows] = useState<WooPurchaseRow[]>([])
  const [canIssue, setCanIssue] = useState(false)
  const [canVoid, setCanVoid] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/purchases?venueId=${encodeURIComponent(venueId)}`,
      )
      const body = (await res.json().catch(() => null)) as
        | Partial<PurchasesPayload>
        | { error?: string }
        | null
      if (!res.ok) {
        setError(
          (body as { error?: string } | null)?.error ??
            `COULD NOT LOAD WOO PURCHASES (${res.status})`,
        )
        return
      }
      const payload = (body ?? {}) as Partial<PurchasesPayload>
      setRows(Array.isArray(payload.purchases) ? payload.purchases : [])
      setCanIssue(payload.canIssue === true)
      setCanVoid(payload.canVoid === true)
      setLoaded(true)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function issue(row: WooPurchaseRow) {
    if (!canIssue || savingId) return
    if (!row.paid) {
      setError('PURCHASE IS UNPAID — ISSUE ONLY WHEN PAID')
      return
    }
    setSavingId(row.id)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/purchases/${encodeURIComponent(row.id)}/issue?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId }),
        },
      )
      const body = (await res.json().catch(() => null)) as
        | { card?: { number?: string } | null; error?: string; alreadyIssued?: boolean }
        | null
      if (!res.ok) {
        setError(body?.error ?? `ISSUE FAILED (${res.status})`)
        return
      }
      const number = body?.card?.number
      setNotice(
        number
          ? `CARD #${number} ISSUED — AWAITING SWIFT POS CREDIT`
          : 'CARD ISSUED — AWAITING SWIFT POS CREDIT',
      )
      await load()
      onChanged?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSavingId(null)
    }
  }

  async function voidPurchase(row: WooPurchaseRow) {
    if (!canVoid || savingId) return
    const label = row.orderNumber || `#${row.wooOrderId}`
    const warning =
      row.status === 'PENDING'
        ? `CANCEL THIS PENDING WOO PURCHASE (ORDER ${label})?\n\nNO CARD NUMBER IS CONSUMED.`
        : `VOID THE CARD LINKED TO WOO ORDER ${label}?\n\nTHE CARD NUMBER IS RETIRED AND HISTORY IS KEPT. REMOVE/ADJUST ANY CREDIT LOADED IN SWIFT POS MANUALLY.`
    if (!window.confirm(warning)) return
    setSavingId(row.id)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/purchases/${encodeURIComponent(row.id)}/void?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId }),
        },
      )
      const body = (await res.json().catch(() => null)) as
        | { purchase?: { status?: string }; error?: string }
        | null
      if (!res.ok) {
        setError(body?.error ?? `VOID FAILED (${res.status})`)
        return
      }
      setNotice(
        body?.purchase?.status === 'CANCELLED' ? 'PURCHASE CANCELLED' : 'CARD VOIDED',
      )
      await load()
      onChanged?.()
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setSavingId(null)
    }
  }

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            WOO PURCHASES
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light leading-relaxed">
            GIFT-CARD ORDERS PUSHED BY THE WORDPRESS PLUGIN. ISSUE A PREMADE CARD ONCE PAID;
            SWIFT POS CONTROLS THE CREDIT — THE CARD SHOWS THE EXPECTED FACE VALUE AND AWAITS
            SWIFT POS CREDIT UNTIL THE ACTIVITY SYNC CONFIRMS THE BALANCE. REFUND/CANCEL VOIDS
            AN ISSUED CARD (NUMBER RETIRED).
          </p>
        </div>
        {loaded && (
          <span className="font-mono text-2xs uppercase border border-grey-mid text-grey-light px-1.5 py-0.5">
            {rows.length} PURCHASE{rows.length === 1 ? '' : 'S'}
          </span>
        )}
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {notice && <p className="font-mono text-xs text-success">{notice}</p>}
      {loading && !loaded && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}
      {loaded && rows.length === 0 && (
        <p className="font-mono text-xs text-grey-light">
          NO WOOCOMMERCE GIFT-CARD PURCHASES YET — THE PLUGIN PUSHES ORDERS IN THE LINKED
          GIFT-CARD CATEGORY.
        </p>
      )}

      <div className="space-y-2">
        {rows.map((row) => {
          const busy = savingId === row.id
          const orderRef = row.orderNumber
            ? `#${row.orderNumber}`
            : `#${row.wooOrderId}`
          const state = row.wooCreditState
          return (
            <Panel
              key={row.id}
              variant="outline"
              padding="md"
              className="space-y-2"
              data-testid={`woo-purchase-${row.id}`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono text-xs text-white">
                  WOO ORDER {orderRef}
                  {row.card && (
                    <span className="ml-2 text-info">CARD #{row.card.number}</span>
                  )}
                </span>
                <span
                  className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusClass(row)}`}
                >
                  {statusLabel(row)}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap font-mono text-xs">
                <span className="text-white">EXPECTED {money(row.amount)}</span>
                {row.refundedTotal > 0 && (
                  <span className="text-warning">REFUNDED {money(row.refundedTotal)}</span>
                )}
                {row.card && (
                  <span className="text-grey-light uppercase">
                    CARD {row.card.status}
                    {row.card.redeemedAmount ? ` · REDEEMED ${money(row.card.redeemedAmount)}` : ''}
                  </span>
                )}
                {state && <span className="text-grey-light uppercase">{state.detail}</span>}
              </div>

              <div className="font-mono text-2xs uppercase text-grey-light space-y-0.5">
                <div>
                  {row.customerName || 'NO CUSTOMER NAME'}
                  {row.customerEmail ? ` · ${row.customerEmail}` : ''}
                </div>
                {row.message && <div className="font-sans normal-case text-grey-light">“{row.message}”</div>}
                <div>
                  PAID {row.paid ? fmt(row.paidAt) : 'NO'}
                  {row.issuedAt ? ` · ISSUED ${fmt(row.issuedAt)}` : ''}
                  {row.cancelledAt ? ` · CANCELLED ${fmt(row.cancelledAt)}` : ''}
                  {row.voidedAt ? ` · VOIDED ${fmt(row.voidedAt)}` : ''}
                </div>
              </div>

              {row.warning && (
                <p className="font-mono text-2xs uppercase text-warning">{row.warning}</p>
              )}

              <div className="border-t border-grey-mid pt-2 flex items-center gap-2 flex-wrap">
                {row.status === 'PENDING' && (
                  <Button
                    size="sm"
                    onClick={() => void issue(row)}
                    disabled={!canIssue || !row.paid || busy}
                    title={
                      !canIssue
                        ? 'ISSUING NEEDS THE GIFT CARDS ISSUE GRANT'
                        : !row.paid
                          ? 'PURCHASE IS UNPAID'
                          : 'ISSUE THE NEXT PREMADE CARD FOR THIS PURCHASE'
                    }
                  >
                    {busy ? 'WORKING' : 'ISSUE'}
                  </Button>
                )}
                {(row.status === 'PENDING' || row.status === 'ISSUED') && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void voidPurchase(row)}
                    disabled={!canVoid || busy}
                    title={
                      !canVoid
                        ? 'VOIDING NEEDS THE GIFT CARDS REDEEM GRANT'
                        : row.status === 'PENDING'
                          ? 'CANCEL THIS PENDING PURCHASE — NO NUMBER CONSUMED'
                          : 'VOID THE LINKED CARD — NUMBER RETIRED'
                    }
                  >
                    {busy ? 'WORKING' : 'VOID'}
                  </Button>
                )}
                {row.status === 'ISSUED' && !row.card && (
                  <span className="font-mono text-2xs uppercase text-warning">
                    LINKED CARD MISSING OR DELETED
                  </span>
                )}
                {row.status === 'ISSUED' && !state?.blocked && row.card && (
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    CARD VOIDED
                  </span>
                )}
              </div>
            </Panel>
          )
        })}
      </div>
    </>
  )

  if (bare) return <div className="space-y-3">{content}</div>

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      {content}
    </Panel>
  )
}
