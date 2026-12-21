'use client'

// Read-only SwiftPOS gift-card/member link panel (#540 Phase 1).
//
// Proxies GET /api/admin/customer-memberships/gift-cards/pos-link and shows
// each card's link state (LINKED / NOT IN SWIFT POS / NOT CONNECTED), the POS
// Membership_Type + description (+ Membership_Group) and the last-known
// points balance and Account_Balance. SwiftPOS is authoritative; there are no
// write/top-up controls here. Either balance field shows "NOT PROVIDED" when
// the paired SwiftDOSnet#85 / #91 field is absent (older build) or returns no
// value.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import type {
  GiftCardPosLinkReport,
  GiftCardPosLinkRow,
} from '@/lib/swiftpos-members'

const LINK_LABELS: Record<GiftCardPosLinkRow['linkState'], string> = {
  LINKED: 'LINKED',
  NOT_IN_SWIFT_POS: 'NOT IN SWIFT POS',
  NOT_CONNECTED: 'NOT CONNECTED',
}

const LINK_CLASSES: Record<GiftCardPosLinkRow['linkState'], string> = {
  LINKED: 'border-success text-success',
  NOT_IN_SWIFT_POS: 'border-warning text-warning',
  NOT_CONNECTED: 'border-grey-mid text-grey-light',
}

const STATE_LABELS: Record<GiftCardPosLinkReport['state'], string> = {
  OK: 'CONNECTED',
  NOT_CONNECTED: 'NOT CONNECTED',
  AUTH_FAILED: 'AUTH FAILED',
  NOT_AVAILABLE: 'NOT AVAILABLE',
  IDENTITY_BLOCKED: 'IDENTITY BLOCKED',
  UNAVAILABLE: 'UNAVAILABLE',
}

function fmtMoney(value: number): string {
  const amount = Math.abs(value).toFixed(2)
  return value < 0 ? `-$${amount}` : `$${amount}`
}

