// NZ MPI Simply Safe & Suitable (SSS) food-safety record blanks (#398).
// Pure and Prisma-free: the catalogue, normalisation, critical-limit
// evaluators, summary builder and filters are shared by the admin records
// client (live PASS/FAIL as fields are typed), the API routes (authoritative
// verdict on save), the importer and the inspection report.
//
// The verdict is computed on save and stored on the row, so later limit edits
// never rewrite history (the same rule as TaskCompletion.valueStatus).

export const FOOD_SAFETY_RECORD_TYPES = [
  'OPENING_CHECK',
  'CLOSING_CHECK',
  'INTERNAL_AUDIT',
  'TRAINING',
  'STAFF_SICKNESS',
  'FRIDGE_TEMP',
  'DELIVERY_NOTE',
  'COOK_CHECK',
  'REHEAT_CHECK',
  'COOL_CHECK',
  'RICE_ACIDIFY_CHECK',
  'WATER_ACTIVITY_CHECK',
  'ACID_CHECK',
  'HOT_SMOKE_COOK_CHECK',
  'HOT_SMOKE_FLAVOUR_CHECK',
  'TRANSPORT_TEMP_CHECK',
  'CLEANING_SCHEDULE',
  'CLEANING_TASK',
  'MAINTENANCE_CHECK',
  'THERMOMETER_CALIBRATION',
  'INCIDENT',
  'COMPLAINT',
  'TRACEABILITY',
  'SELL_TO_BUSINESS',
  'SOUS_VIDE_CHECK',
  'ROAST_DUCK_CHECK',
  'DONER_CHECK',
  'PEST_CHECK',
  'WATER_TEST',
  'RECALL',
  'ALLERGEN_CHECK',
  'BILTONG_WEIGHT_LOSS_SETUP',
  'BILTONG_BATCH',
] as const

export type FoodSafetyRecordType = (typeof FOOD_SAFETY_RECORD_TYPES)[number]

export type FoodSafetyVerdict = 'PASS' | 'FAIL' | 'NA'

export type RecordCategoryId =
  | 'OPENING_CLOSING'
  | 'TEMPERATURES'
  | 'DELIVERIES'
  | 'COOKING_COOLING'
  | 'CLEANING_MAINTENANCE'
  | 'HEALTH_TRAINING'
  | 'INCIDENTS_COMPLAINTS'
  | 'SUPPLIERS_TRACEABILITY'
  | 'SPECIALIST'

export const RECORD_CATEGORIES: { id: RecordCategoryId; label: string }[] = [
  { id: 'OPENING_CLOSING', label: 'OPENING & CLOSING' },
  { id: 'TEMPERATURES', label: 'TEMPERATURES' },
  { id: 'DELIVERIES', label: 'DELIVERIES' },
  { id: 'COOKING_COOLING', label: 'COOKING & COOLING' },
  { id: 'CLEANING_MAINTENANCE', label: 'CLEANING & MAINTENANCE' },
  { id: 'HEALTH_TRAINING', label: 'HEALTH & TRAINING' },
  { id: 'INCIDENTS_COMPLAINTS', label: 'INCIDENTS & COMPLAINTS' },
  { id: 'SUPPLIERS_TRACEABILITY', label: 'SUPPLIERS & TRACEABILITY' },
  { id: 'SPECIALIST', label: 'SPECIALIST' },
]

export function isRecordCategory(value: unknown): value is RecordCategoryId {
  return typeof value === 'string' && RECORD_CATEGORIES.some((c) => c.id === value)
}

export function recordCategoryLabel(category: RecordCategoryId): string {
  return RECORD_CATEGORIES.find((c) => c.id === category)?.label ?? category
}

export function isFoodSafetyRecordType(value: unknown): value is FoodSafetyRecordType {
  return typeof value === 'string' && (FOOD_SAFETY_RECORD_TYPES as readonly string[]).includes(value)
}

// Floor allow-list for the worker food-safety screen (#406). Fixed — the
// worker API rejects any other type so admin-only blanks never reach the
// phone. The venue on/off switch is Venue.workerFoodSafetyEnabled.
export const WORKER_FOOD_SAFETY_RECORD_TYPES: readonly FoodSafetyRecordType[] = [
  'FRIDGE_TEMP',
  'OPENING_CHECK',
  'CLOSING_CHECK',
  'CLEANING_TASK',
  'DELIVERY_NOTE',
  'STAFF_SICKNESS',
  'THERMOMETER_CALIBRATION',
  'INCIDENT',
]

export function isWorkerFoodSafetyRecordType(value: unknown): value is FoodSafetyRecordType {
  return typeof value === 'string' && (WORKER_FOOD_SAFETY_RECORD_TYPES as readonly string[]).includes(value)
}

export type RecordFieldKind = 'text' | 'textarea' | 'number' | 'date' | 'time' | 'select' | 'checkbox'

export interface RecordFieldDef {
  key: string
  label: string
  kind: RecordFieldKind
  options?: { value: string; label: string }[]
  unit?: string
  placeholder?: string
  required?: boolean
  /** Opt-in quick picker metadata (#498): currently only the FRIDGE_TEMP temperature field. */
  picker?: 'temperature'
  /** Declared band defaults for the picker (degrees C) — the venue setting overrides chilled. */
  min?: number
  max?: number
  step?: number
  defaultValue?: number
}

export interface RecordTypeDef {
  type: FoodSafetyRecordType
  label: string
  category: RecordCategoryId
  description: string
  fields: RecordFieldDef[]
  summaryFields?: string[]
  proofCapable?: boolean
}

const YES_NO_OPTIONS = [
  { value: 'YES', label: 'YES' },
  { value: 'NO', label: 'NO' },
]

const f = (
  key: string,
  label: string,
  kind: RecordFieldKind = 'text',
  extra: Partial<RecordFieldDef> = {},
): RecordFieldDef => ({ key, label, kind, ...extra })

const initials = f('initials', 'INITIALS')

