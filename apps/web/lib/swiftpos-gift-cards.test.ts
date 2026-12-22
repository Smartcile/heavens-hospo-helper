import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
  SWIFTPOS_GIFT_CARD_FUNDING_SOURCES,
  SWIFTPOS_GIFT_CARD_SAVED_SUFFIX,
  buildGiftCardProductLookups,
  defaultSwiftPosGiftCardConfig,
  giftCardFundingSourceLabel,
  isSwiftPosGiftCardConfigEmpty,
  mergeGiftCardMasterGroupOptions,
  mergeGiftCardMediaOptions,
  mergeGiftCardProductOptions,
  normaliseGiftCardProductLookups,
  normaliseSwiftPosGiftCardConfig,
  parseSwiftPosGiftCardConfigInput,
  parseSwiftPosMediaLookups,
  serialiseSwiftPosGiftCardConfig,
  summariseSwiftPosGiftCardConfig,
} from './swiftpos-gift-cards'
import type { GiftCardMasterGroupLookup, GiftCardProductLookup } from './swiftpos-gift-cards'

describe('parseSwiftPosGiftCardConfigInput (strict)', () => {
  it('accepts and canonicalises a complete mapping', () => {
    const result = parseSwiftPosGiftCardConfigInput({
      enabled: true,
      syncStartDate: ' 2026-12-01 ',
      purchaseProductCodes: [' gc-1 ', 'GC-1', 'gc-2'],
      purchaseMasterGroups: [' 12 ', 'global group', 'GLOBAL GROUP'],
      redemptionMediaIds: [' 4 ', 4, '7'],
      media: [
        { mediaId: '1', mediaName: ' EFTPOS ', fundingSource: 'on_site', label: '  ' },
        { mediaId: '2', mediaName: 'Gift Card Online', fundingSource: 'WOOCOMMERCE' },
        {
          mediaId: '3',
          mediaName: 'Board Room Charge',
          fundingSource: 'OTHER',
          label: '  Board Room Charge ',
        },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config).toEqual({
      version: SWIFTPOS_GIFT_CARD_CONFIG_VERSION,
      enabled: true,
      syncStartDate: '2026-12-01',
      purchaseProductCodes: ['GC-1', 'GC-2'],
      purchaseMasterGroups: ['12', 'GLOBAL GROUP'],
      redemptionMediaIds: ['4', '7'],
      media: [
        { mediaId: '1', mediaName: 'EFTPOS', fundingSource: 'ON_SITE', label: null },
        {
          mediaId: '2',
          mediaName: 'Gift Card Online',
          fundingSource: 'WOOCOMMERCE',
          label: null,
        },
        {
          mediaId: '3',
          mediaName: 'Board Room Charge',
          fundingSource: 'OTHER',
          label: 'Board Room Charge',
        },
      ],
    })
  })

  it('clears to the default config on null', () => {
    const result = parseSwiftPosGiftCardConfigInput(null)
    expect(result).toEqual({ ok: true, config: defaultSwiftPosGiftCardConfig() })
  })

  it.each([
    ['non-object', 'x', 'MUST BE AN OBJECT'],
    ['array', [], 'MUST BE AN OBJECT'],
    ['enabled not boolean', { enabled: 'yes' }, 'ENABLED MUST BE TRUE OR FALSE'],
    ['bad version', { version: 2 }, 'UNSUPPORTED GIFT CARD MAPPING VERSION'],
    ['bad date format', { syncStartDate: '2026/12/01' }, 'SYNC START DATE MUST BE YYYY-MM-DD'],
    ['impossible date', { syncStartDate: '2026-02-30' }, 'SYNC START DATE MUST BE YYYY-MM-DD'],
    ['products not a list', { purchaseProductCodes: 'GC-1' }, 'PURCHASE PRODUCTS MUST BE A LIST'],
    [
      'blank product code',
      { purchaseProductCodes: ['  '] },
      'INVALID PURCHASE PRODUCT CODE',
    ],
    [
      'master groups not a list',
      { purchaseMasterGroups: {} },
      'PURCHASE MASTER GROUPS MUST BE A LIST',
    ],
    ['invalid master group', { purchaseMasterGroups: [0] }, 'INVALID MASTER GROUP KEY'],
    [
      'redemption not a list',
      { redemptionMediaIds: '4' },
      'REDEMPTION FINALISERS MUST BE A LIST',
    ],
    [
      'blank redemption id',
      { redemptionMediaIds: [''] },
      'INVALID REDEMPTION MEDIA ID',
    ],
    ['media not a list', { media: {} }, 'MEDIA FUNDING SOURCES MUST BE A LIST'],
    ['media entry not object', { media: ['x'] }, 'EACH MEDIA FUNDING SOURCE MUST BE AN OBJECT'],
    ['media missing id', { media: [{ fundingSource: 'ON_SITE' }] }, 'NEEDS A MEDIA ID'],
    [
      'unknown funding source',
      { media: [{ mediaId: '1', fundingSource: 'UNMAPPED' }] },
      'FUNDING SOURCE MUST BE ONE OF',
    ],
    [
      'other without label',
      { media: [{ mediaId: '1', fundingSource: 'OTHER', label: '  ' }] },
      'NEEDS A READABLE LABEL FOR OTHER',
    ],
    [
      'duplicate media id',
      {
        media: [
          { mediaId: '1', fundingSource: 'ON_SITE' },
          { mediaId: '1', fundingSource: 'COMPLIMENTARY' },
        ],
      },
      'MEDIA 1 IS MAPPED MORE THAN ONCE',
    ],
  ])('rejects %s', (_label, raw, message) => {
    const result = parseSwiftPosGiftCardConfigInput(raw)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(message)
  })

  it('rejects the UNMAPPED display state as a funding source', () => {
    const result = parseSwiftPosGiftCardConfigInput({
      media: [{ mediaId: '1', fundingSource: 'UNMAPPED' }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain(SWIFTPOS_GIFT_CARD_FUNDING_SOURCES.join(', '))
    }
  })
})

describe('normaliseSwiftPosGiftCardConfig (tolerant read)', () => {
  it('canonicalises valid entries and drops invalid ones without inventing sources', () => {
    const config = normaliseSwiftPosGiftCardConfig({
      enabled: 'yes',
      syncStartDate: 'bad',
      purchaseProductCodes: [' gc-1 ', 12, '', 'gc-1'],
      purchaseMasterGroups: [' 7 ', ' 7 ', 0],
      redemptionMediaIds: ['3', '3', null],
      media: [
        { mediaId: '1', fundingSource: 'ON_SITE' },
        { mediaId: '1', fundingSource: 'WOOCOMMERCE' }, // duplicate keeps first
        { mediaId: '2', fundingSource: 'NOT_A_SOURCE' },
        { mediaId: '', fundingSource: 'ON_SITE' },
      ],
    })
    expect(config).toEqual({
      version: 1,
      enabled: false,
      syncStartDate: null,
      purchaseProductCodes: ['GC-1'],
      purchaseMasterGroups: ['7'],
      redemptionMediaIds: ['3'],
      media: [{ mediaId: '1', mediaName: null, fundingSource: 'ON_SITE', label: null }],
    })
    expect(normaliseSwiftPosGiftCardConfig(null)).toEqual(defaultSwiftPosGiftCardConfig())
  })
})

describe('serialise / empty / label helpers', () => {
  it('serialises a plain copy and detects an empty config', () => {
    const config = parseSwiftPosGiftCardConfigInput({
      enabled: true,
      purchaseProductCodes: ['GC-1'],
      media: [{ mediaId: '1', fundingSource: 'ON_SITE' }],
    })
    if (!config.ok) throw new Error('expected ok')
    const serialised = serialiseSwiftPosGiftCardConfig(config.config)
    expect(serialised).toEqual(config.config)
    expect(serialised.purchaseProductCodes).not.toBe(config.config.purchaseProductCodes)
    expect(isSwiftPosGiftCardConfigEmpty(config.config)).toBe(false)
    expect(isSwiftPosGiftCardConfigEmpty(defaultSwiftPosGiftCardConfig())).toBe(true)
    expect(isSwiftPosGiftCardConfigEmpty({ ...defaultSwiftPosGiftCardConfig(), enabled: true })).toBe(
      false,
    )
  })

  it('builds readable funding-source labels and never guesses UNMAPPED', () => {
    expect(giftCardFundingSourceLabel('ON_SITE')).toBe('ON-SITE')
    expect(giftCardFundingSourceLabel('INTERNAL_ACCOUNT')).toBe('INTERNAL ACCOUNT')
    expect(giftCardFundingSourceLabel('OTHER', 'Board Room Charge')).toBe(
      'OTHER — Board Room Charge',
    )
    expect(giftCardFundingSourceLabel('OTHER', null)).toBe('UNMAPPED')
    expect(giftCardFundingSourceLabel('WOOCOMMERCE', 'Online')).toBe('WOOCOMMERCE — Online')
    expect(giftCardFundingSourceLabel('UNMAPPED')).toBe('UNMAPPED')
    expect(giftCardFundingSourceLabel(null)).toBe('UNMAPPED')
  })
})

describe('lookups parsing + saved-not-in-live merging', () => {
  it('parses /api/lookups medias tolerantly, deduping and sorting numerically', () => {
    expect(
      parseSwiftPosMediaLookups({
        Medias: [
          { Value: '10', Text: 'Gift Card Online' },
          { value: '2', text: 'EFTPOS' },
          { id: 2, name: 'Duplicate' },
          { value: '', text: 'blank' },
          '3',
          5,
        ],
      }),
    ).toEqual([
      { id: '2', name: 'EFTPOS' },
      { id: '3', name: '' },
      { id: '5', name: '' },
      { id: '10', name: 'Gift Card Online' },
    ])
    expect(parseSwiftPosMediaLookups(null)).toEqual([])
  })

  it('reduces SwiftPOS products and builds saved/live merge options', () => {
    const products = buildGiftCardProductLookups([
      {
        inventoryCode: 'GC-1',
        description: 'Gift Card $50',
        masterGroup: 12,
        masterGroupName: 'Global Group',
        active: true,
        discontinued: false,
      },
      { inventoryCode: 'coffee', description: 'Coffee', masterGroup: 7, masterGroupName: 'Drinks' },
      { inventoryCode: '', description: 'bad' },
    ])
    expect(products).toEqual([
      {
        code: 'coffee',
        description: 'Coffee',
        masterGroupKey: '7',
        masterGroupName: 'Drinks',
        active: false,
        discontinued: false,
      },
      {
        code: 'GC-1',
        description: 'Gift Card $50',
        masterGroupKey: '12',
        masterGroupName: 'Global Group',
        active: true,
        discontinued: false,
      },
    ])
    expect(normaliseGiftCardProductLookups([{ code: 'gc-1', description: 'Live' }])).toEqual([
      {
        code: 'gc-1',
        description: 'Live',
        masterGroupKey: null,
        masterGroupName: null,
        active: false,
        discontinued: false,
      },
    ])
    const config = normaliseSwiftPosGiftCardConfig({
      purchaseProductCodes: ['GC-1', 'GC-OLD'],
      purchaseMasterGroups: ['12', 'GLOBAL GROUP'],
      redemptionMediaIds: ['9'],
      media: [
        { mediaId: '2', mediaName: 'EFTPOS OLD', fundingSource: 'ON_SITE' },
        { mediaId: '9', mediaName: 'Redemption', fundingSource: 'COMPLIMENTARY' },
      ],
    })
    const productOptions = mergeGiftCardProductOptions(products, config)
    expect(productOptions).toEqual([
      {
        value: 'COFFEE',
        label: 'coffee — Coffee',
        inSwiftPos: true,
      },
      {
        value: 'GC-1',
        label: 'GC-1 — Gift Card $50',
        inSwiftPos: true,
      },
      {
        value: 'GC-OLD',
        label: `GC-OLD — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
        inSwiftPos: false,
      },
    ])
    const mediaOptions = mergeGiftCardMediaOptions(
      [{ id: '2', name: 'EFTPOS' }],
      config,
    )
    expect(mediaOptions).toEqual([
      {
        value: '2',
        label: '2 — EFTPOS',
        inSwiftPos: true,
      },
      {
        value: '9',
        label: `9 — Redemption — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
        inSwiftPos: false,
      },
    ])
    const groups: GiftCardMasterGroupLookup[] = [{ key: '12', name: 'Global Group' }]
    expect(mergeGiftCardMasterGroupOptions(groups, config)).toEqual([
      { value: '12', label: '12 — Global Group', inSwiftPos: true },
      {
        value: 'GLOBAL GROUP',
        label: `GLOBAL GROUP — ${SWIFTPOS_GIFT_CARD_SAVED_SUFFIX}`,
        inSwiftPos: false,
      },
    ])
  })

  it('summarises mapped, unmapped live and saved-missing entries honestly', () => {
    const config = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['GC-1', 'GC-GONE'],
      purchaseMasterGroups: ['12', 'GONE GROUP'],
      redemptionMediaIds: ['2', '99'],
      media: [{ mediaId: '2', fundingSource: 'ON_SITE' }],
    })
    const summary = summariseSwiftPosGiftCardConfig(config, {
      medias: [
        { id: '1', name: 'EFTPOS' },
        { id: '2', name: 'EFTPOS 2' },
      ],
      products: [{ code: 'GC-1', description: 'Gift Card' } as GiftCardProductLookup],
      masterGroups: [{ key: '12', name: 'Global' }],
    })
    expect(summary).toEqual({
      enabled: true,
      syncStartDate: null,
      purchaseProducts: 2,
      purchaseMasterGroups: 2,
      redemptionMedia: 2,
      mappedMedia: 1,
      unmappedLiveMediaIds: ['1'],
      savedMissingFromSwiftPos: 3,
    })
  })
})
