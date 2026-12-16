// Client-safe shapes shared by the meeting panels. Mirrors the API payloads —
// keep them in step with lib/meetings.server.ts / meeting-actions.server.ts.

import type { MeetingMetricsSnapshot } from '@/lib/meeting-metrics'

export interface MeetingStaffOption {
  id: string
  name: string
  role: string
}

export interface MeetingAttendeeDTO {
  staffId: string
  name: string
  present: boolean | null
  note: string | null
}

export interface MeetingActionDTO {
  id: string
  meetingId: string
  venueId: string
  text: string
  ownerStaffId: string | null
  ownerName: string | null
  dueDate: string | null
  status: 'OPEN' | 'DONE'
  completedAt: string | null
  taskId: string | null
  taskRemoved: boolean
  taskTitle: string | null
  createdAt: string
}

export interface MeetingBlockDTO {
  id: string
  type: string
  title: string | null
  config: Record<string, unknown>
  sortOrder: number
}

export interface MeetingDetailDTO {
  id: string
  venueId: string
  title: string
  description: string | null
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' | string
  templateId: string | null
  templateName: string | null
  minutes: string | null
  createdById: string | null
  completedAt: string | null
  blocks: MeetingBlockDTO[]
  attendees: MeetingAttendeeDTO[]
  actions: MeetingActionDTO[]
}

export interface MeetingListRowDTO {
  id: string
  title: string
  description: string | null
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  status: string
  completedAt: string | null
  templateId: string | null
  templateName: string | null
  attendeeCount: number
  actionCount: number
  openActionCount: number
}

export interface MeetingTemplateDTO {
  id: string
  venueId: string | null
  isBuiltIn: boolean
  name: string
  description: string | null
  blocks: { type: string; title: string | null; config: Record<string, unknown> }[]
  defaultAttendees: {
    audiences: { kind: string; targetId: string }[]
    staffIds: string[]
  }
  defaultDurationMinutes: number | null
  sortOrder: number
  isActive: boolean
  meetingCount: number
}

export interface MeetingMetricsPreviewDTO {
  capturedAt: string
  period: { from: string; to: string }
  groups: MeetingMetricsSnapshot['groups']
  timezone?: string
}

export type { MeetingMetricsSnapshot }
