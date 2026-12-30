import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GuideTemplateCopy } from './GuideTemplateCopy'
import type { GuideTemplateContext } from '@/lib/guide-templates'

const context: GuideTemplateContext = {
  venue: {
    name: 'HARBOUR KITCHEN',
    address: '1 QUAY STREET',
    email: null,
    hours: 'MON–FRI 11:30–14:30',
  },
  suppliers: [
    {
      id: 'sup-1',
      name: 'AKARANA COLLECTION',
      contact: 'SUPPLIER CONTACT',
      email: null,
      phone: null,
      repName: 'REP NAME',
      repRole: 'OPS',
      repEmail: null,
      repPhone: null,
    },
    {
      id: 'sup-2',
      name: 'SECOND SUPPLIER',
      contact: null,
      email: null,
      phone: null,
      repName: null,
      repRole: null,
      repEmail: null,
      repPhone: null,
    },
  ],
  today: '2026-12-30',
}

function mockClipboard(writeText: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

describe('GuideTemplateCopy', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('copies resolved subject and body in one click with COPIED feedback', async () => {
    const writeText = mockClipboard()
    render(
      <GuideTemplateCopy
        subject="Booking for {{venue.name}}"
        body="Address: {{venue.address}}"
        context={context}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Address: 1 QUAY STREET'))
    expect(screen.getByRole('button', { name: 'COPIED' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'COPY SUBJECT' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Booking for HARBOUR KITCHEN'))
  })

  it('opens a fill-in popover for manual tokens and missing auto values, showing resolved tokens', async () => {
    const writeText = mockClipboard()
    render(
      <GuideTemplateCopy
        body="Hi {{venue.name}} — collect {{item_qty}} at {{venue.email}}"
        context={context}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.getByText('FILL IN PLACEHOLDERS')).toBeTruthy()
    expect(screen.getByText('NOT SET IN VENUE RECORD')).toBeTruthy()
    expect(screen.getByTestId('template-copy-preview').textContent).toBe(
      'Hi HARBOUR KITCHEN — collect {{item_qty}} at {{venue.email}}',
    )

    fireEvent.change(screen.getByLabelText('ITEM QTY'), { target: { value: '3 KEGS' } })
    expect(screen.getByTestId('template-copy-preview').textContent).toBe(
      'Hi HARBOUR KITCHEN — collect 3 KEGS at {{venue.email}}',
    )
    fireEvent.click(screen.getByTestId('template-copy-confirm'))

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('Hi HARBOUR KITCHEN — collect 3 KEGS at {{venue.email}}'),
    )
    expect(screen.queryByText('FILL IN PLACEHOLDERS')).toBeNull()
    expect(screen.getByRole('button', { name: 'COPIED' })).toBeTruthy()
  })

  it('offers a supplier picker when several suppliers are linked', async () => {
    const writeText = mockClipboard()
    render(
      <GuideTemplateCopy
        body="{{supplier.name}} — {{supplier.rep_name}}"
        context={context}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    const picker = screen.getByLabelText('SUPPLIER') as HTMLSelectElement
    expect(picker.value).toBe('')
    expect(screen.getAllByText('SELECT A SUPPLIER').length).toBeGreaterThan(0)

    fireEvent.change(picker, { target: { value: 'sup-1' } })
    expect(screen.getByTestId('template-copy-preview').textContent).toBe('AKARANA COLLECTION — REP NAME')

    fireEvent.click(screen.getByTestId('template-copy-confirm'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('AKARANA COLLECTION — REP NAME'))
  })

  it('never invents supplier or venue values when the records are blank/unlinked', async () => {
    const writeText = mockClipboard()
    render(
      <GuideTemplateCopy
        body="{{venue.name}} / {{supplier.email}} / {{item_qty}}"
        context={{ ...context, venue: { ...context.venue, name: null }, suppliers: [] }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    expect(screen.getByText('NOT SET IN VENUE RECORD')).toBeTruthy()
    expect(screen.getByText('NO SUPPLIER LINKED TO THIS GUIDE')).toBeTruthy()
    expect(screen.getByText('NO SUPPLIER LINKED TO THIS GUIDE — FILL IN THE SUPPLIER DETAILS BELOW.')).toBeTruthy()

    fireEvent.click(screen.getByTestId('template-copy-confirm'))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('{{venue.name}} / {{supplier.email}} / {{item_qty}}'),
    )
  })

  it('shows the manual-select fallback when the clipboard rejects', async () => {
    mockClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    render(<GuideTemplateCopy body="Plain template body" context={context} />)

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    expect(await screen.findByText('COULD NOT COPY - SELECT THE TEXT MANUALLY')).toBeTruthy()
  })
})
