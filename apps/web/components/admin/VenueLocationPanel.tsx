'use client'

// SETTINGS → VENUE SETUP → LOCATION (#234).
//
// Address, an Open-Meteo geocode lookup, lat/lon, a small map preview, the
// venue timezone confirmation and the WEATHER toggle. Nothing is fetched and no
// weather surface appears until coordinates are saved AND the toggle is on.
// The save goes through the existing `PUT /api/admin/venues/[id]`.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

interface VenueRow {
  id: string
  name: string
  address: string | null
  timezone: string
  latitude: number | null
  longitude: number | null
  locationLabel: string | null
  weatherEnabled: boolean
  /** #423: effective coordinates/label shared from another venue. */
  sharedLocationVenueId?: string | null
  sharedLocationVenueName?: string | null
  locationShared?: boolean
}

interface GeocodeResult {
  id: number | null
  name: string
  region: string | null
  country: string | null
  latitude: number
  longitude: number
  timezone: string | null
  label: string
}

function mapEmbed(lat: number, lon: number): string {
  const span = 0.01
  const bbox = [lon - span, lat - span, lon + span, lat + span].join(',')
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${lat},${lon}`
}

export function VenueLocationPanel({
  role,
  venueId,
}: {
  role: string
  venueId: string
}) {
  const isAdmin = role === 'ADMIN'
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [geocoding, setGeocoding] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [venue, setVenue] = useState<VenueRow | null>(null)

  const [address, setAddress] = useState('')
  const [locationLabel, setLocationLabel] = useState('')
  const [latitude, setLatitude] = useState('')
  const [longitude, setLongitude] = useState('')
  const [timezone, setTimezone] = useState('Pacific/Auckland')
  const [weatherEnabled, setWeatherEnabled] = useState(false)
  const [results, setResults] = useState<GeocodeResult[]>([])
  const [suggestedTimezone, setSuggestedTimezone] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/venues')
      if (!res.ok) {
        setError('COULD NOT LOAD THE VENUE')
        return
      }
      const rows = (await res.json()) as VenueRow[]
      const row = rows.find((r) => r.id === venueId) ?? null
      setVenue(row)
      if (row) {
        setAddress(row.address ?? '')
        setLocationLabel(row.locationLabel ?? '')
        setLatitude(row.latitude === null ? '' : String(row.latitude))
        setLongitude(row.longitude === null ? '' : String(row.longitude))
        setTimezone(row.timezone || 'Pacific/Auckland')
        setWeatherEnabled(row.weatherEnabled)
      }
      setError('')
    } catch {
      setError('COULD NOT LOAD THE VENUE')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  async function geocode() {
    const query = (locationLabel || address).trim()
    if (!query) {
      setError('ENTER AN ADDRESS OR SUBURB FIRST')
      return
    }
    setGeocoding(true)
    setError('')
    setMessage('')
    try {
      const res = await fetch(`/api/admin/weather/geocode?q=${encodeURIComponent(query)}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((body as { error?: string }).error || 'GEOCODING FAILED')
        return
      }
      setResults(((body as { results?: GeocodeResult[] }).results ?? []).slice(0, 8))
      if (((body as { results?: GeocodeResult[] }).results ?? []).length === 0) {
        setError('NO MATCHES — TRY A SUBURB OR CITY')
      }
    } catch {
      setError('GEOCODING FAILED')
    } finally {
      setGeocoding(false)
    }
  }

  function pick(result: GeocodeResult) {
    setLatitude(String(result.latitude))
    setLongitude(String(result.longitude))
    setLocationLabel(result.label)
    setSuggestedTimezone(result.timezone)
    setResults([])
    setMessage(`SELECTED ${result.label}. SAVE TO KEEP IT.`)
  }

  async function save() {
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const payload: Record<string, unknown> = {
        locationLabel: locationLabel || null,
        latitude: latitude.trim() === '' ? null : Number(latitude),
        longitude: longitude.trim() === '' ? null : Number(longitude),
        weatherEnabled,
      }
      if (isAdmin) {
        payload.address = address || null
        payload.timezone = timezone
      }
      const res = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((body as { error?: string }).error || 'SAVE FAILED')
        return
      }
      setMessage('SAVED')
      setResults([])
      await load()
    } catch {
      setError('SAVE FAILED')
    } finally {
      setSaving(false)
    }
  }

  const lat = Number(latitude)
  const lon = Number(longitude)
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && latitude !== '' && longitude !== ''

  return (
    <div className="border border-grey-mid p-4 space-y-4">
      <div>
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">LOCATION</h3>
        <p className="font-mono text-xs uppercase text-grey-light mt-0.5">
          WEATHER AND DECK RULES STAY HIDDEN UNTIL COORDINATES ARE SAVED AND WEATHER IS ENABLED.
          OPEN-METEO NEEDS NO API KEY.
        </p>
      </div>

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : !venue ? (
        <p className="font-mono text-xs text-danger">VENUE NOT FOUND.</p>
      ) : (
        <>
          {(venue.sharedLocationVenueId || venue.locationShared) && (
            <div className="border border-info p-2">
              <p className="font-mono text-xs uppercase text-info">
                LOCATION SHARED FROM {venue.sharedLocationVenueName ?? 'ANOTHER VENUE'} — CHANGES APPLY TO ALL SHARED
                VENUES
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                LATITUDE, LONGITUDE AND LOCATION LABEL ARE SYNCHRONISED WITH THE SHARED SOURCE RECORD. WEATHER
                ENABLED, DECK RULES, TIMEZONE AND ALERTS STAY LOCAL TO THIS VENUE.
              </p>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input
              label="Address / suburb"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              disabled={!isAdmin}
              placeholder="12 ESPLANADE, DEVONPORT"
            />
            <Input
              label="Location label"
              value={locationLabel}
              onChange={(e) => setLocationLabel(e.target.value.toUpperCase())}
              placeholder="DEVONPORT · AUCKLAND"
            />
            <Input
              label="Latitude"
              type="number"
              step="0.000001"
              value={latitude}
              onChange={(e) => setLatitude(e.target.value)}
              placeholder="-36.827"
            />
            <Input
              label="Longitude"
              type="number"
              step="0.000001"
              value={longitude}
              onChange={(e) => setLongitude(e.target.value)}
              placeholder="174.795"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => void geocode()} loading={geocoding}>
              GEOCODE
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void save()}
              loading={saving}
              disabled={weatherEnabled && !hasCoords}
            >
              SAVE LOCATION
            </Button>
            <label className="flex items-center gap-2 ml-auto cursor-pointer">
              <input
                type="checkbox"
                checked={weatherEnabled}
                onChange={(e) => setWeatherEnabled(e.target.checked)}
                className="w-4 h-4 accent-white"
              />
              <span className="font-mono text-xs uppercase text-white">WEATHER ENABLED</span>
            </label>
          </div>

          {weatherEnabled && !hasCoords && (
            <p className="font-mono text-xs text-danger">SET LATITUDE AND LONGITUDE BEFORE ENABLING WEATHER.</p>
          )}

          {results.length > 0 && (
            <div className="border border-grey-mid divide-y divide-grey-mid">
              <div className="px-3 py-2 font-mono text-xs uppercase text-grey-light">GEOCODE RESULTS — PICK ONE</div>
              {results.map((r) => (
                <button
                  key={`${r.latitude},${r.longitude}`}
                  type="button"
                  onClick={() => pick(r)}
                  className="block w-full text-left px-3 py-2 hover:bg-grey-dark transition-colors"
                >
                  <span className="font-mono text-xs uppercase text-white">{r.label}</span>
                  <span className="font-mono text-2xs text-grey-light ml-2">
                    {r.latitude.toFixed(4)}, {r.longitude.toFixed(4)}
                    {r.timezone ? ` · ${r.timezone}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="border border-grey-mid p-3 space-y-1">
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">TIMEZONE</div>
              <div className="font-mono text-xs text-white">VENUE: {timezone}</div>
              {suggestedTimezone && suggestedTimezone !== timezone && (
                <>
                  <div className="font-mono text-xs text-warning">GEOCODER: {suggestedTimezone}</div>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    THE VENUE TIMEZONE STILL DRIVES WHICH DAY A FORECAST BELONGS TO. CONFIRM IT MATCHES THE
                    LOCATION BEFORE SAVING.
                  </p>
                  {isAdmin && (
                    <Button size="sm" variant="ghost" onClick={() => setTimezone(suggestedTimezone)}>
                      USE {suggestedTimezone}
                    </Button>
                  )}
                </>
              )}
              {!suggestedTimezone && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  EVERY FORECAST DAY IS VENUE-LOCAL ({timezone}).
                </p>
              )}
            </div>

            <div className="border border-grey-mid">
              {hasCoords ? (
                <iframe
                  title="Venue location map"
                  src={mapEmbed(lat, lon)}
                  className="w-full h-44 border-0"
                  loading="lazy"
                />
              ) : (
                <div className="h-44 flex items-center justify-center px-3">
                  <p className="font-mono text-xs uppercase text-grey-light">
                    SAVE COORDINATES TO SEE THE MAP PREVIEW.
                  </p>
                </div>
              )}
            </div>
          </div>

          {message && <p className="font-mono text-xs text-success">{message}</p>}
          {error && <p className="font-mono text-xs text-danger">{error}</p>}
        </>
      )}
    </div>
  )
}
