import { describe, expect, it } from 'vitest'
import {
  CODE_GUIDANCE_TOPIC_KEYS,
  FOOD_STANDARDS_GUIDANCE_NOTE,
  GUIDANCE_BY_CATEGORY,
  GUIDANCE_TOPICS,
  GUIDANCE_TYPE_OVERRIDES,
  codeGuidanceTopics,
  guidanceForCategory,
  guidanceForRecordType,
} from './food-standards-guidance'
import { FOOD_SAFETY_RECORD_TYPES, RECORD_CATEGORIES } from './food-safety-records'

describe('food-standards-guidance', () => {
  it('resolves at least one topic for every record category', () => {
    for (const category of RECORD_CATEGORIES) {
      expect(guidanceForCategory(category.id).length, category.id).toBeGreaterThan(0)
      expect(GUIDANCE_BY_CATEGORY[category.id].length, category.id).toBeGreaterThan(0)
    }
  })

  it('defines valid FSANZ topic pages with unique keys and URLs', () => {
    const topics = Object.values(GUIDANCE_TOPICS)
    expect(topics.length).toBeGreaterThan(0)
    const seenUrls = new Set<string>()
    for (const [key, topic] of Object.entries(GUIDANCE_TOPICS)) {
      expect(topic.key).toBe(key)
      expect(topic.label.trim().length).toBeGreaterThan(0)
      expect(topic.description.trim().length).toBeGreaterThan(0)
      expect(topic.url.startsWith('https://www.foodstandards.gov.au/')).toBe(true)
      expect(seenUrls.has(topic.url), topic.url).toBe(false)
      seenUrls.add(topic.url)
    }
  })

  it('resolves guidance for every food safety record type', () => {
    for (const type of FOOD_SAFETY_RECORD_TYPES) {
      expect(guidanceForRecordType(type).length, type).toBeGreaterThan(0)
    }
  })

  it('applies the expected type overrides and puts type links first', () => {
    expect(GUIDANCE_TYPE_OVERRIDES.ALLERGEN_CHECK).toEqual(['ALLERGEN_LABELLING', 'LABELLING'])
    const allergen = guidanceForRecordType('ALLERGEN_CHECK')
    expect(allergen[0].key).toBe('ALLERGEN_LABELLING')
    expect(allergen[1].key).toBe('LABELLING')
    expect(allergen.map((t) => t.key)).toContain('FOOD_TRACEABILITY')

    expect(guidanceForRecordType('RECALL')[0].key).toBe('FOOD_RECALLS')
    expect(guidanceForRecordType('TRACEABILITY')[0].key).toBe('FOOD_TRACEABILITY')
    expect(guidanceForRecordType('SELL_TO_BUSINESS')[0].key).toBe('FOOD_TRACEABILITY')
    expect(guidanceForRecordType('STAFF_SICKNESS')[0].key).toBe('HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS')
    expect(guidanceForRecordType('TRAINING')[0].key).toBe('SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS')
    expect(guidanceForRecordType('THERMOMETER_CALIBRATION')[0].key).toBe('THERMOMETERS')
    expect(guidanceForRecordType('PEST_CHECK')[0].key).toBe('CONTROLLING_PESTS')
    expect(guidanceForRecordType('DELIVERY_NOTE').map((t) => t.key)).toEqual(
      expect.arrayContaining(['RECEIVING_FOOD', 'TRANSPORTING_FOOD_SAFELY']),
    )
    expect(guidanceForRecordType('TRANSPORT_TEMP_CHECK')[0].key).toBe('RECEIVING_FOOD')
    expect(guidanceForRecordType('CLEANING_TASK')[0].key).toBe('CLEANING_AND_SANITISING')
    expect(guidanceForRecordType('CLEANING_SCHEDULE')[0].key).toBe('CLEANING_AND_SANITISING')
  })

  it('dedupes links when an override topic also appears in the category list', () => {
    const topics = guidanceForRecordType('RECALL')
    const urls = topics.map((t) => t.url)
    expect(new Set(urls).size).toBe(urls.length)
    expect(topics.filter((t) => t.key === 'FOOD_RECALLS')).toHaveLength(1)
  })

  it('returns an empty list for unknown or missing input without throwing', () => {
    expect(guidanceForRecordType('NOT_A_RECORD_TYPE')).toEqual([])
    expect(guidanceForRecordType('')).toEqual([])
    expect(guidanceForRecordType(null)).toEqual([])
    expect(guidanceForRecordType(undefined)).toEqual([])
    expect(guidanceForCategory('NOT_A_CATEGORY')).toEqual([])
    expect(guidanceForCategory('')).toEqual([])
    expect(guidanceForCategory(null)).toEqual([])
    expect(guidanceForCategory(undefined)).toEqual([])
  })

  it('lists the general topics for the RESOURCES block', () => {
    const topics = codeGuidanceTopics()
    expect(topics.map((t) => t.key)).toEqual(CODE_GUIDANCE_TOPIC_KEYS)
    expect(topics.map((t) => t.key)).toEqual(
      expect.arrayContaining([
        'LABELLING',
        'ALLERGEN_LABELLING',
        'FOOD_ADDITIVES',
        'MICROBIOLOGICAL_LIMITS',
        'CODE_LEGISLATION',
      ]),
    )
    for (const topic of topics) {
      expect(topic.url.startsWith('https://www.foodstandards.gov.au/')).toBe(true)
    }
  })

  it('states guidance-only wording naming the Code and verifier authority', () => {
    expect(FOOD_STANDARDS_GUIDANCE_NOTE).toMatch(/GUIDANCE ONLY/)
    expect(FOOD_STANDARDS_GUIDANCE_NOTE).toMatch(/FOOD STANDARDS CODE/)
    expect(FOOD_STANDARDS_GUIDANCE_NOTE).toMatch(/VERIFIER/)
    expect(FOOD_STANDARDS_GUIDANCE_NOTE).toMatch(/AUTHORITY/)
  })
})
