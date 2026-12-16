import { describe, expect, it } from 'vitest'
import {
  METHOD_TYPE_DEFS,
  addDaysToKey,
  daysBetweenKeys,
  defaultRecordTypeForMethod,
  describeMethodProof,
  isFoodSafetyMethodType,
  methodTypeLabel,
  normaliseMethodInput,
  resolveMethodProofState,
  type MethodRecordLike,
} from './food-safety-methods'

const proofRun = (recordDate: string, result: 'PASS' | 'FAIL' | 'NA', i = 0): MethodRecordLike => ({
  result,
  isProof: true,
  recordDate,
  recordTime: '09:00',
  createdAt: `2026-01-01T00:00:0${i}.000Z`,
})

const batchCheck = (recordDate: string, result: 'PASS' | 'FAIL' | 'NA'): MethodRecordLike => ({
  result,
  isProof: false,
  recordDate,
  recordTime: '09:00',
  createdAt: '2026-01-01T00:00:00.000Z',
})

describe('method proof state', () => {
  it('starts UNPROVEN with 0/3', () => {
    const state = resolveMethodProofState([], '2026-12-10')
    expect(state).toMatchObject({ proven: false, progress: 0, status: 'UNPROVEN', label: '0/3', attention: false })
  })

  it('counts 2 consecutive PASS proof runs as 2/3', () => {
    const state = resolveMethodProofState([proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS')], '2026-12-03')
    expect(state.proven).toBe(false)
    expect(state.progress).toBe(2)
    expect(state.label).toBe('2/3')
  })

  it('3 consecutive PASS proof runs prove the method', () => {
    const state = resolveMethodProofState(
      [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS'), proofRun('2026-12-03', 'PASS')],
      '2026-12-05',
    )
    expect(state.proven).toBe(true)
    expect(state.progress).toBe(3)
    expect(state.status).toBe('PROVEN')
    expect(state.label).toBe('PROVEN')
    expect(state.batchDueOn).toBe('2026-12-10')
    expect(state.attention).toBe(false)
    expect(state.lastProofOn).toBe('2026-12-03')
  })

  it('a FAIL proof run resets the streak to 0', () => {
    const state = resolveMethodProofState(
      [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'FAIL'), proofRun('2026-12-03', 'PASS')],
      '2026-12-04',
    )
    expect(state.proven).toBe(false)
    expect(state.progress).toBe(3 - 2)
    expect(state.streak).toBe(1)
    expect(state.label).toBe('1/3')
  })

  it('an NA proof run does not count and does not fail the streak', () => {
    const state = resolveMethodProofState(
      [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'NA'), proofRun('2026-12-03', 'PASS')],
      '2026-12-04',
    )
    expect(state.progress).toBe(2)
  })

  it('a proven method becomes DUE WEEKLY after 7 days without a batch check', () => {
    const proof = [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS'), proofRun('2026-12-03', 'PASS')]
    const notDue = resolveMethodProofState(proof, '2026-12-10')
    expect(notDue.status).toBe('PROVEN')
    const due = resolveMethodProofState(proof, '2026-12-11')
    expect(due.status).toBe('DUE_WEEKLY')
    expect(due.label).toBe('DUE WEEKLY')
    expect(due.attention).toBe(true)
  })

  it('a PASS batch check pushes the weekly due date out', () => {
    const proof = [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS'), proofRun('2026-12-03', 'PASS')]
    const state = resolveMethodProofState([...proof, batchCheck('2026-12-08', 'PASS')], '2026-12-14')
    expect(state.proven).toBe(true)
    expect(state.status).toBe('PROVEN')
    expect(state.batchDueOn).toBe('2026-12-15')
    expect(state.lastBatchOn).toBe('2026-12-08')
    expect(state.lastBatchPassed).toBe(true)
    expect(state.attention).toBe(false)
  })

  it('a FAIL batch check flags attention but keeps the method proven', () => {
    const proof = [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS'), proofRun('2026-12-03', 'PASS')]
    const state = resolveMethodProofState([...proof, batchCheck('2026-12-06', 'FAIL')], '2026-12-08')
    expect(state.proven).toBe(true)
    expect(state.status).toBe('PROVEN')
    expect(state.attention).toBe(true)
    expect(state.lastBatchPassed).toBe(false)
  })

  it('a FAIL proof run after being proven removes the proof', () => {
    const proof = [
      proofRun('2026-12-01', 'PASS'),
      proofRun('2026-12-02', 'PASS'),
      proofRun('2026-12-03', 'PASS'),
      proofRun('2026-12-05', 'FAIL'),
    ]
    const state = resolveMethodProofState(proof, '2026-12-06')
    expect(state.proven).toBe(false)
    expect(state.progress).toBe(0)
    expect(state.status).toBe('UNPROVEN')
  })

  it('sorts records by date before computing the streak', () => {
    const shuffled = [proofRun('2026-12-03', 'PASS'), proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS')]
    expect(resolveMethodProofState(shuffled, '2026-12-04').proven).toBe(true)
  })

  it('describes the proof state and date helpers work', () => {
    const due = resolveMethodProofState(
      [proofRun('2026-12-01', 'PASS'), proofRun('2026-12-02', 'PASS'), proofRun('2026-12-03', 'PASS')],
      '2026-12-12',
    )
    expect(describeMethodProof(due)).toContain('WEEKLY CHECK DUE')
    expect(describeMethodProof(resolveMethodProofState([], '2026-12-12'))).toContain('NOT YET PROVEN')
    expect(addDaysToKey('2026-12-29', 3)).toBe('2027-01-01')
    expect(daysBetweenKeys('2026-12-01', '2026-12-08')).toBe(7)
  })
})

describe('method input validation', () => {
  it('requires a name and a known method type', () => {
    expect(normaliseMethodInput({}).ok).toBe(false)
    expect(normaliseMethodInput({ name: 'SAUCE', methodType: 'BOGUS' }).ok).toBe(false)
    const ok = normaliseMethodInput({
      name: ' ROAST CHICKEN ',
      methodType: 'COOK_POULTRY_MINCE_LIVER',
      description: ' 180C oven ',
      menuItemId: 'm1',
      menuItemName: 'ROAST CHICKEN',
      isActive: false,
    })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.value).toEqual({
      name: 'ROAST CHICKEN',
      methodType: 'COOK_POULTRY_MINCE_LIVER',
      description: '180C oven',
      menuItemId: 'm1',
      menuItemName: 'ROAST CHICKEN',
      recipeId: null,
      isActive: false,
    })
  })

  it('defaults isActive to true and exposes labels + default record types', () => {
    const ok = normaliseMethodInput({ name: 'X', methodType: 'CUSTOM' })
    expect(ok.ok && ok.value.isActive).toBe(true)
    expect(isFoodSafetyMethodType('REHEAT')).toBe(true)
    expect(isFoodSafetyMethodType('NOPE')).toBe(false)
    expect(methodTypeLabel('SOUS_VIDE')).toBe('SOUS VIDE')
    expect(methodTypeLabel('NOPE')).toBe('NOPE')
    expect(defaultRecordTypeForMethod('COOL_SUSHI_RICE')).toBe('COOL_CHECK')
    expect(defaultRecordTypeForMethod('REHEAT')).toBe('REHEAT_CHECK')
    expect(defaultRecordTypeForMethod('NOPE')).toBe('COOK_CHECK')
    expect(Object.keys(METHOD_TYPE_DEFS)).toHaveLength(13)
  })
})
