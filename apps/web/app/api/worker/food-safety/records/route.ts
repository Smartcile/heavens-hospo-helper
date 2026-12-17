import { NextRequest, NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  WORKER_FOOD_SAFETY_RECORD_TYPES,
  isWorkerFoodSafetyRecordType,
  parseRecordFilters,
} from '@/lib/food-safety-records'
import {
  createFoodSafetyRecord,
  listFoodSafetyRecords,
  loadFoodSafetyRecordOptions,
  raiseRecordFailEscalation,
  workerActorName,
  workerFoodSafetyAccessForVenue,
} from '@/lib/food-safety-records.server'

// Phone-sized recent list; the admin records tab keeps the full 2000.
const WORKER_RECORD_TAKE = 100
const DISABLED_ERROR = 'FOOD SAFETY RECORDS ARE NOT ENABLED FOR THIS VENUE'

/**
 * Worker POST body sanitiser (#406): venue, actor and proof-run are never
 * trusted from the request — attribution is the session worker and the phone
 * has no PROOF RUN control.
 */
function workerRecordInput(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body }
  delete next.venueId
  delete next.recordedById
  delete next.recordedByName
  delete next.isProof
  if (next.data && typeof next.data === 'object' && !Array.isArray(next.data)) {
    const data = { ...(next.data as Record<string, unknown>) }
    delete data.isProof
    next.data = data
  }
  return next
}

/**
 * GET /api/worker/food-safety/records?category=&type=&from=&to=&result=
 * Venue + worker come from the session; only the floor allow-list is returned.
 */
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.food-safety.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerFoodSafetyAccessForVenue(session.venueId)
  if (!access.enabled) {
    return NextResponse.json({ error: DISABLED_ERROR }, { status: 403 })
  }

  const filters = parseRecordFilters(req.nextUrl.searchParams)
  const [records, options] = await Promise.all([
    listFoodSafetyRecords({
      venueId: session.venueId,
      filters,
      types: WORKER_FOOD_SAFETY_RECORD_TYPES,
      take: WORKER_RECORD_TAKE,
    }),
    loadFoodSafetyRecordOptions(session.venueId),
  ])

  return NextResponse.json({
    records,
    types: [...WORKER_FOOD_SAFETY_RECORD_TYPES],
    today: access.today,
    options,
    // Resolved venue quick temperature picker (#498): the phone never calls an
    // admin route or trusts a local default.
    temperaturePicker: access.temperaturePicker,
  })
}

/**
 * POST /api/worker/food-safety/records — log one floor check.
 * The verdict is computed server-side; a FAIL raises the best-effort escalation.
 */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.food-safety.record')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerFoodSafetyAccessForVenue(session.venueId)
  if (!access.enabled) {
    return NextResponse.json({ error: DISABLED_ERROR }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const rawType = typeof body.type === 'string' ? body.type.trim().toUpperCase() : ''
  if (!isWorkerFoodSafetyRecordType(rawType)) {
    return NextResponse.json({ error: 'THIS RECORD TYPE IS NOT AVAILABLE ON THE FLOOR' }, { status: 403 })
  }

  const actorName = await workerActorName(session.staffId, session.firstName)
  const result = await createFoodSafetyRecord({
    venueId: session.venueId,
    input: workerRecordInput(body),
    actorId: session.staffId,
    actorName,
    defaultDate: access.today,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  if (result.record.result === 'FAIL') {
    try {
      await raiseRecordFailEscalation({
        record: result.record,
        actorId: session.staffId,
        actorName,
      })
    } catch {
      // Best-effort: an alert/notice failure must never fail the record save.
    }
  }
  return NextResponse.json({ record: result.record }, { status: 201 })
}