export const RECORD_TYPE_DEFS: Record<FoodSafetyRecordType, RecordTypeDef> = {
  OPENING_CHECK: {
    type: 'OPENING_CHECK',
    label: 'OPENING CHECK',
    category: 'OPENING_CLOSING',
    description: 'Daily opening checks: staff well, prep areas clean, fridges checked.',
    fields: [
      f('staffWell', 'ALL WORKING STAFF ARE WELL', 'checkbox'),
      f('prepAreasClean', 'FOOD PREP AREAS ARE CLEAN', 'checkbox'),
      f('fridgesChecked', 'FRIDGE/CHILLER TEMPERATURES CHECKED', 'checkbox'),
      f('other1Label', 'OTHER CHECK (SPECIFY)'),
      f('other1Ok', 'OTHER CHECK 1 PASSED', 'checkbox'),
      f('other2Label', 'OTHER CHECK (SPECIFY)'),
      f('other2Ok', 'OTHER CHECK 2 PASSED', 'checkbox'),
      initials,
    ],
    summaryFields: ['other1Label', 'initials'],
  },
  CLOSING_CHECK: {
    type: 'CLOSING_CHECK',
    label: 'CLOSING CHECK',
    category: 'OPENING_CLOSING',
    description: 'Daily closing checks: food protected, cold, cleaning and rubbish done.',
    fields: [
      f('foodProtected', 'FOOD IS PROTECTED FROM CONTAMINATION', 'checkbox'),
      f('foodTempOk', 'FOOD IS STORED AT THE CORRECT TEMPERATURE', 'checkbox'),
      f('pastUseByDiscarded', 'FOOD PAST USE-BY DATE THROWN AWAY', 'checkbox'),
      f('cleaningDone', 'CLEANING HAS BEEN COMPLETED', 'checkbox'),
      f('rubbishRemoved', 'RUBBISH HAS BEEN REMOVED', 'checkbox'),
      f('other1Label', 'OTHER CHECK (SPECIFY)'),
      f('other1Ok', 'OTHER CHECK 1 PASSED', 'checkbox'),
      f('other2Label', 'OTHER CHECK (SPECIFY)'),
      f('other2Ok', 'OTHER CHECK 2 PASSED', 'checkbox'),
      initials,
    ],
    summaryFields: ['other1Label', 'initials'],
  },
  INTERNAL_AUDIT: {
    type: 'INTERNAL_AUDIT',
    label: 'INTERNAL AUDIT / VERIFICATION',
    category: 'OPENING_CLOSING',
    description: 'Periodic check that the food control plan is working.',
    fields: [
      f('checker', 'CHECKER'),
      f('anythingGoneWrong', 'DID ANYTHING GO WRONG SINCE LAST AUDIT?', 'select', { options: YES_NO_OPTIONS }),
      f('newStaffTrained', 'HAVE NEW STAFF BEEN TRAINED?', 'select', { options: YES_NO_OPTIONS }),
      f('trainingRecordsDone', 'WERE TRAINING RECORDS COMPLETED?', 'select', { options: YES_NO_OPTIONS }),
      f('newFoodTypes', 'PREPARING/SELLING ANY NEW FOOD TYPES?', 'select', { options: YES_NO_OPTIONS }),
      f('newSuppliers', 'ANY NEW SUPPLIERS?', 'select', { options: YES_NO_OPTIONS }),
      f('newEquipment', 'ANY NEW OR DIFFERENT EQUIPMENT?', 'select', { options: YES_NO_OPTIONS }),
      f('significantChanges', 'ANY SIGNIFICANT BUSINESS CHANGES?', 'select', { options: YES_NO_OPTIONS }),
      f('planUpdated', 'IF CHANGES, HAS THE PLAN BEEN UPDATED?', 'select', { options: YES_NO_OPTIONS }),
      f('pestSigns', 'ARE THERE SIGNS OF PESTS?', 'select', { options: YES_NO_OPTIONS }),
      f('maintenanceDone', 'HAVE MAINTENANCE TASKS BEEN DONE?', 'select', { options: YES_NO_OPTIONS }),
      f('otherCheck', 'OTHER: SPECIFY WHAT YOU WILL CHECK'),
      f('actions', 'ACTIONS NEEDED', 'textarea'),
      initials,
    ],
    summaryFields: ['checker', 'actions'],
  },
  TRAINING: {
    type: 'TRAINING',
    label: 'TRAINING RECORD',
    category: 'HEALTH_TRAINING',
    description: 'Staff food-safety training record.',
    fields: [
      f('staffName', 'STAFF NAME', 'text', { required: true }),
      f('jobTitle', 'STAFF JOB TITLE'),
      f('startDate', 'STAFF START DATE', 'date'),
      f('email', 'STAFF EMAIL'),
      f('phone', 'STAFF PHONE'),
      f('topic', 'TOPIC (PART OF THE PLAN COVERED)', 'textarea', { required: true }),
      f('trainerInitials', 'TRAINER INITIALS / SIGNATURE'),
      f('trainingDate', 'TRAINING DATE', 'date'),
      f('staffSignature', 'STAFF INITIALS / SIGNATURE'),
    ],
    summaryFields: ['staffName', 'topic'],
  },
  STAFF_SICKNESS: {
    type: 'STAFF_SICKNESS',
    label: 'STAFF SICKNESS',
    category: 'HEALTH_TRAINING',
    description: 'Staff illness, symptoms and return-to-work record.',
    fields: [
      f('staffName', 'NAME', 'text', { required: true }),
      f('symptoms', 'SYMPTOMS (OPTIONAL)'),
      f('dateSick', 'DATE THEY BECAME SICK', 'date'),
      f('dateReturned', 'DATE RETURNED TO WORK', 'date'),
      f('actionTaken', 'ACTION TAKEN (OPTIONAL)'),
      initials,
    ],
    summaryFields: ['staffName', 'symptoms', 'dateSick'],
  },
  FRIDGE_TEMP: {
    type: 'FRIDGE_TEMP',
    label: 'FRIDGE / CHILLER TEMPERATURE CHECK',
    category: 'TEMPERATURES',
    description: 'Daily fridge, chiller or freezer temperature (chilled <= 5\u00b0C, frozen <= -18\u00b0C).',
    fields: [
      f('fridgeName', 'FRIDGE / FREEZER', 'text', { required: true }),
      f('storageKind', 'TYPE', 'select', {
        required: true,
        options: [
          { value: 'CHILLED', label: 'FRIDGE / CHILLER' },
          { value: 'FREEZER', label: 'FREEZER' },
        ],
      }),
      f('temperatureC', 'TEMPERATURE', 'number', {
        required: true,
        unit: '\u00b0C',
        picker: 'temperature',
        min: 0,
        max: 10,
        step: 0.5,
        defaultValue: 4.5,
      }),
      initials,
    ],
    summaryFields: ['fridgeName', 'temperatureC'],
  },
  DELIVERY_NOTE: {
    type: 'DELIVERY_NOTE',
    label: 'TRUSTED SUPPLIER DELIVERY NOTE',
    category: 'DELIVERIES',
    description: 'Manual delivery record: supplier, food, batch/lot, storage type and temperature.',
    fields: [
      f('supplierName', 'SUPPLIER', 'text', { required: true }),
      f('foodType', 'TYPE OF FOOD', 'text', { required: true }),
      f('qty', 'QUANTITY'),
      f('batchLot', 'BATCH NUMBER / LOT ID (OPTIONAL)'),
      f('storageType', 'STORAGE TYPE', 'select', {
        options: [
          { value: 'AMBIENT', label: 'AMBIENT' },
          { value: 'CHILLED', label: 'CHILLED' },
          { value: 'FROZEN', label: 'FROZEN' },
        ],
      }),
      f('temperatureC', 'TEMPERATURE (IF APPLICABLE)', 'number', { unit: '\u00b0C' }),
      initials,
      f('note', 'NOTE', 'textarea'),
    ],
    summaryFields: ['supplierName', 'foodType', 'temperatureC'],
  },
  COOK_CHECK: {
    type: 'COOK_CHECK',
    label: 'COOKING CHECKS (POULTRY, MINCE, LIVER)',
    category: 'COOKING_COOLING',
    description: 'Cooking check / proof run / weekly batch check: 75\u00b0C for 30s, 70\u00b0C for 3 min or 65\u00b0C for 15 min.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('method', 'METHOD'),
      f('batch', 'BATCH'),
      f('tempC', 'INTERNAL TEMPERATURE AT THICKEST PART', 'number', { required: true, unit: '\u00b0C' }),
      f('holdMinutes', 'HOW LONG AT THIS TEMPERATURE (MINUTES)', 'number', { unit: 'MIN' }),
      initials,
    ],
    summaryFields: ['food', 'tempC', 'holdMinutes'],
  },
  REHEAT_CHECK: {
    type: 'REHEAT_CHECK',
    label: 'REHEATING CHECK',
    category: 'COOKING_COOLING',
    description: 'Reheating check / proof run / weekly batch check: internal temperature >= 75\u00b0C.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('method', 'METHOD'),
      f('batch', 'BATCH'),
      f('tempC', 'INTERNAL TEMPERATURE (COOLEST PART / MIDDLE)', 'number', { required: true, unit: '\u00b0C' }),
      initials,
    ],
    summaryFields: ['food', 'tempC'],
  },
  COOL_CHECK: {
    type: 'COOL_CHECK',
    label: 'COOLING CHECK',
    category: 'COOKING_COOLING',
    description: 'Cool 60\u00b0C -> 21\u00b0C in <= 2 h, then -> 5\u00b0C (sushi rice 15\u00b0C) in <= 4 h.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('method', 'METHOD'),
      f('batch', 'BATCH'),
      f('coolType', 'COOLING TYPE', 'select', {
        options: [
          { value: 'STANDARD', label: 'STANDARD (TO 5\u00b0C)' },
          { value: 'SUSHI_RICE', label: 'ACIDIFIED SUSHI RICE (TO 15\u00b0C)' },
        ],
      }),
      f('startTempC', 'START TEMPERATURE', 'number', { unit: '\u00b0C' }),
      f('startTime', 'START TIME', 'time'),
      f('secondTempC', 'SECOND TEMPERATURE CHECK', 'number', { unit: '\u00b0C' }),
      f('secondTime', 'SECOND TIME CHECK', 'time'),
      f('thirdTempC', 'THIRD TEMPERATURE CHECK', 'number', { unit: '\u00b0C' }),
      f('thirdTime', 'THIRD TIME CHECK', 'time'),
      initials,
    ],
    summaryFields: ['food', 'startTempC', 'secondTempC', 'thirdTempC'],
  },
  RICE_ACIDIFY_CHECK: {
    type: 'RICE_ACIDIFY_CHECK',
    label: 'ACIDIFYING RICE',
    category: 'SPECIALIST',
    description: 'Acidified sushi rice pH must be 3.0 - 4.3.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD ITEM', 'text', { required: true }),
      f('method', 'METHOD (RICE + VINEGAR AMOUNTS)'),
      f('batch', 'BATCH'),
      f('ph', 'pH OF RICE', 'number', { required: true }),
      initials,
    ],
    summaryFields: ['food', 'ph'],
  },
  WATER_ACTIVITY_CHECK: {
    type: 'WATER_ACTIVITY_CHECK',
    label: 'WATER ACTIVITY CHECK',
    category: 'COOKING_COOLING',
    description: 'Drying / water activity check: aw must be <= 0.85.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('method', 'METHOD OR RECIPE'),
      f('batch', 'BATCH'),
      f('startDate', 'START DATE', 'date'),
      f('finishDate', 'FINISH DATE', 'date'),
      f('weightBeforeG', 'WEIGHT BEFORE DRYING (G)', 'number', { unit: 'G' }),
      f('weightAfterG', 'WEIGHT AFTER DRYING (G)', 'number', { unit: 'G' }),
      f('weightLossG', 'WEIGHT LOSS (G)', 'number', { unit: 'G' }),
      f('percentLoss', '% WEIGHT LOSS', 'number', { unit: '%' }),
      f('awMeter', 'WATER ACTIVITY METER READING', 'number'),
      f('labAw', 'LAB WATER ACTIVITY RESULT', 'number'),
      initials,
    ],
    summaryFields: ['food', 'labAw', 'awMeter', 'percentLoss'],
  },
  ACID_CHECK: {
    type: 'ACID_CHECK',
    label: 'USING ACID TO CONTROL BUGS',
    category: 'COOKING_COOLING',
    description: 'Acidified food pH <= 4.6 (<= 3.6 kills most bugs; 3.0-4.6 unless cooked).',
    proofCapable: true,
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('method', 'METHOD OR RECIPE'),
      f('batch', 'BATCH'),
      f('dateStart', 'DATE START', 'date'),
      f('dateFinish', 'DATE FINISH', 'date'),
      f('phStart', 'pH START', 'number'),
      f('phFinish', 'pH FINISH', 'number', { required: true }),
      f('cooked', 'COOKED PRODUCT (pH 3.6 - 4.6 ALLOWED)', 'checkbox'),
      initials,
    ],
    summaryFields: ['food', 'phFinish'],
  },
  HOT_SMOKE_COOK_CHECK: {
    type: 'HOT_SMOKE_COOK_CHECK',
    label: 'HOT SMOKING TO COOK FOOD',
    category: 'COOKING_COOLING',
    description: 'Hot-smoking cook check: core temperature >= 75\u00b0C.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD', 'text', { required: true }),
      f('method', 'METHOD'),
      f('batch', 'BATCH'),
      f('smokeHouseTemp', 'SMOKE HOUSE / BOX AIR TEMPERATURE', 'number', { unit: '\u00b0C' }),
      f('coreTempC', 'CORE TEMPERATURE AT END OF COOKING', 'number', { required: true, unit: '\u00b0C' }),
      f('timeStarted', 'TIME COOKING STARTED', 'time'),
      f('timeFinished', 'TIME COOKING FINISHED', 'time'),
      f('moreCookingNeeded', 'WAS MORE COOKING TIME NEEDED?', 'select', { options: YES_NO_OPTIONS }),
      f('whatDone', 'IF YES, WHAT WAS DONE?'),
      initials,
    ],
    summaryFields: ['food', 'coreTempC'],
  },
  HOT_SMOKE_FLAVOUR_CHECK: {
    type: 'HOT_SMOKE_FLAVOUR_CHECK',
    label: 'HOT SMOKING TO IMPART FLAVOUR',
    category: 'COOKING_COOLING',
    description: 'Hot-smoking for flavour: time in smoker and smoke house temperature.',
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('batch', 'BATCH'),
      f('timeInSmoker', 'TIME IN SMOKER (HOURS AND MINUTES)'),
      f('smokeHouseTemp', 'SMOKE HOUSE TEMPERATURE', 'number', { unit: '\u00b0C' }),
      initials,
    ],
    summaryFields: ['food', 'timeInSmoker'],
  },
  TRANSPORT_TEMP_CHECK: {
    type: 'TRANSPORT_TEMP_CHECK',
    label: 'TRANSPORTED FOOD TEMPERATURE CHECK',
    category: 'TEMPERATURES',
    description: 'Transport check: <= 5\u00b0C or >= 60\u00b0C (only if out of temperature control over 4 h).',
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('temperatureC', 'TEMPERATURE', 'number', { required: true, unit: '\u00b0C' }),
      f('timeOut', 'TIME OUT OF TEMPERATURE CONTROL (OPTIONAL)'),
      initials,
    ],
    summaryFields: ['food', 'temperatureC'],
  },
  CLEANING_SCHEDULE: {
    type: 'CLEANING_SCHEDULE',
    label: 'CLEANING PLAN / SCHEDULE',
    category: 'CLEANING_MAINTENANCE',
    description: 'What is cleaned, how often, the method and who does it.',
    fields: [
      f('task', 'ITEM / AREA / CLEANING TASK', 'text', { required: true }),
      f('frequency', 'HOW OFTEN?'),
      f('method', 'CLEANING METHOD'),
      f('who', 'WHO DOES THE TASK?'),
      f('notes', 'NOTES'),
    ],
    summaryFields: ['task', 'frequency'],
  },
  CLEANING_TASK: {
    type: 'CLEANING_TASK',
    label: 'DAILY CLEANING TASK',
    category: 'CLEANING_MAINTENANCE',
    description: 'Daily cleaning task and who did it.',
    fields: [
      f('task', 'CLEANING TASK', 'text', { required: true }),
      f('doneBy', 'TASK DONE BY (INITIALS)'),
    ],
    summaryFields: ['task', 'doneBy'],
  },
  MAINTENANCE_CHECK: {
    type: 'MAINTENANCE_CHECK',
    label: 'EQUIPMENT & FACILITIES MAINTENANCE',
    category: 'CLEANING_MAINTENANCE',
    description: 'Equipment, facilities or water supply checked or repaired.',
    fields: [
      f('item', 'ITEM CHECKED / REPAIRED', 'text', { required: true }),
      f('frequency', 'HOW OFTEN IS IT CHECKED?'),
      f('who', 'WHO DOES THE CHECK / REPAIR?'),
      f('whatDone', 'WHAT WAS DONE?', 'textarea'),
      initials,
    ],
    summaryFields: ['item', 'whatDone'],
  },
  THERMOMETER_CALIBRATION: {
    type: 'THERMOMETER_CALIBRATION',
    label: 'THERMOMETER CHECK / CALIBRATION',
    category: 'CLEANING_MAINTENANCE',
    description: 'Iced water 0\u00b0C +/- 1\u00b0C and boiling water 100\u00b0C +/- 1\u00b0C.',
    fields: [
      f('thermometerId', 'THERMOMETER ID', 'text', { required: true }),
      f('icedTempC', 'TEMPERATURE IN ICED WATER', 'number', { unit: '\u00b0C' }),
      f('boilingTempC', 'TEMPERATURE IN BOILING WATER', 'number', { unit: '\u00b0C' }),
      f('actionTaken', 'ACTION TAKEN IF INACCURATE'),
      initials,
    ],
    summaryFields: ['thermometerId', 'icedTempC', 'boilingTempC'],
  },
  INCIDENT: {
    type: 'INCIDENT',
    label: 'WHEN SOMETHING GOES WRONG',
    category: 'INCIDENTS_COMPLAINTS',
    description: 'What went wrong, how it was fixed and how food was kept safe.',
    fields: [
      f('staffInvolved', 'STAFF INVOLVED'),
      f('responsible', 'PERSON RESPONSIBLE FOR FIXING'),
      f('whatWentWrong', 'WHAT WENT WRONG?', 'textarea', { required: true }),
      f('whatDidToFix', 'WHAT DID YOU DO TO FIX IT?', 'textarea'),
      f('whatToStop', 'WHAT DID YOU DO TO STOP IT HAPPENING AGAIN?', 'textarea'),
      f('howKeptSafe', 'HOW DID YOU KEEP FOOD SAFE?', 'textarea'),
    ],
    summaryFields: ['whatWentWrong', 'staffInvolved'],
  },
  COMPLAINT: {
    type: 'COMPLAINT',
    label: 'CUSTOMER COMPLAINT',
    category: 'INCIDENTS_COMPLAINTS',
    description: 'Customer complaint, cause and action taken.',
    fields: [
      f('customerName', 'CUSTOMER NAME AND CONTACT DETAILS'),
      f('purchaseDate', 'DATE AND TIME OF PURCHASE'),
      f('affectedFood', 'AFFECTED FOOD (BATCH / LOT NUMBER)'),
      f('complaint', 'COMPLAINT', 'textarea', { required: true }),
      f('cause', 'CAUSE OF THE PROBLEM', 'textarea'),
      f('actionTaken', 'ACTION TAKEN', 'textarea'),
      f('resolvedBy', 'MANAGED BY / RESOLVED BY'),
    ],
    summaryFields: ['complaint', 'customerName'],
  },
  TRACEABILITY: {
    type: 'TRACEABILITY',
    label: 'TRACEABILITY',
    category: 'SUPPLIERS_TRACEABILITY',
    description: 'Supplier, manufacturer, batch/lot and arrival details.',
    fields: [
      f('supplierName', 'SUPPLIER NAME AND CONTACT DETAILS'),
      f('manufacturer', 'MANUFACTURER NAME AND CONTACT DETAILS'),
      f('arrivalTempC', 'TEMPERATURE ON ARRIVAL', 'number', { unit: '\u00b0C' }),
      f('bestBefore', 'BEST BEFORE / USE BY DATES'),
      f('productType', 'PRODUCT TYPE'),
      f('brand', 'BRAND'),
      f('batchLot', 'BATCH / LOT INFORMATION'),
      f('otherInfo', 'OTHER INFORMATION', 'textarea'),
    ],
    summaryFields: ['productType', 'brand', 'batchLot'],
  },
  SELL_TO_BUSINESS: {
    type: 'SELL_TO_BUSINESS',
    label: 'SELLING FOOD TO OTHER BUSINESSES',
    category: 'SUPPLIERS_TRACEABILITY',
    description: 'Food supplied to another business.',
    fields: [
      f('business', 'BUSINESS SUPPLIED TO', 'text', { required: true }),
      f('contact', 'CONTACT DETAILS'),
      f('foodSupplied', 'FOOD SUPPLIED'),
      f('quantity', 'QUANTITY SUPPLIED'),
      f('dateSupplied', 'DATE SUPPLIED', 'date'),
      f('doneBy', 'TASK DONE BY (INITIALS)'),
    ],
    summaryFields: ['business', 'foodSupplied', 'quantity'],
  },
  SOUS_VIDE_CHECK: {
    type: 'SOUS_VIDE_CHECK',
    label: 'SOUS VIDE',
    category: 'SPECIALIST',
    description: 'Sous-vide proof run / batch check using the MPI internal temperature and holding-time table.',
    proofCapable: true,
    fields: [
      f('food', 'FOOD AND COOKING METHOD', 'text', { required: true }),
      f('foodType', 'FOOD TYPE', 'select', {
        required: true,
        options: [
          { value: 'RED_MEAT', label: 'RED MEAT (ALL MEATS EXCEPT POULTRY)' },
          { value: 'POULTRY', label: 'POULTRY (MIN 60\u00b0C)' },
          { value: 'COOK_CHILL', label: 'RED MEAT / POULTRY STORED > 2 DAYS (MIN 60\u00b0C)' },
        ],
      }),
      f('equipment', 'EQUIPMENT USED (WATER BATH LOADING)'),
      f('waterBathTempC', 'WATER BATH TEMPERATURE BEFORE FOOD ADDED', 'number', { unit: '\u00b0C' }),
      f('startTime', 'TIME FOOD REACHED TEMPERATURE', 'time'),
      f('timeToReachMin', 'TIME TO REACH INTERNAL TEMPERATURE (MINUTES)', 'number', { unit: 'MIN' }),
      f('internalStartTempC', 'INTERNAL TEMPERATURE AT START OF HOLDING', 'number', { unit: '\u00b0C' }),
      f('holdingTimeMin', 'LENGTH OF HOLDING TIME (MINUTES)', 'number', { unit: 'MIN' }),
      f('internalEndTempC', 'INTERNAL TEMPERATURE AT END OF HOLDING', 'number', { unit: '\u00b0C' }),
      f('coolingTime', 'COOLING TIME (IF COOLED FOR LATER SERVICE)'),
      f('servedImmediately', 'SERVED IMMEDIATELY', 'checkbox'),
      f('chilledStorage', 'CHILLED STORAGE', 'checkbox'),
      initials,
    ],
    summaryFields: ['food', 'internalEndTempC', 'holdingTimeMin'],
  },
  ROAST_DUCK_CHECK: {
    type: 'ROAST_DUCK_CHECK',
    label: 'DRYING CHINESE STYLE ROAST DUCK',
    category: 'SPECIALIST',
    description: 'Drying check: core temperature must not exceed 25\u00b0C.',
    proofCapable: true,
    fields: [
      f('batch', 'BATCH', 'text', { required: true }),
      f('method', 'METHOD / COOKING DETAILS'),
      f('timeStarted', 'TIME STARTED DRYING', 'time'),
      f('timeFinished', 'TIME DRYING FINISHED', 'time'),
      f('coreTempC', 'CORE TEMPERATURE', 'number', { required: true, unit: '\u00b0C' }),
      f('actionTaken', 'ACTION TAKEN IF OVER 25\u00b0C'),
      initials,
    ],
    summaryFields: ['batch', 'coreTempC'],
  },
  DONER_CHECK: {
    type: 'DONER_CHECK',
    label: 'MAKING DONER KEBABS - BATCH CHECK',
    category: 'SPECIALIST',
    description: 'Doner cooking check: temperature and time at temperature.',
    proofCapable: true,
    fields: [
      f('foodType', 'FOOD TYPE', 'text', { required: true }),
      f('batch', 'BATCH'),
      f('cookedTempC', 'TEMPERATURE FOOD IS COOKED TO', 'number', { required: true, unit: '\u00b0C' }),
      f('timeAtTemp', 'TIME AT THIS TEMPERATURE (MINUTES)', 'number', { unit: 'MIN' }),
      initials,
    ],
    summaryFields: ['foodType', 'cookedTempC'],
  },
  PEST_CHECK: {
    type: 'PEST_CHECK',
    label: 'PEST CHECK',
    category: 'CLEANING_MAINTENANCE',
    description: 'Premises pest check.',
    fields: [
      f('area', 'AREA', 'text', { required: true }),
      f('signsFound', 'SIGNS OF PESTS FOUND', 'checkbox'),
      f('actionTaken', 'ACTION TAKEN', 'textarea'),
      initials,
    ],
    summaryFields: ['area', 'actionTaken'],
  },
  WATER_TEST: {
    type: 'WATER_TEST',
    label: 'WATER TEST',
    category: 'SPECIALIST',
    description: 'Water supply test or check.',
    fields: [
      f('supplier', 'WATER SUPPLIER / SITE'),
      f('result', 'RESULT', 'textarea'),
      f('notes', 'NOTES'),
      initials,
    ],
    summaryFields: ['supplier', 'result'],
  },
  RECALL: {
    type: 'RECALL',
    label: 'RECALL',
    category: 'INCIDENTS_COMPLAINTS',
    description: 'Recalled food product record.',
    fields: [
      f('product', 'PRODUCT', 'text', { required: true }),
      f('batch', 'BATCH / LOT'),
      f('supplier', 'SUPPLIER'),
      f('dateRecalled', 'DATE RECALLED', 'date'),
      f('actionTaken', 'ACTION TAKEN', 'textarea'),
      initials,
    ],
    summaryFields: ['product', 'batch', 'actionTaken'],
  },
  ALLERGEN_CHECK: {
    type: 'ALLERGEN_CHECK',
    label: 'ALLERGENS IN YOUR FOOD',
    category: 'SUPPLIERS_TRACEABILITY',
    description: 'Food, ingredients and allergens (keep up to date when recipes change).',
    fields: [
      f('food', 'FOOD / DISH', 'text', { required: true }),
      f('ingredients', 'INGREDIENTS', 'textarea'),
      f('allergens', 'ALLERGENS'),
      f('notes', 'NOTES', 'textarea'),
    ],
    summaryFields: ['food', 'allergens'],
  },
  BILTONG_WEIGHT_LOSS_SETUP: {
    type: 'BILTONG_WEIGHT_LOSS_SETUP',
    label: 'BILTONG - SETTING UP % WEIGHT LOSS METHOD',
    category: 'SPECIALIST',
    description: 'Calibration samples: weights, % weight loss and laboratory aw result (aw <= 0.85).',
    fields: [
      f('biltongNumber', 'BILTONG NUMBER', 'number', { required: true }),
      f('thickness', 'BILTONG THICKNESS'),
      f('weightAfterSlicingG', 'WEIGHT AFTER SLICING (G)', 'number', { unit: 'G' }),
      f('weightAfterDryingG', 'WEIGHT AFTER DRYING (G)', 'number', { unit: 'G' }),
      f('weightLossG', 'WEIGHT LOSS (G)', 'number', { unit: 'G' }),
      f('percentLoss', '% WEIGHT LOSS', 'number', { unit: '%' }),
      f('labAw', 'LABORATORY aw TEST RESULT', 'number', { required: true }),
      f('actionTaken', 'ACTION TAKEN IF aw NOT BELOW 0.85', 'textarea'),
    ],
    summaryFields: ['biltongNumber', 'labAw'],
  },
  BILTONG_BATCH: {
    type: 'BILTONG_BATCH',
    label: 'BILTONG BATCH RECORD',
    category: 'SPECIALIST',
    description: 'Biltong batch preparation, drying and aw confirmation (aw <= 0.85).',
    proofCapable: true,
    fields: [
      f('batchId', 'BATCH ID', 'text', { required: true }),
      f('product', 'PRODUCT'),
      f('preparedAt', 'DATE AND TIME BATCH PREPARED'),
      f('readyAt', 'DATE AND TIME READY FOR SALE'),
      f('meatCuts', 'MEAT CUTS / APPROVED ABATTOIR CONFIRMED'),
      f('salt', 'SALT'),
      f('vinegar', 'VINEGAR'),
      f('additives', 'ALLOWED ADDITIVES'),
      f('sugar', 'SUGAR'),
      f('herbs', 'OTHER HERBS AND SPICES'),
      f('marinadeChillerTempC', 'CHILLER TEMPERATURE READING', 'number', { unit: '\u00b0C' }),
      f('dryStart', 'DATE AND TIME HUNG IN DRYER'),
      f('dryerTempC', 'DRYER ROOM / CABINET TEMPERATURE', 'number', { unit: '\u00b0C' }),
      f('dryFinish', 'DATE AND TIME REMOVED FROM DRYER'),
      f('aw', 'WATER ACTIVITY (aw)', 'number'),
      f('actionTaken', 'ACTION TAKEN IF aw NOT BELOW 0.85', 'textarea'),
      initials,
    ],
    summaryFields: ['batchId', 'product', 'aw'],
  },
}

