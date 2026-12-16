// Curated Australia NZ Food Standards Code guidance links (#411).
//
// Reference content only: labels use FSANZ's page titles, no limits or legal
// rules are copied, and nothing is fetched at runtime. Every URL is centralised
// here so a moved page is a one-line fix — re-check the links when FSANZ
// restructures its site. Prisma-free and client-safe (bundled with the admin
// records client only).
//
// The Code and the venue's verifier are always the authority; the record form
// and RESOURCES block show FOOD_STANDARDS_GUIDANCE_NOTE alongside these links.

import {
  RECORD_TYPE_DEFS,
  isFoodSafetyRecordType,
  isRecordCategory,
  type FoodSafetyRecordType,
  type RecordCategoryId,
} from './food-safety-records'

export const FOOD_STANDARDS_GUIDANCE_NOTE =
  'GUIDANCE ONLY - CHECK THE FOOD STANDARDS CODE AND YOUR VERIFIER. THE CODE IS THE AUTHORITY.'

export type GuidanceTopicKey =
  | 'FOOD_SAFETY_MANAGEMENT_TOOLS'
  | 'KEEPING_FOOD_AT_THE_RIGHT_TEMPERATURE'
  | 'THERMOMETERS'
  | 'TWO_HOUR_FOUR_HOUR_RULE'
  | 'COOLING_AND_REHEATING_FOOD'
  | 'PROCESSING_FOOD_SAFELY'
  | 'MICROBIOLOGICAL_LIMITS'
  | 'RECEIVING_FOOD'
  | 'FOOD_DELIVERY'
  | 'TRANSPORTING_FOOD_SAFELY'
  | 'CLEANING_AND_SANITISING'
  | 'CONTROLLING_PESTS'
  | 'FOOD_SAFETY_STANDARDS'
  | 'HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS'
  | 'SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS'
  | 'FOOD_TRACEABILITY'
  | 'FOOD_RECALLS'
  | 'ALLERGEN_LABELLING'
  | 'LABELLING'
  | 'FOOD_ADDITIVES'
  | 'CODE_LEGISLATION'

export interface GuidanceTopic {
  key: GuidanceTopicKey
  label: string
  description: string
  url: string
}

