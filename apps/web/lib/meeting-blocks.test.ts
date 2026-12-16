import { describe, it, expect } from 'vitest'
import {
  MEETING_BLOCKS,
  MEETING_BLOCK_TYPES,
  defaultMeetingBlocks,
  meetingBlockDef,
  meetingBlockLabel,
  defaultMeetingConfig,
  normaliseMeetingConfig,
  normaliseMeetingBlocks,
  normaliseTemplateBlocks,
  filterMeetingBlocksForViewer,
  makeMeetingBlock,
  moveMeetingBlock,
  summariseMeetingBlock,
  type MeetingBlockDef,
} from '@/lib/meeting-blocks'

describe('meeting block library', () => {
  it('exposes the seven built-in block types', () => {
    expect(MEETING_BLOCK_TYPES).toEqual([
      'ATTENDEES',
      'METRICS',
      'AGENDA',
      'DISCUSSION',
      'NOTES',
      'ACTIONS',
      'CUSTOM_FIELDS',
    ])
    expect(meetingBlockLabel('METRICS')).toBe('METRICS')
    expect(meetingBlockLabel('NOT_A_BLOCK')).toBe('NOT_A_BLOCK')
    expect(meetingBlockDef('AGENDA')?.readOnly).toBeUndefined()
    expect(meetingBlockDef('ATTENDEES')?.readOnly).toBe(true)
    expect(meetingBlockDef('ACTIONS')?.readOnly).toBe(true)
  })

  it('starts a new meeting with attendees, metrics, agenda, notes and actions', () => {
    const blocks = defaultMeetingBlocks()
    expect(blocks.map((b) => b.type)).toEqual(['ATTENDEES', 'METRICS', 'AGENDA', 'NOTES', 'ACTIONS'])
    expect(blocks[2].config).toEqual({ rows: [] })
    // A deep clone — callers must not share the library arrays.
    const config = defaultMeetingConfig('CUSTOM_FIELDS') as { fields: unknown[] }
    config.fields.push({ label: 'X', value: 'Y' })
    expect((defaultMeetingConfig('CUSTOM_FIELDS') as { fields: unknown[] }).fields).toEqual([])
  })
})

describe('normaliseMeetingConfig', () => {
  it('backfills the definition defaults and keeps unknown keys', () => {
    const cfg = normaliseMeetingConfig('AGENDA', { futureKey: 7 })
    expect(cfg).toEqual({ rows: [], futureKey: 7 })
  })

  it('sanitises agenda rows and drops empty ones', () => {
    const cfg = normaliseMeetingConfig('AGENDA', {
      rows: [
        { topic: '  WAGES ', presenter: ' SAM ', minutes: ' 10 ' },
        { topic: '', presenter: '', minutes: '' },
        'garbage',
      ],
    })
    expect(cfg.rows).toEqual([{ topic: 'WAGES', presenter: 'SAM', minutes: '10' }])
  })

  it('sanitises custom fields, requiring a label', () => {
    const cfg = normaliseMeetingConfig('CUSTOM_FIELDS', {
      fields: [
        { label: ' RUNNING ORDER ', value: ' 6PM ' },
        { label: '', value: 'ORPHAN' },
      ],
    })
    expect(cfg.fields).toEqual([{ label: 'RUNNING ORDER', value: '6PM' }])
  })

  it('keeps a METRICS snapshot untouched (server-controlled)', () => {
    const snapshot = {
      capturedAt: '2026-12-09T00:00:00.000Z',
      period: { from: '2026-12-02', to: '2026-12-09' },
      groups: [{ key: 'ROSTER', status: 'OK', values: [] }],
    }
    expect(normaliseMeetingConfig('METRICS', snapshot)).toEqual(snapshot)
  })
})

