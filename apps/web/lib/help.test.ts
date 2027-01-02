import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  groupHelpArticles,
  helpContentHash,
  helpVisibleTo,
  searchHelpArticles,
  visibleHelpArticles,
  HELP_REQUIRED_SLUGS,
} from '@/lib/help'
import { sanitiseHelpRichText } from '@/lib/rich-text'
import { HELP_ARTICLES } from '../content/help/articles'

const sample = [
  { slug: 'a', title: 'ALPHA', summary: 'first', category: 'START', audience: 'EVERYONE' as const, sortOrder: 10, bodyHtml: '<p>HELLO</p>' },
  { slug: 'b', title: 'BETA', summary: null, category: 'ADMIN', audience: 'ADMIN' as const, sortOrder: 20, bodyHtml: '<p>SECRET</p>' },
  { slug: 'c', title: 'GAMMA', summary: null, category: 'WORK', audience: 'WORKER' as const, sortOrder: 30, bodyHtml: '<p>TASKS</p>' },
]

describe('help visibility', () => {
  it('shows EVERYONE to both viewers and scopes ADMIN/WORKER', () => {
    expect(helpVisibleTo('EVERYONE', 'ADMIN')).toBe(true)
    expect(helpVisibleTo('EVERYONE', 'WORKER')).toBe(true)
    expect(helpVisibleTo('ADMIN', 'ADMIN')).toBe(true)
    expect(helpVisibleTo('ADMIN', 'WORKER')).toBe(false)
    expect(helpVisibleTo('WORKER', 'WORKER')).toBe(true)
    expect(helpVisibleTo('WORKER', 'ADMIN')).toBe(false)
  })

  it('filters and sorts by sortOrder', () => {
    expect(visibleHelpArticles(sample, 'ADMIN').map((a) => a.slug)).toEqual(['a', 'b'])
    expect(visibleHelpArticles(sample, 'WORKER').map((a) => a.slug)).toEqual(['a', 'c'])
  })
})

describe('grouping and search', () => {
  it('groups by category in category sort order', () => {
    expect(groupHelpArticles(sample).map((g) => g.category)).toEqual(['START', 'ADMIN', 'WORK'])
  })

  it('searches title, summary and body text', () => {
    expect(searchHelpArticles(sample, 'hello').map((a) => a.slug)).toEqual(['a'])
    expect(searchHelpArticles(sample, 'first').map((a) => a.slug)).toEqual(['a'])
    expect(searchHelpArticles(sample, 'TASKS').map((a) => a.slug)).toEqual(['c'])
    expect(searchHelpArticles(sample, '   ')).toHaveLength(3)
  })
})

describe('content hash', () => {
  it('is stable and changes with content', () => {
    const base = { ...sample[0] }
    const hash = helpContentHash(base)
    expect(helpContentHash({ ...base })).toBe(hash)
    expect(helpContentHash({ ...base, bodyHtml: '<p>CHANGED</p>' })).not.toBe(hash)
  })
})