// FSANZ guidance pages (https://www.foodstandards.gov.au), verified 200 at
// implementation. Labels are page titles without standard numbers.
export const GUIDANCE_TOPICS: Record<GuidanceTopicKey, GuidanceTopic> = {
  FOOD_SAFETY_MANAGEMENT_TOOLS: {
    key: 'FOOD_SAFETY_MANAGEMENT_TOOLS',
    label: 'FOOD SAFETY MANAGEMENT TOOLS',
    description: 'FSANZ overview of food safety management tools for food businesses.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/overview-food-safety-management-tools',
  },
  KEEPING_FOOD_AT_THE_RIGHT_TEMPERATURE: {
    key: 'KEEPING_FOOD_AT_THE_RIGHT_TEMPERATURE',
    label: 'KEEPING FOOD AT THE RIGHT TEMPERATURE',
    description: 'FSANZ guidance on keeping food at the right temperature.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/keeping-food-at-the-right-temperature',
  },
  THERMOMETERS: {
    key: 'THERMOMETERS',
    label: 'THERMOMETERS',
    description: 'FSANZ guidance on thermometers and temperature checks.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/thermometers',
  },
  TWO_HOUR_FOUR_HOUR_RULE: {
    key: 'TWO_HOUR_FOUR_HOUR_RULE',
    label: '2-HOUR / 4-HOUR RULE',
    description: 'FSANZ guidance on the 2-hour / 4-hour rule.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/2-hour-4-hour-rule',
  },
  COOLING_AND_REHEATING_FOOD: {
    key: 'COOLING_AND_REHEATING_FOOD',
    label: 'COOLING AND REHEATING FOOD',
    description: 'FSANZ guidance on cooling and reheating food.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/cooling-and-reheating-food',
  },
  PROCESSING_FOOD_SAFELY: {
    key: 'PROCESSING_FOOD_SAFELY',
    label: 'PROCESSING FOOD SAFELY',
    description: 'FSANZ guidance on processing food safely.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/processing-food-safely',
  },
  MICROBIOLOGICAL_LIMITS: {
    key: 'MICROBIOLOGICAL_LIMITS',
    label: 'MICROBIOLOGICAL LIMITS FOR FOOD',
    description: 'FSANZ microbiological limits for food (reference only).',
    url: 'https://www.foodstandards.gov.au/business/microbiological-limits',
  },
  RECEIVING_FOOD: {
    key: 'RECEIVING_FOOD',
    label: 'RECEIVING FOOD',
    description: 'FSANZ guidance on receiving food.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/receiving-food',
  },
  FOOD_DELIVERY: {
    key: 'FOOD_DELIVERY',
    label: 'FOOD DELIVERY',
    description: 'FSANZ guidance on food delivery.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/food-delivery',
  },
  TRANSPORTING_FOOD_SAFELY: {
    key: 'TRANSPORTING_FOOD_SAFELY',
    label: 'TRANSPORTING FOOD SAFELY',
    description: 'FSANZ guidance on transporting food safely.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/transporting-food-safely',
  },
  CLEANING_AND_SANITISING: {
    key: 'CLEANING_AND_SANITISING',
    label: 'CLEANING AND SANITISING',
    description: 'FSANZ guidance on cleaning and sanitising.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/cleaning-and-sanitising',
  },
  CONTROLLING_PESTS: {
    key: 'CONTROLLING_PESTS',
    label: 'CONTROLLING PESTS',
    description: 'FSANZ guidance on controlling pests.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/pests',
  },
  FOOD_SAFETY_STANDARDS: {
    key: 'FOOD_SAFETY_STANDARDS',
    label: 'FOOD SAFETY STANDARDS',
    description: 'FSANZ Food Safety Standards (Chapter 3) guidance.',
    url: 'https://www.foodstandards.gov.au/business/food-safety-standards',
  },
  HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS: {
    key: 'HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS',
    label: 'HEALTH AND HYGIENE - ADVICE FOR FOOD HANDLERS',
    description: 'FSANZ health and hygiene advice for food handlers.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/health-and-hygiene-advice-for-food-handlers',
  },
  SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS: {
    key: 'SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS',
    label: 'SKILLS AND KNOWLEDGE FOR FOOD HANDLERS',
    description: 'FSANZ guidance on skills and knowledge for food handlers.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/skills-for-food-handlers',
  },
  FOOD_TRACEABILITY: {
    key: 'FOOD_TRACEABILITY',
    label: 'FOOD TRACEABILITY',
    description: 'FSANZ guidance on food traceability.',
    url: 'https://www.foodstandards.gov.au/business/food-safety/food-traceability',
  },
  FOOD_RECALLS: {
    key: 'FOOD_RECALLS',
    label: 'FOOD RECALLS',
    description: 'FSANZ guidance on food recalls.',
    url: 'https://www.foodstandards.gov.au/food-recalls',
  },
  ALLERGEN_LABELLING: {
    key: 'ALLERGEN_LABELLING',
    label: 'ALLERGEN LABELLING FOR FOOD BUSINESSES',
    description: 'FSANZ guidance on allergen labelling for food businesses.',
    url: 'https://www.foodstandards.gov.au/business/labelling/allergen-labelling',
  },
  LABELLING: {
    key: 'LABELLING',
    label: 'LABELLING',
    description: 'FSANZ labelling guidance for food businesses.',
    url: 'https://www.foodstandards.gov.au/business/labelling',
  },
  FOOD_ADDITIVES: {
    key: 'FOOD_ADDITIVES',
    label: 'ADDITIVES AND PROCESSING AIDS',
    description: 'FSANZ information on additives and processing aids.',
    url: 'https://www.foodstandards.gov.au/consumer/additives',
  },
  CODE_LEGISLATION: {
    key: 'CODE_LEGISLATION',
    label: 'FOOD STANDARDS CODE LEGISLATION',
    description: 'Read the Food Standards Code and its legislation on the FSANZ site.',
    url: 'https://www.foodstandards.gov.au/food-standards-code/legislation',
  },
}

