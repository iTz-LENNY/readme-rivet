const shell = /^(?:sh|bash|zsh|fish|shell|console|shell-session|powershell|pwsh|cmd|bat)$/i
const scriptName = /^[\w@][\w@:./-]*$/
const skipFlag = /^(?:--(?:if-present|prefix|workspaces?|global|help|recursive|filter|dir)|-ws?|-[ghrCF])(?:=|$)/
const changesDirectory = /(?:^|&&)\s*(?:cd|chdir|pushd|popd|(?:Set|Push|Pop)-Location)(?:[\s.\\/]|$)/i
const subshell = /^\(\s*(?:cd|pushd)\s/

function scriptFor(command) {
  const [tool, action, ...args] = command.split(/\s+/)
  if (tool !== 'npm' && tool !== 'pnpm') return
  const separator = args.indexOf('--')
  if (separator !== -1) args.length = separator
  if (args.some(arg => skipFlag.test(arg))) return

  const run = action === 'run' || action === 'run-script'
  if (!run && !['start', 'test', 'restart', 'stop'].includes(action)) return
  const arg = run ? args.shift() : action
  if (!arg || args.some(word => !word.startsWith('-'))) return

  const name = arg.replace(/^(["'])(.*)\1$/, '$2')
  if (scriptName.test(name)) return { tool, name }
}

// A single insertion, deletion, substitution or adjacent transposition.
export function similar(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a.length < 3) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i)
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1)
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
}

function* commands(node) {
  const lines = node.value.split(/\r\n?|\n/)
  const { start, end } = node.position
  // Indented code has no opening fence to count.
  const first = start.line + Number(node.type === 'code' && end.line - start.line >= lines.length)
  for (let i = 0; i < lines.length; i++) {
    const line = first + i
    let text = lines[i]
    while (text.endsWith('\\') && i + 1 < lines.length) {
      if (text.slice(0, -1).trimEnd().endsWith('&&')) break
      text = text.slice(0, -1) + lines[++i]
    }
    text = text.trim().replace(/^(?:[$>%]|PS>)\s+/, '').replace(/(?:^|\s)#.*/, '')
    // A subshell returns to the project directory when it ends.
    if (subshell.test(text)) continue
    if (changesDirectory.test(text)) return
    if (text.includes('&&') && /["'\\]/.test(text)) continue
    for (const part of text.split('&&')) {
      const script = scriptFor(part.trim())
      if (script) yield { line, ...script }
    }
  }
}

export function checkCommands(tree, scripts, hasServer) {
  const issues = []
  const explicit = Object.keys(scripts)
  const names = new Set(explicit)
  if (hasServer) names.add('start')
  if (names.has('start') || names.has('stop')) names.add('restart')
  names.add('env')

  function visit(node) {
    if (node.type === 'inlineCode' || (node.type === 'code' && (!node.lang || shell.test(node.lang)))) {
      for (const { line, tool, name } of commands(node)) {
        if (names.has(name)) continue
        const matches = explicit.filter(key => scriptName.test(key) && similar(name, key))
        const fix = matches.length === 1
          ? 'Did you mean "' + tool + ' run ' + matches[0] + '"?'
          : 'Add it to package.json or update the command.'
        issues.push({ line, rule: 'missing-script', message: 'Missing script "' + name + '". ' + fix })
      }
    }
    for (const child of node.children ?? []) visit(child)
  }

  visit(tree)
  return issues
}
