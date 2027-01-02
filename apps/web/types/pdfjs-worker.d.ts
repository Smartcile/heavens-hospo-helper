// pdfjs-dist ships types for the main legacy entry only; the worker bundle is
// imported directly by lib/pdf-text.server.ts to seed globalThis.pdfjsWorker.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown
}