export const RECORD_TYPE_LABELS: Record<FoodSafetyRecordType, string> = Object.fromEntries(
  FOOD_SAFETY_RECORD_TYPES.map((type) => [type, RECORD_TYPE_DEFS[type].label]),
) as Record<FoodSafetyRecordType, string>

export function recordTypeDef(type: FoodSafetyRecordType): RecordTypeDef {
  return RECORD_TYPE_DEFS[type]
}

export function recordTypeLabel(type: string): string {
  return isFoodSafetyRecordType(type) ? RECORD_TYPE_DEFS[type].label : type
}

export function recordCategoryForType(type: FoodSafetyRecordType): RecordCategoryId {
  return RECORD_TYPE_DEFS[type].category
}

export function typesInCategory(category: RecordCategoryId): FoodSafetyRecordType[] {
  return FOOD_SAFETY_RECORD_TYPES.filter((type) => RECORD_TYPE_DEFS[type].category === category)
}

export function recordTypesByCategory(): { id: RecordCategoryId; label: string; types: FoodSafetyRecordType[] }[] {
  return RECORD_CATEGORIES.map((category) => ({
    ...category,
    types: typesInCategory(category.id),
  }))
}

/** Worker allow-listed types grouped by category, empty categories dropped. */
export function workerRecordTypesByCategory(): { id: RecordCategoryId; label: string; types: FoodSafetyRecordType[] }[] {
  return recordTypesByCategory()
    .map((category) => ({
      ...category,
      types: category.types.filter((type) => isWorkerFoodSafetyRecordType(type)),
    }))
    .filter((category) => category.types.length > 0)
}

