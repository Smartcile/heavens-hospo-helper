// Staff event attendance sheet — admin-only report of who answered what.
//
// Pure and Prisma-free (jspdf + the shared pdfSafe / date helpers), so the
// route only loads data and calls this. Staff-event dates are venue-local wall
// clock stored in UTC fields (the roster convention), so the event block reads
// them with UTC parts. An invite's `respondedAt` is a REAL instant and is
// rendered in the venue's timezone.

import { jsPDF } from 'jspdf'
import { pdfSafe } from '@/lib/pdf-safe'
import { formatDateDMY, formatDateDayDMY } from '@/lib/date-nav'
import { attendanceFor, formatVenueStamp } from '@/lib/staff-events'

export interface StaffEventPdfInvite {
  name: string
  department?: string | null
  /** Live job titles (roles), not sections. */
  positions?: string[]
  /** PENDING | ACCEPTED | DECLINED | MAYBE */
  response: string
  /** A real instant — rendered in the venue's timezone. */
  respondedAt?: Date | null
  reason?: string | null
}

export interface StaffEventPdfData {
  venueName: string
  venueTimezone: string
  title: string
  startsAt: Date
  endsAt?: Date | null
  allDay: boolean
  location?: string | null
  organiserName?: string | null
  attendanceRequired: boolean
  allowMaybe: boolean
  responseDeadline?: Date | null
  status?: string | null
  /** Human labels ("DEPARTMENT: KITCHEN"). Empty = whole venue. */
  audienceLabels: string[]
  invites: StaffEventPdfInvite[]
}

const RESPONSE_ORDER: Record<string, number> = { ACCEPTED: 0, DECLINED: 1, MAYBE: 2, PENDING: 3 }

function responseLabel(response: string): string {
  return response === 'PENDING' ? 'NO REPLY' : response
}

function surname(name: string): string {
  const parts = name.trim().split(/\s+/)
  return parts[parts.length - 1] ?? ''
}

/**
 * A staff-event date/time is venue wall clock stored in UTC fields, so it is
 * read with UTC parts — never converted. Only real instants (respondedAt) go
 * through `formatVenueStamp`.
 */
function wallClockLabel(date: Date): string {
  return `${formatDateDMY(date.toISOString().slice(0, 10))} ${date.toISOString().slice(11, 16)}`
}

/** YES → NO → MAYBE → NO REPLY, then surname — the same order the modal uses. */
export function orderStaffEventInvites(invites: readonly StaffEventPdfInvite[]): StaffEventPdfInvite[] {
  return [...invites].sort((a, b) => {
    const byResponse = (RESPONSE_ORDER[a.response] ?? 3) - (RESPONSE_ORDER[b.response] ?? 3)
    if (byResponse !== 0) return byResponse
    const bySurname = surname(a.name).localeCompare(surname(b.name))
    return bySurname !== 0 ? bySurname : a.name.localeCompare(b.name)
  })
}

/** "THU 12-11-2026 18:00-20:00", "ALL DAY THU 12-11-2026", or a multi-day range. */
export function describeStaffEventWhen(
  startsAt: Date,
  endsAt: Date | null | undefined,
  allDay: boolean,
): string {
  const startKey = startsAt.toISOString().slice(0, 10)
  const end = endsAt ?? null
  const endKey = end ? end.toISOString().slice(0, 10) : startKey
  const multiDay = endKey !== startKey
  if (allDay) {
    return multiDay
      ? `ALL DAY ${formatDateDayDMY(startKey)} - ${formatDateDayDMY(endKey)}`
      : `ALL DAY ${formatDateDayDMY(startKey)}`
  }
  const startTime = startsAt.toISOString().slice(11, 16)
  const endTime = end ? end.toISOString().slice(11, 16) : ''
  if (multiDay) return `${formatDateDayDMY(startKey)} ${startTime} - ${formatDateDayDMY(endKey)} ${endTime}`.trim()
  return `${formatDateDayDMY(startKey)} ${startTime}${endTime ? `-${endTime}` : ''}`
}

/**
 * One A4 portrait sheet: venue + report header, the event block, the four
 * summary counts and one row per invited person (name, department/roles,
 * response, responded-at, decline reason). Long lists paginate with a repeated
 * table header and a `PAGE n OF m` footer.
 */
