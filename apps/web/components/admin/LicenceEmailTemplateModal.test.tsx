import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LicenceEmailTemplateModal } from '@/components/admin/LicenceEmailTemplateModal'

const LICENCE = {
  staffName: 'JANE DOE',
  typeName: 'DUTY MANAGER CERTIFICATE',
  licenceNumber: 'DM-2026/00417',
  issuedOn: '2026-06-05',
  expiresOn: '2027-06-05',
}

const VENUE = { name: 'TEST VENUE', address: '1 Example Street' }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LicenceEmailTemplateModal', () => {
  it('renders the DLC template with recipient, subject, body and mailto', () => {
    render(
      <LicenceEmailTemplateModal
        licence={LICENCE}
        venue={VENUE}
        notificationEmails={{ dlc: 'dlc@example.org', police: 'police@example.org' }}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText('dlc@example.org')).toBeTruthy()
    const subject = screen.getByLabelText('Email subject') as HTMLTextAreaElement
    expect(subject.value).toBe('DLC notification: JANE DOE — DUTY MANAGER CERTIFICATE')
    const body = screen.getByLabelText('Email body') as HTMLTextAreaElement
    expect(body.value).toContain('DISTRICT LICENSING COMMITTEE (DLC)')
    expect(body.value).toContain('Licence number: DM-2026/00417')
    const link = screen.getByRole('link', { name: 'MAILTO' }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(
      `mailto:dlc@example.org?subject=${encodeURIComponent(subject.value)}&body=${encodeURIComponent(body.value)}`,
    )
  })

  it('switches to the POLICE template and shows SET IN SETTINGS when blank', () => {
    render(
      <LicenceEmailTemplateModal
        licence={LICENCE}
        venue={VENUE}
        notificationEmails={{ dlc: 'dlc@example.org', police: null }}
        onClose={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'POLICE' }))
    expect((screen.getByLabelText('Email subject') as HTMLTextAreaElement).value).toBe(
      'POLICE notification: JANE DOE — DUTY MANAGER CERTIFICATE',
    )
    expect((screen.getByLabelText('Email body') as HTMLTextAreaElement).value).toContain(
      'To: NEW ZEALAND POLICE',
    )
    expect(screen.getByText('SET IN SETTINGS')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'MAILTO' })).toBeNull()
  })

  it('copies the subject and body to the clipboard', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    render(
      <LicenceEmailTemplateModal
        licence={LICENCE}
        venue={VENUE}
        notificationEmails={{ dlc: 'dlc@example.org', police: null }}
        onClose={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'COPY SUBJECT' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('DLC notification: JANE DOE — DUTY MANAGER CERTIFICATE'))
    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    expect(String(writeText.mock.calls[1][0])).toContain('Holder: JANE DOE')
  })
})
