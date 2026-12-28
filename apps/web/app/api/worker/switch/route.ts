import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { createWorkerSession, setWorkerSessionCookie } from '@/lib/worker-session'
import { resolveWorkerSessionMinutes } from '@/lib/worker-session-timeout'

// Admin → worker view without a PIN (#631). The person is already
// authenticated on the admin session; this mints the worker JWT for their own
// staff record so the worker app opens straight away. Worker-app access is
// still resolved from their assigned Worker Profile on every request.
// Worker → admin still needs the admin password (no elevation from PIN).
export async function POST() {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const staff = await prisma.staff.findFirst({
    where: { id: session.user.id, deletedAt: null, isActive: true },
    select: { id: true, firstName: true, venueId: true, departmentId: true },
  })
  if (!staff) return NextResponse.json({ error: 'No staff record for this login' }, { status: 404 })

  const venue = await prisma.venue.findFirst({
    where: { id: staff.venueId, deletedAt: null },
    select: { workerSessionTimeoutMinutes: true },
  })
  const timeoutMinutes = resolveWorkerSessionMinutes(venue?.workerSessionTimeoutMinutes)

  const token = await createWorkerSession({
    staffId: staff.id,
    venueId: staff.venueId,
    departmentId: staff.departmentId,
    firstName: staff.firstName,
  }, timeoutMinutes)
  setWorkerSessionCookie(token, timeoutMinutes)
  return NextResponse.json({ success: true })
}