// ─── Value helpers ───────────────────────────────────────────────────────────

export function isFoodSafetyDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function isFoodSafetyTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/,/g, '').replace(/[^0-9.\-]/g, '')
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function dataNum(data: Record<string, unknown>, key: string): number | null {
  return toNumber(data[key])
}

function earliestMinutes(value: unknown): number | null {
  if (!isFoodSafetyTime(value)) return null
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}

function minutesBetween(start: string, end: string): number | null {
  const a = earliestMinutes(start)
  const b = earliestMinutes(end)
  if (a == null || b == null) return null
  let delta = b - a
  if (delta < 0) delta += 24 * 60
  return delta
}

// ─── Critical-limit evaluators ───────────────────────────────────────────────

export function evaluateFridgeTemp(
  storageKind: string | null | undefined,
  temperatureC: number | null | undefined,
): FoodSafetyVerdict {
  if (temperatureC == null) return 'NA'
  const kind = String(storageKind ?? 'CHILLED').toUpperCase()
  if (kind === 'FREEZER') return temperatureC <= -18 ? 'PASS' : 'FAIL'
  return temperatureC <= 5 ? 'PASS' : 'FAIL'
}

/** Cook 75°C for 30 s (0.5 min), 70°C for 3 min, or 65°C for 15 min. */
export function evaluateCook(tempC: number | null | undefined, holdMinutes?: number | null): FoodSafetyVerdict {
  if (tempC == null) return 'NA'
  if (tempC < 65) return 'FAIL'
  const hold = holdMinutes ?? null
  if (tempC >= 75) {
    if (hold == null) return 'PASS'
    return hold >= 0.5 ? 'PASS' : 'FAIL'
  }
  if (hold == null) return 'NA'
  if (tempC >= 70 && hold >= 3) return 'PASS'
  if (tempC >= 65 && hold >= 15) return 'PASS'
  return 'FAIL'
}

