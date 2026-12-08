import { describe, expect, it } from 'vitest'
import {
  auditEventData,
  describeAuditAction,
  redactSensitiveValues,
  sortAuditNewestFirst,
} from './audit'

describe('automation audit helpers', () => {
  it('labels known actions and falls back to the raw action words', () => {
    expect(describeAuditAction('CHANGE_SET_CREATED')).toBe('CHANGE SET CREATED')
    expect(describeAuditAction('SOMETHING_NEW')).toBe('SOMETHING NEW')
    expect(describeAuditAction('')).toBe('')
  })

  it('sorts audit events newest first', () => {
    const sorted = sortAuditNewestFirst([
      { id: 'old', action: 'A', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'new', action: 'B', createdAt: '2026-01-03T00:00:00.000Z' },
      { id: 'mid', action: 'C', createdAt: new Date('2026-01-02T00:00:00.000Z') },
    ])
    expect(sorted.map((event) => event.id)).toEqual(['new', 'mid', 'old'])
  })

  it('redacts sensitive keys recursively, including arrays and case variants', () => {
    expect(
      redactSensitiveValues({
        name: 'ACME',
        password: 'hunter2',
        nested: { apiKey: 'abc', Cookie: 'sid=1', ok: true },
        list: [{ secret: 'x' }, 'plain'],
      }),
    ).toEqual({
      name: 'ACME',
      password: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', Cookie: '[REDACTED]', ok: true },
      list: [{ secret: '[REDACTED]' }, 'plain'],
    })
  })

  it('does not mutate the input payload', () => {
    const input = { password: 'hunter2', ok: 1 }
    redactSensitiveValues(input)
    expect(input.password).toBe('hunter2')
  })

  it('builds an audit create payload with redacted before/after and no empty ids', () => {
    const data = auditEventData({
      venueId: 'v1',
      action: 'JOB_CREATED',
      actorId: 's1',
      jobId: 'j1',
      changeSetId: null,
      before: { password: 'hunter2', name: 'OLD' },
      after: { name: 'NEW' },
      note: 'CREATED',
    })
    expect(data).toMatchObject({
      venueId: 'v1',
      action: 'JOB_CREATED',
      actorId: 's1',
      jobId: 'j1',
      beforeJson: { password: '[REDACTED]', name: 'OLD' },
      afterJson: { name: 'NEW' },
      note: 'CREATED',
    })
    expect(data).not.toHaveProperty('changeSetId')
    expect(data).not.toHaveProperty('runId')
    expect(data).not.toHaveProperty('changeId')
  })
})
