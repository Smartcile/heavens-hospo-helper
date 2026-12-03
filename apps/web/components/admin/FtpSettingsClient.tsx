'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { GuestParkingSettings } from '@/components/admin/GuestParkingSettings'
import { StaffPlatesPanel } from '@/components/admin/StaffPlatesPanel'
import { FtpFourHourPanel } from '@/components/admin/FtpFourHourPanel'
import { generateKioskCodeValue } from '@/lib/secret-codes'
import {
  DEFAULT_CUSTOMER_ENTRY_LABEL,
  DEFAULT_FOUR_HOUR_MINUTES,
  DEFAULT_FOUR_HOUR_NAME,
  DEFAULT_KIOSK_RESET_SECONDS,
  DEFAULT_STAFF_CARPARK_NAME,
  MAX_KIOSK_RESET_SECONDS,
  MIN_KIOSK_RESET_SECONDS,
} from '@/lib/ftp-settings'

interface Venue {
  id: string
  name: string
}

interface FtpSettings {
  contactEmail: string | null
  kioskEnabled: boolean
  kioskRequireCode: boolean
  kioskCodeHint: string | null
  kioskAutoResetSeconds: number
  customerEntryEnabled: boolean
  customerEntryLabel: string
  fourHourName: string
  fourHourEnabled: boolean
  fourHourEntryUrl: string | null
  fourHourDurationMinutes: number
  staffParkingEnabled: boolean
  staffCarparkName: string
  staffCarparkNotes: string | null
}

interface FtpData {
  settings: FtpSettings
  parking: { enabled: boolean; carparkName: string | null; durationMinutes: number }
  fourHourReady: boolean
  guestEntryReady: boolean
  kioskUrl: string
  guestEntryUrl: string
}

