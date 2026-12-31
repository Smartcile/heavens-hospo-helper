// Granular access-control registry — the single source of truth for the
// permission tree (AREA → SUB-AREA → FUNCTION). Pure and Prisma-free: the DB
// stores leaf keys verbatim (`StaffPermission.permissionKey`), and this file
// drives the grant editor UI, the AdminNav gating and the server guard.
//
// Rules enforced here (see `registryErrors`):
//  - every sub-area's FIRST function is `view` — granting any other function
//    of a sub-area implies its `view` (enforced by `completeGrantSet`)
//  - keys are unique across the whole tree
//  - presets reference only known keys

export interface PermissionFunction {
  key: string
  label: string
}

export interface PermissionSubArea {
  key: string
  label: string
  functions: PermissionFunction[]
}

export interface PermissionArea {
  key: string
  label: string
  subAreas: PermissionSubArea[]
}

export function keyFor(area: string, subArea: string, fn: string): string {
  return `${area}.${subArea}.${fn}`
}

export const PERMISSION_TREE: PermissionArea[] = [
  {
    key: 'dashboard',
    label: 'DASHBOARD',
    subAreas: [
      {
        key: 'overview',
        label: 'OVERVIEW',
        functions: [
          { key: 'view', label: 'VIEW' },
          // Venue-level settings the dashboard area owns: location + the weather
          // rule set (#234). Masters the venue-settings write, mirroring the
          // existing "settings are ungated" behaviour for unrestricted managers.
          { key: 'edit', label: 'EDIT VENUE SETTINGS' },
        ],
      },
    ],
  },
  {
    key: 'calendar',
    label: 'CALENDAR',
    subAreas: [
      {
        key: 'calendar',
        label: 'CALENDAR',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT SHIFTS & TIME OFF' },
          // A separate function so a restricted manager can edit the roster
          // without being able to post a venue-wide notification (#269).
          { key: 'notify', label: 'POST CALENDAR NOTIFICATIONS' },
        ],
      },
    ],
  },
  {
    key: 'ops',
    label: 'OPS HUB',
    subAreas: [
      {
        key: 'recipes',
        label: 'RECIPES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'woolink', label: 'LINK TO WOO' },
        ],
      },
      {
        key: 'menus',
        label: 'MENUS & CATEGORIES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'woosync', label: 'WOO CATEGORY SYNC' },
        ],
      },
      {
        key: 'services',
        label: 'SERVICES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
        ],
      },
      {
        key: 'inventory',
        label: 'INVENTORY',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'duplicate', label: 'DUPLICATE' },
          { key: 'restore', label: 'RESTORE DELETED' },
          // Supplier ordering-portal logins (#679). System-only: OWNER gets it
          // via allPermissionKeys(), full managers do NOT inherit it.
          { key: 'credentials', label: 'SUPPLIER ORDERING CREDENTIALS' },
        ],
      },
      {
        key: 'stocktake',
        label: 'STOCKTAKE',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'review', label: 'REVIEW' },
          { key: 'signoff', label: 'SIGN-OFF' },
        ],
      },
      {
        key: 'purchasing',
        label: 'PURCHASING',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'approve', label: 'APPROVE / ACKNOWLEDGE' },
        ],
      },
      {
        // Supplier-document automation (#231). VIEW = jobs, runs, change sets
        // and audit. CREATE = job definitions + saving an import preview as a
        // change set. RUN and APPROVE exist for the later capture/apply
        // phases and are deliberately not used by the Phase A routes.
        key: 'automation',
        label: 'AUTOMATION',
        functions: [
          { key: 'view', label: 'VIEW JOBS & CHANGE SETS' },
          { key: 'create', label: 'CREATE / EDIT JOBS' },
          { key: 'run', label: 'RUN PLANS & APPLY' },
          { key: 'approve', label: 'APPROVE CHANGE SETS' },
        ],
      },
    ],
  },
  {
    key: 'bookings',
    label: 'BOOKINGS',
    subAreas: [
      {
        key: 'bookings',
        label: 'BOOKINGS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'status', label: 'CHANGE STATUS' },
          { key: 'delete', label: 'DELETE' },
          { key: 'restore', label: 'RECOVER DELETED' },
          { key: 'override', label: 'OVERRIDE ROOM OCCUPANCY' },
        ],
      },
    ],
  },
  {
    key: 'orders',
    label: 'ORDERS',
    subAreas: [
      {
        key: 'orders',
        label: 'ORDERS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE MANUAL ORDER' },
          { key: 'edit', label: 'EDIT' },
          { key: 'status', label: 'CHANGE STATUS' },
          { key: 'delete', label: 'DELETE' },
          { key: 'preorder', label: 'EDIT PRE-ORDERS' },
        ],
      },
    ],
  },
  {
    key: 'customers',
    label: 'CUSTOMERS',
    subAreas: [
      {
        key: 'customers',
        label: 'CUSTOMERS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT' },
        ],
      },
    ],
  },
  {
    key: 'events',
    label: 'EVENTS / BEO',
    subAreas: [
      {
        key: 'events',
        label: 'EVENTS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'blocks', label: 'BUILD BLOCKS' },
          { key: 'share', label: 'CUSTOMER LINK' },
          { key: 'requests', label: 'REVIEW REQUESTS' },
        ],
      },
      {
        key: 'templates',
        label: 'TEMPLATES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
        ],
      },
    ],
  },
  {
    key: 'team',
    label: 'TEAM & PAY',
    subAreas: [
      {
        key: 'staff',
        label: 'STAFF',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'purge', label: 'PERMANENTLY DELETE STAFF' },
          { key: 'access', label: 'ACCESS CONTROLS' },
          // Dedicated staff directory contact-data key (#665). Read requires
          // contacts; writing contact/emergency fields requires contacts AND
          // edit. team.staff.view alone never exposes contact details.
          { key: 'contacts', label: 'VIEW & EDIT CONTACT DETAILS' },
        ],
      },
      {
        key: 'roster',
        label: 'ROSTER',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT' },
          { key: 'publish', label: 'PUBLISH / DRAFT' },
          { key: 'print', label: 'PRINT / EXPORT' },
          { key: 'approve', label: 'CONFIRM CLAIMS (FIND STAFF)' },
        ],
      },
      {
        key: 'availability',
        label: 'AVAILABILITY',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT / OVERRIDE' },
          { key: 'approve', label: 'CONFIRM / APPROVE' },
        ],
      },
      {
        // Manager meetings (#269 Phase 2/3). The page is gated by view; every
        // write (meeting, minutes, attendance, action, template) is manage. The
        // metric groups inside a meeting stay gated by their own area grants.
        key: 'meetings',
        label: 'MEETINGS',
        functions: [
          { key: 'view', label: 'VIEW MEETINGS & METRICS' },
          { key: 'manage', label: 'CREATE / EDIT / COMPLETE' },
        ],
      },
      {
        key: 'clocks',
        label: 'CLOCKS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'approve', label: 'APPROVE / REJECT' },
          { key: 'manual', label: 'ADD / EDIT CLOCKS' },
          { key: 'transfer', label: 'TRANSFER BETWEEN VENUES' },
        ],
      },
      {
        key: 'payroll',
        label: 'PAYROLL',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'close', label: 'CLOSE PERIOD' },
          { key: 'markpaid', label: 'MARK PAID' },
          { key: 'export', label: 'EXPORT' },
          // #453: see and toggle staff pay that is marked "hide pay". Never
          // implied by an unrestricted MANAGER — checked by a dedicated helper.
          { key: 'viewhidden', label: 'VIEW HIDDEN PAY' },
        ],
      },
      {
        key: 'breaches',
        label: 'BREACH NOTICES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'review', label: 'WAIVE / DECLINE / MARK PAID' },
        ],
      },
      {
        key: 'staffbreaches',
        label: 'STAFF BREACHES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'RECORD A BREACH' },
          { key: 'resolve', label: 'RESOLVE / REOPEN / DELETE' },
        ],
      },
      {
        // Staff licence / certificate register (#341). Certificate PDFs are
        // manager-only: view grants the register, calendar lane, dashboard
        // count and the private PDF; edit grants the catalogue and records.
        key: 'licences',
        label: 'LICENCES',
        functions: [
          { key: 'view', label: 'VIEW THE LICENCE REGISTER' },
          { key: 'edit', label: 'ADD / EDIT / DELETE LICENCES & TYPES' },
        ],
      },
    ],
  },
  {
    key: 'execution',
    label: 'DAILY TASKS',
    subAreas: [
      {
        key: 'tasks',
        label: 'TASKS & CHECKLISTS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'archive', label: 'ARCHIVE' },
        ],
      },
      {
        key: 'review',
        label: 'REVIEW',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'signoff', label: 'SIGN-OFF' },
        ],
      },
      {
        key: 'followups',
        label: 'FOLLOW-UPS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'resolve', label: 'RESOLVE / SIGN-OFF' },
        ],
      },
    ],
  },
  {
    key: 'training',
    label: 'TRAINING',
    subAreas: [
      {
        key: 'playbook',
        label: 'PLAYBOOK',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'publish', label: 'PUBLISH' },
          { key: 'assign', label: 'ASSIGN / SIGN-OFF' },
        ],
      },
      {
        key: 'pathways',
        label: 'PATHWAYS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
        ],
      },
    ],
  },
  {
    key: 'compliance',
    label: 'COMPLIANCE',
    subAreas: [
      {
        key: 'tasks',
        label: 'H&S TASKS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'archive', label: 'ARCHIVE' },
        ],
      },
      {
        key: 'deliveries',
        label: 'DELIVERIES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
        ],
      },
      {
        key: 'alerts',
        label: 'ALERTS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'raise', label: 'RAISE MANUAL' },
          { key: 'resolve', label: 'RESOLVE' },
        ],
      },
      {
        // NZ MPI SSS food-safety records, proven methods, reports and the
        // food-safety import (#398). Supplier certificates stay on the
        // inventory grants because they live with the supplier.
        key: 'records',
        label: 'FOOD SAFETY RECORDS',
        functions: [
          { key: 'view', label: 'VIEW RECORDS, METHODS & REPORTS' },
          { key: 'create', label: 'CREATE RECORDS, METHODS & IMPORT' },
          { key: 'edit', label: 'EDIT RECORDS, METHODS & MPI LOOKUP' },
          { key: 'delete', label: 'DELETE RECORDS' },
        ],
      },
    ],
  },
  {
    key: 'performance',
    label: 'PERFORMANCE',
    subAreas: [
      {
        key: 'budget',
        label: 'BUDGET',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT' },
        ],
      },
      {
        key: 'reports',
        label: 'REPORTS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'export', label: 'EXPORT' },
        ],
      },
      {
        key: 'parking',
        label: 'PARKING',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'export', label: 'EXPORT' },
        ],
      },
      {
        key: 'giftcards',
        label: 'GIFT CARDS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'issue', label: 'ISSUE' },
          { key: 'redeem', label: 'REDEEM / VOID' },
        ],
      },
      {
        key: 'tips',
        label: 'TIPS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'create', label: 'CREATE PERIOD' },
          { key: 'edit', label: 'EDIT' },
          { key: 'delete', label: 'DELETE' },
          { key: 'approve', label: 'APPROVE SHARES' },
          { key: 'issue', label: 'ISSUE PAYOUTS' },
        ],
      },
    ],
  },
  {
    // Customer feedback inbox, imports and reports (#536). VIEW opens the
    // inbox/detail/reports; TRIAGE covers status/risk/assignee/notes/follow-ups
    // and confirming links; IMPORT covers CSV imports; RESPOND covers logging
    // a response posted elsewhere (the app never posts publicly).
    key: 'feedback',
    label: 'FEEDBACK',
    subAreas: [
      {
        key: 'inbox',
        label: 'FEEDBACK INBOX',
        functions: [
          { key: 'view', label: 'VIEW INBOX & REPORTS' },
          { key: 'triage', label: 'TRIAGE, FLAGS, NOTES & LINKS' },
          { key: 'import', label: 'IMPORT CSV' },
          { key: 'respond', label: 'LOG RESPONSES' },
        ],
      },
      {
        // Review request follow-ups (#537). VIEW covers templates, history,
        // progress and opt-out lists; MANAGE covers template CRUD, creating /
        // sending requests and opt-out CRUD. Voucher actions also require the
        // existing performance.giftcards.view / .issue keys.
        key: 'requests',
        label: 'REVIEW REQUESTS',
        functions: [
          { key: 'view', label: 'VIEW TEMPLATES, HISTORY & PROGRESS' },
          { key: 'manage', label: 'MANAGE TEMPLATES, SEND & OPT-OUTS' },
        ],
      },
    ],
  },
  {
    key: 'floorplans',
    label: 'FLOOR PLANS',
    subAreas: [
      {
        key: 'plans',
        label: 'PLANS',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'edit', label: 'EDIT' },
        ],
      },
    ],
  },
  {
    key: 'notices',
    label: 'NOTICES',
    subAreas: [
      {
        key: 'notices',
        label: 'NOTICES',
        functions: [
          { key: 'view', label: 'VIEW' },
          { key: 'post', label: 'POST' },
          { key: 'delete', label: 'DELETE' },
        ],
      },
    ],
  },
  {
    // Install-wide / system surfaces that used to be hardcoded ADMIN-only
    // checks. OWNER is seeded with every key; any custom role can be granted
    // these explicitly.
    key: 'settings',
    label: 'SETTINGS',
    subAreas: [
      {
        key: 'system',
        label: 'SYSTEM',
        functions: [
          { key: 'view', label: 'VIEW SYSTEM SETTINGS' },
          { key: 'manage', label: 'MANAGE VENUES, DEMO & SEED' },
        ],
      },
      {
        key: 'backups',
        label: 'BACKUPS',
        functions: [
          { key: 'view', label: 'VIEW & DOWNLOAD BACKUPS' },
          { key: 'manage', label: 'RUN, RESTORE & SCHEDULE BACKUPS' },
        ],
      },
      {
        key: 'files',
        label: 'FILES & MEDIA',
        functions: [
          { key: 'view', label: 'BROWSE FILES & MEDIA' },
          { key: 'manage', label: 'DELETE FILES & EDIT ANNOTATIONS' },
        ],
      },
      {
        key: 'updates',
        label: 'RELEASE UPDATES',
        functions: [{ key: 'view', label: 'VIEW RELEASE UPDATES' }],
      },
      {
        key: 'integrations',
        label: 'INTEGRATIONS',
        functions: [
          { key: 'view', label: 'VIEW INTEGRATIONS & PARKING' },
          { key: 'manage', label: 'MANAGE FTP, IVVY, PARKING & INTEGRATIONS' },
        ],
      },
      {
        key: 'sharing',
        label: 'VENUE SHARING',
        functions: [
          { key: 'view', label: 'VIEW VENUE SHARING' },
          { key: 'manage', label: 'MANAGE VENUE SHARING' },
        ],
      },
      {
        key: 'holidays',
        label: 'PUBLIC HOLIDAYS',
        functions: [
          { key: 'view', label: 'VIEW PUBLIC HOLIDAYS' },
          { key: 'manage', label: 'MANAGE NATIONAL & VENUE HOLIDAYS' },
        ],
      },
    ],
  },
]

