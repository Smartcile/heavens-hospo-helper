// Pure validation/normalisation for Settings → FTP ("Free the Parking").

export const DEFAULT_KIOSK_RESET_SECONDS = 60
export const MIN_KIOSK_RESET_SECONDS = 15
export const MAX_KIOSK_RESET_SECONDS = 300
// Still used as the default duration for a 4-hour parking type (capacity/live
// boards); the legacy FtpSettings.fourHour* columns are no longer read here.
export const DEFAULT_FOUR_HOUR_MINUTES = 240
export const DEFAULT_STAFF_CARPARK_NAME = 'STAFF CARPARK'
export const DEFAULT_CUSTOMER_ENTRY_LABEL = 'CUSTOMER ENTRY'
export const CUSTOMER_ENTRY_LABEL_MAX = 60

export interface FtpSettingsInput {
  contactEmail: string | null
  kioskEnabled: boolean
  kioskRequireCode: boolean
  kioskAutoResetSeconds: number
  customerEntryEnabled: boolean
  customerEntryLabel: string
  staffParkingEnabled: boolean
  staffCarparkName: string
  staffCarparkNotes: string | null
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normaliseEmail(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  return value ? value : null
}

export function emailValidationError(raw: unknown): string | null {
  const value = normaliseEmail(raw)
  if (!value) return null
  return EMAIL_PATTERN.test(value) ? null : 'ENTER A VALID EMAIL OR LEAVE IT BLANK'
}

export function clampKioskResetSeconds(value: unknown): number {
  const raw = Number(value)
  if (!Number.isFinite(raw)) return DEFAULT_KIOSK_RESET_SECONDS
  return Math.min(MAX_KIOSK_RESET_SECONDS, Math.max(MIN_KIOSK_RESET_SECONDS, Math.round(raw)))
}

export type NormaliseFtpResult =
  | { ok: true; value: FtpSettingsInput }
  | { ok: false; error: string }

export function normaliseFtpInput(body: Record<string, unknown>): NormaliseFtpResult {
  const emailError = emailValidationError(body.contactEmail)
  if (emailError) return { ok: false, error: emailError }

  const customerEntryLabel =
    typeof body.customerEntryLabel === 'string' && body.customerEntryLabel.trim()
      ? body.customerEntryLabel.trim().toUpperCase()
      : DEFAULT_CUSTOMER_ENTRY_LABEL
  if (customerEntryLabel.length > CUSTOMER_ENTRY_LABEL_MAX) {
    return {
      ok: false,
      error: `CUSTOMER ENTRY LABEL MUST BE ${CUSTOMER_ENTRY_LABEL_MAX} CHARACTERS OR FEWER`,
    }
  }

  const staffCarparkName =
    typeof body.staffCarparkName === 'string' && body.staffCarparkName.trim()
      ? body.staffCarparkName.trim().toUpperCase()
      : DEFAULT_STAFF_CARPARK_NAME
  const notes = typeof body.staffCarparkNotes === 'string' ? body.staffCarparkNotes.trim() : ''

  return {
    ok: true,
    value: {
      contactEmail: normaliseEmail(body.contactEmail),
      kioskEnabled: body.kioskEnabled === true,
      kioskRequireCode: body.kioskRequireCode === true,
      kioskAutoResetSeconds: clampKioskResetSeconds(body.kioskAutoResetSeconds),
      customerEntryEnabled: body.customerEntryEnabled === true,
      customerEntryLabel,
      staffParkingEnabled: body.staffParkingEnabled === true,
      staffCarparkName,
      staffCarparkNotes: notes || null,
    },
  }
}

export function ftpSettingsView(
  row: {
    contactEmail?: string | null
    kioskEnabled?: boolean | null
    kioskRequireCode?: boolean | null
    kioskCodeHint?: string | null
    kioskAutoResetSeconds?: number | null
    customerEntryEnabled?: boolean | null
    customerEntryLabel?: string | null
    staffParkingEnabled?: boolean | null
    staffCarparkName?: string | null
    staffCarparkNotes?: string | null
  } | null,
  options: { redactSecrets?: boolean } = {},
) {
  return {
    contactEmail: row?.contactEmail ?? null,
    kioskEnabled: Boolean(row?.kioskEnabled),
    kioskRequireCode: row?.kioskRequireCode === true,
    // A shared receiver must never see even the last-two hint of the source
    // kiosk code (#424).
    kioskCodeHint: options.redactSecrets ? null : (row?.kioskCodeHint ?? null),
    kioskAutoResetSeconds: clampKioskResetSeconds(row?.kioskAutoResetSeconds),
    customerEntryEnabled: Boolean(row?.customerEntryEnabled),
    customerEntryLabel: row?.customerEntryLabel ?? DEFAULT_CUSTOMER_ENTRY_LABEL,
    staffParkingEnabled: Boolean(row?.staffParkingEnabled),
    staffCarparkName: row?.staffCarparkName ?? DEFAULT_STAFF_CARPARK_NAME,
    staffCarparkNotes: row?.staffCarparkNotes ?? null,
  }
}

export function kioskUrlFor(
  appUrl: string | undefined | null,
  venueId?: string | null,
): string {
  const base = (appUrl ?? '').trim().replace(/\/+$/, '') || 'http://localhost:3000'
  return venueId ? `${base}/park?venue=${encodeURIComponent(venueId)}` : `${base}/park`
}

/** Public event guest-entry page (the QR target), optionally for one link. */
export function guestEntryUrlFor(
  appUrl: string | undefined | null,
  venueId?: string | null,
  typeId?: string | null,
): string {
  const base = (appUrl ?? '').trim().replace(/\/+$/, '') || 'http://localhost:3000'
  const params = new URLSearchParams()
  if (venueId) params.set('venue', venueId)
  if (typeId) params.set('type', typeId)
  const query = params.toString()
  return `${base}/guest${query ? `?${query}` : ''}`
}
