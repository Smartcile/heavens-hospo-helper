import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'execution.tasks.edit')
  if (denied) return denied

  const body = await req.json()
  const { orderedIds } = body as { orderedIds: string[] }

  if (!Array.isArray(orderedIds)) {
    return NextResponse.json({ error: 'orderedIds must be an array' }, { status: 400 })
  }

  if (orderedIds.length > 0) {
    const tasks = await prisma.task.findMany({
      where: { id: { in: orderedIds } },
      select: { id: true, venueId: true },
    })
    if (tasks.length !== orderedIds.length) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const venues = [...new Set(tasks.map((task) => task.venueId))]
    for (const venueId of venues) {
      if (!(await staffHasPermission(session.user.id, venueId, 'execution.tasks.edit'))) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }
  }

  await Promise.all(
    orderedIds.map((id, index) =>
      prisma.task.update({ where: { id }, data: { sortOrder: index } })
    )
  )

  return NextResponse.json({ success: true })
}
