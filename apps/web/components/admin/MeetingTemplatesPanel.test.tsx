import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MeetingTemplatesPanel } from '@/components/admin/MeetingTemplatesPanel'
import type { MeetingTemplateDTO } from '@/components/admin/meeting-types'

function template(overrides: Partial<MeetingTemplateDTO> = {}): MeetingTemplateDTO {
  return {
    id: 'tpl-1',
    venueId: 'v1',
    isBuiltIn: false,
    name: 'WEEKLY MANAGERS',
    description: 'STANDARD WEEK',
    blocks: [
      { type: 'AGENDA', title: null, config: { rows: [] } },
      { type: 'NOTES', title: null, config: { text: '' } },
    ],
    defaultAttendees: { audiences: [], staffIds: [] },
    defaultDurationMinutes: 60,
    sortOrder: 1,
    isActive: true,
    meetingCount: 3,
    ...overrides,
  }
}

interface Call { url: string; method: string; body?: unknown }

function mockFetch() {
  const calls: Call[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    return { ok: true, status: 200, json: async () => ({ id: 'new' }) } as Response
  })
  return calls
}

const baseProps = {
  venueId: 'v1',
  canManage: true,
  onChanged: vi.fn(),
}

describe('MeetingTemplatesPanel', () => {
  afterEach(() => vi.restoreAllMocks())

  it('renders built-ins read-only but duplicable', () => {
    render(
      <MeetingTemplatesPanel
        {...baseProps}
        templates={[template({ id: 'built-in', venueId: null, isBuiltIn: true })]}
      />,
    )
    expect(screen.getByText('BUILT-IN')).toBeInTheDocument()
    expect(screen.getByText('DUPLICATE')).toBeInTheDocument()
    expect(screen.queryByText('EDIT')).toBeNull()
    expect(screen.queryByText('DEL')).toBeNull()
    expect(screen.queryByText('↑')).toBeNull()
  })

  it('creates a template with the default block set', async () => {
    const calls = mockFetch()
    const onChanged = vi.fn()
    render(<MeetingTemplatesPanel {...baseProps} templates={[]} onChanged={onChanged} />)
    fireEvent.change(screen.getByPlaceholderText('NEW TEMPLATE NAME'), { target: { value: 'friday wrap' } })
    fireEvent.change(screen.getByPlaceholderText('DURATION (MIN)'), { target: { value: '30' } })
    fireEvent.click(screen.getByText('+ NEW TEMPLATE'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(calls[0]).toMatchObject({
      url: '/api/admin/meeting-templates',
      method: 'POST',
      body: {
        venueId: 'v1',
        name: 'friday wrap',
        defaultDurationMinutes: '30',
      },
    })
    const types = (calls[0].body as { blocks: { type: string }[] }).blocks.map((b) => b.type)
    expect(types).toEqual(['ATTENDEES', 'METRICS', 'AGENDA', 'NOTES', 'ACTIONS'])
  })

  it('duplicates and deletes a venue template', async () => {
    const calls = mockFetch()
    render(<MeetingTemplatesPanel {...baseProps} templates={[template()]} />)
    fireEvent.click(screen.getByText('DUPLICATE'))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toEqual({ url: '/api/admin/meeting-templates/tpl-1/duplicate', method: 'POST', body: { venueId: 'v1' } })

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByText('DEL'))
    await waitFor(() => expect(calls.length).toBe(2))
    expect(calls[1]).toEqual({
      url: '/api/admin/meeting-templates/tpl-1?venueId=v1',
      method: 'DELETE',
      body: undefined,
    })
  })

  it('renames a template without wiping its blocks', async () => {
    const calls = mockFetch()
    render(<MeetingTemplatesPanel {...baseProps} templates={[template()]} />)
    fireEvent.click(screen.getByText('EDIT'))
    const nameInput = screen.getByDisplayValue('WEEKLY MANAGERS')
    fireEvent.change(nameInput, { target: { value: 'WEEKLY WRAP' } })
    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toMatchObject({
      url: '/api/admin/meeting-templates/tpl-1',
      method: 'PUT',
      body: {
        venueId: 'v1',
        name: 'WEEKLY WRAP',
        description: 'STANDARD WEEK',
        defaultDurationMinutes: '60',
        blocks: [
          { type: 'AGENDA', title: null, config: { rows: [] } },
          { type: 'NOTES', title: null, config: { text: '' } },
        ],
      },
    })
  })

  it('adds and removes template blocks in the editor', async () => {
    const calls = mockFetch()
    render(<MeetingTemplatesPanel {...baseProps} templates={[template()]} />)
    fireEvent.click(screen.getByText('EDIT'))
    fireEvent.click(screen.getAllByText('REMOVE')[0])
    const addSelect = screen.getByText('+ ADD BLOCK').closest('select') as HTMLSelectElement
    fireEvent.change(addSelect, { target: { value: 'ACTIONS' } })
    fireEvent.click(screen.getByText('SAVE'))
    await waitFor(() => expect(calls.length).toBe(1))
    const blocks = (calls[0].body as { blocks: { type: string }[] }).blocks
    expect(blocks.map((block) => block.type)).toEqual(['NOTES', 'ACTIONS'])
  })

  it('moves venue templates and posts their order', async () => {
    const calls = mockFetch()
    render(
      <MeetingTemplatesPanel
        {...baseProps}
        templates={[
          template({ id: 'a', name: 'A', sortOrder: 0 }),
          template({ id: 'b', name: 'B', sortOrder: 1 }),
        ]}
      />,
    )
    fireEvent.click(screen.getAllByText('↓')[0])
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toEqual({
      url: '/api/admin/meeting-templates/reorder',
      method: 'POST',
      body: { venueId: 'v1', orderedIds: ['b', 'a'] },
    })
  })
})
