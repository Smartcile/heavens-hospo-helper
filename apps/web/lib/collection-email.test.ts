import { describe, expect, it } from 'vitest'
import {
  AKARANA_COLLECTION_VENUE,
  COLLECTION_REQUEST_SUBJECT,
  buildCollectionRequestEmail,
} from './collection-email'

const partner = {
  name: 'Kegstar',
  email: 'collections@kegstar.example',
  supplier: { repEmail: 'rep@kegstar.example', email: 'info@kegstar.example' },
}

describe('buildCollectionRequestEmail', () => {
  it('uses the exact Akarana Collection subject and resolves the partner email', () => {
    const email = buildCollectionRequestEmail({ partner, lines: [] })

    expect(COLLECTION_REQUEST_SUBJECT).toBe('Akarana Collection')
    expect(email.subject).toBe('Akarana Collection')
    expect(email.to).toBe('collections@kegstar.example')
  })

  it('falls back to the linked supplier rep email for the recipient', () => {
    const email = buildCollectionRequestEmail({
      partner: { name: 'ASASHI', email: null, supplier: { repEmail: 'rep@asahi.example' } },
      lines: [],
    })

    expect(email.to).toBe('rep@asahi.example')
  })

  it('renders item and quantity lines for kegs and other items', () => {
    const email = buildCollectionRequestEmail({
      partner,
      lines: [
        { qty: 3, name: 'ASAHI SUPER DRY', kegSizeLitres: 50, kegBrand: 'ASAHI' },
        { qty: 2, name: 'PRODUCE CRATE' },
      ],
    })

    expect(email.body).toContain('3 x 50L ASAHI KEG')
    expect(email.body).toContain('2 x PRODUCE CRATE')
  })

  it('uses the approved Akarana venue template and includes address, building, hours and contact', () => {
    expect(AKARANA_COLLECTION_VENUE).toEqual({
      name: 'Akarana Eatery',
      address: '10 Tamaki Drive, Orakei, Auckland, 1071',
      building: 'Hyundai Marine Sports Centre',
      hours: 'Mon-Wed 7:00am-3:00pm, Thu-Sat 7:00am-9:00pm, Sun 7:00am-5:00pm',
      contactEmail: 'manager@akaranaeatery.co.nz',
    })
    const email = buildCollectionRequestEmail({ partner, lines: [] })

    expect(email.body).toContain('Hi Kegstar,')
    expect(email.body).toContain('Address: 10 Tamaki Drive, Orakei, Auckland, 1071')
    expect(email.body).toContain('Building: Hyundai Marine Sports Centre')
    expect(email.body).toContain(
      'Operating hours: Mon-Wed 7:00am-3:00pm, Thu-Sat 7:00am-9:00pm, Sun 7:00am-5:00pm',
    )
    expect(email.body).toContain('Contact: manager@akaranaeatery.co.nz')
    expect(email.body).toContain('Thanks,\nAkarana Eatery')
    expect(email.body).toContain('Please follow the pickup guide')
    expect(email.body).not.toContain('venue@akarana.example')
    expect(email.body).not.toContain('AKARANA WATERFRONT')
  })

  it('includes the pickup guide URL line only when a link is supplied', () => {
    const withUrl = buildCollectionRequestEmail({
      partner,
      lines: [],
      pickupGuideUrl: 'https://hospo.example.com/g/token-123',
    })
    expect(withUrl.body).toContain('Pickup guide: https://hospo.example.com/g/token-123')

    const withoutUrl = buildCollectionRequestEmail({ partner, lines: [], pickupGuideUrl: null })
    expect(withoutUrl.body).toContain('Please follow the pickup guide')
    expect(withoutUrl.body).not.toContain('Pickup guide:')
    expect(withoutUrl.body).not.toContain('null')
  })

  it('omits missing optional date, reference and notes instead of inventing them', () => {
    const email = buildCollectionRequestEmail({ partner, lines: [] })

    expect(email.body).not.toContain('Pickup date:')
    expect(email.body).not.toContain('Reference:')
    expect(email.body).not.toContain('Notes:')
    expect(email.body).not.toContain('undefined')

    const withOptionals = buildCollectionRequestEmail({
      partner,
      lines: [],
      pickupDate: '2026-12-31',
      reference: 'PO-9',
      notes: 'Leave at the second roller door',
    })
    expect(withOptionals.body).toContain('Pickup date: 31-12-2026')
    expect(withOptionals.body).toContain('Reference: PO-9')
    expect(withOptionals.body).toContain('Notes: Leave at the second roller door')
  })

  it('builds an encoded mailto link and omits it when there is no email', () => {
    const email = buildCollectionRequestEmail({
      partner,
      lines: [{ qty: 1, name: 'CRATE' }],
    })

    expect(email.mailto).toBe(
      `mailto:collections@kegstar.example?subject=${encodeURIComponent('Akarana Collection')}&body=${encodeURIComponent(email.body)}`,
    )
    expect(email.mailto).toContain('Akarana%20Collection')
    expect(email.mailto).not.toContain(' ')

    const noEmail = buildCollectionRequestEmail({
      partner: { name: 'NO EMAIL', email: null },
      lines: [],
    })
    expect(noEmail.to).toBeNull()
    expect(noEmail.mailto).toBeNull()
  })

  it('accepts venue overrides for future per-venue records', () => {
    const email = buildCollectionRequestEmail({
      partner,
      lines: [],
      venue: {
        name: 'OTHER VENUE',
        address: '1 Test Street',
        building: 'WAREHOUSE',
        hours: '9-5',
        contactEmail: 'ops@venue.example',
      },
    })

    expect(email.body).toContain('Address: 1 Test Street')
    expect(email.body).toContain('Building: WAREHOUSE')
    expect(email.body).toContain('Operating hours: 9-5')
    expect(email.body).toContain('Contact: ops@venue.example')
    expect(email.body).toContain('OTHER VENUE')
  })
})
