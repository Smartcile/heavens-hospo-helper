'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useLiveRefresh } from '@/lib/use-live-refresh'
import { progressScope } from '@/lib/progress-scope'

type Widget = 'dashboard' | 'notices' | 'tasks' | 'calendar' | 'availability' | 'shifts' | 'guides' | 'floorplan' | 'stocktake' | 'timeclock' | 'events' | 'deliveries' | 'kitchen' | 'giftcards' | 'parking' | 'breach-notices' | 'breaches' | 'training-status' | 'tips' | 'help'

interface DashData {
  firstName: string
  tasksPending: number
  tasksDone: number
  tasksTotal: number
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

export function WorkerDashboardClient({ role = 'STAFF' }: { role?: string }) {
  const router = useRouter()
  const [data, setData] = useState<DashData | null>(null)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<Widget>('dashboard')
  const [immersive, setImmersive] = useState(false)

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
    try {
      const r = await fetch('/api/worker/tasks')
      if (r.status === 401) { router.push('/w/login'); return }
      if (!r.ok) return
      const tasks = await r.json()
      const list: { id: string; isDone: boolean; isSettled?: boolean }[] = tasks.tasks ?? []
      const progress = progressScope({
        tasks: list,
        checklists: Array.isArray(tasks.checklists) ? tasks.checklists : [],
        role,
      })
      setData((prev) => prev
        ? {
            ...prev,
            firstName: tasks.firstName ?? prev.firstName,
            tasksPending: progress.total - progress.done,
            tasksDone: progress.done,
            tasksTotal: progress.total,
          }
        : prev)
    } catch {
      // A failed poll keeps the previous counts; the next tick reconciles.
    }
  }