// Type overrides are prepended to the category links by guidanceForRecordType.
export const GUIDANCE_BY_CATEGORY: Record<RecordCategoryId, GuidanceTopicKey[]> = {
  OPENING_CLOSING: ['FOOD_SAFETY_MANAGEMENT_TOOLS', 'KEEPING_FOOD_AT_THE_RIGHT_TEMPERATURE'],
  TEMPERATURES: ['KEEPING_FOOD_AT_THE_RIGHT_TEMPERATURE', 'THERMOMETERS', 'TWO_HOUR_FOUR_HOUR_RULE'],
  DELIVERIES: ['RECEIVING_FOOD', 'FOOD_DELIVERY', 'TRANSPORTING_FOOD_SAFELY'],
  COOKING_COOLING: ['COOLING_AND_REHEATING_FOOD', 'PROCESSING_FOOD_SAFELY', 'MICROBIOLOGICAL_LIMITS'],
  CLEANING_MAINTENANCE: ['CLEANING_AND_SANITISING', 'CONTROLLING_PESTS', 'FOOD_SAFETY_STANDARDS'],
  HEALTH_TRAINING: ['HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS', 'SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS'],
  INCIDENTS_COMPLAINTS: ['FOOD_RECALLS', 'FOOD_TRACEABILITY'],
  SUPPLIERS_TRACEABILITY: ['FOOD_TRACEABILITY', 'ALLERGEN_LABELLING'],
  SPECIALIST: ['PROCESSING_FOOD_SAFELY', 'MICROBIOLOGICAL_LIMITS'],
}

export const GUIDANCE_TYPE_OVERRIDES: Partial<Record<FoodSafetyRecordType, GuidanceTopicKey[]>> = {
  ALLERGEN_CHECK: ['ALLERGEN_LABELLING', 'LABELLING'],
  RECALL: ['FOOD_RECALLS'],
  TRACEABILITY: ['FOOD_TRACEABILITY'],
  SELL_TO_BUSINESS: ['FOOD_TRACEABILITY'],
  STAFF_SICKNESS: ['HEALTH_AND_HYGIENE_FOR_FOOD_HANDLERS'],
  TRAINING: ['SKILLS_AND_KNOWLEDGE_FOR_FOOD_HANDLERS'],
  THERMOMETER_CALIBRATION: ['THERMOMETERS'],
  PEST_CHECK: ['CONTROLLING_PESTS'],
  DELIVERY_NOTE: ['RECEIVING_FOOD', 'TRANSPORTING_FOOD_SAFELY'],
  TRANSPORT_TEMP_CHECK: ['RECEIVING_FOOD', 'TRANSPORTING_FOOD_SAFELY'],
  CLEANING_TASK: ['CLEANING_AND_SANITISING'],
  CLEANING_SCHEDULE: ['CLEANING_AND_SANITISING'],
}

// General topics shown in the RESOURCES block (and covered in help) that do
// not belong to a single record type/category.
export const CODE_GUIDANCE_TOPIC_KEYS: GuidanceTopicKey[] = [
  'LABELLING',
  'ALLERGEN_LABELLING',
  'FOOD_ADDITIVES',
  'MICROBIOLOGICAL_LIMITS',
  'CODE_LEGISLATION',
]

function topicsFor(keys: readonly GuidanceTopicKey[] | undefined): GuidanceTopic[] {
  if (!keys) return []
  const topics: GuidanceTopic[] = []
  for (const key of keys) {
    const topic = GUIDANCE_TOPICS[key]
    if (topic) topics.push(topic)
  }
  return topics
}

function dedupeByUrl(topics: GuidanceTopic[]): GuidanceTopic[] {
  const seen = new Set<string>()
  const out: GuidanceTopic[] = []
  for (const topic of topics) {
    if (seen.has(topic.url)) continue
    seen.add(topic.url)
    out.push(topic)
  }
  return out
}

export function guidanceForCategory(category: string | null | undefined): GuidanceTopic[] {
  if (!isRecordCategory(category)) return []
  return dedupeByUrl(topicsFor(GUIDANCE_BY_CATEGORY[category]))
}

export function guidanceForRecordType(type: string | null | undefined): GuidanceTopic[] {
  if (!isFoodSafetyRecordType(type)) return []
  const override = GUIDANCE_TYPE_OVERRIDES[type]
  const category = RECORD_TYPE_DEFS[type].category
  return dedupeByUrl([...topicsFor(override), ...topicsFor(GUIDANCE_BY_CATEGORY[category])])
}

export function codeGuidanceTopics(): GuidanceTopic[] {
  return dedupeByUrl(topicsFor(CODE_GUIDANCE_TOPIC_KEYS))
}
