import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkerAccessDenied } from './WorkerAccessDenied'

describe('WorkerAccessDenied', () => {
  it('renders the shared ACCESS DENIED pattern with the area title', () => {
    render(<WorkerAccessDenied title="KITCHEN" />)
    expect(screen.getByText('KITCHEN')).toBeTruthy()
    expect(screen.getByText(/ACCESS DENIED — YOUR WORKER PROFILE DOES NOT INCLUDE THIS AREA/)).toBeTruthy()
    expect(screen.getByText(/ASK A MANAGER TO UPDATE YOUR WORKER PROFILE/)).toBeTruthy()
  })
})
