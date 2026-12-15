import { describe, expect, it } from 'vitest'
import { customerMergeSnapshot, planCustomerMerge, type MergeCustomerLike } from '@/lib/customer-merge'

function customer(over: Partial<MergeCustomerLike> = {}): MergeCustomerLike {
  return {
    id: 'w1',
    venueId: 'v1',
    name: 'WINNER',
    email: null,
    phone: null,
    emailKey: null,
    phoneKey: null,
    notes: null,
    ...over
  }
}

describe('planCustomerMerge', () => {
  it('fills blank winner fields from the loser and clears the loser keys', () => {
    const winner = customer({ id: 'w1' })
    const loser = customer({
      id: 'l1',
      email: 'Ada@Example.com',
      emailKey: 'ada@example.com',
      phone: '021 555 1234',
      phoneKey: '0215551234',
      notes: 'VIP',
    })

    const plan = planCustomerMerge(winner, loser)

    expect(plan.winnerPatch).toEqual({
      email: 'Ada@Example.com',
      emailKey: 'ada@example.com',
      phone: '021 555 1234',
      phoneKey: '0215551234',
      notes: 'VIP',
    })
    expect(plan.loserPatch).toEqual({ emailKey: null, phoneKey: null })
    expect(plan.transferred).toEqual({ email: true, phone: true, notes: true })
  })

  it('never overwrites contact details the winner already holds — keys are cleared only', () => {
    const winner = customer({
      id: 'w1',
      email: 'winner@example.com',
      emailKey: 'winner@example.com',
      phone: '021 111 1111',
      phoneKey: '0211111111',
      notes: 'KEEP',
    })
    const loser = customer({
      id: 'l1',
      email: 'loser@example.com',
      emailKey: 'loser@example.com',
      phone: '021 222 2222',
      phoneKey: '0212222222',
      notes: 'DROP',
    })

    const plan = planCustomerMerge(winner, loser)

    expect(plan.winnerPatch).toEqual({})
    expect(plan.loserPatch).toEqual({ emailKey: null, phoneKey: null })
    expect(plan.transferred).toEqual({ email: false, phone: false, notes: false })
  })

  it('transfers keys when the winner has raw contact data but no stored keys', () => {
    const winner = customer({ email: 'w@example.com', emailKey: null, phone: null, phoneKey: null })
    const loser = customer({
      email: 'l@example.com',
      emailKey: 'l@example.com',
      phone: '021 555 1234',
      phoneKey: '0215551234',
    })
    const plan = planCustomerMerge(winner, loser)
    // The winner already has an email, so the loser's email key is not moved
    // into the winner — it is just cleared from the hidden loser.
    expect(plan.winnerPatch).not.toHaveProperty('emailKey')
    expect(plan.winnerPatch).toMatchObject({ phone: '021 555 1234', phoneKey: '0215551234' })
  })

  it('derives keys when the loser only has raw contact values', () => {
    const winner = customer()
    const loser = customer({
      email: 'Mixed@Example.com',
      emailKey: null,
      phone: '+64 21 555 1234',
      phoneKey: null,
    })
    const plan = planCustomerMerge(winner, loser)
    expect(plan.winnerPatch).toMatchObject({
      email: 'Mixed@Example.com',
      emailKey: 'mixed@example.com',
      phone: '+64 21 555 1234',
      phoneKey: '0215551234',
    })
  })

  it('builds a snapshot for the merge audit row', () => {
    const snapshot = customerMergeSnapshot(
      customer({ id: 'l1', name: 'LOSER', email: 'l@e.com', phone: '021', notes: 'N' }),
    )
    expect(snapshot).toEqual({
      id: 'l1',
      name: 'LOSER',
      email: 'l@e.com',
      phone: '021',
      emailKey: null,
      phoneKey: null,
      notes: 'N',
    })
  })
})