export function evaluateReheat(tempC: number | null | undefined): FoodSafetyVerdict {
  if (tempC == null) return 'NA'
  return tempC >= 75 ? 'PASS' : 'FAIL'
}

export interface CoolCheckData {
  coolType?: unknown
  startTempC?: unknown
  startTime?: unknown
  secondTempC?: unknown
  secondTime?: unknown
  thirdTempC?: unknown
  thirdTime?: unknown
}

/**
 * Cooling rules: 60°C -> 21°C in <= 2 h, then -> 5°C (acidified sushi rice
 * 15°C) in a further <= 4 h.
 */
export function evaluateCool(data: CoolCheckData): FoodSafetyVerdict {
  const sushi = String(data.coolType ?? '').toUpperCase() === 'SUSHI_RICE'
  const target = sushi ? 15 : 5
  const secondTemp = toNumber(data.secondTempC)
  const thirdTemp = toNumber(data.thirdTempC)
  const startTemp = toNumber(data.startTempC)
  const temps = [startTemp, secondTemp, thirdTemp].filter((v): v is number => v != null)
  const hasTimes = isFoodSafetyTime(data.startTime) && (isFoodSafetyTime(data.secondTime) || isFoodSafetyTime(data.thirdTime))
  if (temps.length === 0 && !hasTimes) return 'NA'

  let sawReading = false
  if (secondTemp != null) {
    sawReading = true
    if (secondTemp > 21) return 'FAIL'
  }
  if (thirdTemp != null) {
    sawReading = true
    if (thirdTemp > target) return 'FAIL'
  }
  const startToSecond = isFoodSafetyTime(data.startTime) && isFoodSafetyTime(data.secondTime)
    ? minutesBetween(String(data.startTime), String(data.secondTime))
    : null
  if (startToSecond != null) {
    sawReading = true
    if (startToSecond > 120) return 'FAIL'
  }
  const startToThird = isFoodSafetyTime(data.startTime) && isFoodSafetyTime(data.thirdTime)
    ? minutesBetween(String(data.startTime), String(data.thirdTime))
    : null
  if (startToThird != null) {
    sawReading = true
    if (startToThird > 360) return 'FAIL'
  }
  const secondToThird = isFoodSafetyTime(data.secondTime) && isFoodSafetyTime(data.thirdTime)
    ? minutesBetween(String(data.secondTime), String(data.thirdTime))
    : null
  if (secondToThird != null) {
    sawReading = true
    if (secondToThird > 240) return 'FAIL'
  }
  return sawReading ? 'PASS' : 'NA'
}

