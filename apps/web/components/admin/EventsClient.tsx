'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { EVENTS_TABS, resolveTab, hubUrl } from '@/lib/hub-tabs'
import { LineTabs } from '@/components/admin/LineTabs'
import { EventsPlanner } from '@/components/admin/EventsPlanner'
import { EventTemplatesPanel } from '@/components/admin/EventTemplatesPanel'
import { EventRequestsPanel } from '@/components/admin/EventRequestsPanel'
import { BlockLibraryPanel } from '@/components/admin/BlockLibraryPanel'
import { EnquiriesPanel } from '@/components/admin/EnquiriesPanel'
import { PipelinePanel } from '@/components/admin/PipelinePanel'
import { FloorPlansClient } from '@/components/admin/FloorPlansClient'
import { RoomSetupsPanel } from '@/components/admin/RoomSetupsPanel'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'
import { getActiveVenueId } from '@/lib/active-venue'

interface EventsClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /** Restricted-manager granted areas; null/undefined = unrestricted. */
  grantedAreas?: string[] | null
  /** Active venue timezone, for the BEO lead-time "today". */
  venueTimezone?: string | null
  /** Server-computed: events view + performance.giftcards.view at the venue. */
  canCelebrate?: boolean
  /** Server-computed: events view + feedback.requests.manage at the venue. */
  canRequestReview?: boolean
}

const EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function EventsClient({ role, sessionVenueId, defaultVenueId, grantedAreas, venueTimezone, canCelebrate, canRequestReview }: EventsClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const canSeeRooms = !grantedAreas || grantedAreas.includes('floorplans')
  const tabs = canSeeRooms ? EVENTS_TABS : EVENTS_TABS.filter((t) => t.id !== 'rooms')
  // `?event=<uuid>` deep-links from the room-clash alert straight into the
  // planner. Reject arbitrary values so a bad link cannot become a fetch path.
  const eventParam = searchParams.get('event')
  const initialEventId = eventParam && EVENT_ID_RE.test(eventParam) ? eventParam : null
  const { tab, sub } = resolveTab(
    tabs,
    searchParams.get('tab') ?? (initialEventId ? 'events' : null),
    searchParams.get('sub'),
  )
  // Lets the templates/requests tabs hand an event to the planner.
  const [openEventId, setOpenEventId] = useState<string | null>(initialEventId)

  function go(nextTab: string, nextSub?: string) {
    router.push(hubUrl('/admin/events', nextTab, nextSub), { scroll: false })
  }

  const venueProps = { role, sessionVenueId, defaultVenueId: defaultVenueId ?? undefined }
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)

  return (
    <div className="min-h-screen bg-black flex flex-col">
      <LineTabs tabs={tabs} tab={tab} sub={sub} onNavigate={go} />
      <div className="px-4 md:px-6 pt-3">
        <VenueScopeNotice />
      </div>

      <div className="flex-1 p-4 md:p-6">
        {!venueId ? (
          <p className="font-mono text-xs uppercase border border-warning px-3 py-2 text-warning">
            SELECT A VENUE IN THE LEFT PANEL TO VIEW THE EVENTS HUB
          </p>
        ) : (
          <>
        {tab === 'enquiries' && (
          <EnquiriesPanel
            {...venueProps}
            onConverted={(id) => {
              setOpenEventId(id)
              go('events')
            }}
          />
        )}
        {tab === 'events' && (
          <EventsPlanner
            {...venueProps}
            venueTimezone={venueTimezone}
            canCelebrate={canCelebrate}
            canRequestReview={canRequestReview}
            initialEventId={openEventId}
            onInitialOpened={() => setOpenEventId(null)}
          />
        )}
        {tab === 'pipeline' && (
          <PipelinePanel
            {...venueProps}
            onOpenEvent={(id) => {
              setOpenEventId(id)
              go('events')
            }}
          />
        )}
        {tab === 'templates' && (
          <EventTemplatesPanel
            {...venueProps}
            onApplied={(id) => {
              setOpenEventId(id)
              go('events')
            }}
          />
        )}
        {tab === 'requests' && (
          <EventRequestsPanel
            {...venueProps}
            onOpenEvent={(id) => {
              setOpenEventId(id)
              go('events')
            }}
          />
        )}
        {tab === 'library' && <BlockLibraryPanel {...venueProps} />}
        {tab === 'rooms' && (
          <div className="mb-4 border border-grey-mid p-3 flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-2xs uppercase text-grey-light">
              ROOMS AND THEIR CALENDARS ARE MANAGED IN SETTINGS → ROOMS. THIS PAGE KEEPS TABLE PLANS AND ROOM SETUPS.
            </p>
            <a
              href="/admin/settings?tab=rooms"
              className="font-mono text-2xs uppercase text-white border border-grey-mid px-3 py-1.5 hover:border-white"
            >
              OPEN SETTINGS → ROOMS →
            </a>
          </div>
        )}
        {tab === 'rooms' && sub === 'room-setups' && <RoomSetupsPanel venueId={venueId} />}
        {tab === 'rooms' && sub === 'table-plans' && (
          <FloorPlansClient role={role} venueId={venueId} />
        )}
          </>
        )}
      </div>
    </div>
  )
}
