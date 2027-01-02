'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useLiveRefresh } from '@/lib/use-live-refresh'
import { progressScope } from '@/lib/progress-scope'
import { ThemeToggle } from '@/components/ui/ThemeToggle'
import {
  DEFAULT_WORKER_DASHBOARD_LAYOUT,
  readWorkerDashboardLayout,
  toggleWorkerDashboardLayout,
  writeWorkerDashboardLayout,
  type WorkerDashboardLayout,
} from '@/lib/worker-dashboard-layout'

type Widget = 'dashboard' | 'notices' | 'tasks' | 'calendar' | 'availability' | 'shifts' | 'guides' | 'floorplan' | 'stocktake' | 'inventory' | 'timeclock' | 'events' | 'deliveries' | 'kitchen' | 'food-safety' | 'giftcards' | 'parking' | 'breach-notices' | 'breaches' | 'training-status' | 'team' | 'tips' | 'help'

interface DashboardTile {
  id: string
  visible: boolean
  title: string
  shortLabel: string
  subtitle: string
  icon: JSX.Element
  badge: string | null
  badgeColor: string
  borderColor: string
  onClick: () => void
}

interface DashData {
  firstName: string
  tasksPending: number
  tasksDone: number
  tasksTotal: number
  /** Venue closed today for tasks (#706) — shown on the TASKS tile. */
  closedToday: boolean
  unackedNotices: number
  unreadNotices: number
  upcomingShifts: number
  openShifts: number
  trainingDone: number
  trainingTotal: number
  sopCount: number
  newTraining: number
  pendingStocktakes: number
  isClockedIn: boolean
  /** Managers / granted staff can build BEOs from the phone. */
  eventsAllowed: boolean
  /** Floor staff with the gift-card issue grant can open the issue screen. */
  giftcardsAllowed: boolean
  /** The venue has turned on the worker food-safety records screen (#406). */
  foodSafetyAllowed: boolean
  /** Guest parking OR staff plates are enabled for the venue. */
  parkingAllowed: boolean
  /** Guest parking automation is enabled (drives the tile wording). */
  parkingGuestEnabled: boolean
  /** Non-null when the last parking health check failed or is stale. */
  parkingWarning: string | null
  /** Any worker may hand in their own breach notice. */
  breachesAllowed: boolean
  /** Staff conduct register: managers (venue-wide) or the person's own record. */
  staffBreachesAllowed: boolean
  staffBreachesViewAll: boolean
  /** Status-only tips summary for an ADMIN/MANAGER in worker view. No money. */
  tipsTotal: number
  tipsIssued: number
  tipsPercent: number
  tipsLabel: string | null
  /** The status route answered 200 — a restricted manager without view gets no tile. */
  tipsAllowed: boolean
}

interface WorkerAccessPayload {
  allowedKeys: string[]
  profileName?: string | null
  isDefault?: boolean
  isAdminOverride?: boolean
  firstName?: string
}

