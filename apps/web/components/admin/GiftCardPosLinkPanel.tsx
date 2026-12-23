'use client'

// SwiftPOS gift-card/member link panel (#540 Phase 1, manual link + truthful
// report #579).
//
// Proxies GET /api/admin/customer-memberships/gift-cards/pos-link and shows
// each card's link state (LINKED / NOT IN SWIFT POS / NOT CONNECTED), the POS
// Membership_Type + description (+ Membership_Group) and the last-known
// points balance and Account_Balance. SwiftPOS is authoritative and nothing is
// written to SwiftPOS; managers may persist a local manual card → member link
// (`POST`/`DELETE /api/admin/gift-cards/[id]/pos-link`) through a cached
// member picker, which never renames the card or changes the SwiftPOS CSV
// export. Either balance field shows "NOT PROVIDED" when the paired
// SwiftDOSnet#85 / #91 field is absent (older build) or returns no value.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import type {
  GiftCardPosLinkReport,
  GiftCardPosLinkRow,
  SwiftPosMember,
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

function Flag({ label, tone = 'danger' }: { label: string; tone?: 'danger' | 'info' }) {
  const classes =
    tone === 'info'
      ? 'border-info text-info'
      : 'border-danger text-danger'
  return (
    <span className={`font-mono text-2xs uppercase border px-1 py-0.5 ${classes}`}>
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

interface ReportViewProps {
  report: GiftCardPosLinkReport
  savingCardId: string | null
  actionError: { cardId: string; message: string } | null
  pickerCardId: string | null
  pickerQuery: string
  pickerMembers: SwiftPosMember[]
  pickerLoading: boolean
  pickerError: string
  pickerTruncated: boolean
  onOpenPicker: (cardId: string) => void
  onClosePicker: () => void
  onPickerQueryChange: (value: string) => void
  onLink: (cardId: string, memberNumber: number) => void
  onUnlink: (cardId: string) => void
}

function ReportView({
  report,
  savingCardId,
  actionError,
  pickerCardId,
  pickerQuery,
  pickerMembers,
  pickerLoading,
  pickerError,
  pickerTruncated,
  onOpenPicker,
  onClosePicker,
  onPickerQueryChange,
  onLink,
  onUnlink,
}: ReportViewProps) {
  const { summary } = report
  const stateOk = report.state === 'OK'
  const notInHhh = report.posGiftCardsNotInHhh ?? []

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
        <SummaryChip label="POS MEMBERS (ALL TYPES)" value={summary.posMembers} />
        <SummaryChip label="POS GIFT CARDS" value={summary.posGiftCardMembers} />
        <SummaryChip label="POS GIFT CARDS MATCHED" value={summary.posGiftCardMembersMatched} />
        <SummaryChip
          label="POS GIFT CARDS NOT IN HHH"
          value={summary.posGiftCardMembersNotInHhh}
        />
        <SummaryChip label="OTHER POS MEMBERS" value={summary.otherPosMembers} />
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

      {stateOk && notInHhh.length > 0 && (
        <details className="border border-grey-mid px-2 py-1.5">
          <summary className="font-mono text-2xs uppercase text-grey-light cursor-pointer">
            {`POS GIFT CARDS NOT IN HHH (${notInHhh.length})`}
          </summary>
          <p className="mt-1 font-mono text-2xs uppercase text-grey-light">
            READ-ONLY — CREATE MISSING CARDS WITH SWIFT POS MISSING CARDS BELOW.
          </p>
          <div className="mt-1 space-y-0.5 max-h-[200px] overflow-y-auto">
            {notInHhh.map((member) => (
              <div
                key={member.memberNumber}
                className="flex items-center justify-between gap-2 font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1.5 py-0.5"
              >
                <span className="text-white">{member.memberNumber}</span>
                <span>
                  {`TYPE ${member.membershipType ?? '?'} / STATUS ${member.membershipStatus ?? '?'}`}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}

      {report.cards.length === 0 ? (
        <p className="font-mono text-xs text-grey-light px-1 py-2">
          NO GIFT CARDS TO LINK — CREATE OR ISSUE A GIFT CARD FIRST.
        </p>
      ) : (
        <div className="space-y-1 max-h-[420px] overflow-y-auto">
          {report.cards.map((row) => {
            const canLink = stateOk && row.linkState !== 'NOT_CONNECTED'
            const mismatched = row.categoryMismatch || row.statusMismatch
            return (
              <div key={row.cardId} className="border border-grey-mid px-2 py-1.5 space-y-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-xs text-white">{row.number}</span>
                    {row.linkedManually && <Flag label="MANUAL LINK" tone="info" />}
                  </span>
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-2xs uppercase text-grey-light">{row.status}</span>
                    <span
                      className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${LINK_CLASSES[row.linkState]}`}
                    >
                      {LINK_LABELS[row.linkState]}
                    </span>
                    {canLink && (
                      <span className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            pickerCardId === row.cardId
                              ? onClosePicker()
                              : onOpenPicker(row.cardId)
                          }
                          disabled={savingCardId === row.cardId}
                        >
                          {pickerCardId === row.cardId ? 'CLOSE' : 'LINK'}
                        </Button>
                        {row.linkedManually && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onUnlink(row.cardId)}
                            disabled={savingCardId === row.cardId}
                          >
                            {savingCardId === row.cardId ? 'SAVING' : 'UNLINK'}
                          </Button>
                        )}
                      </span>
                    )}
                  </span>
                </div>

                {row.linkState === 'LINKED' && row.member && row.category && (
                  <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-2xs uppercase text-grey-light">
                    <span className="flex items-center gap-1.5 flex-wrap">
                      <span>{`MEMBER #${row.member.memberNumber}`}</span>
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

                {mismatched && row.member && (
                  <p className="font-mono text-2xs uppercase text-danger">
                    {`POS TYPE ${row.member.membershipType ?? '—'} / STATUS ${
                      row.member.membershipStatus ?? '—'
                    } — EXPECTED ${row.expectedType ?? '—'} / ${row.expectedStatus ?? '—'} FOR ${
                      row.expectedBasis ?? row.status
                    }`}
                  </p>
                )}

                {(mismatched || row.membershipNumberMismatch || row.ambiguous) && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {row.categoryMismatch && <Flag label="CATEGORY MISMATCH" />}
                    {row.statusMismatch && <Flag label="STATUS MISMATCH" />}
                    {row.membershipNumberMismatch && <Flag label="MEMBER # MISMATCH" />}
                    {row.ambiguous && <Flag label="AMBIGUOUS" />}
                  </div>
                )}

                {pickerCardId === row.cardId && (
                  <div className="border-t border-grey-mid pt-1 space-y-1">
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      LINK TO A SWIFT POS GIFT CARD MEMBER — MATCHING ONLY. THE CARD NUMBER AND
                      SWIFT POS CSV EXPORT DO NOT CHANGE.
                    </p>
                    <input
                      type="text"
                      value={pickerQuery}
                      onChange={(e) => onPickerQueryChange(e.target.value)}
                      placeholder="SEARCH POS MEMBER NUMBER"
                      aria-label="SEARCH POS GIFT CARD MEMBER"
                      className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white w-full"
                    />
                    {pickerLoading && (
                      <p className="font-mono text-2xs text-grey-light loading-cursor">LOADING</p>
                    )}
                    {pickerError && (
                      <p className="font-mono text-xs text-danger">{pickerError}</p>
                    )}
                    {!pickerLoading && !pickerError && pickerMembers.length === 0 && (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        NO MATCHING SWIFT POS GIFT CARD MEMBERS
                      </p>
                    )}
                    <div className="space-y-0.5 max-h-[160px] overflow-y-auto">
                      {pickerMembers.map((member) => (
                        <button
                          key={member.memberNumber}
                          type="button"
                          onClick={() => onLink(row.cardId, member.memberNumber)}
                          disabled={savingCardId === row.cardId}
                          className="w-full text-left font-mono text-2xs uppercase text-grey-light hover:text-white border border-grey-mid px-1.5 py-0.5"
                        >
                          {`#${member.memberNumber} — TYPE ${member.membershipType ?? '?'} / STATUS ${
                            member.membershipStatus ?? '?'
                          }${
                            member.membershipTypeDescription
                              ? ` — ${member.membershipTypeDescription}`
                              : ''
                          }`}
                        </button>
                      ))}
                    </div>
                    {pickerTruncated && (
                      <p className="font-mono text-2xs uppercase text-warning">
                        MORE MEMBERS NOT SHOWN — REFINE THE SEARCH
                      </p>
                    )}
                    <Button size="sm" variant="ghost" onClick={onClosePicker}>
                      CANCEL
                    </Button>
                  </div>
                )}

                {actionError?.cardId === row.cardId && (
                  <p className="font-mono text-xs text-danger">{actionError.message}</p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function GiftCardPosLinkPanel({ venueId, bare }: { venueId: string; bare?: boolean }) {
  // Remount per venue so a previous venue's report/error can never render
  // beside the next venue's loading or error state.
  return <GiftCardPosLinkPanelForVenue key={venueId} venueId={venueId} bare={bare} />
}

function GiftCardPosLinkPanelForVenue({ venueId, bare = false }: { venueId: string; bare?: boolean }) {
  const [report, setReport] = useState<GiftCardPosLinkReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const requestSeq = useRef(0)

  const [pickerCardId, setPickerCardId] = useState<string | null>(null)
  const [pickerQuery, setPickerQuery] = useState('')
  const [pickerMembers, setPickerMembers] = useState<SwiftPosMember[]>([])
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerError, setPickerError] = useState('')
  const [pickerTruncated, setPickerTruncated] = useState(false)
  const pickerSeq = useRef(0)
  const [savingCardId, setSavingCardId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ cardId: string; message: string } | null>(null)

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

  useEffect(() => {
    if (!pickerCardId) return
    const seq = ++pickerSeq.current
    setPickerLoading(true)
    setPickerError('')
    const params = new URLSearchParams({ venueId })
    if (pickerQuery.trim()) params.set('q', pickerQuery.trim())
    fetch(
      `/api/admin/customer-memberships/gift-cards/pos-link/members?${params.toString()}`,
    )
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | { members?: SwiftPosMember[]; truncated?: boolean; error?: string }
          | null
        if (seq !== pickerSeq.current) return
        if (!res.ok || !body || !Array.isArray(body.members)) {
          setPickerMembers([])
          setPickerTruncated(false)
          setPickerError(body?.error ?? 'COULD NOT LOAD SWIFT POS MEMBERS')
          return
        }
        setPickerMembers(body.members)
        setPickerTruncated(Boolean(body.truncated))
      })
      .catch(() => {
        if (seq !== pickerSeq.current) return
        setPickerMembers([])
        setPickerTruncated(false)
        setPickerError('COULD NOT REACH THE SERVER')
      })
      .finally(() => {
        if (seq === pickerSeq.current) setPickerLoading(false)
      })
    return () => {
      pickerSeq.current += 1
    }
  }, [pickerCardId, pickerQuery, venueId])

  const openPicker = useCallback((cardId: string) => {
    setActionError(null)
    setPickerCardId(cardId)
    setPickerQuery('')
    setPickerMembers([])
    setPickerError('')
    setPickerTruncated(false)
  }, [])

  const closePicker = useCallback(() => {
    setPickerCardId(null)
    setPickerQuery('')
    setPickerMembers([])
    setPickerError('')
    setPickerTruncated(false)
  }, [])

  const linkCard = useCallback(
    async (cardId: string, memberNumber: number) => {
      setSavingCardId(cardId)
      setActionError(null)
      try {
        const res = await fetch(`/api/admin/gift-cards/${cardId}/pos-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberNumber }),
        })
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        if (!res.ok) {
          setActionError({
            cardId,
            message: body?.error ?? `LINK FAILED (${res.status ?? 'ERROR'})`,
          })
          return
        }
        closePicker()
        await load()
      } catch {
        setActionError({ cardId, message: 'COULD NOT REACH THE SERVER' })
      } finally {
        setSavingCardId(null)
      }
    },
    [closePicker, load],
  )

  const unlinkCard = useCallback(
    async (cardId: string) => {
      setSavingCardId(cardId)
      setActionError(null)
      try {
        const res = await fetch(`/api/admin/gift-cards/${cardId}/pos-link`, {
          method: 'DELETE',
        })
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        if (!res.ok) {
          setActionError({
            cardId,
            message: body?.error ?? `UNLINK FAILED (${res.status ?? 'ERROR'})`,
          })
          return
        }
        if (pickerCardId === cardId) closePicker()
        await load()
      } catch {
        setActionError({ cardId, message: 'COULD NOT REACH THE SERVER' })
      } finally {
        setSavingCardId(null)
      }
    },
    [closePicker, load, pickerCardId],
  )

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            SWIFT POS LINK
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            GIFT CARDS MATCH SWIFT POS MEMBERS BY CARD NUMBER — OR A MANUAL LINK. NOTHING IS
            WRITTEN TO SWIFT POS. LINKING DOES NOT RENAME THE CARD OR CHANGE THE SWIFT POS CSV
            EXPORT (STILL USES THE CARD NUMBER).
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
      {report && (
        <ReportView
          report={report}
          savingCardId={savingCardId}
          actionError={actionError}
          pickerCardId={pickerCardId}
          pickerQuery={pickerQuery}
          pickerMembers={pickerMembers}
          pickerLoading={pickerLoading}
          pickerError={pickerError}
          pickerTruncated={pickerTruncated}
          onOpenPicker={openPicker}
          onClosePicker={closePicker}
          onPickerQueryChange={setPickerQuery}
          onLink={(cardId, memberNumber) => void linkCard(cardId, memberNumber)}
          onUnlink={(cardId) => void unlinkCard(cardId)}
        />
      )}
    </>
  )

  if (bare) return <div className="space-y-3">{content}</div>

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      {content}
    </Panel>
  )
}