  async function load() {
    // Floor staff never request the tips payload at all.
    const mayRequestTips = role === 'ADMIN' || role === 'MANAGER'
    const [tasksR, noticesR, calR, guidesR, pathwayR, stocktakeR, clockR, eventsR, giftCardsR, parkingR, breachAccessR, staffBreachAccessR, tipsR] = await Promise.all([
      fetch('/api/worker/tasks'),
      fetch('/api/worker/notices'),
      fetch('/api/worker/calendar'),
      fetch('/api/worker/guides'),
      fetch('/api/worker/pathway'),
      fetch('/api/worker/stocktake'),
      fetch('/api/worker/timeclock/status'),
      fetch('/api/worker/events/access'),
      // A failed capability check must not hang the dashboard.
      fetch('/api/worker/giftcards/access').catch(() => ({ ok: false } as Response)),
      fetch('/api/worker/parking/access').catch(() => ({ ok: false } as Response)),
      fetch('/api/worker/breach-notices/access').catch(() => ({ ok: false } as Response)),
      fetch('/api/worker/breaches/access').catch(() => ({ ok: false } as Response)),
      // Tips are never requested for floor staff. The payload is status-only
      // here; no monetary value ever reaches this screen.
      mayRequestTips
        ? fetch('/api/worker/tips?status=1').catch(() => ({ ok: false } as Response))
        : Promise.resolve(null),
    ])

    if (tasksR.status === 401) { router.push('/w/login'); return }

    const tasks = await tasksR.json()
    const notices = await noticesR.json()
    const cal = await calR.json()
    const guides = await guidesR.json()
    const pathway = pathwayR.ok ? await pathwayR.json() : { pathway: null }
    const stocktakes = stocktakeR.ok ? await stocktakeR.json() : []
    const clock = clockR.ok ? await clockR.json() : { isClockedIn: false }
    const eventsAccess = eventsR.ok ? await eventsR.json() : { allowed: false }
    const giftCardsAccess = giftCardsR.ok
      ? await giftCardsR.json().catch(() => ({ allowed: false }))
      : { allowed: false }
    const parkingAccess = parkingR.ok
      ? await parkingR.json().catch(() => ({ enabled: false, staffParkingEnabled: false, health: null }))
      : { enabled: false, staffParkingEnabled: false, health: null }
    const breachAccess = breachAccessR.ok
      ? await breachAccessR.json().catch(() => ({ allowed: false }))
      : { allowed: false }
    const staffBreachAccess = staffBreachAccessR.ok
      ? await staffBreachAccessR.json().catch(() => ({ allowed: false, canViewAll: false }))
      : { allowed: false, canViewAll: false }
    const tipsData = tipsR && tipsR.ok ? await tipsR.json().catch(() => ({ periods: [] })) : { periods: [] }
    const latestTips = Array.isArray(tipsData?.periods) ? tipsData.periods[0] : null

    // #143 — the tile uses the same role-aware, DONE-only rule as the header.
    // A settled NOT_REQUIRED / DID_NOT_COMPLETE row is not "done", and a list
    // excluded from progress is in neither figure.
    const list: { id: string; isDone: boolean; isSettled?: boolean }[] = tasks.tasks ?? []
    const progress = progressScope({
      tasks: list,
      checklists: Array.isArray(tasks.checklists) ? tasks.checklists : [],
      role,
    })
    const pending = progress.total - progress.done
    const done = progress.done
    const guideItems = guides.items ?? []
    const newGuides = guideItems.filter((t: { completed: boolean }) => !t.completed).length

    setData({
      firstName: tasks.firstName ?? '',
      tasksPending: pending,
      tasksDone: done,
      tasksTotal: progress.total,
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
  useLiveRefresh(loadTaskSummary, {
    enabled: view === 'dashboard',
    streamUrl: '/api/worker/tasks/live',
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

  const card = (
    title: string,
    subtitle: string,
    icon: JSX.Element,
    badge: string | null,
    badgeColor: string,
    borderColor: string,
    onClick: () => void
  ) => (
    <button
      onClick={onClick}
      className={`bg-grey-dark border-2 p-5 text-left hover:border-white transition-colors active:bg-black flex flex-col gap-2 ${borderColor}`}
    >
      <div className="flex items-center justify-between">
        <div className="w-9 h-9 border border-grey-mid flex items-center justify-center">
          {icon}
        </div>
        {badge && (
          <span className={`font-mono text-xs font-bold ${badgeColor}`}>{badge}</span>
        )}
      </div>
      <span className="font-mono text-sm font-bold uppercase text-white">{title}</span>
      <span className="font-mono text-xs text-grey-light">{subtitle}</span>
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

  return (
    <div className="min-h-screen bg-black pb-16">
      <div className="px-4 pt-6 pb-4 border-b border-grey-mid">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
              {getGreeting()}, {data?.firstName}
            </h1>
            <p className="font-mono text-xs text-grey-light mt-0.5 uppercase">TAP A SECTION TO OPEN</p>
          </div>
          <div className="flex items-center gap-2">
            {(role === 'ADMIN' || role === 'MANAGER') && (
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

      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {card(
          'NOTICES',
          data?.unackedNotices && data.unackedNotices > 0
            ? `${data.unackedNotices} UNACKNOWLEDGED`
            : data?.unreadNotices && data.unreadNotices > 0
              ? `${data.unreadNotices} NOTICE${data.unreadNotices !== 1 ? 'S' : ''}`
              : 'NO NEW NOTICES',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
          </svg>,
          (data?.unackedNotices ?? 0) > 0 ? `${data?.unackedNotices} NEW` : null,
          'text-danger',
          'border-grey-mid',
          () => openView('notices')
        )}

        {card(
          'TASKS',
          tasksTotal > 0
            ? `${tasksPending} PENDING · ${Math.round((tasksDone / tasksTotal) * 100)}% DONE`
            : 'NO TASKS TODAY',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>,
          `${tasksDone}/${tasksTotal}`,
          'text-grey-light',
          allTasksDone ? 'border-success' : tasksPending > 0 ? 'border-danger' : 'border-grey-mid',
          () => openView('tasks')
        )}

        {card(
          'KITCHEN',
          'LIVE ORDER PASS',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('kitchen')
        )}

        {card(
          'MY SCHEDULE',
          data && data.upcomingShifts > 0
            ? `${data.upcomingShifts} UPCOMING SHIFT${data.upcomingShifts !== 1 ? 'S' : ''}`
            : 'NO SHIFTS ROSTERED',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>,
          `${data?.upcomingShifts} SHIFTS`,
          'text-grey-light',
          'border-grey-mid',
          () => openView('calendar')
        )}

        {card(
          'MY AVAILABILITY',
          'SET WHEN YOU CAN WORK',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('availability')
        )}

        {card(
          'AVAILABLE SHIFTS',
          data && data.openShifts > 0
            ? `${data.openShifts} SHIFT${data.openShifts !== 1 ? 'S' : ''} TO PICK UP`
            : 'NO SHIFTS TO PICK UP',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M12 4v16m8-8H4" />
          </svg>,
          (data?.openShifts ?? 0) > 0 ? `${data?.openShifts} NEW` : null,
          'text-accent',
          (data?.openShifts ?? 0) > 0 ? 'border-accent' : 'border-grey-mid',
          () => openView('shifts')
        )}

        {card(
          'MY GUIDES',
          data && data.newTraining > 0
            ? `${data.newTraining} GUIDE${data.newTraining !== 1 ? 'S' : ''} TO COMPLETE`
            : data && data.trainingTotal > 0
              ? `${Math.round((data!.trainingDone / data!.trainingTotal) * 100)}% COMPLETE`
              : 'NO GUIDES ASSIGNED',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
          </svg>,
          `${data?.trainingDone}/${data?.trainingTotal}`,
          'text-grey-light',
          'border-grey-mid',
          () => openView('guides')
        )}

        {(role === 'ADMIN' || role === 'MANAGER') && card(
          'TRAINING STATUS',
          'STAFF TRAINING OVERVIEW',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M4 19V5m0 14h16M8 16v-4m4 4V8m4 8v-6" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('training-status')
        )}

        {data?.tipsAllowed && card(
          'TIPS',
          data && data.tipsTotal > 0
            ? `${data.tipsIssued}/${data.tipsTotal} ISSUED · ${data.tipsPercent}%`
            : 'NO TIP PERIOD',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M12 8c-2.21 0-4 1.343-4 3s1.79 3 4 3 4 1.343 4 3-1.79 3-4 3m0-15c1.657 0 3 .895 3 2m-3-2V3m0 18v-2m0-13v13" />
          </svg>,
          data && data.tipsTotal > 0 ? `${data.tipsPercent}%` : null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('tips')
        )}

        {card(
          'MY POINTS',
          data && data.sopCount > 0
            ? `${data.sopCount} POINTS EARNED ON YOUR TREE`
            : 'START YOUR TREE TO EARN POINTS',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>,
          `${data?.sopCount} PTS`,
          'text-grey-light',
          'border-grey-mid',
          () => openView('guides')
        )}

        {card(
          'HEAVENLY HELP',
          'HOW TO USE THE APP',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M6 6l12 12M18 6L6 18" />
          </svg>,
          null,
          'text-danger',
          'border-grey-mid',
          () => openView('help')
        )}

        {card(
          'FLOOR PLAN',
          'VENUE LAYOUT',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('floorplan')
        )}

        {card(
          'STOCKTAKE',
          data && data.pendingStocktakes > 0
            ? `${data.pendingStocktakes} STOCKTAKE${data.pendingStocktakes !== 1 ? 'S' : ''} TO COMPLETE`
            : 'NO PENDING STOCKTAKES',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01" />
          </svg>,
          (data?.pendingStocktakes ?? 0) > 0 ? `${data?.pendingStocktakes} PENDING` : null,
          'text-accent',
          'border-grey-mid',
          () => openView('stocktake')
        )}

        {card(
          'DELIVERIES',
          'GOODS IN & TEMPERATURES',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M3 7l9-4 9 4v10l-9 4-9-4V7zM3 7l9 4 9-4M12 11v10" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('deliveries')
        )}

        {data?.parkingAllowed && card(
          'PARKING',
          data.parkingWarning
            ? 'SERVICE WARNING — LAST CHECK FAILED'
            : data.parkingGuestEnabled
              ? 'REGISTER A GUEST PLATE'
              : 'STAFF NUMBER PLATES',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M3 13l2-5a2 2 0 011.9-1.3h10.2A2 2 0 0119 8l2 5M3 13h18M3 13v5h2v-2h14v2h2v-5M7 16h.01M17 16h.01" />
          </svg>,
          data.parkingWarning ? 'WARNING' : null,
          'text-danger',
          data.parkingWarning ? 'border-danger' : 'border-grey-mid',
          () => openView('parking')
        )}

        {data?.breachesAllowed && card(
          'BREACH NOTICES',
          'HAND IN A PARKING OR INFRINGEMENT NOTICE',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('breach-notices')
        )}

        {data?.staffBreachesAllowed && card(
          'STAFF BREACHES',
          data.staffBreachesViewAll ? 'CONDUCT REGISTER' : 'BREACHES RECORDED AGAINST YOU',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('breaches')
        )}

        {card(
          'TIME CLOCK',
          data?.isClockedIn ? 'YOU ARE CLOCKED IN' : 'CLOCK IN / OUT',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>,
          data?.isClockedIn ? 'ON DUTY' : null,
          data?.isClockedIn ? 'text-success' : 'text-grey-light',
          data?.isClockedIn ? 'border-success' : 'border-grey-mid',
          () => openView('timeclock')
        )}

        {data?.giftcardsAllowed && card(
          'GIFT CARDS',
          'ISSUE A CARD',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M4 9h16v11H4V9zM2 5h20v4H2V5zM12 5v15M12 5c-1-2-3-3-4-2s0 3 4 2zm0 0c1-2 3-3 4-2s0 3-4 2z" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('giftcards')
        )}

        {data?.eventsAllowed && card(
          'EVENTS',
          'BUILD & EDIT BEOS',
          <svg className="w-4 h-4 text-grey-light" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="square" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2zM9 16h6" />
          </svg>,
          null,
          'text-grey-light',
          'border-grey-mid',
          () => openView('events')
        )}
      </div>
    </div>
  )
}
