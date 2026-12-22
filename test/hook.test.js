import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('../bin/readme-rivet.js', import.meta.url))
// Ignore the developer's own Git settings, and any repository running these tests.
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(tmpdir(), 'rivet-no-config'), GIT_CONFIG_NOSYSTEM: '1' }
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name]

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), "rivet's hook "))
  t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 5 }))
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'Example')
  git(root, 'config', 'user.email', 'example@example.invalid')
  return root
}

function git(cwd, ...args) {
  return spawnSync('git', args, { cwd, env, encoding: 'utf8' })
}

function install(cwd, ...args) {
  return spawnSync(process.execPath, [bin, '--install-hook', ...args], { cwd, env, encoding: 'utf8' })
}

test('the hook stops a commit with findings and stays quiet when the README passes', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), '[A](gone.md)\n')
  const result = install(root)
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.equal(install(root).status, 0, 'installing twice is harmless')

  git(root, 'add', '.')
  const stopped = git(root, 'commit', '-m', 'Broken')
  assert.notEqual(stopped.status, 0)
  assert.match(stopped.stderr, /README\.md:1 \[missing-path\]/)

  writeFileSync(join(root, 'README.md'), '# Fine\n')
  git(root, 'add', '.')
  const passed = git(root, 'commit', '-q', '-m', 'Fixed')
  assert.equal(passed.status, 0)
  assert.equal(passed.stderr + passed.stdout, '')
})

test('the hook checks a project in a subdirectory of the repository', t => {
  const root = repository(t)
  mkdirSync(join(root, 'apps/tide notes'), { recursive: true })
  writeFileSync(join(root, 'README.md'), '# Fine')
  writeFileSync(join(root, 'apps/tide notes/README.md'), '[A](gone.md)')
  assert.equal(install(root, 'apps/tide notes').status, 0)
  git(root, 'add', '.')
  assert.match(git(root, 'commit', '-m', 'Broken').stderr, /missing-path/)
})

test('an existing hook is never replaced', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), '# Fine')
  const hook = join(root, '.git/hooks/pre-commit')
  mkdirSync(join(root, '.git/hooks'), { recursive: true })
  writeFileSync(hook, '#!/bin/sh\necho mine\n')
  const result = install(root)
  assert.equal(result.status, 2)
  assert.match(result.stderr, /already has a pre-commit hook/)
  assert.equal(readFileSync(hook, 'utf8'), '#!/bin/sh\necho mine\n')
})

test('a hook whose copy of Rivet was moved explains itself without blocking work', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), '[A](gone.md)')
  const copy = mkdtempSync(join(tmpdir(), 'rivet-copy-'))
  t.after(() => rmSync(copy, { force: true, recursive: true }))
  for (const part of ['bin', 'lib', 'node_modules', 'package.json']) {
    cpSync(fileURLToPath(new URL('../' + part, import.meta.url)), join(copy, part), { recursive: true })
  }
  const result = spawnSync(process.execPath, [join(copy, 'bin/readme-rivet.js'), '--install-hook'], { cwd: root, env })
  assert.equal(result.status, 0)
  rmSync(join(copy, 'bin'), { recursive: true })
  git(root, 'add', '.')
  const commit = git(root, 'commit', '-q', '-m', 'Work')
  assert.equal(commit.status, 0)
  assert.match(commit.stderr, /--install-hook/)
})

test('installing needs a Git repository and a README', t => {
  const plain = mkdtempSync(join(tmpdir(), 'rivet-plain-'))
  t.after(() => rmSync(plain, { force: true, recursive: true }))
  writeFileSync(join(plain, 'README.md'), '# Fine')
  assert.match(install(plain).stderr, /Git repository/)
  const root = repository(t)
  const empty = install(root)
  assert.equal(empty.status, 2)
  assert.match(empty.stderr, /README\.md/)
})

test('hooks shared through core.hooksPath are left alone', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), '# Fine')
  git(root, 'config', 'core.hooksPath', 'shared')
  const result = install(root)
  assert.equal(result.status, 2)
  assert.match(result.stderr, /manages its own hooks/)
  assert.equal(existsSync(join(root, '.git/hooks/pre-commit')), false)
})

test('a Rivet hook that was edited or checks another README is never replaced', t => {
  const root = repository(t)
  for (const name of ['a', 'b']) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'README.md'), '# Fine')
  }
  const hook = join(root, '.git/hooks/pre-commit')
  assert.equal(install(root, 'a').status, 0)
  const first = readFileSync(hook, 'utf8')
  const other = install(root, 'b')
  assert.equal(other.status, 2)
  assert.match(other.stderr, /another README/)
  assert.equal(readFileSync(hook, 'utf8'), first)

  writeFileSync(hook, first + 'echo mine\n')
  assert.equal(install(root, 'a').status, 2)
  assert.equal(readFileSync(hook, 'utf8'), first + 'echo mine\n')
})

test('installing again repairs a hook after Rivet moved', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), '# Fine')
  const hook = join(root, '.git/hooks/pre-commit')
  assert.equal(install(root).status, 0)
  const first = readFileSync(hook, 'utf8')
  writeFileSync(hook, first.replace(/^rivet=.*$/m, "rivet='/old/readme-rivet.js'"))
  chmodSync(hook, 0o644)
  assert.equal(install(root).status, 0)
  assert.equal(readFileSync(hook, 'utf8'), first)
  if (process.platform !== 'win32') assert.equal(statSync(hook).mode & 0o111, 0o111)
})
