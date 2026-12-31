import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { GuideReaderContent, type GuideReaderGuide } from './GuideReaderContent'
import type { AnnotationData } from '@/lib/image-annotations'

function layer(text: string): AnnotationData {
  return {
    shapes: [],
    texts: [{ x: 0.1, y: 0.1, text, color: '#EF4444', size: 0.05 }],
  }
}

function loadImages(container: HTMLElement) {
  for (const img of Array.from(container.querySelectorAll('img'))) {
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 600, configurable: true })
    fireEvent.load(img)
  }
}

const guide: GuideReaderGuide = {
  title: 'GRILL SETUP',
  description: null,
  category: null,
  guideType: null,
  bodyHtml: null,
  isTracked: true,
  steps: [
    {
      id: 's1',
      heading: null,
      content: 'Check both sides.',
      imageUrl: null,
      imageUrls: ['/uploads/a.png', '/uploads/b.png'],
      videoUrl: null,
      imageAnnotations: [
        { imageUrl: '/uploads/a.png', data: layer('LEFT SIDE') },
        { imageUrl: '/uploads/b.png', data: layer('RIGHT SIDE') },
      ],
    },
  ],
}

describe('GuideReaderContent annotations', () => {
  it('renders each gallery photo with its matching annotation layer', () => {
    const { container } = render(<GuideReaderContent guide={guide} variant="worker" />)
    loadImages(container)

    const overlays = Array.from(container.querySelectorAll('svg'))
    expect(overlays).toHaveLength(2)
    expect(overlays.map((svg) => svg.querySelector('text')?.textContent)).toEqual(['LEFT SIDE', 'RIGHT SIDE'])
    // Each overlay must use the layer for its own photo, not the first one.
    expect(overlays[1].getAttribute('viewBox')).toBe('0 0 800 600')
  })

  it('renders an annotated step image with no gallery when there is only one photo', () => {
    const single: GuideReaderGuide = {
      ...guide,
      steps: [{
        ...guide.steps[0],
        imageUrls: ['/uploads/a.png'],
        imageAnnotations: [{ imageUrl: '/uploads/a.png', data: layer('ONLY PHOTO') }],
      }],
    }
    const { container } = render(<GuideReaderContent guide={single} variant="worker" />)
    const img = container.querySelector('img') as HTMLImageElement
    Object.defineProperty(img, 'naturalWidth', { value: 640, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 480, configurable: true })
    fireEvent.load(img)

    const svg = container.querySelector('svg')
    expect(svg).toBeTruthy()
    expect(svg!.querySelector('text')?.textContent).toBe('ONLY PHOTO')
  })

  it('carries the annotation into the full-size lightbox', async () => {
    const { container } = render(<GuideReaderContent guide={guide} variant="worker" />)
    loadImages(container)

    fireEvent.click(screen.getByLabelText('View step 1 image 2 full size'))
    const dialog = screen.getByRole('dialog')
    loadImages(dialog)

    await waitFor(() => expect(dialog.querySelector('svg text')?.textContent).toBe('RIGHT SIDE'))
  })

  it('supplier variant hides the reference badge, PDF attachment and step links', () => {
    const supplierGuide: GuideReaderGuide = {
      ...guide,
      isTracked: false,
      pdfPath: '/api/upload/internal.pdf',
      steps: [
        {
          ...guide.steps[0],
          links: [
            {
              id: 'l1',
              kind: 'TASK',
              targetId: 't1',
              qty: null,
              note: null,
              order: 0,
              target: { id: 't1', label: 'CHECK FRIDGE', sub: null, imageUrl: null, missing: false },
            },
          ],
        },
      ],
    }

    const admin = render(<GuideReaderContent guide={supplierGuide} variant="admin" />)
    expect(admin.getByText('REFERENCE — NOT TRACKED')).toBeTruthy()
    expect(admin.getByText('CHECK FRIDGE')).toBeTruthy()
    expect(admin.getByText('📄 OPEN GUIDE PDF')).toBeTruthy()
    admin.unmount()

    const supplier = render(<GuideReaderContent guide={supplierGuide} variant="supplier" />)
    expect(supplier.queryByText('REFERENCE — NOT TRACKED')).toBeNull()
    expect(supplier.queryByText('CHECK FRIDGE')).toBeNull()
    expect(supplier.queryByText('📄 OPEN GUIDE PDF')).toBeNull()
  })
})