describe('normaliseMeetingBlocks', () => {
  it('validates, uppercases the type and resets sortOrder', () => {
    const result = normaliseMeetingBlocks([
      { type: 'agenda', config: { rows: [{ topic: 'ROSTER', presenter: '', minutes: '' }] } },
      { type: 'NOTES', config: { text: ' HELLO ' } },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blocks.map((b) => [b.type, b.sortOrder])).toEqual([
      ['AGENDA', 0],
      ['NOTES', 1],
    ])
    expect(result.blocks[1].config.text).toBe('HELLO')
  })

  it('rejects an unknown block type', () => {
    const result = normaliseMeetingBlocks([{ type: 'MEETING_BLOCK_DEF' }])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('UNKNOWN MEETING BLOCK')
  })

  it('rejects two new blocks of the same type', () => {
    const result = normaliseMeetingBlocks([{ type: 'AGENDA' }, { type: 'AGENDA' }])
    expect(result.ok).toBe(false)
  })

  it('rejects a non-array payload', () => {
    expect(normaliseMeetingBlocks(null).ok).toBe(false)
    expect(normaliseMeetingBlocks({}).ok).toBe(false)
  })
})

describe('normaliseTemplateBlocks', () => {
  it('strips ids and resets the METRICS snapshot to an empty definition', () => {
    const result = normaliseTemplateBlocks([
      {
        id: 'block-1',
        type: 'METRICS',
        config: { capturedAt: '2026-12-09T00:00:00.000Z', groups: [{ key: 'ROSTER' }] },
      },
      { type: 'AGENDA', config: { rows: [] } },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blocks[0]).toEqual({ type: 'METRICS', title: null, config: {} })
    expect(result.blocks[1].type).toBe('AGENDA')
  })
})

describe('filterMeetingBlocksForViewer', () => {
  const GATED: MeetingBlockDef = {
    type: 'NOTES',
    label: 'MONEY',
    description: 'SECRET',
    defaultConfig: {},
    permission: 'performance.budget.view',
  }
  const library = [...MEETING_BLOCKS.filter((b) => b.type !== 'NOTES'), GATED]

  it('drops a permission-gated block server-side', () => {
    const blocks = [{ type: 'AGENDA' }, { type: 'NOTES' }]
    const visible = filterMeetingBlocksForViewer(blocks, () => false, library)
    expect(visible.map((b) => b.type)).toEqual(['AGENDA'])
  })

  it('keeps the block when granted and keeps unknown types', () => {
    const blocks = [{ type: 'AGENDA' }, { type: 'NOTES' }, { type: 'FUTURE_BLOCK' }]
    const visible = filterMeetingBlocksForViewer(blocks, (key) => key === 'performance.budget.view', library)
    expect(visible.map((b) => b.type)).toEqual(['AGENDA', 'NOTES', 'FUTURE_BLOCK'])
  })
})

describe('makeMeetingBlock / moveMeetingBlock / summary', () => {
  it('mints a blank block with the default config', () => {
    const block = makeMeetingBlock('AGENDA', 3)
    expect(block).toEqual({ id: '', type: 'AGENDA', title: null, config: { rows: [] }, sortOrder: 3 })
  })

  it('reorders and resets sortOrder', () => {
    const blocks = [
      { id: 'a', type: 'AGENDA', title: null, config: {}, sortOrder: 0 },
      { id: 'b', type: 'NOTES', title: null, config: {}, sortOrder: 1 },
      { id: 'c', type: 'ACTIONS', title: null, config: {}, sortOrder: 2 },
    ]
    const moved = moveMeetingBlock(blocks, 0, 1)
    expect(moved.map((b) => b.id)).toEqual(['b', 'a', 'c'])
    expect(moved.map((b) => b.sortOrder)).toEqual([0, 1, 2])
    expect(moveMeetingBlock(blocks, 0, -1)).toBe(blocks)
  })

  it('summarises rows, fields, metrics and text', () => {
    expect(summariseMeetingBlock({ type: 'AGENDA', config: { rows: [{}, {}] } })).toBe('2 ROWS')
    expect(summariseMeetingBlock({ type: 'CUSTOM_FIELDS', config: { fields: [] } })).toBe('NO FIELDS')
    expect(summariseMeetingBlock({ type: 'METRICS', config: {} })).toBe('NOT CAPTURED')
    expect(summariseMeetingBlock({ type: 'NOTES', config: { text: ' wages review ' } })).toBe('WAGES REVIEW')
  })
})
