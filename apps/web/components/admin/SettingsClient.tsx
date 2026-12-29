'use client'

import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { SETTINGS_TABS, resolveTab, hubUrl } from '@/lib/hub-tabs'
import { LineTabs } from '@/components/admin/LineTabs'
import { FileBrowser } from '@/components/admin/FileBrowser'
import { ScheduledBackupsPanel } from '@/components/admin/ScheduledBackupsPanel'
import { ReleaseUpdatesClient } from '@/components/admin/ReleaseUpdatesClient'
import { StructureClient } from '@/components/admin/StructureClient'
import { VenueSetupClient } from '@/components/admin/VenueSetupClient'
import { FloorPlansClient } from '@/components/admin/FloorPlansClient'
import { RoomsPanel } from '@/components/admin/RoomsPanel'
import { UomsClient } from '@/app/admin/(protected)/uoms/UomsClient'
import { SuppliersClient } from '@/app/admin/(protected)/suppliers/SuppliersClient'
import { QRCodesClient } from '@/components/admin/QRCodesClient'
import { SwiftPosSalesClient } from '@/components/admin/SwiftPosSalesClient'
import { IvvySettingsClient } from '@/components/admin/IvvySettingsClient'
import { FtpSettingsClient } from '@/components/admin/FtpSettingsClient'
import { VenueSharingClient } from '@/components/admin/VenueSharingClient'
import { WeatherSettingsClient } from '@/components/admin/WeatherSettingsClient'
import { AvailabilityPresetEditor } from '@/components/admin/AvailabilityPresetEditor'
import { generateStaffPin } from '@/lib/secret-codes'
import { getActiveVenueId } from '@/lib/active-venue'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'
import {
  AVAILABILITY_WEEKDAYS,
  quarterHourOptions,
  resolveAvailabilityPresets,
  parseAvailabilityCutoff,
  describeAvailabilityCutoff,
  type AvailabilityPresetSection,
} from '@/lib/availability'
import { resolveTemperaturePickerSetting } from '@/lib/food-safety-temperature'

interface Venue {
  id: string
  name: string
  loadedRosterUrl: string | null
  googleCalendarUrl: string | null
  icalFeedUrl: string | null
  calendarImportEnabled: boolean
  externalRefreshMinutes: number
  availabilityLockDays: number
  availabilityCutoff: unknown
  availabilityPresets: unknown
  workerSessionTimeoutMinutes: number | null
  staffCanDeleteAvailabilityComments: boolean
  workerFoodSafetyEnabled?: boolean
  foodSafetyTemperaturePicker?: unknown
  dlcNotificationEmail?: string | null
  policeNotificationEmail?: string | null
  sellsAlcohol?: boolean
  alcoholContactPhone?: string | null
  alcoholContactFax?: string | null
  alcoholSignatoryName?: string | null
  alcoholSignatoryPosition?: string | null
  brandName?: string | null
  brandPhone?: string | null
  brandEmail?: string | null
  brandWebsite?: string | null
  brandLogoFile?: string | null
  googleReviewUrl?: string | null
  reviewRequestCooldownDays?: number | null
}

const PRESET_START_OPTIONS = quarterHourOptions().map((t) => ({ value: t, label: t }))

const REFRESH_OPTIONS = [
  { value: '0', label: 'MANUAL ONLY' },
  { value: '5', label: 'EVERY 5 MIN' },
  { value: '15', label: 'EVERY 15 MIN' },
  { value: '30', label: 'EVERY 30 MIN' },
  { value: '60', label: 'EVERY 60 MIN' },
]

function numericOrNull(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

function parseSkippedRows(value: unknown): { model: string; skipped: number }[] {
  if (!Array.isArray(value)) return []
  const rows: { model: string; skipped: number }[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.model === 'string' && typeof record.skipped === 'number') {
      rows.push({ model: record.model, skipped: record.skipped })
    }
  }
  return rows
}

