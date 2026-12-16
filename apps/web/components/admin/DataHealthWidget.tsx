'use client'

// Dashboard SwiftPOS data-health widget (#373). Purely presentational: the data
// is the cached server snapshot view from `swiftPosDataHealthForVenue()` — no
// browser call to SwiftDOSnet and no secret material.

import Link from 'next/link'
import { Panel } from '@/components/ui/Panel'
import type { DataHealthView } from '@/lib/data-health'

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

function ToneBadge({ tone }: { tone: DataHealthView['tone'] }) {
  if (tone === 'OK') {
    return (
      <span className="font-mono text-2xs uppercase border border-success px-1.5 py-0.5 text-success">
        OK
      </span>
    )
  }
  if (tone === 'WARN') {
    return (
      <span className="font-mono text-2xs uppercase border border-warning px-1.5 py-0.5 text-warning">
        ATTENTION
      </span>
    )
  }
  return (
    <span className="font-mono text-2xs uppercase border border-danger px-1.5 py-0.5 text-danger">
      UNAVAILABLE
    </span>
  )
}

function SettingsLink() {
  return (
    <Link
      href={SETTINGS_HREF}
      className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
    >
      SETTINGS → SWIFT POS
    </Link>
  )
}

export function DataHealthWidget({
  data,
  locationFilterActive = false,
}: {
  data: DataHealthView | null
  /** Shared SwiftPOS location filter active (#443) — health stays venue-wide. */
  locationFilterActive?: boolean
}) {
  if (!data || !data.configured) {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
          SWIFTPOS DATA HEALTH
        </h3>
        <p className="font-mono text-xs uppercase text-grey-light">
          SWIFTDOSNET NOT CONFIGURED — SET THE URL IN SETTINGS → SWIFT POS.
        </p>
        <SettingsLink />
      </Panel>
    )
  }

  const borderClass =
    data.tone === 'DANGER' ? 'status-bar-danger' : data.tone === 'WARN' ? 'status-bar-warning' : ''
  const lastCheckLabel = data.neverChecked
    ? 'NEVER'
    : [data.lastCheckClock, data.lastCheckAge].filter(Boolean).join(' · ') || '—'

  return (
    <Panel padding="lg" className={`h-full space-y-2 ${borderClass}`}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
          SWIFTPOS DATA HEALTH
        </h3>
        <ToneBadge tone={data.tone} />
      </div>

      {locationFilterActive && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          CONNECTION HEALTH — VENUE-WIDE
        </p>
      )}

      <div className="space-y-1 font-mono text-xs uppercase">
        <p className="text-white">IDENTITY: {data.identityStatus ?? 'UNKNOWN'}</p>
        <p className="text-white">
          AUTH: {data.authMode ?? 'NONE'}
          {data.authMode === 'TOKEN'
            ? data.authConfigured
              ? ' — TOKEN CONFIGURED'
              : ' — TOKEN MISSING'
            : ''}
        </p>
        <p className="text-white">LAST CHECK: {lastCheckLabel}</p>
        <p className="text-white">WAREHOUSE SYNC: {data.warehouseAge ?? 'UNKNOWN'}</p>
      </div>

      <div className="border-t border-grey-mid pt-2 space-y-1">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          HEALTH SOURCES
        </p>
        {data.sources.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {data.source === 'STATUS'
              ? 'HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK'
              : data.source === 'HEALTH'
                ? 'NO PER-SOURCE DETAIL IN CACHED SNAPSHOT — RUN TEST CONNECTION'
                : 'HEALTH: NOT AVAILABLE'}
          </p>
        ) : (
          <div className="space-y-1">
            {data.sources.map((source) => (
              <div
                key={source.name}
                className="flex items-center justify-between gap-2 font-mono text-2xs uppercase"
              >
                <span className="text-white">{source.name}</span>
                <span className="text-grey-light">
                  {source.state}
                  {source.ageLabel ? ` · ${source.ageLabel}` : ''}
                  {source.expected ? '' : ' · NOT EXPECTED'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {data.warnings.length > 0 && (
        <div className="space-y-1 border-t border-grey-mid pt-2">
          {data.warnings.map((warning) => (
            <p
              key={warning}
              className={`font-mono text-2xs uppercase ${
                data.tone === 'DANGER' ? 'text-danger' : 'text-warning'
              }`}
            >
              {warning}
            </p>
          ))}
        </div>
      )}

      <SettingsLink />
    </Panel>
  )
}
