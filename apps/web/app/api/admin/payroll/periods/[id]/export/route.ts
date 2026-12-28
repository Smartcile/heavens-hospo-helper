import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sumBreakSplit } from '@/lib/nz-payroll'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer } from '@/lib/pay-visibility'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.export')
  if (denied) return denied

  const format = req.nextUrl.searchParams.get('format') ?? 'csv'

  const period = await prisma.payPeriod.findUnique({ where: { id: params.id } })
  if (!period || period.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Only the manager's active venue / an admin's accessible venue (#326).
  const scoped = requireScopedVenueId(session, req, period.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.export'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const canSeeHiddenPay = await canViewHiddenPay(session, period.venueId)
  const entries = await prisma.payrollEntry.findMany({
    where: { payPeriodId: params.id, deletedAt: null },
    include: {
      staff: { select: { firstName: true, lastName: true, employmentType: true, payHidden: true } },
    },
    orderBy: { totalPay: 'desc' },
  })

  const isHiddenEntry = (entry: (typeof entries)[number]): boolean =>
    isPayHiddenFromViewer(entry.staff.payHidden === true, canSeeHiddenPay)

  if (format === 'csv') {
    const header =
      'Name,Employment Type,Ordinary Hours,Overtime Hours,Public Holiday Hours,Total Hours,Rate,Gross Pay,Holiday Pay,PAYE,ACC,KiwiSaver Employee,KiwiSaver Employer,Student Loan,Net Pay,Employer Cost,Alt Days Owed,Paid Break Hours,Unpaid Break Hours'
    const rows = entries.map((e) => {
      const breaks = sumBreakSplit(e.breakdown)
      const hidden = isHiddenEntry(e)
      const money = (n: number | null | undefined) =>
        hidden ? '' : (n ?? 0).toFixed(2)
      return [
        `"${e.staff.firstName} ${e.staff.lastName}"`,
        e.staff.employmentType ?? '',
        (e.ordinaryHours ?? 0).toFixed(2),
        (e.overtimeHours ?? 0).toFixed(2),
        (e.publicHolidayHours ?? 0).toFixed(2),
        e.totalHours.toFixed(2),
        hidden ? '' : e.hourlyRate.toFixed(2),
        money(e.grossPay ?? e.totalPay),
        money(e.holidayPay),
        money(e.paye),
        money(e.accLevy),
        money(e.kiwiSaverEmployee),
        money(e.kiwiSaverEmployer),
        money(e.studentLoan),
        money(e.netPay),
        money(e.employerCost),
        e.alternativeDaysOwed ?? 0,
        (breaks.paidMinutes / 60).toFixed(2),
        (breaks.unpaidMinutes / 60).toFixed(2),
      ].join(',')
    })
    const csv = [header, ...rows].join('\n')

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="payroll-${period.startDate.toISOString().slice(0, 10)}.csv"`,
      },
    })
  }

  const grandTotal = entries.reduce((s, e) => s + e.totalPay, 0)
  const totalHours = entries.reduce((s, e) => s + e.totalHours, 0)

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Payroll — ${period.startDate.toISOString().slice(0, 10)} to ${period.endDate.toISOString().slice(0, 10)}</title>
<style>
  body { background: #0A0A0A; color: #F5F5F5; font-family: 'Courier New', monospace; padding: 2rem; }
  h1 { font-size: 1.25rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.2em; }
  .meta { font-size: 0.75rem; color: #6B6B6B; margin-bottom: 2rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.75rem; }
  th { text-align: left; color: #6B6B6B; text-transform: uppercase; border-bottom: 1px solid #2E2E2E; padding: 0.5rem 0.75rem; }
  td { padding: 0.5rem 0.75rem; border-bottom: 1px solid #2E2E2E; }
  .right { text-align: right; }
  .total { font-weight: 700; border-top: 2px solid #FACC15; }
</style>
</head>
<body>
<h1>PAYROLL REPORT</h1>
<p class="meta">${period.startDate.toISOString().slice(0, 10)} — ${period.endDate.toISOString().slice(0, 10)} &middot; ${entries.length} STAFF &middot; ${formatDateKey(new Date())}</p>
<table>
<thead><tr><th>NAME</th><th>TYPE</th><th class="right">HOURS</th><th class="right">RATE</th><th class="right">TOTAL</th></tr></thead>
<tbody>
${entries.map((e) => `
<tr>
  <td>${e.staff.firstName} ${e.staff.lastName}</td>
  <td>${e.staff.employmentType ?? '—'}</td>
  <td class="right">${e.totalHours.toFixed(2)}</td>
  <td class="right">${isHiddenEntry(e) ? '—' : `$${e.hourlyRate.toFixed(2)}`}</td>
  <td class="right">${isHiddenEntry(e) ? '—' : `$${e.totalPay.toFixed(2)}`}</td>
</tr>`).join('')}
<tr class="total">
  <td colspan="2">TOTAL</td>
  <td class="right">${totalHours.toFixed(2)}</td>
  <td></td>
  <td class="right">$${grandTotal.toFixed(2)}</td>
</tr>
</tbody>
</table>
</body>
</html>`

  return new NextResponse(html, {
    headers: { 'Content-Type': 'text/html' },
  })
}

function formatDateKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
