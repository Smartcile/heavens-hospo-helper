// Shared Markdown-table + header-key helpers for the copy-paste importers.
// Extracted from food-safety.ts (#417) without changing its behaviour.

export interface MdTable {
  context: string
  headers: string[]
  rows: string[][]
}

export function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

export function splitMdRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((cell) => cell.trim())
}

export function parseMarkdownTables(text: string): MdTable[] {
  const lines = text.split(/\r?\n/)
  const tables: MdTable[] = []
  let context = ''
  let index = 0
  while (index < lines.length) {
    const line = lines[index].trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      context = heading[1].replace(/[#*_`]/g, '').trim()
      index += 1
      continue
    }
    if (line.startsWith('|') && line.endsWith('|') && line.includes('|')) {
      const headerCells = splitMdRow(line)
      const next = (lines[index + 1] ?? '').trim()
      const sepCells = next.startsWith('|') ? splitMdRow(next) : []
      const isSeparator = sepCells.length > 0 && sepCells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))
      if (headerCells.length > 0 && isSeparator) {
        const rows: string[][] = []
        let cursor = index + 2
        while (cursor < lines.length) {
          const rowLine = lines[cursor].trim()
          if (!rowLine.startsWith('|') || !rowLine.endsWith('|')) break
          const cells = splitMdRow(rowLine)
          if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, '')))) {
            cursor += 1
            continue
          }
          rows.push(cells)
          cursor += 1
        }
        tables.push({ context, headers: headerCells, rows })
        index = cursor
        continue
      }
    }
    index += 1
  }
  return tables
}
