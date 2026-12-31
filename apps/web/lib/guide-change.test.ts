import { describe, it, expect } from 'vitest'
import {
  diffGuideContent,
  guideChangeSnapshot,
  type GuideChangeSnapshotInput,
} from './guide-change'

const snap = (over: GuideChangeSnapshotInput = {}) =>
  guideChangeSnapshot({
    bodyHtml: '<p>MAKE COFFEE</p>',
    steps: [{ id: 's1', heading: 'GRIND', content: 'Grind the beans' }],
    ...over,
  })

const diff = (before: GuideChangeSnapshotInput, after: GuideChangeSnapshotInput) =>
  diffGuideContent(guideChangeSnapshot(before), guideChangeSnapshot(after))

describe('guideChangeSnapshot', () => {
  it('normalises whitespace, legacy single images and link order', () => {
    const s = guideChangeSnapshot({
      bodyHtml: '  ',
      steps: [
        {
          id: 's1',
          heading: '  GRIND  ',
          content: '  Grind  ',
          imageUrl: '/api/upload/a.jpg',
          links: [
            { kind: 'TASK', targetId: 't2' },
            { kind: 'ITEM', targetId: 'i1', qty: 2, note: '  TOP SHELF ' },
          ],
        },
      ],
    })
    expect(s.bodyHtml).toBeNull()
    expect(s.steps[0].heading).toBe('GRIND')
    expect(s.steps[0].content).toBe('Grind')
    expect(s.steps[0].imageUrls).toEqual(['/api/upload/a.jpg'])
    expect(s.steps[0].links.map((l) => l.targetId)).toEqual(['i1', 't2'])
    expect(s.steps[0].links[0].note).toBe('TOP SHELF')
  })

  it('treats imageUrl and imageUrls[0] as the same photo', () => {
    const a = guideChangeSnapshot({ steps: [{ id: 's1', content: 'X', imageUrl: '/a.jpg' }] })
    const b = guideChangeSnapshot({ steps: [{ id: 's1', content: 'X', imageUrls: ['/a.jpg'] }] })
    expect(a.steps[0].imageUrls).toEqual(b.steps[0].imageUrls)
  })

  it('normalises template fields and clears the subject when not a template', () => {
    const template = guideChangeSnapshot({
      steps: [{ id: 's1', content: 'Body', isTemplate: true, templateSubject: '  SUBJECT  ' }],
    })
    expect(template.steps[0].isTemplate).toBe(true)
    expect(template.steps[0].templateSubject).toBe('SUBJECT')

    const notTemplate = guideChangeSnapshot({
      steps: [{ id: 's1', content: 'Body', isTemplate: false, templateSubject: 'IGNORED' }],
    })
    expect(notTemplate.steps[0].isTemplate).toBe(false)
    expect(notTemplate.steps[0].templateSubject).toBeNull()
  })
})

