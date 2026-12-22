import { readFileSync, writeFileSync } from 'node:fs'
import { inspect, inspectReadme, problem } from './check.js'

// Apply only corrections with one right answer. The rest stay in the report.
export function fixReadme(root, target) {
  let fixed = 0
  // Correcting a path can reveal another mistake in the same link.
  for (let pass = 0; pass < 3; pass++) {
    const { file, path, text, findings } = inspect(root, target)
    const fixes = findings.flatMap(finding => finding.fix ?? []).sort((a, b) => b.range[0] - a.range[0])
    if (!fixes.length) break
    const original = readFileSync(path)
    const decoded = original.toString('utf8')
    if (!Buffer.from(decoded, 'utf8').equals(original)) throw problem('Save ' + file + ' as UTF-8 before using --fix.')
    let updated = text
    for (const { range: [start, end], text: link } of fixes) {
      updated = updated.slice(0, start) + link + updated.slice(end)
    }
    try {
      writeFileSync(path, decoded.slice(0, decoded.length - text.length) + updated)
    } catch {
      throw problem('Check that ' + file + ' can be written.')
    }
    fixed += fixes.length
  }
  return { fixed, report: inspectReadme(root, target) }
}
