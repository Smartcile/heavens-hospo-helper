'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { GuestParkingSettings } from '@/components/admin/GuestParkingSettings'
import { StaffPlatesPanel } from '@/components/admin/StaffPlatesPanel'
import { FtpFourHourPanel } from '@/components/admin/FtpFourHourPanel'
import { FtpHealthPanel } from '@/components/admin/FtpHealthPanel'
import { generateKioskCodeValue } from '@/lib/secret-codes'
import {
  DEFAULT_CUSTOMER_ENTRY_LABEL,
  DEFAULT_KIOSK_RESET_SECONDS,
  DEFAULT_STAFF_CARPARK_NAME,
  MAX_KIOSK_RESET_SECONDS,
  MIN_KIOSK_RESET_SECONDS,
} from '@/lib/ftp-settings'

interface FtpSettings {
  contactEmail: string | null
  kioskEnabled: boolean
  kioskRequireCode: boolean
  kioskCodeHint: string | null
  kioskAutoResetSeconds: number
  customerEntryEnabled: boolean
  customerEntryLabel: string
  staffParkingEnabled: boolean
  staffCarparkName: string
  staffCarparkNotes: string | null
}

interface FtpTypeSummary {
  id: string
  name: string
  isActive: boolean
  showOnKiosk: boolean
  claimUrl: string | null
  credentialMode: 'MEMBER' | 'PIN'
  kioskPinSet: boolean
  guestEntryEnabled: boolean
  guestEntryPinSet: boolean
  adminPinEnabled: boolean
  adminPinSet: boolean
}

interface StaffAreaSummary {
  id: string
  name: string
  isActive: boolean
  plateCount: number
  pendingCount: number
}

interface FtpData {
  settings: FtpSettings
  parking: { enabled: boolean; carparkName: string | null; durationMinutes: number }
  fourHourReady: boolean
  guestEntryReady: boolean
  guestEntryBaseSet: boolean
  kioskUrl: string
  guestEntryUrl: string
  /** #424: shared receiver flags + source label. */
  shared?: boolean
  canEdit?: boolean
  sharedFrom?: { venueId: string; venueName: string } | null
}

const EMPTY: FtpSettings = {
  contactEmail: null,
  kioskEnabled: false,
  kioskRequireCode: false,
  kioskCodeHint: null,
  kioskAutoResetSeconds: DEFAULT_KIOSK_RESET_SECONDS,
  customerEntryEnabled: false,
  customerEntryLabel: DEFAULT_CUSTOMER_ENTRY_LABEL,
  staffParkingEnabled: false,
  staffCarparkName: DEFAULT_STAFF_CARPARK_NAME,
  staffCarparkNotes: null,
}

function setLabel(set: boolean): string {
  return set ? 'SET' : 'NOT SET'
}