const EMPTY: FtpSettings = {
  contactEmail: null,
  kioskEnabled: false,
  kioskRequireCode: false,
  kioskCodeHint: null,
  kioskAutoResetSeconds: DEFAULT_KIOSK_RESET_SECONDS,
  customerEntryEnabled: false,
  customerEntryLabel: DEFAULT_CUSTOMER_ENTRY_LABEL,
  fourHourName: DEFAULT_FOUR_HOUR_NAME,
  fourHourEnabled: false,
  fourHourEntryUrl: null,
  fourHourDurationMinutes: DEFAULT_FOUR_HOUR_MINUTES,
  staffParkingEnabled: false,
  staffCarparkName: DEFAULT_STAFF_CARPARK_NAME,
  staffCarparkNotes: null,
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
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState(initialVenueId || sessionVenueId)
  const [data, setData] = useState<FtpData | null>(null)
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

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/admin/venues')
        if (!res.ok) return
        const body = await res.json()
        const raw: Venue[] = Array.isArray(body) ? body : (body.venues ?? [])
        const list: Venue[] = raw.map((venue) => ({ id: venue.id, name: venue.name }))
        setVenues(list)
        if (!list.some((venue) => venue.id === venueId) && list[0]) {
          setVenueId(list[0].id)
        }
      } catch {
        // The selector is optional; the session venue still works.
      }
    })()
  }, [venueId])

  const apply = useCallback((next: FtpData) => {
    setData(next)
    setForm({ ...EMPTY, ...next.settings })
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/parking/ftp?venueId=${encodeURIComponent(venueId)}`)
      if (!res.ok) {
        setError('COULD NOT LOAD FTP SETTINGS')
        return
      }
      apply(await res.json())
      setError('')
    } catch {
      setError('COULD NOT LOAD FTP SETTINGS')
    } finally {
      setLoading(false)
    }
  }, [venueId, apply])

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

  async function save() {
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
    setMessage('')
    setError('')
    setNewCode('')
    setCodeInput(generateKioskCodeValue(8))
  }

  async function revealCode() {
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

  return (
    <div className="max-w-7xl space-y-5" id="ftp-settings">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">
          FREE THE PARKING (FTP)
        </h1>
        <p className="font-mono text-xs text-grey-light">
          THE CUSTOMER KIOSK, THE CUSTOM EMAIL, THE 4 HOUR CARPARK AND STAFF NUMBER PLATES.
        </p>
        <a
          href="/admin/parking"
          className="mt-2 inline-block border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-white hover:border-white"
        >
          VIEW PARKING METRICS →
        </a>
      </div>

      {venues.length > 1 && role === 'ADMIN' && (
        <Select
          label="Venue"
          value={venueId}
          onChange={(e) => setVenueId(e.target.value)}
          options={venues.map((venue) => ({ value: venue.id, label: venue.name }))}
        />
      )}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <>
          <div className="grid grid-cols-1 items-start gap-6 2xl:grid-cols-2">
            <div className="min-w-0 space-y-6" data-testid="ftp-column-left">
              {/* CUSTOMER KIOSK */}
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
                    className="h-4 w-4 accent-white"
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
                    disabled={!form.kioskCodeHint}
                    className="h-4 w-4 accent-white"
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
                    label={`Auto-reset seconds (${MIN_KIOSK_RESET_SECONDS}–${MAX_KIOSK_RESET_SECONDS})`}
                    type="number"
                    min={MIN_KIOSK_RESET_SECONDS}
                    max={MAX_KIOSK_RESET_SECONDS}
                    value={String(form.kioskAutoResetSeconds)}
                    onChange={(e) => patch('kioskAutoResetSeconds', Number(e.target.value))}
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
                              label="New kiosk code (6–24 letters/numbers)"
                              value={codeInput}
                              onChange={(e) => setCodeInput(e.target.value)}
                              placeholder="ABCD2345"
                              autoComplete="off"
                            />
                          </div>
                          <Button type="button" size="sm" variant="ghost" onClick={generateCode}>
                            GENERATE
                          </Button>
                          <Button onClick={() => void saveCode()} loading={codeBusy} size="sm">
                            SAVE CODE
                          </Button>
                        </div>
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          TYPE A CODE OR PRESS GENERATE, THEN SAVE. THE CODE IS ENCRYPTED AT REST AND ONLY
                          AN ADMIN CAN REVEAL IT. SAVING LOCKS EVERY EXISTING iPAD.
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
                      KIOSK CODE SAVED — SHOWN ONCE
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

              {/* CUSTOMER ENTRY */}
              <section className="border border-grey-mid p-4 space-y-3">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                  CUSTOMER ENTRY (EVENT GUESTS)
                </h2>
                <p className="font-mono text-xs text-grey-light">
                  A SEPARATE PAGE FOR EVENT GUESTS. THEY SCAN A QR CODE, ENTER THE LINK&apos;S PIN,
                  THEN ENTER PLATES ONE AFTER ANOTHER. EVERY PLATE IS SUBMITTED TO THAT LINK&apos;S
                  VPERMIT URL. ENABLE AND CONFIGURE EACH LINK UNDER 4 HOUR CAR PARK.
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.customerEntryEnabled}
                    onChange={(e) => patch('customerEntryEnabled', e.target.checked)}
                    className="h-4 w-4 accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">
                    ENABLE CUSTOMER ENTRY
                  </span>
                </label>
                {!data?.guestEntryReady && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    TURN ON A CUSTOMER ENTRY LINK AND SET ITS PIN UNDER 4 HOUR CAR PARK FIRST.
                  </p>
                )}
                <Input
                  label="Button + page label"
                  value={form.customerEntryLabel}
                  onChange={(e) => patch('customerEntryLabel', e.target.value)}
                  placeholder={DEFAULT_CUSTOMER_ENTRY_LABEL}
                />
                <p className="font-mono text-2xs uppercase text-grey-light">
                  THIS IS THE BUTTON UNDER START ON THE PARKING LANDING PAGE, AND THE PAGE TITLE.
                </p>
                <div className="space-y-1 border-t border-grey-mid pt-3">
                  <p className="font-mono text-xs uppercase text-grey-light">Customer entry URL</p>
                  <p className="break-all font-mono text-xs text-white">
                    {data?.guestEntryUrl}
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void copy(data?.guestEntryUrl ?? '')}
                  >
                    COPY URL
                  </Button>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    THIS OPENS THE LINK CHOOSER. EACH 4 HOUR LINK HAS ITS OWN COPY LINK + QR TARGET.
                  </p>
                </div>
              </section>

              {/* 90 MINUTE */}
              <section className="border border-grey-mid p-4 space-y-3">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                  90 MINUTE CAR PARK
                </h2>
                <Input
                  label="Custom email (used when a carpark form requires one)"
                  type="email"
                  value={form.contactEmail ?? ''}
                  onChange={(e) => patch('contactEmail', e.target.value || null)}
                  placeholder="carpark@venue.nz"
                />
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {data?.parking.carparkName
                    ? `CONNECTED TO ${data.parking.carparkName}`
                    : 'NOT CONNECTED YET'}
                </p>
                <GuestParkingSettings venueId={venueId} role={role} />
              </section>
            </div>
            <div className="min-w-0 space-y-6" data-testid="ftp-column-right">
              {/* 4 HOUR */}
              <section className="border border-grey-mid p-4 space-y-3">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                  4 HOUR CAR PARK
                </h2>
                <p className="font-mono text-xs text-grey-light">
                  MEMBERSHIP NUMBER / OPTIONAL ADMIN PIN, VPERMIT CLAIM LINKS, PLATE LOG AND EVIDENCE.
                  EACH LINK ALSO HAS ITS OWN CUSTOMER ENTRY SWITCH, SHARED PIN AND ROLLING PLATE
                  LIMIT. THE 4 HOUR TAB SHOWS WHEN AT LEAST ONE ACTIVE TYPE HAS A CLAIM URL.
                </p>
                <a
                  href="/admin/ops?tab=customers&sub=parking"
                  className="inline-block border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-white hover:border-white"
                >
                  MANAGE PARKING MEMBERS IN CUSTOMERS →
                </a>
                <FtpFourHourPanel venueId={venueId} role={role} />
              </section>

              {/* STAFF */}
              <section className="border border-grey-mid p-4 space-y-3">
                <h2 className="font-mono text-sm uppercase tracking-widest text-white">
                  STAFF CAR PARK
                </h2>
                <p className="font-mono text-xs text-grey-light">
                  STAFF ADD OR CHANGE THEIR PLATE IN THE WORKER APP. EVERY ADD/CHANGE NEEDS A NOTE AND
                  YOUR APPROVAL. TICK A PLATE ONCE YOU HAVE ENTERED IT INTO THE PARKING SYSTEM.
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.staffParkingEnabled}
                    onChange={(e) => patch('staffParkingEnabled', e.target.checked)}
                    className="h-4 w-4 accent-white"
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
                  />
                  <Input
                    label="Note for staff (optional)"
                    value={form.staffCarparkNotes ?? ''}
                    onChange={(e) => patch('staffCarparkNotes', e.target.value || null)}
                    placeholder="REAR GATE — SPACES 1–6"
                  />
                </div>
                <div className="border-t border-grey-mid pt-3">
                  <StaffPlatesPanel venueId={venueId} />
                </div>
              </section>
            </div>
          </div>

          <div className="border-t border-grey-mid pt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void save()} loading={saving}>
              SAVE FTP SETTINGS
            </Button>
            <Button onClick={() => void load()} variant="ghost" size="sm">
              ↻ RELOAD
            </Button>
            {message && <p className="font-mono text-xs text-success">{message}</p>}
            {error && <p className="font-mono text-xs text-danger">{error}</p>}
          </div>
        </>
      )}
    </div>
  )
}