export function generateStaffEventAttendancePdf(data: StaffEventPdfData): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 15
  const innerW = pageW - margin * 2

  const cols = {
    name: margin,
    org: margin + 54,
    response: margin + 110,
    responded: margin + 134,
  }

  let y = 20
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(120)
  doc.text(pdfSafe(data.venueName).toUpperCase(), margin, y)
  y += 9

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.setTextColor(0)
  doc.text('STAFF EVENT ATTENDANCE', margin, y)
  y += 7

  doc.setFontSize(12)
  const title = doc.splitTextToSize(pdfSafe(data.title).toUpperCase(), innerW) as string[]
  doc.text(title, margin, y)
  y += title.length * 5 + 2

  function detail(label: string, value: string) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(120)
    doc.text(pdfSafe(label).toUpperCase(), margin, y)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(0)
    doc.setFontSize(9)
    const lines = doc.splitTextToSize(pdfSafe(value), innerW - 26) as string[]
    if (lines.length === 0) lines.push('')
    doc.text(lines, margin + 26, y)
    y += Math.max(1, lines.length) * 4.4
  }

  detail('WHEN', describeStaffEventWhen(data.startsAt, data.endsAt, data.allDay))
  if (data.location?.trim()) detail('WHERE', data.location.trim().toUpperCase())
  detail(
    'ATTENDANCE',
    `${data.attendanceRequired ? 'REQUIRED' : 'OPTIONAL'} - ${data.allowMaybe ? 'MAYBE ALLOWED' : 'NO MAYBE'}`,
  )
  if (data.responseDeadline) {
    detail('REPLY BY', wallClockLabel(data.responseDeadline))
  }
  if (data.organiserName?.trim()) detail('ORGANISER', data.organiserName.trim().toUpperCase())
  detail('WHO', data.audienceLabels.length > 0 ? data.audienceLabels.join(' / ') : 'WHOLE VENUE')
  if (data.status) detail('STATUS', data.status.toUpperCase())

  const counts = attendanceFor(data.invites)
  const percent = counts.total > 0 ? Math.round((counts.responded / counts.total) * 100) : 0
  y += 3
  doc.setDrawColor(180)
  doc.setLineWidth(0.3)
  doc.line(margin, y, pageW - margin, y)
  y += 6
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.setTextColor(0)
  const summary = `TOTAL ${counts.total}  ·  YES ${counts.accepted}  ·  NO ${counts.declined}  ·  MAYBE ${counts.maybe}  ·  NO REPLY ${counts.pending}`
  doc.text(pdfSafe(summary), margin, y)
  y += 5
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(90)
  doc.text(pdfSafe(`RESPONDED ${counts.responded} OF ${counts.total} (${percent}%)`), margin, y)
  y += 8

  function header() {
    doc.setDrawColor(180)
    doc.setLineWidth(0.3)
    doc.line(margin, y, pageW - margin, y)
    y += 5
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(0)
    doc.text('NAME', cols.name, y)
    doc.text('DEPARTMENT / ROLE', cols.org, y)
    doc.text('RESPONSE', cols.response, y)
    doc.text('RESPONDED', cols.responded, y)
    y += 3
    doc.line(margin, y, pageW - margin, y)
    y += 6
  }

  /** New page when the next row (plus a wrapped reason) would not fit. */
  function ensureSpace(needed: number) {
    if (y + needed <= pageH - 24) return
    doc.addPage()
    y = 18
    header()
  }

  header()

  for (const invite of orderStaffEventInvites(data.invites)) {
    const org = [invite.department, ...(invite.positions ?? [])].filter((v): v is string => !!v && !!v.trim()).join(' / ')
    const nameLines = doc.splitTextToSize(pdfSafe(invite.name).toUpperCase(), 48) as string[]
    const orgLines = org ? (doc.splitTextToSize(pdfSafe(org).toUpperCase(), 52) as string[]) : []
    const reason = invite.reason?.trim()
    const reasonLines = reason ? (doc.splitTextToSize(pdfSafe(`REASON: ${reason}`), innerW - 6) as string[]) : []
    const rowLines = Math.max(nameLines.length, orgLines.length, 1)
    const rowH = rowLines * 4.2 + (reasonLines.length > 0 ? reasonLines.length * 3.6 + 1.4 : 0) + 2.4

    ensureSpace(rowH + 4)

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(0)
    doc.text(nameLines.length ? nameLines : [''], cols.name, y)
    if (orgLines.length) doc.text(orgLines, cols.org, y)
    doc.text(pdfSafe(responseLabel(invite.response)), cols.response, y)
    doc.text(
      invite.respondedAt ? pdfSafe(formatVenueStamp(invite.respondedAt, data.venueTimezone)) : '-',
      cols.responded,
      y,
    )
    y += rowLines * 4.2

    if (reasonLines.length > 0) {
      doc.setFont('helvetica', 'italic')
      doc.setFontSize(8)
      doc.setTextColor(90)
      doc.text(reasonLines, cols.name + 3, y)
      y += reasonLines.length * 3.6
    }
    y += 2.4
  }

  if (data.invites.length === 0) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(90)
    doc.text('NOBODY INVITED.', margin, y)
  }

  const footerY = pageH - 12
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(140)
    doc.text(`HOSPO OPS - ${pdfSafe(data.venueName).toUpperCase()}`, pageW / 2, footerY, { align: 'center' })
    doc.text(`PAGE ${i} OF ${pages}`, pageW / 2, footerY - 4, { align: 'center' })
  }

  return doc
}

export function staffEventPdfToBuffer(doc: jsPDF): ArrayBuffer {
  return doc.output('arraybuffer')
}