export function evaluateRicePh(ph: number | null | undefined): FoodSafetyVerdict {
  if (ph == null) return 'NA'
  return ph >= 3.0 && ph <= 4.3 ? 'PASS' : 'FAIL'
}

export function evaluateWaterActivity(aw: number | null | undefined): FoodSafetyVerdict {
  if (aw == null) return 'NA'
  return aw <= 0.85 ? 'PASS' : 'FAIL'
}

/**
 * Acidified food: harmful bugs cannot grow at pH <= 4.6 and most are killed
 * below 3.6; below 3.0 is too acidic. A cooked product may sit 3.6 - 4.6.
 */
export function evaluateAcidPh(ph: number | null | undefined, cooked?: unknown): FoodSafetyVerdict {
  if (ph == null) return 'NA'
  if (ph < 3.0 || ph > 4.6) return 'FAIL'
  if (ph <= 3.6) return 'PASS'
  const isCooked = cooked === true || cooked === 'true' || cooked === 'YES'
  return isCooked ? 'PASS' : 'FAIL'
}

export function evaluateDuckTemp(tempC: number | null | undefined): FoodSafetyVerdict {
  if (tempC == null) return 'NA'
  return tempC <= 25 ? 'PASS' : 'FAIL'
}

export function evaluateTransportTemp(tempC: number | null | undefined): FoodSafetyVerdict {
  if (tempC == null) return 'NA'
  return tempC <= 5 || tempC >= 60 ? 'PASS' : 'FAIL'
}

export function evaluateDeliveryNoteTemp(
  storageType: string | null | undefined,
  tempC: number | null | undefined,
): FoodSafetyVerdict {
  if (tempC == null) return 'NA'
  const kind = String(storageType ?? '').toUpperCase()
  if (kind === 'CHILLED') return tempC <= 5 ? 'PASS' : 'FAIL'
  if (kind === 'FROZEN') return tempC <= -18 ? 'PASS' : 'FAIL'
  return 'NA'
}

export function evaluateCalibration(
  icedTempC: number | null | undefined,
  boilingTempC: number | null | undefined,
): FoodSafetyVerdict {
  if (icedTempC == null && boilingTempC == null) return 'NA'
  if (icedTempC != null && (icedTempC < -1 || icedTempC > 1)) return 'FAIL'
  if (boilingTempC != null && (boilingTempC < 99 || boilingTempC > 101)) return 'FAIL'
  return 'PASS'
}

export function evaluatePest(signsFound: unknown): FoodSafetyVerdict {
  if (typeof signsFound !== 'boolean') return 'NA'
  return signsFound ? 'FAIL' : 'PASS'
}

export type SousVideFoodType = 'RED_MEAT' | 'POULTRY' | 'COOK_CHILL'

// MPI SSS "Internal temperature and holding times" table (minutes). Values
// above 67°C continue conservatively to instant at 75°C.
const SOUS_VIDE_TABLE: Record<SousVideFoodType, Record<number, number>> = {
  RED_MEAT: { 55: 420, 56: 296, 57: 208, 58: 147, 59: 104, 60: 73, 61: 52, 62: 36, 63: 26, 64: 18, 65: 13, 66: 9, 67: 7, 68: 5, 69: 4, 70: 3, 71: 2, 72: 2, 73: 1, 74: 1 },
  POULTRY: { 60: 56, 61: 40, 62: 29, 63: 21, 64: 15, 65: 11, 66: 8, 67: 6, 68: 5, 69: 4, 70: 3, 71: 2, 72: 2, 73: 1, 74: 1 },
  COOK_CHILL: { 60: 91, 61: 63, 62: 44, 63: 30, 64: 21, 65: 15, 66: 10, 67: 7, 68: 5, 69: 4, 70: 3, 71: 2, 72: 2, 73: 1, 74: 1 },
}

export function sousVideMinTemp(foodType: SousVideFoodType): number {
  return foodType === 'RED_MEAT' ? 55 : 60
}

export function sousVideRequiredMinutes(tempC: number, foodType: SousVideFoodType): number {
  if (tempC >= 75) return 0.5
  const table = SOUS_VIDE_TABLE[foodType]
  const key = Math.floor(tempC)
  for (let t = key; t >= sousVideMinTemp(foodType); t -= 1) {
    if (table[t] != null) return table[t]
  }
  return Number.POSITIVE_INFINITY
}

export function evaluateSousVide(
  foodType: string | null | undefined,
  tempC: number | null | undefined,
  holdingMinutes: number | null | undefined,
): FoodSafetyVerdict {
  if (tempC == null || holdingMinutes == null) return 'NA'
  const raw = String(foodType ?? 'RED_MEAT').toUpperCase()
  const kind: SousVideFoodType = raw === 'POULTRY' ? 'POULTRY' : raw === 'COOK_CHILL' ? 'COOK_CHILL' : 'RED_MEAT'
  if (tempC < sousVideMinTemp(kind)) return 'FAIL'
  return holdingMinutes >= sousVideRequiredMinutes(tempC, kind) ? 'PASS' : 'FAIL'
}

