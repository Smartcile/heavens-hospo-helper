// Server-only PDF text extraction. Imported from route handlers only.
//
// Uses the pdfjs-dist legacy Node build. pdf.js defaults its fake-worker source
// to "./pdf.worker.mjs" relative to its own module — once Next bundles the
// package into .next/server that path does not exist. We load the worker
// module explicitly and hand it to pdf.js via globalThis.pdfjsWorker (checked
// before the relative import), and pdfjs-dist is also externalised in
// next.config.mjs as a belt-and-braces guard.

type PdfTextItem = {
  str?: string
  transform?: number[]
}

type PdfTextContent = {
  items: unknown[]
}

type PdfPage = {
  getTextContent: () => Promise<PdfTextContent>
}

type PdfDocument = {
  numPages: number
  getPage: (pageNumber: number) => Promise<PdfPage>
}

type PdfLoadOptions = {
  data: Uint8Array
  useWorkerFetch: boolean
  isEvalSupported: boolean
  disableFontFace: boolean
}

type PdfModule = {
  getDocument: (src: PdfLoadOptions) => { promise: Promise<PdfDocument> }
}

type PdfModuleWithDefault = PdfModule & { default?: PdfModule }

type PdfWorkerModule = {
  WorkerMessageHandler?: unknown
  default?: { WorkerMessageHandler?: unknown }
}

type PdfjsGlobal = typeof globalThis & {
  pdfjsWorker?: { WorkerMessageHandler?: unknown }
}

async function ensurePdfWorker(): Promise<void> {
  const scope = globalThis as PdfjsGlobal
  if (scope.pdfjsWorker?.WorkerMessageHandler) return
  const mod = (await import('pdfjs-dist/legacy/build/pdf.worker.mjs')) as unknown as PdfWorkerModule
  const handler = mod.WorkerMessageHandler ?? mod.default?.WorkerMessageHandler
  if (!handler) throw new Error('pdf.worker.mjs did not export WorkerMessageHandler')
  scope.pdfjsWorker = { WorkerMessageHandler: handler }
}

async function loadPdfjs(): Promise<PdfModule> {
  const mod = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfModuleWithDefault
  return mod.default ?? mod
}

function isTextItem(item: unknown): item is PdfTextItem {
  return typeof item === 'object' && item !== null
}

export async function extractPdfText(buffer: Buffer): Promise<{ text: string; pages: number }> {
  try {
    await ensurePdfWorker()
    const pdfjs = await loadPdfjs()
    const data = new Uint8Array(buffer)
    const doc = await pdfjs.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      disableFontFace: true,
    }).promise

    let text = ''
    let lastY: number | null = null

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      for (const item of content.items) {
        if (!isTextItem(item) || typeof item.str !== 'string') continue
        const y = Array.isArray(item.transform) ? item.transform[5] : null
        if (lastY !== null && y !== null && y !== lastY) text += '\n'
        text += item.str
        lastY = y
      }
    }

    return { text, pages: doc.numPages }
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error)
    throw new Error(`PDF TEXT EXTRACTION FAILED: ${cause}`)
  }
}
