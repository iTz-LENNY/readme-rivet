import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findMarkdown, findReadme, problem } from './check.js'

const marker = '# Added by readme-rivet --install-hook. Delete this file to remove it.'
const bin = fileURLToPath(new URL('../bin/readme-rivet.js', import.meta.url))

const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"

// Git runs hooks with sh on every platform, including Windows. Only findings
// stop a commit. A problem with Rivet itself is shown but never blocks work.
const script = args => `#!/bin/sh
${marker}
rivet=${quote(bin.replaceAll('\\', '/'))}
if [ ! -f "$rivet" ]; then
  echo "readme-rivet has moved. Run it again with --install-hook, or delete this hook." >&2
  exit 0
fi
output=$(node "$rivet" ${args.map(quote).join(' ')} 2>&1)
code=$?
[ $code -eq 0 ] && exit 0
printf '%s\\n' "$output" >&2
[ $code -ne 1 ]
`

// The same hook, wherever Rivet itself is installed.
const withoutLocation = hook => hook.replace(/^rivet=.*$/m, '')

export function installHook(directory = '.', { all = false, ignore = [] } = {}) {
  // npx keeps Rivet in a cache that npm can clear, and the hook would stop working.
  if (/[\\/]_npx[\\/]/.test(bin)) throw problem('Install Rivet before you use --install-hook. npx only keeps a temporary copy.')
  const checks = all ? `${findMarkdown(directory, ignore).length} Markdown files` : findReadme(directory)
  const git = (...args) => spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8' })
  const { status, stdout } = git('rev-parse', '--git-common-dir', '--show-prefix')
  if (status !== 0) throw problem('Use --install-hook inside a Git repository.')
  // This setting can point to hooks shared by other repositories.
  if (git('config', '--get', 'core.hooksPath').stdout.trim()) {
    throw problem('This repository manages its own hooks. Add readme-rivet to its pre-commit hook.')
  }
  const [common, prefix] = stdout.split(/\r?\n/)
  const path = join(resolve(directory, common), 'hooks', 'pre-commit')
  const hook = script([...(all ? ['--all'] : []), ...ignore.map(path => '--ignore=' + path), './' + prefix])
  if (existsSync(path)) {
    const current = readFileSync(path, 'utf8')
    if (!current.includes(marker)) throw problem('This repository already has a pre-commit hook. Add readme-rivet to it.')
    if (withoutLocation(current) !== withoutLocation(hook)) {
      throw problem('The pre-commit hook was edited or checks another README. Change it by hand, or delete it first.')
    }
  }
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, hook)
    // Git ignores a hook that cannot be run.
    chmodSync(path, 0o755)
  } catch {
    throw problem('Check that the hooks folder of this repository can be written.')
  }
  return { checks, path }
}
