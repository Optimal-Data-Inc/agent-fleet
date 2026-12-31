// A markdown table: a row with pipes, then a |---|---| line under it. MarkdownText in the app's Chat.swift reads them the same way.
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replaceAll('\\|', '|'))

/** The first table in these lines (header first, every row as wide as it) and what is around it, or null. */
export function splitTable(lines: string[]) {
  const at = lines.findIndex((l, i) => {
    const rule = lines[i + 1] ?? ''
    return l.includes('|') && rule.includes('|') && RULE.test(rule) && cells(l).length === cells(rule).length
  })
  if (at < 0) return null
  let end = at + 2
  while (end < lines.length && lines[end].includes('|')) end++
  const head = cells(lines[at])
  return { before: lines.slice(0, at), rows: [head, ...lines.slice(at + 2, end).map(l => { const c = cells(l); return head.map((_, i) => c[i] ?? '') })], after: lines.slice(end) }
}