function parseWarnings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function SettingsClient({
  staffId,
  role,
  sessionVenueId,
  defaultVenueId,
  venueIsDemo,
  grantedAreas,
  canManageFtp = role === 'ADMIN',
  canManageSharing = role === 'ADMIN',
}: {
  staffId: string
  role: string
  sessionVenueId: string
  defaultVenueId: string | null | undefined
  venueIsDemo: boolean
  grantedAreas?: string[]
  canManageFtp?: boolean
  canManageSharing?: boolean
}) {
  // Change password
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwMessage, setPwMessage] = useState('')
  const [pwError, setPwError] = useState('')

  // Change PIN
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [generatedPin, setGeneratedPin] = useState('')
  const [pinSaving, setPinSaving] = useState(false)
  const [pinMessage, setPinMessage] = useState('')
  const [pinError, setPinError] = useState('')

  // Default venue
  const [defVenueId, setDefVenueId] = useState(defaultVenueId ?? '')
  const [defSaving, setDefSaving] = useState(false)
  const [defMessage, setDefMessage] = useState('')

  // Integrations
  const [venues, setVenues] = useState<Venue[]>([])
  // The left panel is the only venue selector (#325). `defaultVenueId` is the
  // server-resolved active venue; '' means ALL VENUES (read-only aggregate).
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [loadedUrl, setLoadedUrl] = useState('')
  const [googleCalendarUrl, setGoogleCalendarUrl] = useState('')
  const [icalFeedUrl, setIcalFeedUrl] = useState('')
  const [calendarImportEnabled, setCalendarImportEnabled] = useState(true)
  const [refresh, setRefresh] = useState('0')
  const [intSaving, setIntSaving] = useState(false)
  const [intMessage, setIntMessage] = useState('')

  // Roster availability cut-off + quick-pick presets
  const [lockDays, setLockDays] = useState('0')
  const [cutoffOn, setCutoffOn] = useState(false)
  const [cutoffDay, setCutoffDay] = useState('4')
  const [cutoffTime, setCutoffTime] = useState('17:00')
  const [presets, setPresets] = useState<AvailabilityPresetSection[]>(() => resolveAvailabilityPresets(null))
  const [staffCanDeleteComments, setStaffCanDeleteComments] = useState(false)
  const [lockSaving, setLockSaving] = useState(false)
  const [lockMessage, setLockMessage] = useState('')

  // Worker phone-session idle timeout
  const [workerSessionMinutes, setWorkerSessionMinutes] = useState('15')
  const [workerSessionSaving, setWorkerSessionSaving] = useState(false)
  const [workerSessionMessage, setWorkerSessionMessage] = useState('')

  // Worker food-safety records screen (#406) — off by default.
  const [workerFoodSafetyOn, setWorkerFoodSafetyOn] = useState(false)
  const [workerFoodSafetySaving, setWorkerFoodSafetySaving] = useState(false)
  const [workerFoodSafetyMessage, setWorkerFoodSafetyMessage] = useState('')

  // Worker food-safety quick temperature picker (#498) — chilled defaults 4.5 / 0 / 10 / 0.5.
  const [tempPickerDefault, setTempPickerDefault] = useState('4.5')
  const [tempPickerMin, setTempPickerMin] = useState('0')
  const [tempPickerMax, setTempPickerMax] = useState('10')
  const [tempPickerStep, setTempPickerStep] = useState('0.5')
  const [tempPickerSaving, setTempPickerSaving] = useState(false)
  const [tempPickerMessage, setTempPickerMessage] = useState('')

  // Alcohol / licensing: venue liquor tracking + notification template recipients (#417, #431)
  // + council Notice of Management Change form contact/signatory settings (#434).
  const [sellsAlcohol, setSellsAlcohol] = useState(false)
  const [dlcNotificationEmail, setDlcNotificationEmail] = useState('')
  const [policeNotificationEmail, setPoliceNotificationEmail] = useState('')
  const [alcoholContactPhone, setAlcoholContactPhone] = useState('')
  const [alcoholContactFax, setAlcoholContactFax] = useState('')
  const [alcoholSignatoryName, setAlcoholSignatoryName] = useState('')
  const [alcoholSignatoryPosition, setAlcoholSignatoryPosition] = useState('')
  const [licenceEmailSaving, setLicenceEmailSaving] = useState(false)
  const [licenceEmailMessage, setLicenceEmailMessage] = useState('')

  // Print branding (#538) — A5 voucher/advert brand overrides + logo.
  const [brandName, setBrandName] = useState('')
  const [brandPhone, setBrandPhone] = useState('')
  const [brandEmail, setBrandEmail] = useState('')
  const [brandWebsite, setBrandWebsite] = useState('')
  const [brandLogoFile, setBrandLogoFile] = useState('')
  const [brandSaving, setBrandSaving] = useState(false)
  const [brandLogoUploading, setBrandLogoUploading] = useState(false)
  const [brandMessage, setBrandMessage] = useState('')
  const [brandError, setBrandError] = useState('')

  // Review requests (#537) — Google review URL + per-venue cooldown.
  const [googleReviewUrl, setGoogleReviewUrl] = useState('')
  const [reviewRequestCooldownDays, setReviewRequestCooldownDays] = useState('30')
  const [reviewSaving, setReviewSaving] = useState(false)
  const [reviewMessage, setReviewMessage] = useState('')
  const [reviewError, setReviewError] = useState('')

  // External API keys (public API)
  const [extKeys, setExtKeys] = useState<{ id: string; name: string; masked: string; lastUsedAt: string | null }[]>([])
  const [extKeyName, setExtKeyName] = useState('')
  const [extNewKey, setExtNewKey] = useState<string | null>(null)
  const [extKeyBusy, setExtKeyBusy] = useState(false)
  const [extMessage, setExtMessage] = useState('')

  // Demo venue
  const [demoVenue, setDemoVenue] = useState<{ id: string; name: string; isActive: boolean } | null>(null)
  const [demoIsActive, setDemoIsActive] = useState(false)
  const [demoSaving, setDemoSaving] = useState(false)
  const [demoMessage, setDemoMessage] = useState('')

  // Venue sharing moved to Settings → SHARING (#322); the GENERAL tab links there.

  // Backup & restore (admin only)
  const [backupLoading, setBackupLoading] = useState(false)
  const [backupMessage, setBackupMessage] = useState('')
  const [backupWarning, setBackupWarning] = useState('')
  const [backupError, setBackupError] = useState('')
  const [includeUploads, setIncludeUploads] = useState(false)
  const [restoreFile, setRestoreFile] = useState<File | null>(null)
  const [restoreMode, setRestoreMode] = useState<'replace' | 'merge'>('replace')
  const [restoreLoading, setRestoreLoading] = useState(false)
  const [restoreMessage, setRestoreMessage] = useState('')
  const [restoreError, setRestoreError] = useState('')
  const [restoreFailures, setRestoreFailures] = useState<{ model: string; error: string }[]>([])
  const [restoreSkipped, setRestoreSkipped] = useState<{ model: string; skipped: number }[]>([])
  const [restoreWarnings, setRestoreWarnings] = useState<string[]>([])
  const [confirmRestore, setConfirmRestore] = useState(false)

  useEffect(() => {
    fetch('/api/admin/venues').then((r) => r.json()).then((data: Venue[]) => {
      setVenues(data)
      const v = data.find((x) => x.id === venueId)
      if (v) applyVenue(v)
    })
    // The active venue itself comes from the left panel (page prop); this only
    // loads its integration settings.
  }, [venueId])

  useEffect(() => {
    if (!venueId) {
      setExtKeys([])
      return
    }
    const params = `?venueId=${encodeURIComponent(venueId)}`
    fetch(`/api/admin/api-keys${params}`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setExtKeys)
      .catch(() => {})
  }, [venueId])

  useEffect(() => {
    if (role !== 'ADMIN') return
    fetch('/api/admin/settings/demo-venue')
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d?.venue) {
          setDemoVenue(d.venue)
          setDemoIsActive(d.venue.isActive)
        }
      })
  }, [role])

  function applyVenue(v: Venue) {
    setLoadedUrl(v.loadedRosterUrl ?? '')
    setGoogleCalendarUrl(v.googleCalendarUrl ?? '')
    setIcalFeedUrl(v.icalFeedUrl ?? '')
    setCalendarImportEnabled(v.calendarImportEnabled ?? true)
    setRefresh(String(v.externalRefreshMinutes ?? 0))
    setLockDays(String(v.availabilityLockDays ?? 0))
    const cutoff = parseAvailabilityCutoff(v.availabilityCutoff)
    setCutoffOn(!!cutoff)
    setCutoffDay(String(cutoff?.day ?? 4))
    setCutoffTime(cutoff?.time ?? '17:00')
    setPresets(resolveAvailabilityPresets(v.availabilityPresets))
    setStaffCanDeleteComments(v.staffCanDeleteAvailabilityComments ?? false)
    setWorkerSessionMinutes(String(v.workerSessionTimeoutMinutes ?? 0))
    setWorkerFoodSafetyOn(v.workerFoodSafetyEnabled === true)
    setWorkerFoodSafetyMessage('')
    const tempPicker = resolveTemperaturePickerSetting(v.foodSafetyTemperaturePicker)
    setTempPickerDefault(String(tempPicker.defaultC))
    setTempPickerMin(String(tempPicker.minC))
    setTempPickerMax(String(tempPicker.maxC))
    setTempPickerStep(String(tempPicker.stepC))
    setTempPickerMessage('')
    setSellsAlcohol(v.sellsAlcohol === true)
    setDlcNotificationEmail(v.dlcNotificationEmail ?? '')
    setPoliceNotificationEmail(v.policeNotificationEmail ?? '')
    setAlcoholContactPhone(v.alcoholContactPhone ?? '')
    setAlcoholContactFax(v.alcoholContactFax ?? '')
    setAlcoholSignatoryName(v.alcoholSignatoryName ?? '')
    setAlcoholSignatoryPosition(v.alcoholSignatoryPosition ?? '')
    setLicenceEmailMessage('')
    setBrandName(v.brandName ?? '')
    setBrandPhone(v.brandPhone ?? '')
    setBrandEmail(v.brandEmail ?? '')
    setBrandWebsite(v.brandWebsite ?? '')
    setBrandLogoFile(v.brandLogoFile ?? '')
    setBrandMessage('')
    setBrandError('')
    setGoogleReviewUrl(v.googleReviewUrl ?? '')
    setReviewRequestCooldownDays(String(v.reviewRequestCooldownDays ?? 30))
    setReviewMessage('')
    setReviewError('')
  }

  function requireVenue(): boolean {
    if (venueId) return true
    setIntMessage('SELECT A VENUE IN THE LEFT PANEL')
    return false
  }

  async function generateExtKey() {
    if (!venueId) {
      setExtMessage('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    setExtKeyBusy(true)
    const res = await fetch('/api/admin/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: extKeyName || 'WEBSITE', venueId }),
    })
    setExtKeyBusy(false)
    if (res.ok) {
      const data = await res.json()
      setExtNewKey(data.key)
      setExtKeyName('')
      const params = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
      fetch(`/api/admin/api-keys${params}`).then((r) => (r.ok ? r.json() : [])).then(setExtKeys).catch(() => {})
    } else {
      const err = await res.json().catch(() => ({}))
      setExtMessage((err.error ?? 'GENERATE FAILED').toUpperCase())
    }
  }

  async function revokeExtKey(id: string) {
    if (!confirm('REVOKE THIS API KEY? THE WEBSITE PLUGIN WILL STOP WORKING.')) return
    const res = await fetch(`/api/admin/api-keys/${id}`, { method: 'DELETE' })
    if (res.ok) {
      setExtKeys((prev) => prev.filter((k) => k.id !== id))
      setExtMessage('KEY REVOKED')
    } else {
      setExtMessage('REVOKE FAILED')
    }
  }

  async function copyExtKey() {
    if (!extNewKey) return
    try {
      await navigator.clipboard.writeText(extNewKey)
      setExtMessage('KEY COPIED')
    } catch {
      setExtMessage('COPY FAILED')
    }
  }

  async function handleChangePassword() {
    if (!newPassword || !confirmPassword) { setPwError('ALL FIELDS REQUIRED'); return }
    if (newPassword.length < 8) { setPwError('PASSWORD MUST BE AT LEAST 8 CHARACTERS'); return }
    if (newPassword !== confirmPassword) { setPwError('PASSWORDS DO NOT MATCH'); return }
    setPwSaving(true); setPwError(''); setPwMessage('')
    const r = await fetch(`/api/admin/staff/${staffId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: newPassword }),
    })
    setPwSaving(false)
    if (r.ok) { setPwMessage('PASSWORD UPDATED'); setNewPassword(''); setConfirmPassword('') }
    else { const d = await r.json(); setPwError(d.error ?? 'UPDATE FAILED') }
  }

  async function handleChangePin() {
    if (!newPin || !confirmPin) { setPinError('ALL FIELDS REQUIRED'); return }
    if (!/^\d{2,4}$/.test(newPin)) { setPinError('PIN MUST BE 2-4 DIGITS'); return }
    if (newPin !== confirmPin) { setPinError('PINS DO NOT MATCH'); return }
    setPinSaving(true); setPinError(''); setPinMessage('')
    const r = await fetch(`/api/admin/staff/${staffId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: newPin }),
    })
    setPinSaving(false)
    if (r.ok) { setPinMessage('PIN UPDATED'); setNewPin(''); setConfirmPin(''); setGeneratedPin('') }
    else { const d = await r.json(); setPinError(d.error ?? 'UPDATE FAILED') }
  }

  async function savePrintBranding() {
    if (!requireVenue()) return
    setBrandSaving(true)
    setBrandMessage('')
    setBrandError('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brandName,
        brandPhone,
        brandEmail,
        brandWebsite,
        brandLogoFile: brandLogoFile || null,
      }),
    })
    setBrandSaving(false)
    if (r.ok) {
      const v = await r.json().catch(() => null)
      if (v?.id) setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setBrandMessage('SAVED')
    } else {
      const d = await r.json().catch(() => null)
      setBrandError(d?.error ?? 'SAVE FAILED')
    }
  }

  async function saveReviewRequestSettings() {
    if (!requireVenue()) return
    setReviewSaving(true)
    setReviewMessage('')
    setReviewError('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        googleReviewUrl,
        reviewRequestCooldownDays:
          reviewRequestCooldownDays.trim() === '' ? null : Number(reviewRequestCooldownDays),
      }),
    })
    setReviewSaving(false)
    if (r.ok) {
      const v = await r.json().catch(() => null)
      if (v?.id) {
        setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
        setGoogleReviewUrl(v.googleReviewUrl ?? '')
        setReviewRequestCooldownDays(String(v.reviewRequestCooldownDays ?? 30))
      }
      setReviewMessage('SAVED')
    } else {
      const d = await r.json().catch(() => null)
      setReviewError(d?.error ?? 'SAVE FAILED')
    }
  }

  async function uploadBrandLogo(file: File) {
    if (!venueId) {
      setBrandError('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    setBrandLogoUploading(true)
    setBrandError('')
    setBrandMessage('')
    try {
      const form = new FormData()
      form.append('file', file)
      const r = await fetch(`/api/admin/print-media?venueId=${encodeURIComponent(venueId)}`, {
        method: 'POST',
        body: form,
      })
      const d = await r.json().catch(() => null)
      if (r.ok && d?.file) {
        setBrandLogoFile(d.file)
      } else {
        setBrandError(d?.error ?? 'LOGO UPLOAD FAILED')
      }
    } catch {
      setBrandError('LOGO UPLOAD FAILED')
    } finally {
      setBrandLogoUploading(false)
    }
  }

  async function saveIntegrations() {
    if (!requireVenue()) return
    setIntSaving(true); setIntMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // Send the whole block so one save never clobbers the other fields.
      body: JSON.stringify({
        loadedRosterUrl: loadedUrl,
        googleCalendarUrl,
        calendarImportEnabled,
        externalRefreshMinutes: Number(refresh),
      }),
    })
    setIntSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setIntMessage('SAVED')
    } else setIntMessage('SAVE FAILED')
  }

  async function removeGoogleCalendarLink() {
    if (!requireVenue()) return
    if (
      !confirm(
        'REMOVE THE GOOGLE CALENDAR LINK AND THE LEGACY .ICS SUBSCRIPTION? THIS ALSO REMOVES THE CALENDAR → EVENTS IFRAME. EXISTING IMPORTED EVENTS AND FEEDS ARE NOT DELETED.',
      )
    ) {
      return
    }
    setIntSaving(true); setIntMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        loadedRosterUrl: loadedUrl,
        googleCalendarUrl: '',
        icalFeedUrl: '',
        calendarImportEnabled,
        externalRefreshMinutes: Number(refresh),
      }),
    })
    setIntSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setGoogleCalendarUrl('')
      setIcalFeedUrl('')
      setIntMessage('LINK REMOVED')
    } else setIntMessage('REMOVE FAILED')
  }

  async function saveAvailabilityLock() {
    if (!requireVenue()) return
    setLockSaving(true); setLockMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        availabilityLockDays: Math.max(0, Math.floor(Number(lockDays) || 0)),
        availabilityCutoff: cutoffOn ? { day: Number(cutoffDay), time: cutoffTime } : null,
        availabilityPresets: { sections: presets },
        staffCanDeleteAvailabilityComments: staffCanDeleteComments,
      }),
    })
    setLockSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      // The server normalises the saved sections (labels, keys, times) — show
      // exactly what was stored rather than the pre-normalised draft.
      setPresets(resolveAvailabilityPresets(v.availabilityPresets))
      setLockMessage('SAVED')
    } else setLockMessage('SAVE FAILED')
  }

  async function saveWorkerSession() {
    if (!requireVenue()) return
    const raw = workerSessionMinutes.trim()
    if (raw !== '' && raw !== '0') {
      const n = Number(raw)
      if (!Number.isFinite(n) || n < 5 || n > 480) {
        setWorkerSessionMessage('ENTER 5–480 MINUTES (0 = SERVER DEFAULT)')
        return
      }
    }
    setWorkerSessionSaving(true); setWorkerSessionMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workerSessionTimeoutMinutes: raw === '' || raw === '0' ? null : Math.round(Number(raw)),
      }),
    })
    setWorkerSessionSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setWorkerSessionMinutes(String(v.workerSessionTimeoutMinutes ?? 0))
      setWorkerSessionMessage('SAVED')
    } else setWorkerSessionMessage('SAVE FAILED')
  }

  async function saveWorkerFoodSafety() {
    if (!requireVenue()) return
    setWorkerFoodSafetySaving(true)
    setWorkerFoodSafetyMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerFoodSafetyEnabled: workerFoodSafetyOn }),
    })
    setWorkerFoodSafetySaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setWorkerFoodSafetyOn(v.workerFoodSafetyEnabled === true)
      setWorkerFoodSafetyMessage('SAVED')
    } else {
      setWorkerFoodSafetyMessage('SAVE FAILED')
    }
  }

  async function saveTemperaturePicker() {
    if (!requireVenue()) return
    const defaultC = numericOrNull(tempPickerDefault)
    const minC = numericOrNull(tempPickerMin)
    const maxC = numericOrNull(tempPickerMax)
    const stepC = numericOrNull(tempPickerStep)
    if (defaultC === null || minC === null || maxC === null || stepC === null) {
      setTempPickerMessage('ENTER NUMBERS FOR DEFAULT, MIN, MAX AND STEP')
      return
    }
    if (minC >= maxC) {
      setTempPickerMessage('MIN MUST BE BELOW MAX')
      return
    }
    if (stepC <= 0) {
      setTempPickerMessage('STEP MUST BE GREATER THAN 0')
      return
    }
    if (defaultC < minC || defaultC > maxC) {
      setTempPickerMessage('DEFAULT MUST BE WITHIN MIN AND MAX')
      return
    }
    setTempPickerSaving(true)
    setTempPickerMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ foodSafetyTemperaturePicker: { defaultC, minC, maxC, stepC } }),
    })
    setTempPickerSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      const resolved = resolveTemperaturePickerSetting(v.foodSafetyTemperaturePicker)
      setTempPickerDefault(String(resolved.defaultC))
      setTempPickerMin(String(resolved.minC))
      setTempPickerMax(String(resolved.maxC))
      setTempPickerStep(String(resolved.stepC))
      setTempPickerMessage('SAVED')
    } else {
      const d = await r.json().catch(() => ({}))
      setTempPickerMessage(String(d.error ?? 'SAVE FAILED').toUpperCase())
    }
  }

  async function saveLicenceNotifications() {
    if (!requireVenue()) return
    setLicenceEmailSaving(true)
    setLicenceEmailMessage('')
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sellsAlcohol,
        dlcNotificationEmail,
        policeNotificationEmail,
        alcoholContactPhone,
        alcoholContactFax,
        alcoholSignatoryName,
        alcoholSignatoryPosition,
      }),
    })
    setLicenceEmailSaving(false)
    if (r.ok) {
      const v = await r.json()
      setVenues((prev) => prev.map((x) => (x.id === v.id ? { ...x, ...v } : x)))
      setSellsAlcohol(v.sellsAlcohol === true)
      setDlcNotificationEmail(v.dlcNotificationEmail ?? '')
      setPoliceNotificationEmail(v.policeNotificationEmail ?? '')
      setAlcoholContactPhone(v.alcoholContactPhone ?? '')
      setAlcoholContactFax(v.alcoholContactFax ?? '')
      setAlcoholSignatoryName(v.alcoholSignatoryName ?? '')
      setAlcoholSignatoryPosition(v.alcoholSignatoryPosition ?? '')
      setLicenceEmailMessage('SAVED')
    } else {
      const d = await r.json().catch(() => ({}))
      setLicenceEmailMessage(String(d.error ?? 'SAVE FAILED').toUpperCase())
    }
  }

  async function toggleDemoVenue() {
    if (!demoVenue) return
    setDemoSaving(true); setDemoMessage('')
    const next = !demoIsActive
    const r = await fetch('/api/admin/settings/demo-venue', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: next }),
    })
    setDemoSaving(false)
    if (r.ok) {
      const d = await r.json()
      setDemoIsActive(d.venue.isActive)
      setDemoMessage(`DEMO VENUE ${d.venue.isActive ? 'ENABLED' : 'DISABLED'}`)
    } else {
      setDemoMessage('UPDATE FAILED')
    }
  }

  async function handleBackup() {
    setBackupLoading(true); setBackupError(''); setBackupMessage(''); setBackupWarning('')
    try {
      const r = await fetch(`/api/admin/backup${includeUploads ? '?uploads=1' : ''}`)
      if (!r.ok) { const d = await r.json(); setBackupError(d.error ?? 'BACKUP FAILED'); setBackupLoading(false); return }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const disposition = r.headers.get('Content-Disposition') ?? ''
      const match = disposition.match(/filename="(.+)"/)
      a.download = match?.[1] ?? 'hospo-ops-backup.json'
      a.click()
      URL.revokeObjectURL(url)
      const failedTables = Number(r.headers.get('X-Backup-Failed-Tables') ?? '0')
      if (failedTables > 0) {
        setBackupWarning(
          `DOWNLOADED — WARNING: ${failedTables} TABLE${failedTables === 1 ? '' : 'S'} FAILED`,
        )
      } else {
        setBackupMessage('DOWNLOADED')
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'BACKUP FAILED')
    }
    setBackupLoading(false)
  }

  async function handleRestore() {
    if (!restoreFile) { setRestoreError('SELECT A FILE'); return }
    setRestoreLoading(true); setRestoreError(''); setRestoreMessage(''); setRestoreFailures([])
    setRestoreSkipped([]); setRestoreWarnings([])
    try {
      const form = new FormData()
      form.append('file', restoreFile)
      form.append('mode', restoreMode)
      const r = await fetch('/api/admin/backup/restore', { method: 'POST', body: form })
      const d = await r.json().catch(() => null)
      const skipped = parseSkippedRows(d?.skipped)
      setRestoreSkipped(skipped)
      setRestoreWarnings(parseWarnings(d?.warnings))
      if (!r.ok) {
        setRestoreError(d?.error ?? `RESTORE FAILED (HTTP ${r.status})`)
        setRestoreFailures(Array.isArray(d?.failed) ? d.failed : [])
        return
      }
      const failed = Array.isArray(d?.failed) ? d.failed : []
      const resultMode = d?.mode === 'merge' || d?.mode === 'replace' ? d.mode : restoreMode
      const uploadFailures = Array.isArray(d?.uploads?.failed) ? d.uploads.failed.length : 0
      let message = failed.length > 0
        ? `RESTORED ${d?.models ?? 0} TABLES · FAILED: ${failed.map((f: { model: string }) => f.model).join(', ')}`
        : resultMode === 'replace'
          ? `RESTORED ${d?.models ?? 0} TABLES`
          : `RESTORED · ${d?.models ?? 'DATABASE'} · RE-SEEDING RECOMMENDED`
      if (uploadFailures > 0) message += ` · ${uploadFailures} UPLOADS FAILED`
      setRestoreMessage(message)
      setRestoreFailures(failed)
      setConfirmRestore(false); setRestoreFile(null)
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'RESTORE FAILED')
    } finally {
      setRestoreLoading(false)
    }
  }

  const router = useRouter()
  const searchParams = useSearchParams()
  // FILES is admin-only; FTP is ADMIN + unrestricted MANAGER only (no grant
  // key); ROOMS (Areas + their calendars) is gated on the same `team` area its
  // APIs guard (`team.roster.view|edit`), so a restricted manager never sees a
  // tab that would only 403. A hidden tab is never seen and a URL request falls
  // back to the first visible tab.
  const settingsTabs = SETTINGS_TABS.filter((t) => {
    if (t.id === 'files' || t.id === 'updates') return role === 'ADMIN'
    if (t.id === 'ftp') return canManageFtp
    if (t.id === 'sharing') return canManageSharing
    if (t.id === 'rooms') return !grantedAreas || grantedAreas.includes('team')
    // IVVY reads/writes the events area (bookings + BEOs).
    if (t.id === 'ivvy') return !grantedAreas || grantedAreas.includes('events')
    // WEATHER reads/writes the dashboard.overview grant pair (#234).
    if (t.id === 'weather') return !grantedAreas || grantedAreas.includes('dashboard')
    if (t.id === 'floorplans') return !grantedAreas || grantedAreas.includes('floorplans')
    return true
  })
  const { tab } = resolveTab(settingsTabs, searchParams.get('tab'), null)

  function go(nextTab: string) {
    router.push(hubUrl('/admin/settings', nextTab), { scroll: false })
  }

  return (
    <div className="min-h-screen bg-black flex flex-col">
      <LineTabs tabs={settingsTabs} tab={tab} onNavigate={go} />
      <div className="flex-1 p-4 md:p-6">
        {tab === 'general' && (
          <div className="space-y-8">
            <h1 className="font-mono text-xl font-bold uppercase tracking-widest">SETTINGS</h1>

      {/* Integrations */}
      <div className="max-w-2xl border-l-4 border-l-white pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">INTEGRATIONS</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          ROOMS AND THEIR CALENDARS NOW LIVE IN SETTINGS → ROOMS. THIS PAGE KEEPS THE LOADED ROSTER EMBED LINK, THE GOOGLE CALENDAR LINK + IMPORT SWITCH, AND THE AUTO-REFRESH INTERVAL.
        </p>
        <div className="space-y-3">
          {!venueId && (
            <div className="border border-warning px-3 py-2">
              <span className="font-mono text-2xs uppercase tracking-wider text-warning">
                SELECT A VENUE IN THE LEFT PANEL
              </span>
              <span className="font-mono text-2xs uppercase text-grey-light">
                {' '}· INTEGRATIONS ARE VENUE-SCOPED; ALL VENUES IS READ-ONLY
              </span>
            </div>
          )}

          <Textarea label="Loaded roster — public link (live embed tab only)" value={loadedUrl} onChange={(e) => setLoadedUrl(e.target.value)} placeholder="https://loadedhub.com/App/PublicRoster#/roster/..." />
          <Select label="Auto-refresh / re-sync interval" value={refresh} onChange={(e) => setRefresh(e.target.value)} options={REFRESH_OPTIONS} />
          <Textarea label="Google Calendar — embed link (live embed + planner import)" value={googleCalendarUrl} onChange={(e) => setGoogleCalendarUrl(e.target.value)} placeholder="https://calendar.google.com/calendar/embed?src=..." />
          {icalFeedUrl && (
            <div className="border border-grey-mid p-3 space-y-1">
              <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">
                Legacy .ics subscription — imported, read-only
              </div>
              <div className="font-mono text-xs text-white break-all">{icalFeedUrl}</div>
              <p className="font-mono text-2xs uppercase text-grey-light">
                REMOVE GOOGLE CALENDAR LINK ALSO CLEARS THIS SUBSCRIPTION.
              </p>
            </div>
          )}

          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">Calendar import</div>
              <button
                type="button"
                aria-label="Calendar import"
                onClick={() => setCalendarImportEnabled(!calendarImportEnabled)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${calendarImportEnabled ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {calendarImportEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              OFF STOPS NEW CALENDAR IMPORTS AND FEED/ROOM CREATION. EXISTING IMPORTED EVENTS AND FEEDS ARE NOT DELETED. THE LINK STILL POWERS THE CALENDAR → EVENTS EMBED.
            </p>
          </div>

          {intMessage && <p className={`font-mono text-xs ${intMessage.includes('FAILED') ? 'text-danger' : 'text-success'}`}>{intMessage}</p>}
          <div className="flex items-center gap-2 flex-wrap">
            <Button onClick={saveIntegrations} loading={intSaving} size="sm" disabled={!venueId}>SAVE INTEGRATIONS</Button>
            <Button onClick={removeGoogleCalendarLink} loading={intSaving} size="sm" variant="danger" disabled={!venueId}>REMOVE GOOGLE CALENDAR LINK</Button>
          </div>
        </div>
      </div>

      {/* Print branding (#538) — A5 voucher/advert brand overrides + logo */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">PRINT BRANDING</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          USED ON A5 VOUCHER AND ADVERT SHEETS. BLANK FIELDS FALL BACK TO THE VENUE NAME AND ADDRESS. THE LOGO MUST BE AN UPLOADED PNG, JPEG OR WEBP IMAGE — REMOTE IMAGES ARE NEVER FETCHED.
        </p>
        <div className="space-y-3">
          {!venueId && (
            <div className="border border-warning px-3 py-2">
              <span className="font-mono text-2xs uppercase tracking-wider text-warning">
                SELECT A VENUE IN THE LEFT PANEL
              </span>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input
              label="Brand name"
              aria-label="Brand name"
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              placeholder={venues.find((v) => v.id === venueId)?.name ?? 'VENUE NAME'}
            />
            <Input
              label="Brand phone"
              aria-label="Brand phone"
              value={brandPhone}
              onChange={(e) => setBrandPhone(e.target.value)}
              placeholder="09 000 0000"
            />
            <Input
              label="Brand email"
              aria-label="Brand email"
              type="email"
              value={brandEmail}
              onChange={(e) => setBrandEmail(e.target.value)}
              placeholder="hello@venue.co.nz"
            />
            <Input
              label="Brand website"
              aria-label="Brand website"
              value={brandWebsite}
              onChange={(e) => setBrandWebsite(e.target.value)}
              placeholder="venue.co.nz"
            />
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {brandLogoFile ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/upload/${encodeURIComponent(brandLogoFile)}`}
                alt="Print brand logo"
                className="h-12 w-12 border border-grey-mid object-contain bg-white"
              />
            ) : (
              <span className="font-mono text-2xs uppercase text-grey-light">NO LOGO</span>
            )}
            <label className="cursor-pointer font-mono text-xs uppercase border border-grey-mid px-2 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors">
              {brandLogoUploading ? 'UPLOADING…' : brandLogoFile ? 'REPLACE LOGO' : 'UPLOAD LOGO'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void uploadBrandLogo(f)
                }}
              />
            </label>
            {brandLogoFile && (
              <button
                type="button"
                onClick={() => setBrandLogoFile('')}
                className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors"
              >
                REMOVE LOGO
              </button>
            )}
          </div>
          {brandError && <p className="font-mono text-xs text-danger">{brandError}</p>}
          {brandMessage && <p className="font-mono text-xs text-success">{brandMessage}</p>}
          <Button onClick={savePrintBranding} loading={brandSaving} size="sm" disabled={!venueId}>
            SAVE PRINT BRANDING
          </Button>
        </div>
      </div>

      {/* Review requests (#537) — Google review URL + per-venue cooldown */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4" data-testid="settings-review-requests">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">REVIEW REQUESTS</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          THE GOOGLE REVIEW URL IS USED FOR THE {'{{review_url}}'} MERGE FIELD, THE SHARE LINK
          CHANNEL AND PRINT SHEETS. ONLY HTTP:// OR HTTPS:// URLS ARE ACCEPTED; LEAVE BLANK TO
          CLEAR. THE COOLDOWN IS THE MINIMUM NUMBER OF DAYS BEFORE THE SAME CUSTOMER CAN BE SENT
          ANOTHER REVIEW REQUEST AT THIS VENUE (1-365; LEAVE BLANK FOR THE DEFAULT 30).
        </p>
        <div className="space-y-3">
          {!venueId && (
            <div className="border border-warning px-3 py-2">
              <span className="font-mono text-2xs uppercase tracking-wider text-warning">
                SELECT A VENUE IN THE LEFT PANEL
              </span>
            </div>
          )}
          <Input
            label="Google review URL"
            aria-label="Google review URL"
            value={googleReviewUrl}
            onChange={(e) => setGoogleReviewUrl(e.target.value)}
            placeholder="https://g.page/r/..."
          />
          <Input
            label="Review request cooldown (days)"
            aria-label="Review request cooldown (days)"
            type="number"
            value={reviewRequestCooldownDays}
            onChange={(e) => setReviewRequestCooldownDays(e.target.value)}
            placeholder="30"
          />
          <p className="font-mono text-2xs uppercase text-grey-light">
            LEAVE BLANK TO USE THE DEFAULT 30 DAYS. VALUES ARE CLAMPED TO 1-365.
          </p>
          {reviewError && (
            <p role="alert" className="font-mono text-xs text-danger">
              {reviewError}
            </p>
          )}
          {reviewMessage && <p className="font-mono text-xs text-success">{reviewMessage}</p>}
          <Button
            onClick={saveReviewRequestSettings}
            loading={reviewSaving}
            size="sm"
            disabled={!venueId}
          >
            SAVE REVIEW REQUEST SETTINGS
          </Button>
        </div>
      </div>

      {/* Alcohol / licensing: venue liquor tracking + notification template recipients */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">ALCOHOL / LICENSING</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          SELLS ALCOHOL SHOWS THE VENUE LICENCE SECTION ON TEAM → LICENCES (ON-LICENCE / OFF-LICENCE / CLUB LICENCE / SPECIAL LICENCE). TURNING IT OFF NEVER DELETES EXISTING VENUE LICENCES. THE EMAIL ADDRESSES ARE USED BY THE DLC / POLICE EMAIL TEMPLATE IN THE STAFF LICENCE REGISTER. NOTHING IS SENT AUTOMATICALLY — THE TEMPLATE OPENS A MAILTO LINK OR COPIES THE TEXT. LEAVE BLANK TO SHOW SET IN SETTINGS. CONTACT PHONE, FAX AND THE SIGNATORY NAME/POSITION ARE PRINTED ON THE PREFILLED COUNCIL NOTICE OF MANAGEMENT CHANGE FORM; THE DOWNLOADED FORM IS ATTACHED TO THE EMAIL MANUALLY.
        </p>
        <div className="space-y-3">
          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Sells alcohol</div>
              <button
                type="button"
                aria-label="Sells alcohol"
                onClick={() => setSellsAlcohol(!sellsAlcohol)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${sellsAlcohol ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {sellsAlcohol ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="font-mono text-xs uppercase text-grey-light">
              OFF SHOWS AN &ldquo;ALCOHOL LICENCE TRACKING IS OFF - TURN ON IN SETTINGS&rdquo; NOTICE ON TEAM → LICENCES; EXISTING VENUE LICENCES AND THEIR CALENDAR EXPIRY LINES ARE KEPT.
            </p>
          </div>
          <Input
            label="DLC notification email"
            aria-label="DLC notification email"
            type="email"
            value={dlcNotificationEmail}
            onChange={(e) => setDlcNotificationEmail(e.target.value)}
            placeholder="dlc@example.org"
          />
          <Input
            label="Police notification email"
            aria-label="Police notification email"
            type="email"
            value={policeNotificationEmail}
            onChange={(e) => setPoliceNotificationEmail(e.target.value)}
            placeholder="police@example.org"
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input
              label="Contact phone (council form)"
              aria-label="Alcohol contact phone"
              value={alcoholContactPhone}
              onChange={(e) => setAlcoholContactPhone(e.target.value)}
              placeholder="09 520 0304"
            />
            <Input
              label="Contact fax (optional)"
              aria-label="Alcohol contact fax"
              value={alcoholContactFax}
              onChange={(e) => setAlcoholContactFax(e.target.value)}
              placeholder="OPTIONAL"
            />
            <Input
              label="Signatory name (licensee)"
              aria-label="Alcohol signatory name"
              value={alcoholSignatoryName}
              onChange={(e) => setAlcoholSignatoryName(e.target.value)}
              placeholder="FULL NAME"
            />
            <Input
              label="Signatory position"
              aria-label="Alcohol signatory position"
              value={alcoholSignatoryPosition}
              onChange={(e) => setAlcoholSignatoryPosition(e.target.value)}
              placeholder="DIRECTOR"
            />
          </div>
          {licenceEmailMessage && (
            <p className={`font-mono text-xs ${licenceEmailMessage === 'SAVED' ? 'text-success' : 'text-danger'}`}>
              {licenceEmailMessage}
            </p>
          )}
          <Button onClick={saveLicenceNotifications} loading={licenceEmailSaving} size="sm" disabled={!venueId}>
            SAVE
          </Button>
        </div>
      </div>

      {/* Roster availability cut-off */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">ROSTER AVAILABILITY</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          STAFF SET THEIR OWN AVAILABILITY FROM THE WORKER APP AND IT OVERLAYS THE ROSTER EDITOR. THIS CUT-OFF LOCKS NEAR-TERM DAYS SO AVAILABILITY CANNOT CHANGE WHILE YOU ARE BUILDING OR RUNNING A ROSTER. 0 = NO LOCK.
        </p>
        <div className="space-y-3">
          <Input label="Lock-out (days before today)" type="number" min="0" value={lockDays} onChange={(e) => setLockDays(e.target.value)} />

          <div className="border border-grey-mid p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">Weekly request deadline</div>
              <button
                onClick={() => setCutoffOn(!cutoffOn)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${cutoffOn ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {cutoffOn ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              AFTER THIS DEADLINE, WORKER CHANGES FOR THE COMING ROSTER WEEK ARE SENT TO YOU AS REQUESTS INSTEAD OF AUTO-APPROVING.
            </p>
            {cutoffOn && (
              <div className="grid grid-cols-2 gap-3">
                <Select
                  label="Deadline day"
                  value={cutoffDay}
                  onChange={(e) => setCutoffDay(e.target.value)}
                  options={AVAILABILITY_WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))}
                />
                <Select
                  label="Deadline time"
                  value={cutoffTime}
                  onChange={(e) => setCutoffTime(e.target.value)}
                  options={PRESET_START_OPTIONS}
                />
              </div>
            )}
            {cutoffOn && (
              <p className="font-mono text-2xs uppercase text-white">
                CHANGES AFTER {describeAvailabilityCutoff({ day: Number(cutoffDay), time: cutoffTime })} NEED MANAGER APPROVAL.
              </p>
            )}
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-2xs uppercase text-grey-light tracking-wider">Staff may delete their own comments</div>
              <button
                type="button"
                aria-label="Staff may delete their own availability comments"
                onClick={() => setStaffCanDeleteComments(!staffCanDeleteComments)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${staffCanDeleteComments ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {staffCanDeleteComments ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              OFF (DEFAULT): ONLY MANAGERS CAN DELETE AVAILABILITY COMMENTS. WORKERS CAN STILL ADD THEM.
            </p>
          </div>

          <AvailabilityPresetEditor value={presets} onChange={setPresets} />

          {lockMessage && <p className={`font-mono text-xs ${lockMessage === 'SAVED' ? 'text-success' : 'text-danger'}`}>{lockMessage}</p>}
          <Button onClick={saveAvailabilityLock} loading={lockSaving} size="sm" disabled={!venueId}>SAVE</Button>
        </div>
      </div>

      {/* Worker phone session */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">WORKER SESSION</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          HOW MANY MINUTES A STAFF MEMBER&apos;S PHONE STAYS SIGNED IN AFTER THEIR LAST TAP. ACTIVE USE KEEPS THE SESSION ALIVE; IDLE TIME SIGNS THEM OUT AND ASKS FOR THEIR PIN AGAIN. 5–480 MINUTES. 0 = SERVER DEFAULT.
        </p>
        <div className="space-y-3">
          <Input
            label="Inactivity timeout (minutes)"
            type="number"
            min="0"
            max="480"
            value={workerSessionMinutes}
            onChange={(e) => setWorkerSessionMinutes(e.target.value)}
          />
          {workerSessionMessage && (
            <p className={`font-mono text-xs ${workerSessionMessage === 'SAVED' ? 'text-success' : 'text-danger'}`}>
              {workerSessionMessage}
            </p>
          )}
          <Button onClick={saveWorkerSession} loading={workerSessionSaving} size="sm" disabled={!venueId}>SAVE</Button>
        </div>
      </div>

      {/* Worker food-safety records screen (#406) */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">WORKER FOOD SAFETY</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          TURNS ON THE FOOD SAFETY TILE IN THE WORKER APP. WHEN ON, ANY STAFF MEMBER SIGNED IN TO THE VENUE CAN LOG THE FLOOR CHECKS (FRIDGE TEMPERATURES, OPENING / CLOSING CHECKS, DAILY CLEANING, DELIVERY NOTES, STAFF SICKNESS, THERMOMETER CALIBRATION AND INCIDENTS) FROM THEIR PHONE AND SEE RECENT RECORDS. FAILURES RAISE AN ALERT THE SAME WAY AS THE ADMIN RECORDS TAB. TURNING IT OFF HIDES THE TILE AND REFUSES WORKER SAVES WITHOUT DELETING EXISTING RECORDS.
        </p>
        <div className="space-y-3">
          <div className="border border-grey-mid p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Worker food safety screen</div>
              <button
                type="button"
                aria-label="Worker food safety screen"
                onClick={() => setWorkerFoodSafetyOn(!workerFoodSafetyOn)}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${workerFoodSafetyOn ? 'border-success text-success' : 'border-grey-mid text-grey-light'}`}
              >
                {workerFoodSafetyOn ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="font-mono text-xs uppercase text-grey-light">
              OFF (DEFAULT): NO WORKER TILE AND THE WORKER FOOD SAFETY API REJECTS. EXISTING RECORDS ARE KEPT.
            </p>
          </div>
          {workerFoodSafetyMessage && (
            <p className={`font-mono text-xs ${workerFoodSafetyMessage === 'SAVED' ? 'text-success' : 'text-danger'}`}>
              {workerFoodSafetyMessage}
            </p>
          )}
          <Button onClick={saveWorkerFoodSafety} loading={workerFoodSafetySaving} size="sm" disabled={!venueId}>
            SAVE
          </Button>
        </div>
      </div>

      {/* Worker food-safety quick temperature picker (#498) */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">FOOD SAFETY TEMPERATURE</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          QUICK TEMPERATURE PICKER FOR THE WORKER FRIDGE / CHILLER CHECK (DEGREES C): DEFAULT 4.5, MIN 0, MAX 10, STEP 0.5. FREEZER CHECKS USE A FIXED -25 TO -15 BAND (DEFAULT -18). THE NUMERIC INPUT STILL ACCEPTS ANY VALUE AND THE PASS / FAIL VERDICT IS UNCHANGED. NEW RECORDS START AT THE DEFAULT; EXISTING RECORDS ARE NEVER PREFILLED.
        </p>
        <div className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Input
              label="Default (°C)"
              aria-label="Default temperature"
              type="number"
              step="0.5"
              value={tempPickerDefault}
              onChange={(e) => setTempPickerDefault(e.target.value)}
            />
            <Input
              label="Min (°C)"
              aria-label="Minimum temperature"
              type="number"
              step="0.5"
              value={tempPickerMin}
              onChange={(e) => setTempPickerMin(e.target.value)}
            />
            <Input
              label="Max (°C)"
              aria-label="Maximum temperature"
              type="number"
              step="0.5"
              value={tempPickerMax}
              onChange={(e) => setTempPickerMax(e.target.value)}
            />
            <Input
              label="Step (°C)"
              aria-label="Temperature step"
              type="number"
              step="0.1"
              value={tempPickerStep}
              onChange={(e) => setTempPickerStep(e.target.value)}
            />
          </div>
          {tempPickerMessage && (
            <p className={`font-mono text-xs ${tempPickerMessage === 'SAVED' ? 'text-success' : 'text-danger'}`}>
              {tempPickerMessage}
            </p>
          )}
          <Button onClick={saveTemperaturePicker} loading={tempPickerSaving} size="sm" disabled={!venueId}>
            SAVE
          </Button>
        </div>
      </div>

      {/* External API */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">EXTERNAL API</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          KEYS FOR EXTERNAL SYSTEMS TO READ THIS VENUE&apos;S SERVICES + AVAILABILITY AND CREATE BOOKINGS. THE KEY IS SHOWN ONCE — COPY IT NOW.
        </p>
        <div className="space-y-3">
          {!venueId && (
            <div className="border border-warning px-3 py-2">
              <span className="font-mono text-2xs uppercase tracking-wider text-warning">
                SELECT A VENUE IN THE LEFT PANEL
              </span>
            </div>
          )}
          {extNewKey && (
            <div className="border border-info p-3 space-y-2">
              <div className="font-mono text-xs text-white break-all">{extNewKey}</div>
              <Button size="sm" onClick={copyExtKey}>COPY KEY</Button>
            </div>
          )}
          {extKeys.length > 0 && (
            <div className="divide-y divide-grey-mid border border-grey-mid">
              {extKeys.map((k) => (
                <div key={k.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div>
                    <div className="font-mono text-xs text-white uppercase">{k.name}</div>
                    <div className="font-mono text-xs text-grey-light">
                      {k.masked}
                      {k.lastUsedAt ? ` · LAST USED ${k.lastUsedAt.slice(0, 10)}` : ' · NEVER USED'}
                    </div>
                  </div>
                  <Button size="sm" variant="danger" onClick={() => revokeExtKey(k.id)}>REVOKE</Button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Input label="KEY NAME" value={extKeyName} onChange={(e) => setExtKeyName(e.target.value)} placeholder="WEBSITE PLUGIN" />
            </div>
            <Button size="sm" variant="ghost" onClick={generateExtKey} loading={extKeyBusy} disabled={!venueId}>+ GENERATE</Button>
          </div>
          {extMessage && <p className="font-mono text-xs text-grey-light">{extMessage}</p>}
        </div>
      </div>

      {/* Demo Venue (admin only) */}
      {role === 'ADMIN' && demoVenue && (
        <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
          <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">DEMO VENUE</h2>
          <p className="font-mono text-xs text-grey-light mb-3">
            THE DEMO VENUE IS A SEEDED SAMPLE VENUE FOR EVALUATION AND PRESENTATION. WHEN DISABLED IT IS HIDDEN FROM WORKER VIEWS, VENUE LISTS, AND MANAGER LOGINS. ADMIN LOGIN AND DIRECT ACCESS STILL WORK. DEMO DATA IS READ-ONLY FOR NON-ADMIN USERS AND IS EXCLUDED FROM ALL SYNCS.
          </p>
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <button
                onClick={toggleDemoVenue}
                disabled={demoSaving}
                className={`font-mono text-xs uppercase px-3 py-1.5 border ${demoIsActive ? 'border-success text-success' : 'border-grey-mid text-grey-light'} disabled:opacity-40`}
              >
                {demoIsActive ? 'ENABLED' : 'DISABLED'}
              </button>
              <span className="font-mono text-xs text-grey-light">
                {demoVenue.name}
              </span>
            </div>
            {demoMessage && <p className={`font-mono text-xs ${demoMessage.includes('FAILED') ? 'text-danger' : 'text-success'}`}>{demoMessage}</p>}
          </div>
        </div>
      )}

      {/* Backup & Restore (admin only) */}
      {role === 'ADMIN' && (
        <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
          <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">BACKUP & RESTORE</h2>
          <p className="font-mono text-xs text-grey-light mb-3">
            DOWNLOAD A JSON EXPORT OF THE WHOLE DATABASE (OPTIONALLY INCLUDING UPLOADED FILES) — THIS IS THE ONLY FORMAT RESTORE ACCEPTS. REPLACE (DEFAULT) ERASES ALL EXISTING DATA FIRST AND LOADS THE BACKUP IN ONE TRANSACTION; MERGE ADDS MISSING ROWS BY ID (THE VENUE ROW IS UPDATED). FOR A SQL DUMP/RESTORE, RUN pg_dump/psql ON THE HOST.
          </p>
          <div className="space-y-4">
            {/* Backup */}
              <div className="flex items-center gap-2 flex-wrap">
              <Button onClick={handleBackup} loading={backupLoading} size="sm" variant="ghost">DOWNLOAD BACKUP</Button>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={includeUploads} onChange={(e) => setIncludeUploads(e.target.checked)} className="accent-white" />
                <span className="font-mono text-xs uppercase text-grey-light">INCLUDE UPLOADED FILES</span>
              </label>
              {backupMessage && <span className="font-mono text-xs text-success">{backupMessage}</span>}
              {backupWarning && <span className="font-mono text-xs text-warning">{backupWarning}</span>}
              {backupError && <span className="font-mono text-xs text-danger">{backupError}</span>}
            </div>

            {/* Restore */}
            <div className="border-t border-grey-mid pt-3">
              <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider mb-2">RESTORE FROM BACKUP</h3>
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs uppercase text-grey-light">MODE</span>
                  {(['replace', 'merge'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={restoreMode === mode}
                      onClick={() => { setRestoreMode(mode); setConfirmRestore(false) }}
                      className={`font-mono text-xs uppercase border px-2 py-1 transition-colors cursor-pointer ${restoreMode === mode ? 'border-white text-white' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
                    >
                      {mode.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <label className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors cursor-pointer">
                    {restoreFile ? restoreFile.name : 'CHOOSE FILE'}
                    <input type="file" accept=".json" className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) { setRestoreFile(f); setConfirmRestore(false); setRestoreError(''); setRestoreMessage(''); setRestoreFailures([]); setRestoreSkipped([]); setRestoreWarnings([]) } }} />
                  </label>
                  {restoreFile && (
                    <span className="font-mono text-xs text-grey-light">({(restoreFile.size / 1024 / 1024).toFixed(1)} MB)</span>
                  )}
                </div>
                {restoreFile && !confirmRestore && (
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="danger" onClick={() => setConfirmRestore(true)}>
                      {restoreMode === 'replace' ? 'CONFIRM RESTORE — REPLACE ALL DATA' : 'CONFIRM RESTORE — ADDS MISSING ROWS'}
                    </Button>
                  </div>
                )}
                {restoreFile && confirmRestore && (
                  <div className="space-y-2">
                    <p className="font-mono text-xs text-danger font-bold uppercase">
                      {restoreMode === 'replace'
                        ? 'THIS ERASES ALL EXISTING DATA FIRST (EVERY TABLE IS TRUNCATED), THEN RESTORES THE BACKUP IN ONE TRANSACTION. TAKE A BACKUP FIRST.'
                        : 'THIS ADDS MISSING ROWS BY ID (VENUE SETTINGS ARE UPDATED). EXISTING ROWS ARE NOT DELETED. TAKE A BACKUP FIRST.'}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button onClick={handleRestore} loading={restoreLoading} variant="danger">RESTORE DATABASE</Button>
                      <Button size="sm" variant="ghost" onClick={() => { setConfirmRestore(false); setRestoreFile(null) }}>CANCEL</Button>
                    </div>
                  </div>
                )}
                {restoreMessage && <p className="font-mono text-xs text-success">{restoreMessage}</p>}
                {restoreError && <p className="font-mono text-xs text-danger">{restoreError}</p>}
                {restoreFailures.length > 0 && (
                  <ul className="max-h-40 overflow-y-auto font-mono text-xs text-danger space-y-1 border border-grey-mid p-2">
                    {restoreFailures.map((failure, index) => (
                      <li key={`${failure.model}-${index}`} className="break-words">
                        {failure.model}: {failure.error}
                      </li>
                    ))}
                  </ul>
                )}
                {restoreSkipped.length > 0 && (
                  <ul className="font-mono text-xs text-warning space-y-1 border border-grey-mid p-2">
                    {restoreSkipped.map((item, index) => (
                      <li key={`${item.model}-${index}`} className="break-words">
                        {item.model}: SKIPPED {item.skipped} ROWS
                      </li>
                    ))}
                  </ul>
                )}
                {restoreWarnings.length > 0 && (
                  <ul className="font-mono text-xs text-warning space-y-1 border border-grey-mid p-2">
                    {restoreWarnings.map((warning, index) => (
                      <li key={index} className="break-words">{warning}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Scheduled backups (admin only) */}
            <div className="border-t border-grey-mid pt-4">
              <ScheduledBackupsPanel />
            </div>
          </div>
        </div>
      )}

      {/* Venue sharing moved to its own tab (#322) */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">VENUE SHARING</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          THE MASTER SWITCH AND PER-SCOPE CONTROLS (STAFF / PRODUCTS / ROOMS / WOO / IVVY), EVERY OUTGOING AND
          INCOMING SHARE, AND THE AUDIT NOW LIVE IN SETTINGS → SHARING.
        </p>
        <Button onClick={() => go('sharing')} size="sm" disabled={!canManageSharing || !venueId}>
          OPEN SHARING
        </Button>
      </div>

      {/* NZ break entitlements reference */}
      <div className="max-w-2xl border-l-4 border-l-grey-mid pl-4">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">NZ BREAK ENTITLEMENTS</h2>
        <p className="font-mono text-xs text-grey-light mb-3">
          SHOWN AUTOMATICALLY ON EACH ROSTERED SHIFT (GUIDE ONLY — PER EMPLOYMENT RELATIONS ACT 2000).
        </p>
        <table className="w-full border border-grey-mid">
          <thead>
            <tr className="border-b border-grey-mid">
              {['SHIFT LENGTH', 'PAID 10-MIN REST', 'UNPAID 30-MIN MEAL'].map((h) => (
                <th key={h} className="px-3 py-2 font-mono text-xs uppercase text-grey-light text-left">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-grey-mid font-mono text-xs text-white">
            <tr><td className="px-3 py-1.5">2–4 HOURS</td><td className="px-3 py-1.5">1</td><td className="px-3 py-1.5">0</td></tr>
            <tr><td className="px-3 py-1.5">4–6 HOURS</td><td className="px-3 py-1.5">1</td><td className="px-3 py-1.5">1</td></tr>
            <tr><td className="px-3 py-1.5">6–8 HOURS</td><td className="px-3 py-1.5">2</td><td className="px-3 py-1.5">1</td></tr>
            <tr><td className="px-3 py-1.5">OVER 8 HOURS</td><td className="px-3 py-1.5" colSpan={2}>ENTITLEMENTS REPEAT FOR EACH FURTHER PERIOD</td></tr>
          </tbody>
        </table>
      </div>

      <div className="max-w-md grid md:grid-cols-2 gap-6">
        {/* Default venue (admin only) */}
        {role === 'ADMIN' && (
          <div className="border-l-4 border-l-grey-mid pl-4">
            <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">DEFAULT VENUE</h2>
            <p className="font-mono text-xs text-grey-light mb-3">AUTO-SELECT THIS VENUE IN ALL ADMIN MODULES.</p>
            <div className="space-y-3">
              <Select
                value={defVenueId}
                onChange={(e) => { setDefVenueId(e.target.value); setDefMessage('') }}
                options={[{ value: '', label: 'NONE (ALL VENUES)' }, ...venues.map((v) => ({ value: v.id, label: v.name }))]}
              />
              {defMessage && <p className="font-mono text-xs text-success">{defMessage}</p>}
              <Button
                size="sm"
                loading={defSaving}
                onClick={async () => {
                  setDefSaving(true); setDefMessage('')
                  const r = await fetch(`/api/admin/staff/${staffId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ defaultVenueId: defVenueId || null }),
                  })
                  setDefSaving(false)
                  if (r.ok) setDefMessage('SAVED — SIGN OUT & BACK IN TO APPLY.')
                }}
              >
                SAVE DEFAULT
              </Button>
            </div>
          </div>
        )}
        {/* Change password */}
        <div className="border-l-4 border-l-grey-mid pl-4">
          <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">CHANGE PASSWORD</h2>
          <p className="font-mono text-xs text-grey-light mb-3">FOR YOUR ADMIN WEB LOGIN.</p>
          <div className="space-y-3">
            <Input label="New Password (min 8)" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
            <Input label="Confirm" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
            {pwError && <p className="font-mono text-xs text-danger">{pwError}</p>}
            {pwMessage && <p className="font-mono text-xs text-success">{pwMessage}</p>}
            <Button onClick={handleChangePassword} loading={pwSaving} size="sm">UPDATE PASSWORD</Button>
          </div>
        </div>

        {/* Change PIN */}
        <div className="border-l-4 border-l-grey-mid pl-4">
          <h2 className="font-mono text-sm uppercase tracking-widest text-white mb-1">CHANGE FLOOR PIN</h2>
          <p className="font-mono text-xs text-grey-light mb-3">FOR QR + NUMPAD WORKER LOGIN.</p>
          <div className="space-y-3">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input label="New PIN (2-4 digits)" type="password" value={newPin} onChange={(e) => { setNewPin(e.target.value); setGeneratedPin('') }} placeholder="••••" maxLength={4} />
              </div>
              <Button
                type="button"
                onClick={() => {
                  const generated = generateStaffPin()
                  setNewPin(generated)
                  setConfirmPin(generated)
                  setGeneratedPin(generated)
                }}
                size="sm"
                variant="ghost"
              >
                GENERATE
              </Button>
            </div>
            {generatedPin && (
              <p className="font-mono text-xs uppercase text-success" aria-live="polite">
                GENERATED PIN: <span className="tracking-widest text-white">{generatedPin}</span>
              </p>
            )}
            <Input label="Confirm" type="password" value={confirmPin} onChange={(e) => { setConfirmPin(e.target.value); setGeneratedPin('') }} placeholder="••••" maxLength={4} />
            {pinError && <p className="font-mono text-xs text-danger">{pinError}</p>}
            {pinMessage && <p className="font-mono text-xs text-success">{pinMessage}</p>}
            <Button onClick={handleChangePin} loading={pinSaving} size="sm" variant="ghost">UPDATE PIN</Button>
          </div>
        </div>

      </div>
        </div>
        )}
        {tab === 'sharing' && canManageSharing && (
          venueId ? <VenueSharingClient venueId={venueId} /> : <VenueScopeNotice />
        )}
        {tab === 'venue' && (
          venueId ? (
            <VenueSetupClient role={role} sessionVenueId={sessionVenueId} defaultVenueId={defaultVenueId} />
          ) : (
            <VenueScopeNotice />
          )
        )}
        {tab === 'structure' && <StructureClient role={role} venueId={venueId} />}
        {tab === 'rooms' && (!grantedAreas || grantedAreas.includes('team')) && (
          venueId ? <RoomsPanel venueId={venueId} role={role} /> : <VenueScopeNotice />
        )}
        {tab === 'floorplans' && (!grantedAreas || grantedAreas.includes('floorplans')) && (
          venueId ? <FloorPlansClient role={role} venueId={venueId} /> : <VenueScopeNotice />
        )}
        {tab === 'weather' && (!grantedAreas || grantedAreas.includes('dashboard')) && (
          venueId ? <WeatherSettingsClient venueId={venueId} /> : <VenueScopeNotice />
        )}
        {tab === 'uoms' && (venueId ? <UomsClient /> : <VenueScopeNotice />)}
        {tab === 'suppliers' && (venueId ? <SuppliersClient /> : <VenueScopeNotice />)}
        {tab === 'qrcodes' && (venueId
          ? <QRCodesClient role={role} sessionVenueId={sessionVenueId} defaultVenueId={defaultVenueId ?? undefined} />
          : <VenueScopeNotice />)}
        {tab === 'swiftpos' && <SwiftPosSalesClient role={role} sessionVenueId={sessionVenueId} defaultVenueId={defaultVenueId ?? undefined} />}
        {tab === 'ivvy' && (!grantedAreas || grantedAreas.includes('events')) && (
          venueId ? <IvvySettingsClient role={role} venueId={venueId} /> : <VenueScopeNotice />
        )}
        {tab === 'ftp' && canManageFtp && (
          <FtpSettingsClient
            role={role}
            sessionVenueId={sessionVenueId}
            initialVenueId={venueId}
          />
        )}
        {tab === 'files' && role === 'ADMIN' && (
          <div className="max-w-4xl space-y-3">
            <h1 className="font-mono text-xl font-bold uppercase tracking-widest">FILE MANAGER</h1>
            <p className="font-mono text-xs text-grey-light">
              BROWSE THE FILES THIS SERVER STORES — UPLOADED MEDIA AND KEPT BACKUP ARCHIVES. CLICK A FILE TO PREVIEW IT AND SEE WHERE IT&apos;S USED; LINKED FILES CANNOT BE DELETED.
            </p>
            <FileBrowser initialRoot={searchParams.get('root') === 'backups' ? 'backups' : undefined} />
          </div>
        )}
        {tab === 'updates' && role === 'ADMIN' && <ReleaseUpdatesClient />}
      </div>
    </div>
  )
}
