import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { check } from '../lib/check.js'

const bin = fileURLToPath(new URL('../bin/readme-rivet.js', import.meta.url))

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'rivet-all-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}

const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' })
const findings = result => JSON.parse(result.stdout).files.flatMap(({ file, findings }) => (
  findings.map(({ line, rule }) => `${file}:${line} ${rule}`)
))

test('--all resolves links from the folder of each file', t => {
  const root = project(t, {
    'README.md': '[Guide](docs/guide.md#setup)',
    'docs/guide.md': '# Setup\n[Home](../README.md)\n[Self](#setup)\n[Root](/docs/deep/more.md)\n[Next](deep/more.md)\n[Gone](README.md)\n',
    'docs/deep/more.md': '[Up](../guide.md#setup)\n[Bad](../guide.md#nope)\n[Out](../../../x.md)\n',
  })
  const result = run(root, '--all', '--json')
  assert.equal(result.stderr, '')
  assert.deepEqual(findings(result), [
    'docs/deep/more.md:2 missing-anchor',
    'docs/deep/more.md:3 unsafe-path',
    'docs/guide.md:6 missing-path',
  ])
  assert.equal(result.status, 1)
  assert.equal(run(root).stdout, 'README.md passed.\n')
})

test('links to GitHub pages climb one more step for every folder', t => {
  const root = project(t, {
    'README.md': '[Issues](../../issues)',
    'docs/a.md': '[Issues](../../../issues)\n[Too short](../../issues)\n',
  })
  assert.deepEqual(findings(run(root, '--all', '--json')), ['docs/a.md:2 unsafe-path'])
})

test('--all skips files that Git ignores and paths given to --ignore', t => {
  const root = project(t, {
    '.gitignore': 'build/\n',
    'README.md': 'Fine',
    'build/out.md': '[Gone](gone.md)',
    'test/samples/bad.md': '[Gone](gone.md)',
    'test/samples-2/bad.md': '[Gone](gone.md)',
    'node_modules/x/README.md': '[Gone](gone.md)',
  })
  assert.deepEqual(findings(run(root, '--all', '--json')), [
    'build/out.md:1 missing-path', 'test/samples-2/bad.md:1 missing-path', 'test/samples/bad.md:1 missing-path',
  ])
  writeFileSync(join(root, '.gitignore'), 'build/\nnode_modules/\n')
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0)
  assert.deepEqual(findings(run(root, '--all', '--ignore', 'test/samples/', '--json')), ['test/samples-2/bad.md:1 missing-path'])
  assert.equal(run(root, '--all', '--ignore', 'test').stdout, '1 Markdown file passed.\n')
  assert.equal(run(root, '--ignore', 'test').status, 2)
})

test('--all --fix corrects a file in a subfolder relative to that folder', t => {
  const root = project(t, {
    'README.md': 'Fine',
    'docs/a.md': '[B](b.md) [Up](../other/c.md) [Dot](./b.md) [Root](/docs/b.md)',
    'docs/B.md': '',
    'Other/C.md': '',
  })
  const result = run(root, '--all', '--fix')
  assert.equal(result.stdout, 'Corrected 4 links in docs/a.md.\n4 Markdown files passed.\n')
  assert.equal(readFileSync(join(root, 'docs/a.md'), 'utf8'), '[B](B.md) [Up](../Other/C.md) [Dot](./B.md) [Root](/docs/B.md)')
})

test('a guide can use scripts from its own package and the packages above it', t => {
  const root = project(t, {
    'package.json': '{"scripts":{"build":"x"}}',
    'app/package.json': '{"scripts":{"serve":"x"}}',
    'app/docs/a.md': '`npm run build` `npm run serve` `npm run gone`',
    'README.md': '`npm run serve`',
  })
  assert.deepEqual(findings(run(root, '--all', '--json')), ['README.md:1 missing-script', 'app/docs/a.md:1 missing-script'])
})

test('does not offer one file as the new place for several missing files', t => {
  const root = project(t, {
    'README.md': '[A](a/SKILL.md)\n[B](b/SKILL.md)\n[Guide](guide.md)\n[Again](guide.md)\n',
    'c/SKILL.md': '',
    'docs/guide.md': '',
  })
  const messages = check(root).map(({ message }) => message)
  assert.equal(messages.length, 4)
  assert.doesNotMatch(messages[0] + messages[1], /Did you mean/)
  assert.match(messages[2], /Did you mean docs\/guide\.md\?$/)
  assert.match(messages[3], /Did you mean docs\/guide\.md\?$/)
})

test('--github marks the line and keeps special characters from ending the command', t => {
  const root = project(t, { 'docs/a,b.md': '\n[Gone](100%25.md)', 'README.md': 'Fine' })
  const { stdout, status } = run(dirname(root), '--all', '--github', root.split(/[\\/]/).pop())
  assert.equal(status, 1)
  assert.match(stdout, /^::error file=rivet-all-\w+\/docs\/a%2Cb\.md,line=2,title=missing-path::Check .*100%25\.md\.$/m)
  assert.equal(run(root, '--json', '--github').status, 2)
})

test('the commit hook can check every Markdown file', t => {
  const root = project(t, { 'README.md': 'Fine', 'docs/a.md': '[Gone](gone.md)', 'skip/b.md': '[Gone](gone.md)' })
  const git = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' })
  git('init', '-q')
  assert.equal(run(root, '--all', '--ignore', 'skip', '--install-hook').status, 0)
  git('add', '.')
  const stopped = git('commit', '-m', 'Broken')
  assert.notEqual(stopped.status, 0)
  assert.match(stopped.stderr, /docs\/a\.md:1/)
  assert.doesNotMatch(stopped.stderr, /skip/)
  writeFileSync(join(root, 'docs/a.md'), 'Fine')
  git('add', '.')
  assert.equal(git('commit', '-m', 'Fixed').status, 0)
})