describe('diffGuideContent', () => {
  it('is not significant when nothing changed', () => {
    const result = diff(snap(), snap())
    expect(result.significant).toBe(false)
    expect(result.changes).toEqual([])
    expect(result.summaryText).toBeNull()
  })

  it('ignores leading/trailing whitespace edits', () => {
    const result = diff(snap(), snap({ bodyHtml: '  <p>MAKE COFFEE</p>  ' }))
    expect(result.significant).toBe(false)
  })

  it('flags a changed instructions body', () => {
    const result = diff(snap(), snap({ bodyHtml: '<p>MAKE TEA</p>' }))
    expect(result.significant).toBe(true)
    expect(result.changes).toEqual(['INSTRUCTIONS UPDATED'])
    expect(result.summaryText).toBe('INSTRUCTIONS UPDATED')
  })

  it('flags step content, photos, video and links', () => {
    const base = {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', heading: 'GRIND', content: 'Grind the beans', videoUrl: null }],
    }
    expect(diff(base, {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', heading: 'GRIND', content: 'Grind finely' }],
    }).changes).toEqual(['STEP 1 CONTENT CHANGED'])

    expect(diff(base, {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', heading: 'GRIND', content: 'Grind the beans', imageUrls: ['/a.jpg'] }],
    }).changes).toEqual(['STEP 1 PHOTOS CHANGED'])

    expect(diff(base, {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', heading: 'GRIND', content: 'Grind the beans', videoPath: '/v.mp4' }],
    }).changes).toEqual(['STEP 1 VIDEO CHANGED'])

    expect(diff(base, {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', heading: 'GRIND', content: 'Grind the beans', links: [{ kind: 'ITEM', targetId: 'i1' }] }],
    }).changes).toEqual(['STEP 1 LINKS CHANGED'])
  })

  it('flags added and removed steps', () => {
    const one = {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', content: 'Grind' }],
    }
    const two = {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [
        { id: 's1', content: 'Grind' },
        { id: 's2', content: 'Pour' },
      ],
    }
    expect(diff(one, two).changes).toEqual(['STEP 2 ADDED'])
    // A brand-new step has no id yet, so adding one is still "added".
    expect(
      diff(one, {
        bodyHtml: '<p>MAKE COFFEE</p>',
        steps: [{ id: 's1', content: 'Grind' }, { content: 'Pour' }],
      }).changes,
    ).toEqual(['STEP 2 ADDED'])
    expect(diff(two, one).changes).toEqual(['STEP 2 REMOVED'])
  })

  it('does not flag a pure step reorder', () => {
    const a = {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [
        { id: 's1', content: 'Grind' },
        { id: 's2', content: 'Pour' },
      ],
    }
    const b = {
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [
        { id: 's2', content: 'Pour' },
        { id: 's1', content: 'Grind' },
      ],
    }
    expect(diff(a, b).significant).toBe(false)
  })

  it('treats a template subject change as significant with its own line', () => {
    const result = diff(
      { steps: [{ id: 's1', content: 'Body', isTemplate: true, templateSubject: 'OLD SUBJECT' }] },
      { steps: [{ id: 's1', content: 'Body', isTemplate: true, templateSubject: 'NEW SUBJECT' }] },
    )
    expect(result.significant).toBe(true)
    expect(result.changes).toEqual(['STEP 1 TEMPLATE SUBJECT CHANGED'])
  })

  it('treats the isTemplate toggle alone as cosmetic, but adding a subject is significant', () => {
    const plain = { steps: [{ id: 's1', content: 'Body' }] }
    const toggledOn = { steps: [{ id: 's1', content: 'Body', isTemplate: true }] }
    const toggledOff = {
      steps: [{ id: 's1', content: 'Body', isTemplate: false, templateSubject: '  ' }],
    }
    expect(diff(plain, toggledOn)).toMatchObject({ significant: false, changes: [] })
    expect(diff(toggledOn, plain)).toMatchObject({ significant: false, changes: [] })
    expect(diff(toggledOn, toggledOff)).toMatchObject({ significant: false, changes: [] })

    const withSubject = {
      steps: [{ id: 's1', content: 'Body', isTemplate: true, templateSubject: 'BOOKING' }],
    }
    expect(diff(plain, withSubject).changes).toEqual(['STEP 1 TEMPLATE SUBJECT CHANGED'])
    expect(diff(withSubject, toggledOn).changes).toEqual(['STEP 1 TEMPLATE SUBJECT CHANGED'])
  })

  it('flags a guide PDF change (uploaded or external)', () => {
    expect(diff(snap(), snap({ pdfPath: '/f.pdf' })).changes).toEqual(['GUIDE PDF CHANGED'])
    expect(diff(snap(), snap({ pdfUrl: 'https://x.test/a.pdf' })).changes).toEqual(['GUIDE PDF CHANGED'])
  })

  it('ignores cosmetic guide fields (they are outside the content snapshot)', () => {
    // A full guide row carries plenty of cosmetic fields. Passing them through
    // the normaliser must change nothing — this fails the day someone adds one
    // of them to GuideChangeSnapshot.
    const row = (cosmetic: Record<string, unknown>) => ({
      bodyHtml: '<p>MAKE COFFEE</p>',
      steps: [{ id: 's1', content: 'Grind' }],
      ...cosmetic,
    })
    const before = guideChangeSnapshot(row({ title: 'COFFEE', folderId: 'f1' }))
    const after = guideChangeSnapshot(
      row({
        title: 'COFFEE MENU',
        description: 'UPDATED',
        category: 'BAR',
        guideType: 'SOP',
        folderId: 'f2',
        isTracked: false,
        requiresSignOff: true,
        isOnboarding: true,
        departmentId: 'd2',
        audiences: [{ kind: 'SECTION', targetId: 's9' }],
        taskGuides: [{ taskId: 't1', isRequiredForCompetency: true }],
        tableColumns: [{ key: 'a' }],
        rows: [{ id: 'r1', cells: { a: '1' } }],
      }),
    )

    expect(after).toEqual(before)
    expect(diffGuideContent(before, after).significant).toBe(false)
  })

  it('lists several changes in a stable order', () => {
    const result = diff(
      {
        bodyHtml: '<p>OLD</p>',
        steps: [{ id: 's1', content: 'Grind' }],
      },
      {
        bodyHtml: '<p>NEW</p>',
        steps: [
          { id: 's1', content: 'Grind finely' },
          { id: null, content: 'Pour' },
        ],
        pdfPath: '/f.pdf',
      },
    )
    expect(result.changes).toEqual([
      'INSTRUCTIONS UPDATED',
      'STEP 1 CONTENT CHANGED',
      'STEP 2 ADDED',
      'GUIDE PDF CHANGED',
    ])
    expect(result.summaryText).toBe(
      'INSTRUCTIONS UPDATED · STEP 1 CONTENT CHANGED · STEP 2 ADDED · GUIDE PDF CHANGED',
    )
  })
})