export interface PermissionPreset {
  key: string
  label: string
  keys: string[]
}

export const PERMISSION_PRESETS: PermissionPreset[] = [
  { key: 'owner', label: 'OWNER — FULL ACCESS', keys: allPermissionKeys() },
  {
    key: 'bar',
    label: 'BAR MANAGER',
    keys: [
      keyFor('events', 'events', 'view'),
      keyFor('ops', 'recipes', 'view'),
      keyFor('ops', 'menus', 'view'),
      keyFor('ops', 'services', 'view'),
      keyFor('ops', 'services', 'edit'),
      keyFor('ops', 'inventory', 'view'),
      keyFor('ops', 'inventory', 'create'),
      keyFor('ops', 'inventory', 'edit'),
      keyFor('ops', 'stocktake', 'view'),
      keyFor('ops', 'stocktake', 'create'),
      keyFor('ops', 'purchasing', 'view'),
      keyFor('bookings', 'bookings', 'view'),
      keyFor('bookings', 'bookings', 'create'),
      keyFor('bookings', 'bookings', 'edit'),
      keyFor('bookings', 'bookings', 'status'),
      keyFor('orders', 'orders', 'view'),
      keyFor('customers', 'customers', 'view'),
      keyFor('team', 'roster', 'view'),
      keyFor('team', 'roster', 'edit'),
      keyFor('team', 'roster', 'approve'),
      keyFor('team', 'clocks', 'view'),
      keyFor('team', 'clocks', 'approve'),
      keyFor('team', 'availability', 'view'),
      keyFor('team', 'availability', 'edit'),
      keyFor('team', 'availability', 'approve'),
      keyFor('team', 'breaches', 'view'),
      keyFor('team', 'staffbreaches', 'view'),
      keyFor('team', 'staffbreaches', 'create'),
      keyFor('compliance', 'tasks', 'view'),
      keyFor('compliance', 'alerts', 'view'),
      keyFor('compliance', 'records', 'view'),
      keyFor('floorplans', 'plans', 'view'),
      keyFor('notices', 'notices', 'view'),
      keyFor('notices', 'notices', 'post'),
    ],
  },
  {
    key: 'kitchen',
    label: 'KITCHEN MANAGER',
    keys: [
      keyFor('events', 'events', 'view'),
      keyFor('ops', 'recipes', 'view'),
      keyFor('ops', 'recipes', 'create'),
      keyFor('ops', 'recipes', 'edit'),
      keyFor('ops', 'inventory', 'view'),
      keyFor('ops', 'inventory', 'create'),
      keyFor('ops', 'inventory', 'edit'),
      keyFor('ops', 'stocktake', 'view'),
      keyFor('ops', 'stocktake', 'create'),
      keyFor('ops', 'stocktake', 'review'),
      keyFor('ops', 'stocktake', 'signoff'),
      keyFor('ops', 'purchasing', 'view'),
      keyFor('ops', 'purchasing', 'edit'),
      keyFor('orders', 'orders', 'view'),
      keyFor('orders', 'orders', 'status'),
      keyFor('team', 'clocks', 'view'),
      keyFor('team', 'breaches', 'view'),
      keyFor('team', 'staffbreaches', 'view'),
      keyFor('team', 'staffbreaches', 'create'),
      keyFor('team', 'licences', 'view'),
      keyFor('team', 'licences', 'edit'),
      keyFor('compliance', 'tasks', 'view'),
      keyFor('compliance', 'tasks', 'create'),
      keyFor('compliance', 'tasks', 'edit'),
      keyFor('compliance', 'deliveries', 'view'),
      keyFor('compliance', 'deliveries', 'create'),
      keyFor('compliance', 'alerts', 'view'),
      keyFor('compliance', 'alerts', 'resolve'),
      keyFor('compliance', 'records', 'view'),
      keyFor('compliance', 'records', 'create'),
      keyFor('compliance', 'records', 'edit'),
      keyFor('floorplans', 'plans', 'view'),
      keyFor('notices', 'notices', 'view'),
    ],
  },
  {
    key: 'foh',
    label: 'FOH MANAGER',
    keys: [
      keyFor('events', 'events', 'view'),
      keyFor('events', 'events', 'create'),
      keyFor('events', 'events', 'edit'),
      keyFor('events', 'events', 'blocks'),
      keyFor('events', 'events', 'requests'),
      keyFor('events', 'templates', 'view'),
      keyFor('bookings', 'bookings', 'view'),
      keyFor('bookings', 'bookings', 'create'),
      keyFor('bookings', 'bookings', 'edit'),
      keyFor('bookings', 'bookings', 'status'),
      keyFor('orders', 'orders', 'view'),
      keyFor('orders', 'orders', 'create'),
      keyFor('orders', 'orders', 'edit'),
      keyFor('orders', 'orders', 'status'),
      keyFor('customers', 'customers', 'view'),
      keyFor('customers', 'customers', 'edit'),
      keyFor('team', 'roster', 'view'),
      keyFor('team', 'roster', 'edit'),
      keyFor('team', 'roster', 'approve'),
      keyFor('team', 'clocks', 'view'),
      keyFor('team', 'availability', 'view'),
      keyFor('team', 'availability', 'edit'),
      keyFor('team', 'availability', 'approve'),
      keyFor('team', 'breaches', 'view'),
      keyFor('team', 'breaches', 'review'),
      keyFor('team', 'staffbreaches', 'view'),
      keyFor('team', 'staffbreaches', 'create'),
      keyFor('team', 'licences', 'view'),
      keyFor('team', 'licences', 'edit'),
      keyFor('compliance', 'records', 'view'),
      keyFor('floorplans', 'plans', 'view'),
      keyFor('performance', 'tips', 'view'),
      keyFor('performance', 'tips', 'create'),
      keyFor('performance', 'tips', 'edit'),
      keyFor('performance', 'tips', 'approve'),
      keyFor('performance', 'tips', 'issue'),
      keyFor('notices', 'notices', 'view'),
      keyFor('notices', 'notices', 'post'),
    ],
  },
  {
    key: 'hs',
    label: 'H&S OFFICER',
    keys: [
      keyFor('compliance', 'tasks', 'view'),
      keyFor('compliance', 'tasks', 'create'),
      keyFor('compliance', 'tasks', 'edit'),
      keyFor('compliance', 'deliveries', 'view'),
      keyFor('compliance', 'deliveries', 'create'),
      keyFor('compliance', 'deliveries', 'edit'),
      keyFor('compliance', 'alerts', 'view'),
      keyFor('compliance', 'alerts', 'raise'),
      keyFor('compliance', 'alerts', 'resolve'),
      keyFor('compliance', 'records', 'view'),
      keyFor('compliance', 'records', 'create'),
      keyFor('compliance', 'records', 'edit'),
      keyFor('compliance', 'records', 'delete'),
      keyFor('team', 'licences', 'view'),
      keyFor('ops', 'inventory', 'view'),
      keyFor('notices', 'notices', 'view'),
    ],
  },
]