export function FtpSettingsClient({
  role,
  sessionVenueId,
  initialVenueId,
}: {
  role: string
  sessionVenueId: string
  initialVenueId?: string
}) {
  const venueId = initialVenueId ?? sessionVenueId
  const noVenue = !venueId
  const [data, setData] = useState<FtpData | null>(null)
  const [types, setTypes] = useState<FtpTypeSummary[]>([])
  const [staffAreas, setStaffAreas] = useState<StaffAreaSummary[]>([])
  const [form, setForm] = useState<FtpSettings>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [codeBusy, setCodeBusy] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [newCode, setNewCode] = useState('')
  const [revealedCode, setRevealedCode] = useState('')
  const [revealBusy, setRevealBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const apply = useCallback((next: FtpData) => {
    setData(next)
    setForm({ ...EMPTY, ...next.settings })
  }, [])

  const loadTypes = useCallback(async () => {
    if (!venueId) {
      setTypes([])
      return
    }
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/types?venueId=${encodeURIComponent(venueId)}`,
      )
      if (!res.ok) {
        setTypes([])
        return
      }
      const body = await res.json()
      setTypes(body.types ?? [])
    } catch {
      setTypes([])
    }
  }, [venueId])

  // One ACCESS SUMMARY row per staff area (the owner decision: staff areas are
  // separate parking places, not one venue-wide staff carpark).
  const loadStaffAreas = useCallback(async () => {
    if (!venueId) {
      setStaffAreas([])
      return
    }
    try {
      const res = await fetch(
        `/api/admin/parking/staff-areas?venueId=${encodeURIComponent(venueId)}`,
      )
      if (!res.ok) {
        setStaffAreas([])
        return
      }
      const body = await res.json()
      setStaffAreas(body.areas ?? [])
    } catch {
      setStaffAreas([])
    }
  }, [venueId])

  const load = useCallback(async () => {
    if (!venueId) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/parking/ftp?venueId=${encodeURIComponent(venueId)}`)
      if (!res.ok) {
        setError('COULD NOT LOAD FTP SETTINGS')
        return
      }
      apply(await res.json())
      await Promise.all([loadTypes(), loadStaffAreas()])
      setError('')
    } catch {
      setError('COULD NOT LOAD FTP SETTINGS')
    } finally {
      setLoading(false)
    }
  }, [venueId, apply, loadTypes, loadStaffAreas])

  useEffect(() => {
    void load()
  }, [load])

  // A code typed or revealed for one venue must never be copied or saved
  // against another venue.
  useEffect(() => {
    setCodeInput('')
    setNewCode('')
    setRevealedCode('')
  }, [venueId])

  function patch<K extends keyof FtpSettings>(key: K, value: FtpSettings[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const readOnly = data?.shared === true || data?.canEdit === false
  const sharedName = data?.sharedFrom?.venueName ?? null
  const sharedBanner =
    readOnly && sharedName
      ? `SHARED FROM ${sharedName} - MANAGE FREE THE PARKING IN ${sharedName}`
      : null

  async function save() {
    if (readOnly) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const res = await fetch('/api/admin/parking/ftp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, ...form }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'SAVE FAILED')
        return
      }
      setData((current) =>
        current
          ? {
              ...current,
              settings: body.settings,
              kioskUrl: body.kioskUrl,
              guestEntryUrl: body.guestEntryUrl ?? current.guestEntryUrl,
            }
          : current,
      )
      setForm({ ...EMPTY, ...body.settings })
      setMessage('SAVED')
    } catch {
      setError('SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  // Save a manually typed code. Nothing is generated on save; GENERATE only
  // fills the input so the admin sees the value before saving.
  async function saveCode() {
    if (readOnly) return
    const code = codeInput.trim()
    if (!code) {
      setMessage('')
      setError('ENTER A CODE OR PRESS GENERATE')
      return
    }
    setCodeBusy(true)
    setMessage('')
    setError('')
    setNewCode('')
    try {
      const res = await fetch('/api/admin/parking/ftp/kiosk-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, code }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT SAVE THE KIOSK CODE')
        return
      }
      setCodeInput('')
      setRevealedCode('')
      setNewCode(body.code)
      await load()
    } catch {
      setError('COULD NOT SAVE THE KIOSK CODE')
    } finally {
      setCodeBusy(false)
    }
  }

  function generateCode() {
    if (readOnly) return
    setMessage('')
    setError('')
    setNewCode('')
    setCodeInput(generateKioskCodeValue(8))
  }

  async function revealCode() {
    if (readOnly) return
    setRevealBusy(true)
    setMessage('')
    setError('')
    setRevealedCode('')
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/kiosk-code?venueId=${encodeURIComponent(venueId)}`,
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'COULD NOT REVEAL THE KIOSK CODE')
        return
      }
      setRevealedCode(body.code)
      setNewCode('')
    } catch {
      setError('COULD NOT REVEAL THE KIOSK CODE')
    } finally {
      setRevealBusy(false)
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setError('COPY FAILED — SELECT THE TEXT MANUALLY')
    }
  }

  const parkingEnabled = data?.parking.enabled ?? false
  const fourHourReady = data?.fourHourReady ?? false
  const kioskHasSomething = parkingEnabled || fourHourReady
  const kioskCode = form.kioskCodeHint ? 'CODE SET' : 'CODE NOT SET'

  return (
    <div className="max-w-5xl space-y-5" id="ftp-settings">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">
          FREE THE PARKING (FTP)
        </h1>
        <p className="font-mono text-xs text-grey-light">
          ADMIN + UNRESTRICTED MANAGER ONLY. THE CUSTOMER KIOSK, THE 90 MINUTE CARPARK, THE 4
          HOUR TYPES, GUEST LINKS AND STAFF NUMBER PLATES — WITH A READ-ONLY ACCESS SUMMARY AT
          THE TOP.
        </p>
        <a
          href="/admin/parking"
          className="mt-2 inline-block border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-white hover:border-white"
        >
          VIEW PARKING METRICS →
        </a>
      </div>

      {noVenue && (
        <div className="border border-warning px-3 py-2" data-testid="ftp-no-venue">
          <span className="font-mono text-2xs uppercase tracking-wider text-warning">
            SELECT A VENUE IN THE LEFT PANEL
          </span>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {' '}· FTP SETTINGS ARE VENUE-SCOPED; ALL VENUES IS READ-ONLY
          </span>
        </div>
      )}

      {noVenue ? null : loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-6" data-testid="ftp-sections">
          {sharedBanner && (
            <div
              data-testid="ftp-shared-banner"
              className="border border-warning/50 bg-warning/10 px-3 py-2 font-mono text-xs uppercase text-warning"
            >
              {sharedBanner}
            </div>
          )}
          {/* ACCESS SUMMARY */}
          <section
            className="border border-grey-mid p-4 space-y-3"
            data-testid="ftp-access-summary"
          >
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              ACCESS SUMMARY
            </h2>
            <p className="font-mono text-xs text-grey-light">
              READ-ONLY. NO SECRETS ARE SHOWN — ONLY SET / NOT SET. CHANGE ANYTHING IN THE
              SECTIONS BELOW. CUSTOMER AREAS AND EACH STAFF AREA ARE LISTED SEPARATELY.
            </p>
            <div className="overflow-x-auto border border-grey-mid">
              <table className="w-full text-left">
                <thead className="bg-grey-dark/40">
                  <tr className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                    <th className="p-2">Parking option</th>
                    <th className="p-2">Kind</th>
                    <th className="p-2">Who can use it</th>
                    <th className="p-2">Credential</th>
                    <th className="p-2">Public surfaces</th>
                    <th className="p-2">Configured</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-grey-mid align-top">
                    <td className="p-2 font-mono text-xs text-white">CUSTOMER KIOSK</td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">DEVICE</td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      ANY GUEST ON THE iPAD
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      KIOSK CODE · {kioskCode}
                      {form.kioskRequireCode ? ' · REQUIRED' : ' · OPTIONAL'}
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">/PARK</td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      {form.kioskEnabled ? 'ENABLED' : 'NOT ENABLED'}
                    </td>
                  </tr>
                  <tr className="border-t border-grey-mid align-top">
                    <td className="p-2 font-mono text-xs text-white">
                      90 MINUTE CAR PARK
                      {data?.parking.carparkName ? ` · ${data.parking.carparkName}` : ''}
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      90 MINUTE
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      GUESTS + STAFF
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      PLATE ONLY · NO PIN
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      /PARK 90 MINUTE · WORKER PARKING
                    </td>
                    <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                      {parkingEnabled ? 'ENABLED' : 'NOT CONNECTED'}
                    </td>
                  </tr>
                  {types.map((type) => {
                    const surfaces = [
                      type.showOnKiosk ? 'KIOSK 4 HOUR' : '',
                      type.guestEntryEnabled ? 'GUEST LINK' : '',
                    ].filter(Boolean)
                    const credentials = [
                      type.credentialMode === 'PIN' ? 'KIOSK EVENT PIN' : 'MEMBER NUMBER',
                      type.guestEntryEnabled
                        ? `GUEST LINK PIN ${setLabel(type.guestEntryPinSet)}`
                        : '',
                      type.adminPinEnabled ? `ADMIN PIN ${setLabel(type.adminPinSet)}` : '',
                    ].filter(Boolean)
                    return (
                      <tr key={type.id} className="border-t border-grey-mid align-top">
                        <td className="p-2 font-mono text-xs text-white">{type.name}</td>
                        <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                          CUSTOMER 4 HOUR
                        </td>
                        <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                          {type.credentialMode === 'PIN' ? 'EVENT GUESTS' : 'MEMBERS'}
                        </td>
                        <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                          {credentials.join(' · ')}
                        </td>
                        <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                          {surfaces.length ? surfaces.join(' · ') : 'NONE'}
                        </td>
                        <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                          {!type.isActive
                            ? 'INACTIVE'
                            : type.claimUrl
                              ? 'ACTIVE · CLAIM URL SET'
                              : 'ACTIVE · NO CLAIM URL'}
                        </td>
                      </tr>
                    )
                  })}
                  {staffAreas.map((area) => (
                    <tr key={area.id} className="border-t border-grey-mid align-top">
                      <td className="p-2 font-mono text-xs text-white">{area.name}</td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">STAFF</td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        APPROVED STAFF
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        APPROVED PLATE · NO PIN
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        WORKER PARKING
                      </td>
                      <td className="p-2 font-mono text-2xs uppercase text-grey-light">
                        {!form.staffParkingEnabled
                          ? 'STAFF PARKING NOT ENABLED'
                          : area.isActive
                            ? `ACTIVE · ${area.plateCount} PLATE(S)`
                            : `INACTIVE · ${area.plateCount} PLATE(S)`}
                        {area.pendingCount > 0 ? ` · ${area.pendingCount} PENDING` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {types.length === 0 && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO CUSTOMER 4 HOUR AREAS YET. ADD ONE UNDER 4 HOUR PARKING TYPES.
              </p>
            )}
            {staffAreas.length === 0 && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO STAFF PARKING AREAS YET. ADD ONE UNDER STAFF PLATES.
              </p>
            )}
          </section>

          {/* KIOSK */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              CUSTOMER KIOSK
            </h2>
            <p className="font-mono text-xs text-grey-light">
              A BIG, SIMPLE SCREEN ON AN iPAD. GUESTS TYPE THEIR PLATE, SEE THE END TIME AND A
              QR CODE, AND THE SCREEN CLEARS ITSELF ON A VISIBLE TIMER.
            </p>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.kioskEnabled}
                onChange={(e) => patch('kioskEnabled', e.target.checked)}
                disabled={readOnly}
                className="h-4 w-4 accent-white disabled:opacity-40"
              />
              <span className="font-mono text-xs uppercase text-white">ENABLE THE KIOSK</span>
            </label>
            {!kioskHasSomething && (
              <p className="font-mono text-2xs uppercase text-warning">
                ENABLE 90 MINUTE PARKING OR ADD AN ACTIVE 4 HOUR PARKING TYPE FIRST.
              </p>
            )}

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.kioskRequireCode}
                onChange={(e) => patch('kioskRequireCode', e.target.checked)}
                disabled={!form.kioskCodeHint || readOnly}
                className="h-4 w-4 accent-white disabled:opacity-40"
              />
              <span className="font-mono text-xs uppercase text-white">REQUIRE KIOSK CODE</span>
            </label>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {form.kioskRequireCode
                ? 'THE iPAD ASKS FOR THE CODE BEFORE THE PLATE SCREEN.'
                : 'THE KIOSK OPENS DIRECTLY — NO CODE NEEDED.'}
              {!form.kioskCodeHint ? ' SET A CODE FIRST TO TURN THIS ON.' : ''}
            </p>

            <div className="grid gap-3 md:grid-cols-2">
              <Input
                label={`Auto-reset seconds (${MIN_KIOSK_RESET_SECONDS}—${MAX_KIOSK_RESET_SECONDS})`}
                type="number"
                min={MIN_KIOSK_RESET_SECONDS}
                max={MAX_KIOSK_RESET_SECONDS}
                value={String(form.kioskAutoResetSeconds)}
                onChange={(e) => patch('kioskAutoResetSeconds', Number(e.target.value))}
                disabled={readOnly}
              />
              <div className="space-y-2">
                <p className="font-mono text-xs uppercase text-grey-light">Kiosk code</p>
                <p className="font-mono text-sm text-white">
                  {form.kioskCodeHint ? `••••${form.kioskCodeHint}` : 'NOT SET'}
                </p>
                {role === 'ADMIN' ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        onClick={() => void revealCode()}
                        loading={revealBusy}
                        size="sm"
                        variant="ghost"
                        disabled={readOnly}
                      >
                        REVEAL
                      </Button>
                      {revealedCode && (
                        <>
                          <span className="font-mono text-sm tracking-[0.2em] text-white">
                            {revealedCode}
                          </span>
                          <Button size="sm" variant="ghost" onClick={() => void copy(revealedCode)}>
                            {copied ? 'COPIED' : 'COPY CODE'}
                          </Button>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-end gap-2 border-t border-grey-mid pt-2">
                      <div className="min-w-[12rem] flex-1">
                        <Input
                          label="New kiosk code (6—24 letters/numbers)"
                          value={codeInput}
                          onChange={(e) => setCodeInput(e.target.value)}
                          placeholder="ABCD2345"
                          autoComplete="off"
                          disabled={readOnly}
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={generateCode}
                        disabled={readOnly}
                      >
                        GENERATE
                      </Button>
                      <Button
                        onClick={() => void saveCode()}
                        loading={codeBusy}
                        size="sm"
                        disabled={readOnly}
                      >
                        SAVE CODE
                      </Button>
                    </div>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      TYPE A CODE OR PRESS GENERATE, THEN SAVE. THE CODE IS ENCRYPTED AT REST AND
                      ONLY AN ADMIN CAN CHANGE OR REVEAL IT. SAVING LOCKS EVERY EXISTING iPAD.
                    </p>
                  </div>
                ) : (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    ONLY AN ADMIN CAN CHANGE OR REVEAL THE KIOSK CODE.
                  </p>
                )}
              </div>
            </div>

            {newCode && (
              <div className="border border-success/50 bg-success/5 p-3 space-y-2">
                <p className="font-mono text-xs font-bold uppercase text-success">
                  KIOSK CODE SAVED — AN ADMIN CAN REVEAL IT LATER
                </p>
                <p className="font-mono text-2xl tracking-[0.3em] text-white">{newCode}</p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  AN ADMIN CAN REVEAL IT LATER. SAVING IT LOCKS EVERY EXISTING iPAD.
                </p>
                <Button size="sm" variant="ghost" onClick={() => void copy(newCode)}>
                  {copied ? 'COPIED' : 'COPY CODE'}
                </Button>
              </div>
            )}

            <div className="space-y-1 border-t border-grey-mid pt-3">
              <p className="font-mono text-xs uppercase text-grey-light">Kiosk URL</p>
              <p className="break-all font-mono text-xs text-white">{data?.kioskUrl}</p>
              <Button size="sm" variant="ghost" onClick={() => void copy(data?.kioskUrl ?? '')}>
                COPY URL
              </Button>
              <p className="font-mono text-2xs uppercase text-grey-light">
                OPEN THIS URL ON THE iPAD ONCE AND UNLOCK IT WITH THE KIOSK CODE. FOR THE HARDEST
                LOCK, TURN ON iPAD GUIDED ACCESS (TRIPLE-CLICK THE SIDE BUTTON).
              </p>
            </div>
          </section>

          {/* 90 MINUTE */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              90 MINUTE CAR PARK
            </h2>
            <p className="font-mono text-xs text-grey-light">
              THE SCAN2PAY CARPARK IS VENUE-WIDE AND SEPARATE FROM THE 4 HOUR CUSTOMER AREAS.
              IT POWERS THE KIOSK&apos;S 90 MINUTE TAB AND THE WORKER GUEST FORM.
            </p>
            <Input
              label="Custom email (used when a carpark form requires one)"
              type="email"
              value={form.contactEmail ?? ''}
              onChange={(e) => patch('contactEmail', e.target.value || null)}
              placeholder="carpark@venue.nz"
              disabled={readOnly}
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              {data?.parking.carparkName
                ? `CONNECTED TO ${data.parking.carparkName}`
                : 'NOT CONNECTED YET'}
            </p>
            <GuestParkingSettings venueId={venueId} role={role} readOnly={readOnly} />
          </section>

          {/* 4 HOUR TYPES */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              4 HOUR PARKING TYPES
            </h2>
            <p className="font-mono text-xs text-grey-light">
              A CUSTOMER AREA IS ONE NAMED PLACE A GUEST IS ALLOWED TO PARK — ONE VPERMIT CLAIM
              URL, ONE CREDENTIAL MODE (MEMBERSHIP NUMBER OR KIOSK EVENT PIN), AN OPTIONAL DATE
              WINDOW AND SLOT POOL, AND AN OPTIONAL GUEST LINK. THE 4 HOUR TAB SHOWS WHEN AT
              LEAST ONE ACTIVE TYPE HAS A CLAIM URL.
            </p>
            <a
              href="/admin/ops?tab=customers&sub=parking"
              className="inline-block border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-white hover:border-white"
            >
              MANAGE PARKING MEMBERS IN CUSTOMERS →
            </a>
            <FtpFourHourPanel venueId={venueId} role={role} readOnly={readOnly} />
          </section>

          {/* GUEST LINKS */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              GUEST LINKS (CUSTOMER ENTRY)
            </h2>
            <p className="font-mono text-xs text-grey-light">
              A SEPARATE PAGE FOR EVENT GUESTS ON THE FREETHEPARKING SITE. THEY SCAN A QR CODE,
              ENTER THE LINK&apos;S GUEST LINK PIN, THEN ENTER PLATES ONE AFTER ANOTHER. EVERY
              PLATE IS SUBMITTED TO THAT LINK&apos;S VPERMIT URL. TURN ON EACH LINK AND SET ITS
              GUEST LINK PIN UNDER 4 HOUR PARKING TYPES.
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.customerEntryEnabled}
                onChange={(e) => patch('customerEntryEnabled', e.target.checked)}
                disabled={readOnly}
                className="h-4 w-4 accent-white disabled:opacity-40"
              />
              <span className="font-mono text-xs uppercase text-white">
                ENABLE GUEST LINKS
              </span>
            </label>
            {!data?.guestEntryReady && (
              <p className="font-mono text-2xs uppercase text-warning">
                TURN ON A GUEST LINK AND SET ITS PIN UNDER 4 HOUR PARKING TYPES FIRST.
              </p>
            )}
            <Input
              label="Button + page label"
              value={form.customerEntryLabel}
              onChange={(e) => patch('customerEntryLabel', e.target.value)}
              placeholder={DEFAULT_CUSTOMER_ENTRY_LABEL}
              disabled={readOnly}
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              THIS IS THE BUTTON UNDER START ON THE PARKING LANDING PAGE, AND THE PAGE TITLE.
            </p>
            {data && !data.guestEntryBaseSet && (
              <p className="font-mono text-2xs uppercase text-warning">
                PARKING_PUBLIC_URL IS NOT SET ON THE SERVER. COPY CUSTOMER LINK FALLS BACK TO
                THIS APP&apos;S /GUEST PAGE, WHICH IT DOES NOT SERVE. SET IT TO THE
                FREETHEPARKING SITE URL.
              </p>
            )}
            <div className="space-y-1 border-t border-grey-mid pt-3">
              <p className="font-mono text-xs uppercase text-grey-light">Guest links URL</p>
              <p className="break-all font-mono text-xs text-white">{data?.guestEntryUrl}</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copy(data?.guestEntryUrl ?? '')}
              >
                COPY URL
              </Button>
              <p className="font-mono text-2xs uppercase text-grey-light">
                THIS OPENS THE LINK CHOOSER. EACH 4 HOUR AREA HAS ITS OWN COPY LINK + QR TARGET.
              </p>
            </div>
          </section>

          {/* STAFF PLATES */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">
              STAFF PLATES
            </h2>
            <p className="font-mono text-xs text-grey-light">
              STAFF ADD OR CHANGE THEIR PLATE IN THE WORKER APP. EVERY ADD/CHANGE NEEDS A NOTE
              AND YOUR APPROVAL. TICK A PLATE ONCE YOU HAVE ENTERED IT INTO THE PARKING SYSTEM.
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.staffParkingEnabled}
                onChange={(e) => patch('staffParkingEnabled', e.target.checked)}
                disabled={readOnly}
                className="h-4 w-4 accent-white disabled:opacity-40"
              />
              <span className="font-mono text-xs uppercase text-white">
                ENABLE STAFF NUMBER PLATES
              </span>
            </label>
            <div className="grid gap-3 md:grid-cols-2">
              <Input
                label="Name"
                value={form.staffCarparkName}
                onChange={(e) => patch('staffCarparkName', e.target.value)}
                placeholder={DEFAULT_STAFF_CARPARK_NAME}
                disabled={readOnly}
              />
              <Input
                label="Note for staff (optional)"
                value={form.staffCarparkNotes ?? ''}
                onChange={(e) => patch('staffCarparkNotes', e.target.value || null)}
                placeholder="REAR GATE — SPACES 1—6"
                disabled={readOnly}
              />
            </div>
            <div className="border-t border-grey-mid pt-3">
              <StaffPlatesPanel venueId={venueId} readOnly={readOnly} />
            </div>
          </section>

          {/* HEALTH */}
          <section className="border border-grey-mid p-4 space-y-3">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">HEALTH</h2>
            <p className="font-mono text-xs text-grey-light">
              90 MINUTE HEALTH IS SHOWN IN THE 90 MINUTE SECTION ABOVE. THIS SECTION CHECKS THE
              4 HOUR VPERMIT CLAIM PAGE AND THE APP&apos;S OWN CLAIM PIPELINE.
            </p>
            <FtpHealthPanel venueId={venueId} readOnly={readOnly} />
          </section>

          <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void save()} loading={saving} disabled={readOnly}>
              SAVE FTP SETTINGS
            </Button>
            <Button onClick={() => void load()} variant="ghost" size="sm">
              ↻ RELOAD
            </Button>
            {message && <p className="font-mono text-xs text-success">{message}</p>}
            {error && <p className="font-mono text-xs text-danger">{error}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
