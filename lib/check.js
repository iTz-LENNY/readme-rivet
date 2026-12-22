import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { checkCommands, similar } from './commands.js'
import { anchors, ignoredLines, links } from './markdown.js'

// An error whose message is written for the user.
export function problem(message) {
  return Object.assign(new Error(message), { code: 'ERR_RIVET' })
}

function readText(path, label) {
  const file = lstatSync(path)
  if (!file.isFile()) throw problem(label + ' must be a regular file.')
  if (file.size > 2 * 1024 * 1024) throw problem(label + ' is over the 2 MiB limit.')
  const contents = readFileSync(path)
  // Windows PowerShell 5 writes UTF-16, which would look like a README without links.
  if (/^(?:fffe|feff)/.test(contents.toString('hex', 0, 2))) throw problem('Save ' + label + ' as UTF-8.')
  return contents.toString('utf8')
}

// Directory entries preserve the spelling that GitHub requires, even on Windows.
function resolvePath(root, path) {
  const unsafe = { rule: 'unsafe-path', message: 'Keep the link inside this checkout.' }
  if (path.includes('\\')) return { rule: 'unsafe-path', message: 'Use forward slashes in this link.' }
  if (/[:\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(path)) return unsafe
  const segments = path.split('/')
  // Messages name the place Rivet looked, without the steps up and down.
  const place = posix.normalize(path)
  const parts = []
  let isFile = false
  for (const [index, part] of segments.entries()) {
    if (!part || part === '.') continue
    // Check each component before allowing ".." to cancel it, including symlinks.
    if (part === '..') {
      if (!parts.length) return unsafe
      parts.pop()
      continue
    }
    const entries = readdirSync(join(root, ...parts), { withFileTypes: true })
    let entry = entries.find(e => e.name === part)
    if (!entry) {
      const matches = entries.filter(e => e.name.toLowerCase() === part.toLowerCase())
      if (matches.length === 1) entry = matches[0]
    }
    if (!entry) return { rule: 'missing-path', message: 'Check the path or add the missing file ' + place + '.' }
    if (entry.isSymbolicLink()) {
      return { rule: 'unsafe-path', message: 'Link to a regular file instead of a symlink in ' + path + '.' }
    }
    parts.push(entry.name)
    isFile = entry.isFile()
    if (!entry.isDirectory() && index < segments.length - 1) {
      return { rule: 'missing-path', message: 'Check the directory names in ' + place + '.' }
    }
  }
  return { actual: parts.join('/') || '.', isFile }
}

// Keep links valid inside parentheses and quoted HTML attributes.
function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/')
    .replace(/['()]/g, c => '%' + c.charCodeAt(0).toString(16)).replaceAll('%40', '@')
}

const plain = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

function closestAnchor(ids, anchor) {
  const wanted = plain(anchor)
  if (wanted.length < 3) return
  const tests = [
    id => id === wanted, id => similar(wanted, id), id => id.startsWith(wanted), id => id.includes(wanted),
  ]
  for (const test of tests) {
    const matches = [...ids].filter(id => test(plain(id)))
    // Show the invisible characters that emoji leave behind.
    if (matches.length) return matches.length === 1 ? matches[0].replace(/[\u200d\ufe0f]/g, encodeURIComponent) : undefined
  }
}

// Find one file with the same name, ignoring case and separators, after a move.
function movedFile(root, source, path, project) {
  if (!project.files) {
    project.files = new Map()
    const folders = ['']
    let left = 20_000
    while (folders.length && left > 0) {
      const folder = folders.pop()
      let entries
      try {
        entries = readdirSync(join(root, folder), { withFileTypes: true })
      } catch {
        left = 0
        break
      }
      for (const entry of entries) {
        if (left-- <= 0) break
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const file = folder ? folder + '/' + entry.name : entry.name
        if (entry.isDirectory()) folders.push(file)
        if (!entry.isFile()) continue
        const key = plain(entry.name)
        project.files.set(key, [...project.files.get(key) ?? [], file])
      }
    }
    // A partial list cannot show that a match is the only one.
    if (left <= 0) project.files.clear()
  }
  const matches = project.files.get(plain(posix.basename(path)))
  if (matches?.length === 1 && matches[0] !== source) return matches[0]
}

// From a top-level file, ../../issues opens the repository's issues page on GitHub.
// Each folder below that needs one more step up.
const githubPage = /^((?:\.\.\/){2,})(?:actions|blob|commits|compare|discussions|graphs|issues|labels|milestones|projects|pulls?|raw|releases|security|stargazers|tags|tree|wiki)(?:[/?#]|$)/

function inspectLink(root, source, url, project) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return
  const folder = posix.dirname(source)
  const depth = folder === '.' ? 0 : folder.split('/').length
  if (url.match(githubPage)?.[1].length === 3 * (depth + 2)) return
  const relative = path => posix.relative(folder, path) || '.'
  const [beforeHash, fragment = ''] = url.split(/#(.*)/s)
  const [rawPath, query = ''] = beforeHash.split(/(\?.*)/s)
  let path, anchor
  try {
    path = rawPath ? decodeURIComponent(rawPath) : source
    if (path.startsWith('/')) path = path.replace(/^\/+/, '')
    else if (rawPath && depth) path = folder + '/' + path
    anchor = decodeURIComponent(fragment)
  } catch {
    return { rule: 'invalid-link', message: 'Fix the percent encoding in this link.' }
  }

  if (/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(query + anchor)) {
    return { rule: 'invalid-link', message: 'Remove control characters from the query or fragment.' }
  }
  const suffix = query + (fragment ? '#' + fragment : '')
  const result = resolvePath(root, path)
  if (path.includes('\\')) {
    const corrected = encodePath(decodeURIComponent(rawPath).replaceAll('\\', '/')) + suffix
    const issue = inspectLink(root, source, corrected, project)
    result.fix = issue ? issue.fix : corrected
  }
  if (result.rule === 'missing-path') {
    const moved = movedFile(root, source, path, project)
    if (moved) Object.assign(result, { path, moved, hint: ' Did you mean ' + encodePath(relative(moved)) + '?' })
  }
  if (result.rule) return result
  const { actual } = result
  if (actual !== posix.normalize(path).replace(/\/$/, '')) {
    const [start] = rawPath.match(/^(?:\.\/|\/+)?/)
    const target = start.startsWith('/') ? actual : relative(actual)
    const fix = (target.startsWith('../') ? '' : start) + encodePath(target) + (rawPath.endsWith('/') ? '/' : '') + suffix
    return { rule: 'path-case', message: 'Match the spelling on disk. Use ' + fix, fix }
  }
  if (!anchor || !result.isFile || !/\.(?:md|markdown)$/i.test(actual)) return
  // Browsers and GitHub define these for every page and repository.
  if (/^top$/i.test(anchor) || (/^readme\.md$/i.test(actual) && /^readme$/i.test(anchor))) return
  if (!project.documents.has(actual)) {
    const contents = readText(join(root, actual), actual)
    project.documents.set(actual, anchors(fromMarkdown(contents)))
  }
  const ids = project.documents.get(actual)
  // GitHub retries a fragment in lower case, and puts user-content- before every id.
  const id = anchor.replace(/^user-content-/, '')
  if (ids.has(id) || ids.has(id.toLowerCase())) return
  // ?plain=1#L14 opens the source of a Markdown file at a line.
  if (/[?&]plain=1(?:&|$)/.test(query) && /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/.test(anchor)) return
  const closest = closestAnchor(ids, anchor)
  return {
    rule: 'missing-anchor',
    message: 'Check the heading for #' + anchor + ' in ' + actual + '.' + (closest ? ' Did you mean #' + closest + '?' : ''),
  }
}

// Only mention a link with spaces when it points to something real.
function inspectUnescaped(root, source, url, project) {
  const issue = inspectLink(root, source, url, project)
  if (issue && !issue.fix && issue.rule !== 'missing-anchor') return
  const fix = issue?.fix ?? url
  return { rule: 'unescaped-space', message: 'Write spaces as %20 or Markdown shows this as text. Use ' + fix, fix }
}

function readScripts(root, folder) {
  const path = join(root, folder, 'package.json')
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return
    const contents = readText(path, 'package.json')
    const manifest = JSON.parse(contents.replace(/^\uFEFF/, ''))
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new TypeError()
    }
    const { scripts = {} } = manifest
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts) ||
        Object.values(scripts).some(command => typeof command !== 'string')) {
      throw new TypeError()
    }
    return scripts
  } catch {
    throw problem('Check that ' + posix.join(folder, 'package.json') + ' is readable and valid.')
  }
}