/** Every leaf key in the tree, in order. */
export function allPermissionKeys(): string[] {
  const keys: string[] = []
  for (const area of PERMISSION_TREE) {
    for (const sub of area.subAreas) {
      for (const fn of sub.functions) {
        keys.push(keyFor(area.key, sub.key, fn.key))
      }
    }
  }
  return keys
}

/** True when the key is a sub-area's `view` function. */
export function isViewKey(key: string): boolean {
  return key.endsWith('.view')
}

/** The AREA key a permission key belongs to (e.g. `bookings.create` → `bookings`). */
export function areaKeyOfPermissionKey(key: string): string | null {
  const area = PERMISSION_TREE.find((a) => key.startsWith(`${a.key}.`))
  return area ? area.key : null
}

/** All keys of a given area (used for nav gating). */
export function keysForArea(areaKey: string): string[] {
  return allPermissionKeys().filter((k) => k.startsWith(`${areaKey}.`))
}

/**
 * Adds the implied `view` keys: any granted function of a sub-area brings its
 * sub-area's `view` along. Granting nothing is allowed (empty set = nothing).
 * Unknown keys are dropped.
 */
export function completeGrantSet(keys: string[]): string[] {
  const known = new Set(allPermissionKeys())
  const result = new Set<string>()
  for (const key of keys) {
    if (!known.has(key)) continue
    result.add(key)
    if (!isViewKey(key)) {
      const viewKey = `${key.slice(0, key.lastIndexOf('.'))}.view`
      if (known.has(viewKey)) result.add(viewKey)
    }
  }
  return [...result]
}

/** Returns human-readable problems with the registry (empty = healthy). */
export function registryErrors(): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  const known = new Set(allPermissionKeys())
  for (const area of PERMISSION_TREE) {
    for (const sub of area.subAreas) {
      if (sub.functions[0]?.key !== 'view') {
        errors.push(`${area.key}.${sub.key}: first function must be 'view'`)
      }
      for (const fn of sub.functions) {
        const key = keyFor(area.key, sub.key, fn.key)
        if (seen.has(key)) errors.push(`duplicate key: ${key}`)
        seen.add(key)
      }
    }
  }
  for (const preset of PERMISSION_PRESETS) {
    if (preset.keys.length === 0) errors.push(`preset ${preset.key}: empty`)
    for (const key of preset.keys) {
      if (!known.has(key)) errors.push(`preset ${preset.key}: unknown key ${key}`)
    }
  }
  return errors
}