function mockClipboard(writeText: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

const TEMPLATE_CONTEXT = {
  venue: { name: 'HARBOUR KITCHEN', address: '1 QUAY STREET', email: null, hours: null },
  suppliers: [],
  today: '2026-12-30',
}

function templateGuide(): GuideReaderGuide {
  return {
    ...guide,
    templateContext: TEMPLATE_CONTEXT,
    steps: [
      {
        id: 'plain',
        heading: null,
        content: 'Check both sides.',
        imageUrl: null,
        videoUrl: null,
      },
      {
        id: 'tpl',
        heading: 'COLLECTION EMAIL',
        content: 'Collect {{item_qty}} from {{venue.name}}.',
        imageUrl: null,
        videoUrl: null,
        isTemplate: true,
        templateSubject: 'Collection for {{venue.name}}',
      },
    ],
  }
}

describe('GuideReaderContent template copy', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('gives a normal step a plain COPY button that copies its content verbatim', async () => {
    const writeText = mockClipboard()
    render(<GuideReaderContent guide={guide} variant="admin" />)

    fireEvent.click(screen.getByRole('button', { name: 'COPY' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Check both sides.'))
    expect(screen.getByRole('button', { name: 'COPIED' })).toBeTruthy()
  })

  it('renders a TEMPLATE badge, subject block and subject/body copy buttons in the admin reader', () => {
    mockClipboard()
    render(<GuideReaderContent guide={templateGuide()} variant="admin" />)

    expect(screen.getByText('TEMPLATE')).toBeTruthy()
    expect(screen.getByText('Collection for {{venue.name}}')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'COPY SUBJECT' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'COPY BODY' })).toBeTruthy()
    // Every step gets a plain COPY button (the normal step and the template step).
    expect(screen.getAllByRole('button', { name: 'COPY' })).toHaveLength(2)
  })

  it('opens the fill-in popover for manual tokens and substitutes into the copied body', async () => {
    const writeText = mockClipboard()
    render(<GuideReaderContent guide={templateGuide()} variant="worker" />)

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    expect(screen.getByText('FILL IN PLACEHOLDERS')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('ITEM QTY'), { target: { value: '3 KEGS' } })
    fireEvent.click(screen.getByTestId('template-copy-confirm'))

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('Collect 3 KEGS from HARBOUR KITCHEN.'),
    )
  })

  it('leaves a missing auto value as a fill-in field and never invents it', async () => {
    const writeText = mockClipboard()
    const missingGuide: GuideReaderGuide = {
      ...templateGuide(),
      steps: [
        {
          id: 'tpl',
          heading: null,
          content: 'Email {{venue.email}}',
          imageUrl: null,
          videoUrl: null,
          isTemplate: true,
        },
      ],
    }
    render(<GuideReaderContent guide={missingGuide} variant="admin" />)

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    expect(screen.getByText('NOT SET IN VENUE RECORD')).toBeTruthy()
    fireEvent.click(screen.getByTestId('template-copy-confirm'))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Email {{venue.email}}'))
  })

  it('shows the manual-select message when the clipboard rejects', async () => {
    mockClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    render(<GuideReaderContent guide={guide} variant="worker" />)

    fireEvent.click(screen.getByRole('button', { name: 'COPY' }))
    expect(await screen.findByText('COULD NOT COPY - SELECT THE TEXT MANUALLY')).toBeTruthy()
  })
})
