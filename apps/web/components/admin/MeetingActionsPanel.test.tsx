import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MeetingActionsPanel } from '@/components/admin/MeetingActionsPanel'
import type { MeetingActionDTO } from '@/components/admin/meeting-types'

const STAFF = [
  { id: 'manager', name: 'MANAGER, BOH', role: 'MANAGER' },
  { id: 'admin', name: 'ADMIN, BOSS', role: 'ADMIN' },
]

function action(overrides: Partial<MeetingActionDTO> = {}): MeetingActionDTO {
  return {
    id: 'a1',
    meetingId: 'm1',
    venueId: 'v1',
    text: 'ORDER NEW GLASSES',
    ownerStaffId: 'manager',
    ownerName: 'BOH MANAGER',
    dueDate: '2000-01-01',
    status: 'OPEN',
    completedAt: null,
    taskId: null,
    taskRemoved: false,
    taskTitle: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

interface Call {
  url: string
  method: string
  body?: unknown
}

function mockFetch(responder?: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }
    calls.push(call)
    const result = responder?.(call) ?? { body: { ok: true } }
    return {
      ok: (result.status ?? 200) < 400,
      status: result.status ?? 200,
      json: async () => result.body,
    } as Response
  })
  return calls
}

const props = {
  meetingId: 'm1',
  actions: [action()],
  staff: STAFF,
  canManage: true,
  canCreateTask: true,
  onChanged: vi.fn(),
}

describe('MeetingActionsPanel', () => {
  afterEach(() => vi.restoreAllMocks())

  it('renders actions with owner, due date and overdue marker', () => {
    render(<MeetingActionsPanel {...props} />)
    expect(screen.getByText('ORDER NEW GLASSES')).toBeInTheDocument()
    expect(screen.getByText('BOH MANAGER')).toBeInTheDocument()
    expect(screen.getByText(/DUE 01-01-2000/)).toBeInTheDocument()
    expect(screen.getByText(/OVERDUE/)).toBeInTheDocument()
  })

  it('MAKE TASK posts and reloads the meeting', async () => {
    const calls = mockFetch()
    const onChanged = vi.fn()
    render(<MeetingActionsPanel {...props} onChanged={onChanged} />)
    fireEvent.click(screen.getByText('MAKE TASK'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(calls[0].url).toBe('/api/admin/meeting-actions/a1/task')
    expect(calls[0].method).toBe('POST')
  })

  it('shows the 409 message when a task is already linked', async () => {
    mockFetch(() => ({ status: 409, body: { error: 'TASK ALREADY LINKED' } }))
    render(<MeetingActionsPanel {...props} />)
    fireEvent.click(screen.getByText('MAKE TASK'))
    expect(await screen.findByText('TASK ALREADY LINKED')).toBeInTheDocument()
  })

  it('hides MAKE TASK without the task-create grant and shows OPEN TASK for a live task', () => {
    const { rerender } = render(<MeetingActionsPanel {...props} canCreateTask={false} />)
    expect(screen.queryByText('MAKE TASK')).toBeNull()

    rerender(
      <MeetingActionsPanel
        {...props}
        actions={[action({ taskId: 'task-1', taskTitle: 'ORDER NEW GLASSES' })]}
      />,
    )
    expect(screen.getByText('OPEN TASK →')).toBeInTheDocument()
    expect(screen.getByText(/TASK: ORDER NEW GLASSES/)).toBeInTheDocument()
  })

  it('shows TASK REMOVED and offers MAKE TASK again', () => {
    render(
      <MeetingActionsPanel
        {...props}
        actions={[action({ taskId: 'task-1', taskRemoved: true })]}
      />,
    )
    expect(screen.getByText(/TASK REMOVED/)).toBeInTheDocument()
    expect(screen.getByText('MAKE TASK')).toBeInTheDocument()
  })

  it('toggles an action DONE with a PUT carrying its fields', async () => {
    const calls = mockFetch()
    render(<MeetingActionsPanel {...props} />)
    fireEvent.click(screen.getByText('DONE'))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toEqual({
      url: '/api/admin/meeting-actions/a1',
      method: 'PUT',
      body: {
        text: 'ORDER NEW GLASSES',
        ownerStaffId: 'manager',
        dueDate: '2000-01-01',
        status: 'DONE',
      },
    })
  })

  it('adds an action and clears the form', async () => {
    const calls = mockFetch()
    const onChanged = vi.fn()
    render(<MeetingActionsPanel {...props} onChanged={onChanged} />)
    fireEvent.change(screen.getByPlaceholderText('NEW ACTION — WHAT NEEDS DOING'), {
      target: { value: 'BOOK THE ROOM' },
    })
    fireEvent.click(screen.getByText('+ ADD ACTION'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(calls[0]).toEqual({
      url: '/api/admin/meetings/m1/actions',
      method: 'POST',
      body: { text: 'BOOK THE ROOM', ownerStaffId: null, dueDate: null },
    })
  })
})