export function WorkerDashboardClient({
  role = 'STAFF',
  hasAdminAccess = false,
}: {
  role?: string
  hasAdminAccess?: boolean
}) {
  void role
  const router = useRouter()
  const [data, setData] = useState<DashData | null>(null)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<Widget>('dashboard')
  const [immersive, setImmersive] = useState(false)
  // Worker-profile access map (#450): null = legacy default (everything today
  // allowed, keeps old payloads/tests working). A resolved map hides the tiles
  // and skips the fetches for screens the profile excludes.
  const [access, setAccess] = useState<WorkerAccessPayload | null>(null)
  // #500 — optional compact squares layout (cards stay the default). Read the
  // per-device preference after mount so SSR matches the first client render.
  const [layout, setLayout] = useState<WorkerDashboardLayout>(DEFAULT_WORKER_DASHBOARD_LAYOUT)

  useEffect(() => {
    setLayout(readWorkerDashboardLayout())
  }, [])

  function toggleLayout() {
    const next = toggleWorkerDashboardLayout(layout)
    setLayout(next)
    writeWorkerDashboardLayout(next)
  }

  // The worker pages are rendered in an iframe. When one opens a full-screen
  // task / availability day / guide view it posts `worker-immersive`, so the
  // dashboard's bottom bar steps out of the way.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.data?.type === 'worker-immersive') setImmersive(!!e.data.immersive)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Keep browser back inside the worker app: back returns to the dashboard and
  // never drops someone out to the landing/login page by accident.
  useEffect(() => {
    const arm = () => history.pushState({ workerGuard: true }, '', '/w/dashboard')
    arm()
    function onPop() {
      setView('dashboard')
      setImmersive(false)
      router.replace('/w/dashboard')
      // Coming back from a tile must show current counts immediately.
      void loadTaskSummary()
      // Re-arm after the pop so the next back is also caught.
      arm()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [router])

  function openView(next: Widget) {
    setImmersive(false)
    setView(next)
    history.pushState({ workerView: next }, '', '/w/dashboard')
  }

  function backToDashboard() {
    setImmersive(false)
    setView('dashboard')
    history.replaceState({ workerGuard: true }, '', '/w/dashboard')
    void loadTaskSummary()
  }

  async function loadTaskSummary() {
    if (access && !access.allowedKeys.includes('worker.tasks.view')) return
    try {
      const r = await fetch('/api/worker/tasks')
      if (r.status === 401) { router.push('/w/login'); return }
      if (!r.ok) return
      const tasks = await r.json()
      const list: { id: string; isDone: boolean; isSettled?: boolean }[] = tasks.tasks ?? []
      const progress = progressScope({
        tasks: list,
        checklists: Array.isArray(tasks.checklists) ? tasks.checklists : [],
        role: keyAllowed('worker.tasks.author') ? 'MANAGER' : 'STAFF',
      })
      setData((prev) => prev
        ? {
            ...prev,
            firstName: tasks.firstName ?? prev.firstName,
            tasksPending: progress.total - progress.done,
            tasksDone: progress.done,
            tasksTotal: progress.total,
            closedToday: !!tasks.closedDay,
          }
        : prev)
    } catch {
      // A failed poll keeps the previous counts; the next tick reconciles.
    }
  }

  async function load() {
    const accessR = await fetch('/api/worker/access').catch(() => ({ ok: false, status: 500 } as Response))
    if (accessR.status === 401) { router.push('/w/login'); return }
    let accessPayload: WorkerAccessPayload | null = null
    if (accessR.ok) {
      const parsed = await accessR.json().catch(() => null)
      if (parsed && Array.isArray(parsed.allowedKeys)) {
        accessPayload = parsed as WorkerAccessPayload
      }
    }
    setAccess(accessPayload)
    const keyAllowed = (key: string) => !accessPayload || accessPayload.allowedKeys.includes(key)
    const firstNameFromAccess = accessPayload?.firstName ?? ''

    // Floor staff never request the tips payload at all.
    const mayRequestTips = keyAllowed('worker.tips.view')
    const mayRequestCalendar = keyAllowed('worker.calendar.view') || keyAllowed('worker.shifts.view')
    const [tasksR, noticesR, calR, guidesR, pathwayR, stocktakeR, clockR, eventsR, giftCardsR, parkingR, breachAccessR, staffBreachAccessR, foodSafetyR, tipsR] = await Promise.all([
      keyAllowed('worker.tasks.view')
        ? fetch('/api/worker/tasks').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.notices.view')
        ? fetch('/api/worker/notices').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      mayRequestCalendar
        ? fetch('/api/worker/calendar').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.guides.view')
        ? fetch('/api/worker/guides').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.guides.view')
        ? fetch('/api/worker/pathway').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.stocktake.view')
        ? fetch('/api/worker/stocktake').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.timeclock.view')
        ? fetch('/api/worker/timeclock/status').catch(() => ({ ok: false, status: 500 } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.events.view')
        ? fetch('/api/worker/events/access').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
      // A failed capability check must not hang the dashboard.
      keyAllowed('worker.giftcards.view')
        ? fetch('/api/worker/giftcards/access').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.parking.view')
        ? fetch('/api/worker/parking/access').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
      keyAllowed('worker.breach-notices.view')
        ? fetch('/api/worker/breach-notices/access').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
      fetch('/api/worker/breaches/access').catch(() => ({ ok: false } as Response)),
      keyAllowed('worker.food-safety.view')
        ? fetch('/api/worker/food-safety/access').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
      // Tips are never requested for floor staff. The payload is status-only
      // here; no monetary value ever reaches this screen.
      mayRequestTips
        ? fetch('/api/worker/tips?status=1').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
    ])

    if (tasksR && tasksR.status === 401) { router.push('/w/login'); return }

    const tasks = tasksR && tasksR.ok
      ? await tasksR.json().catch(() => ({ tasks: [], firstName: firstNameFromAccess }))
      : { tasks: [], firstName: firstNameFromAccess }
    const notices = noticesR && noticesR.ok
      ? await noticesR.json().catch(() => ({ unackedRequired: 0, items: [] }))
      : { unackedRequired: 0, items: [] }
    const cal = calR && calR.ok
      ? await calR.json().catch(() => ({ shifts: [], openShiftCount: 0 }))
      : { shifts: [], openShiftCount: 0 }
    const guides = guidesR && guidesR.ok ? await guidesR.json().catch(() => ({ items: [] })) : { items: [] }
    const pathway = pathwayR && pathwayR.ok ? await pathwayR.json().catch(() => ({ pathway: null })) : { pathway: null }
    const stocktakes = stocktakeR && stocktakeR.ok ? await stocktakeR.json().catch(() => []) : []
    const clock = clockR && clockR.ok ? await clockR.json().catch(() => ({ isClockedIn: false })) : { isClockedIn: false }
    const eventsAccess = eventsR && eventsR.ok ? await eventsR.json().catch(() => ({ allowed: false })) : { allowed: false }
    const giftCardsAccess = giftCardsR && giftCardsR.ok
      ? await giftCardsR.json().catch(() => ({ allowed: false }))
      : { allowed: false }
    const parkingAccess = parkingR && parkingR.ok
      ? await parkingR.json().catch(() => ({ enabled: false, staffParkingEnabled: false, health: null }))
      : { enabled: false, staffParkingEnabled: false, health: null }
    const breachAccess = breachAccessR && breachAccessR.ok
      ? await breachAccessR.json().catch(() => ({ allowed: false }))
      : { allowed: false }
    const staffBreachAccess = staffBreachAccessR && staffBreachAccessR.ok
      ? await staffBreachAccessR.json().catch(() => ({ allowed: false, canViewAll: false }))
      : { allowed: false, canViewAll: false }
    const foodSafetyAccess = foodSafetyR && foodSafetyR.ok
      ? await foodSafetyR.json().catch(() => ({ enabled: false }))
      : { enabled: false }
    const tipsData = tipsR && tipsR.ok ? await tipsR.json().catch(() => ({ periods: [] })) : { periods: [] }
    const latestTips = Array.isArray(tipsData?.periods) ? tipsData.periods[0] : null

    // #143 — the tile uses the same role-aware, DONE-only rule as the header.
    // A settled NOT_REQUIRED / DID_NOT_COMPLETE row is not "done", and a list
    // excluded from progress is in neither figure.
    const list: { id: string; isDone: boolean; isSettled?: boolean }[] = tasks.tasks ?? []
    const progress = progressScope({
      tasks: list,
      checklists: Array.isArray(tasks.checklists) ? tasks.checklists : [],
      role: keyAllowed('worker.tasks.author') ? 'MANAGER' : 'STAFF',
    })
    const pending = progress.total - progress.done
    const done = progress.done
    const guideItems = guides.items ?? []
    const newGuides = guideItems.filter((t: { completed: boolean }) => !t.completed).length

    setData({
      firstName: tasks.firstName || firstNameFromAccess || '',
      tasksPending: pending,
      tasksDone: done,
      tasksTotal: progress.total,
      closedToday: !!tasks.closedDay,
      unackedNotices: notices.unackedRequired ?? 0,
      unreadNotices: notices.items?.length ?? 0,
      upcomingShifts: (cal.shifts ?? []).length,
      openShifts: cal.openShiftCount ?? 0,
      trainingDone: guideItems.filter((t: { completed: boolean }) => t.completed).length,
      trainingTotal: guideItems.length,
      // Points earned on their pathway — 0 when no pathway targets them.
      sopCount: pathway.pathway?.progress?.earnedPoints ?? 0,
      newTraining: newGuides,
      pendingStocktakes: (stocktakes ?? []).length,
      isClockedIn: clock.isClockedIn ?? false,
      eventsAllowed: !!eventsAccess.allowed,
      giftcardsAllowed: !!giftCardsAccess.allowed,
      foodSafetyAllowed: !!foodSafetyAccess.enabled,
      parkingAllowed: !!parkingAccess.enabled || !!parkingAccess.staffParkingEnabled,
      parkingGuestEnabled: !!parkingAccess.enabled,
      parkingWarning:
        parkingAccess.enabled && parkingAccess.health && !parkingAccess.health.ok
          ? parkingAccess.health.message || 'LAST CHECK FAILED'
          : null,
      breachesAllowed: !!breachAccess.allowed,
      staffBreachesAllowed: !!staffBreachAccess.allowed,
      staffBreachesViewAll: !!staffBreachAccess.canViewAll,
      tipsTotal: latestTips?.progress?.total ?? 0,
      tipsIssued: latestTips?.progress?.issuedCount ?? 0,
      tipsPercent: latestTips?.progress?.percent ?? 0,
      tipsLabel: latestTips?.label ?? null,
      tipsAllowed: !!(tipsR && tipsR.ok),
    })
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  // Keep the TASKS tile live while the dashboard is on screen (SSE, with the
  // 30 s interval as fallback), and refresh immediately when the tab becomes
  // visible or the window regains focus. Paused while a tile view is open.
  const tasksAllowed = !access || access.allowedKeys.includes('worker.tasks.view')
  useLiveRefresh(loadTaskSummary, {
    enabled: view === 'dashboard' && tasksAllowed,
    streamUrl: tasksAllowed ? '/api/worker/tasks/live' : undefined,
  })

  async function handleSignOut() {
    // Explicit sign-out ends BOTH sessions (admin too). The inactivity timeout
    // is owned by WorkerSessionGuard in the worker layout and only clears the
    // worker cookie.
    await fetch('/api/worker/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    })
    router.push('/w/login')
  }

  const getGreeting = () => {
    const h = new Date().getHours()
    if (h < 12) return 'GOOD MORNING'
    if (h < 17) return 'GOOD AFTERNOON'
    return 'GOOD EVENING'
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  const tasksDone = data?.tasksDone ?? 0
  const tasksTotal = data?.tasksTotal ?? 0
  const tasksPending = data?.tasksPending ?? 0
  const allTasksDone = tasksTotal > 0 && tasksPending === 0

  // Worker profile gate (#450): null = legacy default (all allowed today).
  const keyAllowed = (key: string) => !access || access.allowedKeys.includes(key)

  const card = (tile: DashboardTile) => (
    <button
      key={tile.id}
      onClick={tile.onClick}
      className={`bg-grey-dark border-2 p-5 text-left hover:border-white transition-colors active:bg-black flex flex-col gap-2 ${tile.borderColor}`}
    >
      <div className="flex items-center justify-between">
        <div className="w-9 h-9 border border-grey-mid flex items-center justify-center">
          {tile.icon}
        </div>
        {tile.badge && (
          <span className={`font-mono text-xs font-bold ${tile.badgeColor}`}>{tile.badge}</span>
        )}
      </div>
      <span className="font-mono text-sm font-bold uppercase text-white">{tile.title}</span>
      <span className="font-mono text-xs text-grey-light">{tile.subtitle}</span>
    </button>
  )

  // Compact squares layout (#500): same tile data, icon + short label + corner
  // badge so staff with many areas fit them on one screen.
  const compactTile = (tile: DashboardTile) => (
    <button
      key={tile.id}
      onClick={tile.onClick}
      aria-label={tile.title}
      className={`relative aspect-square bg-grey-dark border-2 p-2 flex flex-col items-center justify-center gap-1.5 text-center hover:border-white transition-colors active:bg-black ${tile.borderColor}`}
    >
      {tile.badge && (
        <span
          className={`absolute top-1 right-1 max-w-[calc(100%-0.5rem)] truncate font-mono text-2xs font-bold leading-none ${tile.badgeColor}`}
        >
          {tile.badge}
        </span>
      )}
      <span className="w-8 h-8 border border-grey-mid flex items-center justify-center flex-shrink-0">
        {tile.icon}
      </span>
      <span className="font-mono text-2xs font-bold uppercase text-white leading-tight">{tile.shortLabel}</span>
    </button>
  )

  if (view !== 'dashboard') {
    const src = `/w/${view}`
    return (
      <div className="fixed inset-0 z-40 bg-black flex flex-col">
        <div className="flex-1">
          <iframe src={src} className="w-full h-full border-0" />
        </div>
        {!immersive && (
          <div className="px-3 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-black border-t border-grey-mid">
            <button
              onClick={backToDashboard}
              className="w-full h-12 bg-warning/10 border border-warning/30 text-warning font-mono text-sm font-bold uppercase tracking-widest hover:bg-warning/20 hover:border-warning/50 transition-colors"
            >
              ← BACK TO DASHBOARD
            </button>
          </div>
        )}
      </div>
    )
  }

  // #500 — one ordered tile list so the card layout and the compact squares
  // layout share the same access/payload gates, badges and actions.
  const tiles: DashboardTile[] = [
    {
      id: 'notices',
      visible: keyAllowed('worker.notices.view'),
      title: 'NOTICES',
      shortLabel: 'NOTICES',
      subtitle:
        data?.unackedNotices && data.unackedNotices > 0
          ? `${data.unackedNotices} UNACKNOWLEDGED`
          : data?.unreadNotices && data.unreadNotices > 0
            ? `${data.unreadNotices} NOTICE${data.unreadNotices !== 1 ? 'S' : ''}`
            : 'NO NEW NOTICES',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
      ),
      badge: (data?.unackedNotices ?? 0) > 0 ? `${data?.unackedNotices} NEW` : null,
      badgeColor: 'text-danger',
      borderColor: 'border-grey-mid',
      onClick: () => openView('notices'),
    },
    {
      id: 'tasks',
      visible: keyAllowed('worker.tasks.view'),
      title: 'TASKS',
      shortLabel: 'TASKS',
      subtitle:
        tasksTotal > 0
          ? `${tasksPending} PENDING · ${Math.round((tasksDone / tasksTotal) * 100)}% DONE`
          : data?.closedToday
            ? 'CLOSED — TASKS NOT REQUIRED'
            : 'NO TASKS TODAY',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
      ),
      badge: `${tasksDone}/${tasksTotal}`,
      badgeColor: 'text-grey-light',
      borderColor: allTasksDone ? 'border-success' : tasksPending > 0 ? 'border-danger' : 'border-grey-mid',
      onClick: () => openView('tasks'),
    },
    {
      id: 'kitchen',
      visible: keyAllowed('worker.kitchen.view'),
      title: 'KITCHEN',
      shortLabel: 'KITCHEN',
      subtitle: 'LIVE ORDER PASS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('kitchen'),
    },
    {
      id: 'calendar',
      visible: keyAllowed('worker.calendar.view'),
      title: 'MY SCHEDULE',
      shortLabel: 'SCHEDULE',
      subtitle:
        data && data.upcomingShifts > 0
          ? `${data.upcomingShifts} UPCOMING SHIFT${data.upcomingShifts !== 1 ? 'S' : ''}`
          : 'NO SHIFTS ROSTERED',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      ),
      badge: `${data?.upcomingShifts} SHIFTS`,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('calendar'),
    },
    {
      id: 'availability',
      visible: keyAllowed('worker.availability.view'),
      title: 'MY AVAILABILITY',
      shortLabel: 'AVAILABILITY',
      subtitle: 'SET WHEN YOU CAN WORK',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('availability'),
    },
    {
      id: 'shifts',
      visible: keyAllowed('worker.shifts.view'),
      title: 'AVAILABLE SHIFTS',
      shortLabel: 'SHIFTS',
      subtitle:
        data && data.openShifts > 0
          ? `${data.openShifts} SHIFT${data.openShifts !== 1 ? 'S' : ''} TO PICK UP`
          : 'NO SHIFTS TO PICK UP',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 4v16m8-8H4" />
        </svg>
      ),
      badge: (data?.openShifts ?? 0) > 0 ? `${data?.openShifts} NEW` : null,
      badgeColor: 'text-accent',
      borderColor: (data?.openShifts ?? 0) > 0 ? 'border-accent' : 'border-grey-mid',
      onClick: () => openView('shifts'),
    },
    {
      id: 'guides',
      visible: keyAllowed('worker.guides.view'),
      title: 'MY GUIDES',
      shortLabel: 'GUIDES',
      subtitle:
        data && data.newTraining > 0
          ? `${data.newTraining} GUIDE${data.newTraining !== 1 ? 'S' : ''} TO COMPLETE`
          : data && data.trainingTotal > 0
            ? `${Math.round((data!.trainingDone / data!.trainingTotal) * 100)}% COMPLETE`
            : 'NO GUIDES ASSIGNED',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
        </svg>
      ),
      badge: `${data?.trainingDone}/${data?.trainingTotal}`,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('guides'),
    },
    {
      id: 'training-status',
      visible: keyAllowed('worker.training-status.view'),
      title: 'TRAINING STATUS',
      shortLabel: 'TRAINING',
      subtitle: 'STAFF TRAINING OVERVIEW',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M4 19V5m0 14h16M8 16v-4m4 4V8m4 8v-6" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('training-status'),
    },
    {
      id: 'team',
      visible: keyAllowed('worker.team.view'),
      title: 'STAFF DIRECTORY',
      shortLabel: 'STAFF',
      subtitle: 'TEAM SUMMARY & ACCESS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('team'),
    },
    {
      id: 'tips',
      visible: keyAllowed('worker.tips.view') && !!data?.tipsAllowed,
      title: 'TIPS',
      shortLabel: 'TIPS',
      subtitle:
        data && data.tipsTotal > 0
          ? `${data.tipsIssued}/${data.tipsTotal} ISSUED · ${data.tipsPercent}%`
          : 'NO TIP PERIOD',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 8c-2.21 0-4 1.343-4 3s1.79 3 4 3 4 1.343 4 3-1.79 3-4 3m0-15c1.657 0 3 .895 3 2m-3-2V3m0 18v-2m0-13v13" />
        </svg>
      ),
      badge: data && data.tipsTotal > 0 ? `${data.tipsPercent}%` : null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('tips'),
    },
    {
      id: 'points',
      visible: keyAllowed('worker.guides.view'),
      title: 'MY POINTS',
      shortLabel: 'POINTS',
      subtitle:
        data && data.sopCount > 0
          ? `${data.sopCount} POINTS EARNED ON YOUR TREE`
          : 'START YOUR TREE TO EARN POINTS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      ),
      badge: `${data?.sopCount} PTS`,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('guides'),
    },
    {
      id: 'help',
      visible: keyAllowed('worker.help.view'),
      title: 'HEAVENLY HELP',
      shortLabel: 'HELP',
      subtitle: 'HOW TO USE THE APP',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M6 6l12 12M18 6L6 18" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-danger',
      borderColor: 'border-grey-mid',
      onClick: () => openView('help'),
    },
    {
      id: 'floorplan',
      visible: keyAllowed('worker.floorplan.view'),
      title: 'FLOOR PLAN',
      shortLabel: 'FLOOR PLAN',
      subtitle: 'VENUE LAYOUT',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('floorplan'),
    },
    {
      id: 'stocktake',
      visible: keyAllowed('worker.stocktake.view'),
      title: 'STOCKTAKE',
      shortLabel: 'STOCKTAKE',
      subtitle:
        data && data.pendingStocktakes > 0
          ? `${data.pendingStocktakes} STOCKTAKE${data.pendingStocktakes !== 1 ? 'S' : ''} TO COMPLETE`
          : 'NO PENDING STOCKTAKES',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01" />
        </svg>
      ),
      badge: (data?.pendingStocktakes ?? 0) > 0 ? `${data?.pendingStocktakes} PENDING` : null,
      badgeColor: 'text-accent',
      borderColor: 'border-grey-mid',
      onClick: () => openView('stocktake'),
    },
    {
      id: 'inventory',
      visible: keyAllowed('worker.inventory.view'),
      title: 'INVENTORY',
      shortLabel: 'INVENTORY',
      subtitle: 'SCAN & LOOK UP PRODUCTS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M4 5v14M7 5v14M10 5v14M13 5v14M16 5v14M19 5v14M21 7v10M3 7v10" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('inventory'),
    },
    {
      id: 'deliveries',
      visible: keyAllowed('worker.deliveries.view'),
      title: 'DELIVERIES',
      shortLabel: 'DELIVERIES',
      subtitle: 'GOODS IN & TEMPERATURES',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M3 7l9-4 9 4v10l-9 4-9-4V7zM3 7l9 4 9-4M12 11v10" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('deliveries'),
    },
    {
      id: 'food-safety',
      visible: keyAllowed('worker.food-safety.view') && !!data?.foodSafetyAllowed,
      title: 'FOOD SAFETY',
      shortLabel: 'FOOD SAFETY',
      subtitle: 'TEMPERATURE & DAILY CHECKS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 3v18M5 8h14M5 8l-2 6a2.5 2.5 0 005 0L6 8zm14 0l-2 6a2.5 2.5 0 005 0l-2-6zM9 3h6" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('food-safety'),
    },
    {
      id: 'parking',
      visible: keyAllowed('worker.parking.view') && !!data?.parkingAllowed,
      title: 'PARKING',
      shortLabel: 'PARKING',
      subtitle: data?.parkingWarning
        ? 'SERVICE WARNING — LAST CHECK FAILED'
        : data?.parkingGuestEnabled
          ? 'REGISTER A GUEST PLATE'
          : 'STAFF NUMBER PLATES',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M3 13l2-5a2 2 0 011.9-1.3h10.2A2 2 0 0119 8l2 5M3 13h18M3 13v5h2v-2h14v2h2v-5M7 16h.01M17 16h.01" />
        </svg>
      ),
      badge: data?.parkingWarning ? 'WARNING' : null,
      badgeColor: 'text-danger',
      borderColor: data?.parkingWarning ? 'border-danger' : 'border-grey-mid',
      onClick: () => openView('parking'),
    },
    {
      id: 'breach-notices',
      visible: keyAllowed('worker.breach-notices.view') && !!data?.breachesAllowed,
      title: 'BREACH NOTICES',
      shortLabel: 'BREACH',
      subtitle: 'HAND IN A PARKING OR INFRINGEMENT NOTICE',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('breach-notices'),
    },
    {
      id: 'breaches',
      visible: !!data?.staffBreachesAllowed,
      title: 'STAFF BREACHES',
      shortLabel: 'STAFF BREACH',
      subtitle: data?.staffBreachesViewAll ? 'CONDUCT REGISTER' : 'BREACHES RECORDED AGAINST YOU',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('breaches'),
    },
    {
      id: 'timeclock',
      visible: keyAllowed('worker.timeclock.view'),
      title: 'TIME CLOCK',
      shortLabel: 'TIME CLOCK',
      subtitle: data?.isClockedIn ? 'YOU ARE CLOCKED IN' : 'CLOCK IN / OUT',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      ),
      badge: data?.isClockedIn ? 'ON DUTY' : null,
      badgeColor: data?.isClockedIn ? 'text-success' : 'text-grey-light',
      borderColor: data?.isClockedIn ? 'border-success' : 'border-grey-mid',
      onClick: () => openView('timeclock'),
    },
    {
      id: 'giftcards',
      visible: keyAllowed('worker.giftcards.view') && !!data?.giftcardsAllowed,
      title: 'GIFT CARDS',
      shortLabel: 'GIFT CARDS',
      subtitle: 'ISSUE A CARD',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M4 9h16v11H4V9zM2 5h20v4H2V5zM12 5v15M12 5c-1-2-3-3-4-2s0 3 4 2zm0 0c1-2 3-3 4-2s0 3-4 2z" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('giftcards'),
    },
    {
      id: 'events',
      visible: keyAllowed('worker.events.view') && !!data?.eventsAllowed,
      title: 'EVENTS',
      shortLabel: 'EVENTS',
      subtitle: 'BUILD & EDIT BEOS',
      icon: (
        <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="square" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2zM9 16h6" />
        </svg>
      ),
      badge: null,
      badgeColor: 'text-grey-light',
      borderColor: 'border-grey-mid',
      onClick: () => openView('events'),
    },
  ]

  const visibleTiles = tiles.filter((tile) => tile.visible)

  return (
    <div className="min-h-screen bg-black pb-16">
      <div className="px-4 pt-6 pb-4 border-b border-grey-mid">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
              {getGreeting()}, {data?.firstName}
            </h1>
            <p className="font-mono text-xs text-grey-light mt-0.5 uppercase">TAP A SECTION TO OPEN</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={toggleLayout}
              aria-label={layout === 'compact' ? 'Switch to card layout' : 'Switch to compact squares layout'}
              className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors tracking-wider"
            >
              {layout === 'compact' ? '▤ CARDS' : '▦ SQUARES'}
            </button>
            <ThemeToggle />
            {hasAdminAccess && (
              <a
                href="/admin"
                className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white transition-colors"
              >
                ADMIN →
              </a>
            )}
            <button
              onClick={handleSignOut}
              className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors px-2 py-1"
            >
              SIGN OUT
            </button>
          </div>
        </div>
      </div>

      {layout === 'compact' ? (
        <div className="p-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
          {visibleTiles.map(compactTile)}
        </div>
      ) : (
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleTiles.map(card)}
        </div>
      )}
    </div>
  )
}