describe('content pack', () => {
  it('contains every required feature article with unique slugs', () => {
    const slugs = HELP_ARTICLES.map((a) => a.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    for (const slug of HELP_REQUIRED_SLUGS) expect(slugs).toContain(slug)
  })

  it('has a title, category and body for every article', () => {
    for (const article of HELP_ARTICLES) {
      expect(article.title.trim().length).toBeGreaterThan(0)
      expect(article.category.trim().length).toBeGreaterThan(0)
      expect(article.bodyHtml.length).toBeGreaterThan(20)
    }
  })

  it('documents worker access profiles and the new-permission review prompt (#450)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'worker-access-profiles')
    expect(article?.audience).toBe('ADMIN')
    expect(article?.bodyHtml).toContain('WORKER PROFILES')
    expect(article?.bodyHtml).toContain('MARK REVIEWED')
    expect(article?.bodyHtml).toContain('There is no ADMIN bypass')
    const workerArticle = HELP_ARTICLES.find((a) => a.slug === 'worker-app')
    expect(workerArticle?.bodyHtml).toContain('Worker access profile')
  })

  it('documents MPI recalls matching and register lookup diagnostics (#410)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'mpi-recalls-register')
    expect(article?.audience).toBe('EVERYONE')
    expect(article?.bodyHtml).toContain('RECALL WATCH')
    expect(article?.bodyHtml).toContain('LOW CONFIDENCE')
    expect(article?.bodyHtml).toContain('NO RESULTS')
    expect(article?.bodyHtml).toContain('Diagnostics')
    const records = HELP_ARTICLES.find((a) => a.slug === 'food-safety-records')
    expect(records?.bodyHtml).toContain('LOW CONFIDENCE')
    expect(records?.bodyHtml).toContain('changed layout')
  })

  it('documents the locked-days pop-up instead of UNLOCK SERIES (#264)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'team-roster-availability')
    expect(article?.bodyHtml).toContain('LOCKED NOW')
    expect(article?.bodyHtml).toContain('UNLOCK SELECTED')
    expect(article?.bodyHtml).not.toContain('UNLOCK SERIES')
  })

  it('documents sectioned quick-pick presets and audiences (#249)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'team-roster-availability')
    expect(article?.bodyHtml).toContain('QUICK PICK PRESETS')
    expect(article?.bodyHtml).toContain('RESET TO DEFAULTS')
    expect(article?.bodyHtml).toContain('WORKER')
    expect(article?.bodyHtml).toContain('ADMIN')
  })

  it('documents gift-card guides and SwiftPOS mapping/discovery (#568)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'gift-cards-admin')
    expect(article?.audience).toBe('ADMIN')
    expect(article?.bodyHtml).toContain('GIFT CARD GUIDES')
    expect(article?.bodyHtml).toContain('WOOCOMMERCE')
    expect(article?.bodyHtml).toContain('SAVE LINK')
    expect(article?.bodyHtml).toContain('IMPORT FINALISER NAMES')
    expect(article?.bodyHtml).toContain('SAVED (NOT IN SWIFTPOS LIST)')
    expect(article?.bodyHtml).toContain('SWIFT POS MISSING CARDS')
    expect(article?.bodyHtml).toContain('SELECT ALL CREATABLE')
  })

  it('documents the current Team & pay tab set', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'team-roster-availability')
    expect(article?.bodyHtml).toContain('eight tabs')
    for (const label of [
      'STAFF',
      'ROSTER',
      'MEETINGS',
      'AVAILABILITY',
      'CLOCKS',
      'BREACHES',
      'STAFF BREACHES',
      'PAYROLL',
    ]) {
      expect(article?.bodyHtml).toContain(label)
    }
    expect(article?.bodyHtml).not.toContain('five tabs')
  })

  it('names the meetings hub by its real nav label', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'meetings')
    expect(article?.bodyHtml).toContain('ROSTER &amp; PAY')
    expect(article?.bodyHtml).not.toContain('Team &amp; pay')
  })

  it('documents copyable guide templates and the TEMPLATES index (#664)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'tasks-guides')
    expect(article?.bodyHtml).toContain('MARK AS TEMPLATE')
    expect(article?.bodyHtml).toContain('TEMPLATES')
    expect(article?.bodyHtml).toContain('{{venue.name}}')
    expect(article?.bodyHtml).toContain('{{item_qty}}')
    expect(article?.bodyHtml).toContain('COPY SUBJECT')
    expect(article?.bodyHtml).toContain('COPY BODY')
  })

  it('documents the product model, flowchart and setup flow (#670)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'product-model')
    expect(article?.title).toBe('PRODUCT MODEL & SETUP')
    expect(article?.category).toBe('OPS')
    expect(article?.audience).toBe('ADMIN')
    expect(article?.sortOrder).toBe(95)
    const image = article?.bodyHtml.match(/<img\b[^>]*src="\/help\/product-model-flowchart\.png"[^>]*>/)?.[0] ?? ''
    expect(image).toMatch(/\balt="[^"]+"/)
    for (const term of ['PURCHASED', 'MADE', 'SOLD', 'SERVING OPTIONS', 'PRODUCTS']) {
      expect(article?.bodyHtml).toContain(term)
    }
    for (const slug of ['inventory', 'ops-menu', 'menu-training', 'settings']) {
      const referenced = HELP_ARTICLES.find((a) => a.slug === slug)
      expect(referenced?.bodyHtml, `${slug} links to PRODUCT MODEL & SETUP`).toContain('PRODUCT MODEL &amp; SETUP')
    }
  })

  it('includes every product model setup screenshot in the article (#670)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'product-model')
    expect(article).toBeTruthy()
    const expected = [
      'product-model-flowchart.png',
      'product-model-products-page.png',
      'product-model-serving-options.png',
      'product-model-made-stock.png',
      'product-model-modifiers.png',
      'product-model-swiftpos-create.png',
    ]
    for (const file of expected) {
      expect(article?.bodyHtml).toContain(`<img src="/help/${file}" alt="`)
      expect(existsSync(join(process.cwd(), 'public', 'help', file)), `missing public/help/${file}`).toBe(true)
    }
  })

  it('documents the keg collection tally and pickups (#662)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'inventory')
    expect(article?.bodyHtml).toContain('Kegs &amp; collections')
    expect(article?.bodyHtml).toContain('KEGS')
    expect(article?.bodyHtml).toContain('KEG TALLY')
    expect(article?.bodyHtml).toContain('BOOK PICKUP')
    expect(article?.bodyHtml).toContain('MANAGE PARTNERS')
    expect(article?.bodyHtml).toContain('Akarana Collection')
    expect(article?.bodyHtml).toContain('COPY SUBJECT')
    expect(article?.bodyHtml).toContain('COPY BODY')
    expect(article?.bodyHtml).toContain('OPEN IN MAIL')
  })

  it('documents the SwiftPOS import serves (#667)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'settings')
    expect(article?.bodyHtml).toContain('RECIPE creates a MADE serve')
    expect(article?.bodyHtml).toContain('STOCK and RETAIL create the stock item')
    expect(article?.bodyHtml).not.toContain('STOCK creates no serve')
  })

  it('documents the supplier portal link (#681)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'settings')
    expect(article?.bodyHtml).toContain('Supplier portal link')
    expect(article?.bodyHtml).toContain('SUPPLIER PORTAL')
    expect(article?.bodyHtml).toContain('/s/&lt;token&gt;')
    expect(article?.bodyHtml).toContain('GENERATE LINK')
    expect(article?.bodyHtml).toContain('PREVIEW')
  })

  it('documents the sales report actual-vs-budget comparison (#625)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'sales-reports')
    expect(article?.audience).toBe('ADMIN')
    expect(article?.bodyHtml).toContain('BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION')
    expect(article?.bodyHtml).toContain('NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.')
    expect(article?.bodyHtml).toContain('ZERO BUDGET FOR THIS RANGE — NO ACHIEVED % TO COMPARE.')
    expect(article?.bodyHtml).toContain('Closed days')
  })

  it('documents shared closed days across budget, tasks, calendar and roster (#706)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'closed-days')
    expect(article).toBeTruthy()
    expect(article?.title).toBe('CLOSED DAYS')
    expect(article?.audience).toBe('EVERYONE')
    for (const text of [
      'MARK DAY CLOSED',
      'AFFECT ROSTER',
      'CLOSED — TASKS NOT REQUIRED TODAY',
      'VENUE CLOSED — ROSTER AFFECTED',
      'REOPEN DAY',
      'Existing budget closed days',
      'no separate closed-days permission key',
    ]) {
      expect(article?.bodyHtml).toContain(text)
    }
  })

  it('uses lists, not tables, in every body (the sanitiser drops table tags)', () => {
    for (const article of HELP_ARTICLES) {
      expect(article.bodyHtml).not.toMatch(/<table|<thead|<td/i)
    }
  })

  it('survives the help sanitiser unchanged (allowlisted tags and attributes only)', () => {
    for (const article of HELP_ARTICLES) {
      expect(sanitiseHelpRichText(article.bodyHtml)).toBe(article.bodyHtml)
    }
  })

  it('references only shipped help screenshots with descriptive alt text (#412)', () => {
    let imageCount = 0
    for (const article of HELP_ARTICLES) {
      const tags = article.bodyHtml.match(/<img\b[^>]*>/g) ?? []
      for (const tag of tags) {
        imageCount += 1
        const src = /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? ''
        const alt = /\balt="([^"]*)"/.exec(tag)?.[1] ?? ''
        expect(src, `${article.slug}: image src`).toMatch(/^\/help\/[A-Za-z0-9._/-]+\.png$/)
        expect(alt.trim().length, `${article.slug}: ${src} alt text`).toBeGreaterThan(0)
        expect(existsSync(join(process.cwd(), 'public', src.replace(/^\//, ''))), `${article.slug}: missing ${src}`).toBe(true)
      }
    }
    expect(imageCount).toBeGreaterThan(0)
  })

  it('includes every food safety records screenshot in the article (#412)', () => {
    const article = HELP_ARTICLES.find((a) => a.slug === 'food-safety-records')
    expect(article).toBeTruthy()
    const expected = [
      'food-safety-records-tab.png',
      'food-safety-records-add-modal.png',
      'food-safety-records-import-preview.png',
      'food-safety-records-methods.png',
      'food-safety-records-certs.png',
      'food-safety-records-mpi-lookup.png',
    ]
    for (const file of expected) {
      expect(article?.bodyHtml).toContain(`<img src="/help/${file}" alt="`)
      expect(existsSync(join(process.cwd(), 'public', 'help', file)), `missing public/help/${file}`).toBe(true)
    }
  })
})