function evaluateChecklist(data: Record<string, unknown>, keys: string[]): FoodSafetyVerdict {
  const values = keys
    .map((key) => data[key])
    .filter((value): value is boolean => typeof value === 'boolean')
  if (values.length === 0) return 'NA'
  return values.every(Boolean) ? 'PASS' : 'FAIL'
}

/** The single verdict brain — types without a limit return NA. */
export function evaluateRecordVerdict(
  type: FoodSafetyRecordType,
  data: Record<string, unknown> | null | undefined,
): FoodSafetyVerdict {
  const d = data && typeof data === 'object' ? data : {}
  switch (type) {
    case 'OPENING_CHECK':
      return evaluateChecklist(d, ['staffWell', 'prepAreasClean', 'fridgesChecked'])
    case 'CLOSING_CHECK':
      return evaluateChecklist(d, ['foodProtected', 'foodTempOk', 'pastUseByDiscarded', 'cleaningDone', 'rubbishRemoved'])
    case 'FRIDGE_TEMP':
      return evaluateFridgeTemp(String(d.storageKind ?? 'CHILLED'), dataNum(d, 'temperatureC'))
    case 'DELIVERY_NOTE':
      return evaluateDeliveryNoteTemp(String(d.storageType ?? ''), dataNum(d, 'temperatureC'))
    case 'COOK_CHECK':
      return evaluateCook(dataNum(d, 'tempC'), dataNum(d, 'holdMinutes'))
    case 'REHEAT_CHECK':
      return evaluateReheat(dataNum(d, 'tempC'))
    case 'COOL_CHECK':
      return evaluateCool(d)
    case 'RICE_ACIDIFY_CHECK':
      return evaluateRicePh(dataNum(d, 'ph'))
    case 'WATER_ACTIVITY_CHECK':
      return evaluateWaterActivity(dataNum(d, 'labAw') ?? dataNum(d, 'awMeter'))
    case 'ACID_CHECK':
      return evaluateAcidPh(dataNum(d, 'phFinish') ?? dataNum(d, 'phStart'), d.cooked)
    case 'HOT_SMOKE_COOK_CHECK':
      return evaluateReheat(dataNum(d, 'coreTempC'))
    case 'TRANSPORT_TEMP_CHECK':
      return evaluateTransportTemp(dataNum(d, 'temperatureC'))
    case 'THERMOMETER_CALIBRATION':
      return evaluateCalibration(dataNum(d, 'icedTempC'), dataNum(d, 'boilingTempC'))
    case 'SOUS_VIDE_CHECK':
      return evaluateSousVide(
        String(d.foodType ?? ''),
        dataNum(d, 'internalEndTempC') ?? dataNum(d, 'internalStartTempC'),
        dataNum(d, 'holdingTimeMin'),
      )
    case 'ROAST_DUCK_CHECK':
      return evaluateDuckTemp(dataNum(d, 'coreTempC'))
    case 'DONER_CHECK':
      return evaluateCook(dataNum(d, 'cookedTempC'), dataNum(d, 'timeAtTemp'))
    case 'PEST_CHECK':
      return evaluatePest(d.signsFound)
    case 'BILTONG_WEIGHT_LOSS_SETUP':
    case 'BILTONG_BATCH':
      return evaluateWaterActivity(dataNum(d, 'labAw') ?? dataNum(d, 'aw'))
    default:
      return 'NA'
  }
}

// ─── Alert severity (#409) ───────────────────────────────────────────────────

export type RecordAlertSeverity = 'WARNING' | 'CRITICAL'

/**
 * Severity for a FAIL record's RECORD_FAIL alert, computed from the saved data
 * at alert time (nothing extra is stored on the record). CRITICAL only when the
 * failing reading is past the danger limit; anything else — including PASS/NA
 * and missing or unparseable data — is WARNING. Mirrors deliveryAlertSeverity.
 */
export function recordAlertSeverity(
  type: FoodSafetyRecordType,
  data: Record<string, unknown> | null | undefined,
): RecordAlertSeverity {
  if (evaluateRecordVerdict(type, data) !== 'FAIL') return 'WARNING'
  const d = data && typeof data === 'object' ? data : {}
  switch (type) {
    case 'FRIDGE_TEMP': {
      const tempC = dataNum(d, 'temperatureC')
      if (tempC == null) return 'WARNING'
      const kind = String(d.storageKind ?? 'CHILLED').toUpperCase()
      if (kind === 'FREEZER') return tempC > -12 || tempC < -30 ? 'CRITICAL' : 'WARNING'
      return tempC > 10 ? 'CRITICAL' : 'WARNING'
    }
    case 'COOK_CHECK': {
      const tempC = dataNum(d, 'tempC')
      return tempC != null && tempC < 60 ? 'CRITICAL' : 'WARNING'
    }
    case 'DONER_CHECK': {
      const tempC = dataNum(d, 'cookedTempC')
      return tempC != null && tempC < 60 ? 'CRITICAL' : 'WARNING'
    }
    case 'REHEAT_CHECK': {
      const tempC = dataNum(d, 'tempC')
      return tempC != null && tempC < 60 ? 'CRITICAL' : 'WARNING'
    }
    case 'HOT_SMOKE_COOK_CHECK': {
      const tempC = dataNum(d, 'coreTempC')
      return tempC != null && tempC < 60 ? 'CRITICAL' : 'WARNING'
    }
    case 'SOUS_VIDE_CHECK': {
      const tempC = dataNum(d, 'internalEndTempC') ?? dataNum(d, 'internalStartTempC')
      if (tempC == null) return 'WARNING'
      const raw = String(d.foodType ?? 'RED_MEAT').toUpperCase()
      const foodType: SousVideFoodType = raw === 'POULTRY' ? 'POULTRY' : raw === 'COOK_CHILL' ? 'COOK_CHILL' : 'RED_MEAT'
      return tempC < sousVideMinTemp(foodType) ? 'CRITICAL' : 'WARNING'
    }
    case 'DELIVERY_NOTE': {
      const tempC = dataNum(d, 'temperatureC')
      if (tempC == null) return 'WARNING'
      const kind = String(d.storageType ?? '').toUpperCase()
      if (kind === 'FROZEN' && tempC > 0) return 'CRITICAL'
      if (kind === 'CHILLED' && tempC > 10) return 'CRITICAL'
      return 'WARNING'
    }
    case 'THERMOMETER_CALIBRATION':
      return 'CRITICAL'
    default:
      return 'WARNING'
  }
}

// ─── Normalisation ───────────────────────────────────────────────────────────

export function normalizeRecordData(
  type: FoodSafetyRecordType,
  raw: unknown,
): Record<string, unknown> {
  const def = RECORD_TYPE_DEFS[type]
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: Record<string, unknown> = {}
  for (const field of def.fields) {
    const value = source[field.key]
    if (value === undefined || value === null) continue
    switch (field.kind) {
      case 'checkbox':
        out[field.key] = value === true || value === 'true' || value === 'YES' || value === 1 || value === '1'
        break
      case 'number': {
        const n = toNumber(value)
        if (n != null) out[field.key] = n
        break
      }
      default: {
        const text = String(value).trim()
        if (text) out[field.key] = text.slice(0, field.kind === 'textarea' ? 4000 : 500)
      }
    }
  }
  return out
}

export function formatRecordFieldValue(field: RecordFieldDef, value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (field.kind === 'checkbox') return value === true || value === 'true' || value === 'YES' ? 'YES' : 'NO'
  if (field.kind === 'select') {
    const option = field.options?.find((o) => o.value === String(value))
    if (option) return option.label
  }
  if (field.kind === 'number') {
    const n = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(n)) return `${n}${field.unit ?? ''}`
  }
  return String(value)
}

