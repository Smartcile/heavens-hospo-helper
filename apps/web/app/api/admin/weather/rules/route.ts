import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import { loadWeatherRules } from '@/lib/weather.server'
import {
  COMPASS_POINTS,
  validateWeatherRule,
  type CompassPoint,
  type WeatherMetric,
  type WeatherRuleInput,
  type WeatherVerdict,
} from '@/lib/weather'

// GET  /api/admin/weather/rules - the venue's rule set + room picker.
// PUT  /api/admin/weather/rules - replace the set (soft delete removed rows).
//
// Guards: reads `dashboard.overview.view`; writes `dashboard.overview.edit`
// (the dashboard area owns venue-level settings, matching Settings -> VENUE).

interface RuleBody extends WeatherRuleInput {
  id?: unknown
}

async function areaOptions(venueId: string) {
  const rows = await prisma.area.findMany({
    where: { deletedAt: null, ...(await areaScopeWhereForVenue(venueId)) },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true },
  })
  return rows.map((row) => ({ id: row.id, name: row.name }))
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [rules, areas, canEdit] = await Promise.all([
    loadWeatherRules(scoped.venueId),
    areaOptions(scoped.venueId),
    canAccess(session, req, 'dashboard.overview.edit'),
  ])

  return NextResponse.json({
    venueId: scoped.venueId,
    rules,
    areas,
    canEdit,
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const requestedVenue = typeof (body as { venueId?: unknown } | null)?.venueId === 'string'
    ? ((body as { venueId: string }).venueId)
    : undefined
  const scoped = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const incoming = (body as { rules?: unknown } | null)?.rules
  if (!Array.isArray(incoming)) {
    return NextResponse.json({ error: 'RULES ARRAY REQUIRED' }, { status: 400 })
  }
  if (incoming.length > 100) {
    return NextResponse.json({ error: 'MAXIMUM 100 RULES' }, { status: 422 })
  }

  const areas = await areaOptions(scoped.venueId)
  const areaIds = new Set(areas.map((a) => a.id))
  const existing = await prisma.weatherRule.findMany({
    where: { venueId: scoped.venueId, deletedAt: null },
    select: { id: true },
  })
  const existingIds = new Set(existing.map((r) => r.id))

  const problems: string[] = []
  const normalised: Array<{
    id: string | null
    name: string
    areaId: string | null
    metric: WeatherMetric
    verdict: WeatherVerdict
    directions: string[]
    minSpeedKph: number | null
    maxSpeedKph: number | null
    minLeadHours: number
    isActive: boolean
    sortOrder: number
  }> = []

  incoming.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      problems.push(`RULE ${index + 1}: INVALID`)
      return
    }
    const rule = raw as RuleBody
    const errors = validateWeatherRule(rule)
    const areaId =
      typeof rule.areaId === 'string' && rule.areaId.trim() ? rule.areaId.trim() : null
    if (areaId && !areaIds.has(areaId)) errors.push('AREA NOT IN THIS VENUE')
    if (errors.length > 0) {
      problems.push(`RULE ${index + 1} (${String(rule.name ?? 'UNTITLED')}): ${errors.join('; ')}`)
      return
    }

    const minSpeedKph = nullableNumber(rule.minSpeedKph)
    const maxSpeedKph = nullableNumber(rule.maxSpeedKph)
    const minLeadHours = Math.max(0, Math.round(nullableNumber(rule.minLeadHours) ?? 0))
    const directions = Array.isArray(rule.directions)
      ? Array.from(
          new Set(
            rule.directions
              .map((d) => String(d).trim().toUpperCase())
              .filter((d) => d === 'ALL' || d === '*' || COMPASS_POINTS.includes(d as CompassPoint)),
          ),
        )
      : []
    const id =
      typeof rule.id === 'string' && existingIds.has(rule.id) ? rule.id : null

    normalised.push({
      id,
      name: String(rule.name).toUpperCase().trim(),
      areaId,
      metric: rule.metric as WeatherMetric,
      verdict: rule.verdict as WeatherVerdict,
      directions,
      minSpeedKph,
      maxSpeedKph,
      minLeadHours,
      isActive: rule.isActive !== false,
      sortOrder: Number.isFinite(Number(rule.sortOrder)) ? Math.round(Number(rule.sortOrder)) : index,
    })
  })

  if (problems.length > 0) {
    return NextResponse.json({ error: 'INVALID RULES', problems }, { status: 422 })
  }

  const keptIds: string[] = []
  await prisma.$transaction(async (tx) => {
    for (const rule of normalised) {
      const data = {
        name: rule.name,
        areaId: rule.areaId,
        metric: rule.metric,
        verdict: rule.verdict,
        directions: rule.directions,
        minSpeedKph: rule.minSpeedKph,
        maxSpeedKph: rule.maxSpeedKph,
        minLeadHours: rule.minLeadHours,
        isActive: rule.isActive,
        sortOrder: rule.sortOrder,
        deletedAt: null,
      }
      if (rule.id) {
        await tx.weatherRule.update({ where: { id: rule.id }, data })
        keptIds.push(rule.id)
      } else {
        const created = await tx.weatherRule.create({
          data: { ...data, venueId: scoped.venueId },
          select: { id: true },
        })
        keptIds.push(created.id)
      }
    }
    await tx.weatherRule.updateMany({
      where: {
        venueId: scoped.venueId,
        deletedAt: null,
        ...(keptIds.length > 0 ? { id: { notIn: keptIds } } : {}),
      },
      data: { deletedAt: new Date() },
    })
  })

  const rules = await loadWeatherRules(scoped.venueId)
  return NextResponse.json({ venueId: scoped.venueId, rules, areas })
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