function fmtCheckedAt(value: string | null): string {
  if (!value) return 'NO POS CHECK PERFORMED'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function Flag({ label }: { label: string }) {
  return (
    <span className="font-mono text-2xs uppercase border border-danger text-danger px-1 py-0.5">
      {label}
    </span>
  )
}

function SummaryChip({ label, value }: { label: string; value: number }) {
  return (
    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
      {`${label}: ${value}`}
    </span>
  )
}

function ReportView({ report }: { report: GiftCardPosLinkReport }) {
  const { summary } = report
  const stateOk = report.state === 'OK'

  return (
    <div className="space-y-3">
      {!stateOk && (
        <div className="border border-warning px-2 py-1.5 space-y-0.5">
          <p className="font-mono text-xs uppercase text-warning">
            {`SWIFT POS: ${STATE_LABELS[report.state] ?? report.state}`}
          </p>
          {report.error && <p className="font-mono text-xs text-grey-light">{report.error}</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <SummaryChip label="CARDS" value={summary.cards} />
        <SummaryChip label="MATCHED" value={summary.matched} />
        <SummaryChip label="UNMATCHED" value={summary.unmatched} />
        <SummaryChip label="NOT CONNECTED" value={summary.notConnected} />
        <SummaryChip label="POS MEMBERS" value={summary.posMembers} />
        <SummaryChip label="POS MATCHED" value={summary.posMembersMatched} />
        <SummaryChip label="POS UNMATCHED" value={summary.posMembersUnmatched} />
        {summary.categoryMismatch > 0 && (
          <SummaryChip label="CATEGORY MISMATCH" value={summary.categoryMismatch} />
        )}
        {summary.statusMismatch > 0 && (
          <SummaryChip label="STATUS MISMATCH" value={summary.statusMismatch} />
        )}
        {summary.ambiguous > 0 && <SummaryChip label="AMBIGUOUS" value={summary.ambiguous} />}
      </div>

      <p className="font-mono text-2xs uppercase text-grey-light">
        {`CHECKED: ${fmtCheckedAt(report.fetchedAt)}${report.cached ? ' (CACHED)' : ''}`}
      </p>

      {report.cardsTruncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          CARDS TRUNCATED — ONLY THE 2,000 HIGHEST-NUMBERED CARDS WERE CHECKED
        </p>
      )}

      {stateOk && summary.posMembers > 0 && !summary.balanceProvided && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          {summary.balanceFieldPresent
            ? 'ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET RETURNED NULL (#85)'
            : 'ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#85) PENDING'}
        </p>
      )}

      {stateOk && summary.posMembers > 0 && !summary.pointsProvided && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          {summary.pointsFieldPresent
            ? 'POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET RETURNED NULL (#91)'
            : 'POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#91) PENDING'}
        </p>
      )}

      {report.cards.length === 0 ? (
        <p className="font-mono text-xs text-grey-light px-1 py-2">
          NO GIFT CARDS TO LINK — CREATE OR ISSUE A GIFT CARD FIRST.
        </p>
      ) : (
        <div className="space-y-1 max-h-[420px] overflow-y-auto">
          {report.cards.map((row) => (
            <div key={row.cardId} className="border border-grey-mid px-2 py-1.5 space-y-1">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono text-xs text-white">{row.number}</span>
                <span className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-mono text-2xs uppercase text-grey-light">{row.status}</span>
                  <span
                    className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${LINK_CLASSES[row.linkState]}`}
                  >
                    {LINK_LABELS[row.linkState]}
                  </span>
                </span>
              </div>

              {row.linkState === 'LINKED' && row.member && row.category && (
                <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-2xs uppercase text-grey-light">
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span>{`CATEGORY: ${row.category.type.label}`}</span>
                    <span>{`GROUP: ${row.category.group.label}`}</span>
                  </span>
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span>
                      {`POINTS BALANCE: ${
                        row.member.pointsBalance === null
                          ? 'NOT PROVIDED'
                          : fmtMoney(row.member.pointsBalance)
                      }`}
                    </span>
                    <span>
                      {`ACCOUNT BALANCE: ${
                        row.member.accountBalance === null
                          ? 'NOT PROVIDED'
                          : fmtMoney(row.member.accountBalance)
                      }`}
                    </span>
                  </span>
                </div>
              )}

              {(row.categoryMismatch ||
                row.statusMismatch ||
                row.membershipNumberMismatch ||
                row.ambiguous) && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {row.categoryMismatch && <Flag label="CATEGORY MISMATCH" />}
                  {row.statusMismatch && <Flag label="STATUS MISMATCH" />}
                  {row.membershipNumberMismatch && <Flag label="MEMBER # MISMATCH" />}
                  {row.ambiguous && <Flag label="AMBIGUOUS" />}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function GiftCardPosLinkPanel({ venueId }: { venueId: string }) {
  // Remount per venue so a previous venue's report/error can never render
  // beside the next venue's loading or error state.
  return <GiftCardPosLinkPanelForVenue key={venueId} venueId={venueId} />
}

function GiftCardPosLinkPanelForVenue({ venueId }: { venueId: string }) {
  const [report, setReport] = useState<GiftCardPosLinkReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const requestSeq = useRef(0)

  const load = useCallback(
    async (force = false) => {
      const seq = ++requestSeq.current
      if (force) setRefreshing(true)
      else setLoading(true)
      setError('')
      try {
        const params = new URLSearchParams({ venueId })
        if (force) params.set('refresh', '1')
        const res = await fetch(
          `/api/admin/customer-memberships/gift-cards/pos-link?${params.toString()}`,
        )
        const body = (await res.json().catch(() => null)) as
          | (GiftCardPosLinkReport & { error?: string })
          | null
        if (seq !== requestSeq.current) return
        if (!res.ok) {
          setError(body?.error ?? `SWIFT POS LINK CHECK FAILED (${res.status ?? 'ERROR'})`)
          return
        }
        if (!body || typeof body !== 'object' || !Array.isArray(body.cards) || !body.summary) {
          setError('SWIFT POS LINK CHECK RETURNED AN UNEXPECTED RESPONSE')
          return
        }
        setReport(body)
      } catch {
        if (seq !== requestSeq.current) return
        setError('COULD NOT REACH THE SERVER')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [venueId],
  )

  useEffect(() => {
    void load()
    return () => {
      // Ignore an in-flight response after unmount (venue switch).
      requestSeq.current += 1
    }
  }, [load])

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            SWIFT POS LINK (READ-ONLY)
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            GIFT CARDS ARE SWIFT POS MEMBERS — MATCHED BY CARD NUMBER. NO WRITES OR TOP-UPS.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void load(true)}
          disabled={loading || refreshing}
        >
          {refreshing ? 'CHECKING' : '↻ REFRESH'}
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loading && !report && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}
      {report && <ReportView report={report} />}
    </Panel>
  )
}