// A guide in a subfolder can use scripts from its own package or any package above it.
function availableScripts(root, source) {
  const scripts = {}
  let found = false
  let hasServer = false
  for (let folder = posix.dirname(source); ; folder = posix.dirname(folder)) {
    const own = readScripts(root, folder)
    if (own) {
      found = true
      Object.assign(scripts, own)
      hasServer ||= Boolean(lstatSync(join(root, folder, 'server.js'), { throwIfNoEntry: false })?.isFile())
    }
    if (folder === '.') return found ? { scripts, hasServer } : undefined
  }
}

export function findReadme(root = '.') {
  let names
  try {
    names = readdirSync(root)
  } catch {
    throw problem('Choose a directory that contains a README.md.')
  }
  const file = names.find(name => /^readme\.md$/i.test(name))
  if (!file) throw problem('No README.md found in this directory.')
  return file
}

const isMarkdown = name => /\.(?:md|markdown)$/i.test(name)

function walkMarkdown(root) {
  const files = []
  const folders = ['']
  while (folders.length) {
    const folder = folders.pop()
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = folder ? folder + '/' + entry.name : entry.name
      if (entry.isDirectory()) folders.push(path)
      if (entry.isFile() && isMarkdown(entry.name)) files.push(path)
    }
  }
  return files
}