/** Non-empty catalogue fields for a record (used by the report). */
export function recordFieldEntries(
  type: FoodSafetyRecordType,
  data: Record<string, unknown> | null | undefined,
): { key: string; label: string; value: string }[] {
  const def = RECORD_TYPE_DEFS[type]
  const source = data && typeof data === 'object' ? data : {}
  const entries: { key: string; label: string; value: string }[] = []
  for (const field of def.fields) {
    if (!(field.key in source)) continue
    const value = formatRecordFieldValue(field, source[field.key])
    if (!value) continue
    if (field.kind === 'checkbox' && source[field.key] !== true && source[field.key] !== 'true') continue
    entries.push({ key: field.key, label: field.label, value })
  }
  return entries
}

export function buildRecordSummary(
  type: FoodSafetyRecordType,
  data: Record<string, unknown> | null | undefined,
): string {
  const def = RECORD_TYPE_DEFS[type]
  const source = data && typeof data === 'object' ? data : {}
  const keys = def.summaryFields?.length ? def.summaryFields : def.fields.slice(0, 2).map((field) => field.key)
  const parts: string[] = []
  for (const key of keys) {
    const field = def.fields.find((fd) => fd.key === key)
    if (!field) continue
    const raw = source[key]
    if (raw === undefined || raw === null || raw === '') continue
    if (field.kind === 'checkbox' && raw !== true && raw !== 'true') continue
    const formatted = formatRecordFieldValue(field, raw)
    if (formatted) parts.push(formatted)
  }
  if (parts.length === 0) {
    for (const field of def.fields) {
      const raw = source[field.key]
      if (raw === undefined || raw === null || raw === '') continue
      if (field.kind === 'checkbox' && raw !== true && raw !== 'true') continue
      const formatted = formatRecordFieldValue(field, raw)
      if (formatted) { parts.push(formatted); break }
    }
  }
  return parts.join(' · ').slice(0, 300)
}

function pickTemperature(data: Record<string, unknown>): number | null {
  for (const key of ['temperatureC', 'tempC', 'coreTempC', 'cookedTempC', 'internalEndTempC', 'internalStartTempC', 'thirdTempC', 'secondTempC', 'startTempC']) {
    const n = toNumber(data[key])
    if (n != null) return n
  }
  return null
}

export interface FoodSafetyRecordInput {
  type?: unknown
  recordDate?: unknown
  recordTime?: unknown
  title?: unknown
  summary?: unknown
  notes?: unknown
  isProof?: unknown
  data?: unknown
  methodId?: unknown
  supplierId?: unknown
  deliveryId?: unknown
  staffId?: unknown
  menuItemId?: unknown
  inventoryItemId?: unknown
  recordedById?: unknown
  recordedByName?: unknown
}

export interface FoodSafetyRecordValues {
  type: FoodSafetyRecordType
  recordDate: string
  recordTime: string | null
  title: string
  summary: string
  result: FoodSafetyVerdict
  isProof: boolean
  notes: string | null
  data: Record<string, unknown>
  methodId: string | null
  supplierId: string | null
  deliveryId: string | null
  staffId: string | null
  menuItemId: string | null
  inventoryItemId: string | null
  recordedById: string | null
  recordedByName: string | null
  temperatureC: number | null
}

export type RecordValidation =
  | { ok: true; value: FoodSafetyRecordValues }
  | { ok: false; error: string }

function optId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function optText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export function normaliseRecordInput(
  input: FoodSafetyRecordInput,
  options: { defaultDate?: string } = {},
): RecordValidation {
  const rawType = typeof input.type === 'string' ? input.type.trim().toUpperCase() : ''
  if (!isFoodSafetyRecordType(rawType)) return { ok: false, error: 'CHOOSE A RECORD TYPE' }
  const type = rawType
  const def = RECORD_TYPE_DEFS[type]

  const rawDate = typeof input.recordDate === 'string' ? input.recordDate.trim() : ''
  const recordDate = rawDate || options.defaultDate || ''
  if (!isFoodSafetyDayKey(recordDate)) return { ok: false, error: 'CHOOSE A RECORD DATE' }

  let recordTime: string | null = null
  const rawTime = typeof input.recordTime === 'string' ? input.recordTime.trim() : ''
  if (rawTime) {
    if (!isFoodSafetyTime(rawTime)) return { ok: false, error: 'THE TIME IS NOT VALID (USE HH:mm)' }
    recordTime = rawTime
  }

  const data = normalizeRecordData(type, input.data)
  const result = evaluateRecordVerdict(type, data)
  const derivedSummary = buildRecordSummary(type, data)
  const title = optText(input.title, 200)?.toUpperCase() ?? def.label
  const summary = optText(input.summary, 400) ?? derivedSummary
  const notes = optText(input.notes, 4000)
  const rawProofless = input.isProof === true || input.isProof === 'true'
  const dataProof = (input.data && typeof input.data === 'object'
    ? (input.data as Record<string, unknown>).isProof
    : undefined)
  const isProof = def.proofCapable ? (rawProofless || dataProof === true || dataProof === 'true') : false

  return {
    ok: true,
    value: {
      type,
      recordDate,
      recordTime,
      title,
      summary,
      result,
      isProof,
      notes,
      data,
      methodId: optId(input.methodId),
      supplierId: optId(input.supplierId),
      deliveryId: optId(input.deliveryId),
      staffId: optId(input.staffId),
      menuItemId: optId(input.menuItemId),
      inventoryItemId: optId(input.inventoryItemId),
      recordedById: optId(input.recordedById),
      recordedByName: optText(input.recordedByName, 120)?.toUpperCase() ?? null,
      temperatureC: pickTemperature(data),
    },
  }
}

/** A record that a verifier would want to look at right away. */
export function recordNeedsAttention(record: { result: string; type: string }): boolean {
  if (record.result === 'FAIL') return true
  return ['INCIDENT', 'COMPLAINT', 'RECALL'].includes(record.type)
}

// ─── Filters ─────────────────────────────────────────────────────────────────

export interface FoodSafetyRecordFilters {
  category?: RecordCategoryId
  type?: FoodSafetyRecordType
  from?: string
  to?: string
  methodId?: string
  result?: FoodSafetyVerdict
}

export interface RecordFilterSource {
  get(key: string): string | null | undefined
}

export function parseRecordFilters(params: RecordFilterSource): FoodSafetyRecordFilters {
  const filters: FoodSafetyRecordFilters = {}
  const category = (params.get('category') ?? '').trim().toUpperCase()
  if (isRecordCategory(category)) filters.category = category
  const type = (params.get('type') ?? '').trim().toUpperCase()
  if (isFoodSafetyRecordType(type)) filters.type = type
  const from = (params.get('from') ?? '').trim()
  if (isFoodSafetyDayKey(from)) filters.from = from
  const to = (params.get('to') ?? '').trim()
  if (isFoodSafetyDayKey(to)) filters.to = to
  const methodId = (params.get('methodId') ?? '').trim()
  if (methodId) filters.methodId = methodId
  const result = (params.get('result') ?? '').trim().toUpperCase()
  if (result === 'PASS' || result === 'FAIL' || result === 'NA') filters.result = result
  return filters
}

export interface FilterableRecord {
  type: string
  recordDate: string
  result: string
  methodId?: string | null
}

export function filterRecordRows<T extends FilterableRecord>(rows: readonly T[], filters: FoodSafetyRecordFilters): T[] {
  const allowedTypes = filters.category ? new Set(typesInCategory(filters.category)) : null
  return rows.filter((row) => {
    if (allowedTypes && !allowedTypes.has(row.type as FoodSafetyRecordType)) return false
    if (filters.type && row.type !== filters.type) return false
    if (filters.from && row.recordDate < filters.from) return false
    if (filters.to && row.recordDate > filters.to) return false
    if (filters.methodId && row.methodId !== filters.methodId) return false
    if (filters.result && row.result !== filters.result) return false
    return true
  })
}

export function verdictLabel(verdict: string): string {
  return verdict === 'PASS' || verdict === 'FAIL' ? verdict : '—'
}