// In a Git repository, take the files Git would commit, so ignored folders stay out.
export function findMarkdown(root = '.', ignore = []) {
  const skipped = ignore.map(path => posix.normalize(path.replaceAll('\\', '/')).replace(/\/$/, ''))
  const git = spawnSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  let files
  try {
    files = git.status === 0 ? [...new Set(git.stdout.split('\0'))].filter(isMarkdown) : walkMarkdown(root)
  } catch {
    throw problem('Choose a directory that Rivet can read.')
  }
  files = files
    .filter(file => !skipped.some(path => path === '.' || file === path || file.startsWith(path + '/')))
    .filter(file => lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile())
    .sort()
  if (!files.length) throw problem('No Markdown files found in this directory.')
  return files
}

// Findings include the certain corrections that --fix applies.
export function inspect(root = '.', file = findReadme(root), project = { documents: new Map() }) {
  const path = join(root, file)
  const text = readText(path, file).replace(/^\uFEFF/, '')
  const tree = fromMarkdown(text)
  project.documents.set(file, anchors(tree))
  let findings = []
  for (const { url, line, range, unescaped } of links(tree, text)) {
    const { fix, ...issue } = (unescaped ? inspectUnescaped : inspectLink)(root, file, url, project) ?? {}
    if (issue.rule) findings.push({ line, ...issue, ...(fix && range ? { fix: { range, text: fix } } : {}) })
  }
  // One file cannot be the new home of several missing files.
  const claims = new Map()
  for (const { moved, path } of findings) {
    if (moved) claims.set(moved, (claims.get(moved) ?? new Set()).add(path))
  }
  findings = findings.map(({ moved, hint, path, ...finding }) => (
    claims.get(moved)?.size === 1 ? { ...finding, message: finding.message + hint } : finding
  ))

  const available = availableScripts(root, file)
  if (available) findings.push(...checkCommands(tree, available.scripts, available.hasServer))
  const ignored = ignoredLines(tree)
  findings = findings.filter(({ line }) => !ignored.has(line)).sort((a, b) => a.line - b.line)
  return { file, path, text, findings }
}

export function inspectReadme(root, file, project) {
  const report = inspect(root, file, project)
  return { file: report.file, findings: report.findings.map(({ line, rule, message }) => ({ line, rule, message })) }
}

export function check(root, file) {
  return inspectReadme(root, file).findings
}
