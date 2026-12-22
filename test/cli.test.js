import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('../bin/readme-rivet.js', import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'rivet-cli-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return root
}

function run(cwd, ...args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' })
}

test('runs a full check locally without executing scripts or printing their contents', t => {
  const root = fixture(t)
  const trap = 'node -e "require(\'node:fs\').writeFileSync(\'ran\', \'sentinel\')"'
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: trap } }))
  const file = join(root, 'README.md')
  writeFileSync(file, '# Start\n\n~~~sh\nnpm run build\nnpm run biuld\n~~~\n[Docs](gone.md)\n')
  const result = run(root, '--json', '.')
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  assert.doesNotMatch(result.stdout, /sentinel/)
  assert.equal(existsSync(join(root, 'ran')), false)
  const { file: name, findings } = JSON.parse(result.stdout)
  assert.equal(name, 'README.md')
  assert.deepEqual(findings.map(f => f.line), [5, 7])
  assert.match(findings[0].message, /npm run build/)
  assert.match(run(root).stdout, /README\.md:7.*missing-path/)
  writeFileSync(file, '# Start\n\n~~~sh\nnpm run build\n~~~\n[Docs](#start)')
  assert.equal(run(root).status, 0)
  assert.equal(existsSync(join(root, 'ran')), false)
})

test('the bundled examples show an encoded path and script failing, then passing', () => {
  const examples = fileURLToPath(new URL('../examples', import.meta.url))
  const broken = run(examples, 'broken')
  assert.equal(broken.stderr, '')
  assert.equal(broken.stdout, [
    'README.md:5 [path-case] Match the spelling on disk. Use docs/help/First%20Run.md#setup',
    'README.md:9 [missing-script] Missing script "bundle". Add it to package.json or update the command.',
    '2 findings. Run with --fix to correct 1 of them.',
    '',
  ].join('\n'))
  assert.equal(broken.status, 1)
  const fixed = run(examples, 'fixed')
  assert.equal(fixed.stdout, 'README.md passed.\n')
  assert.equal(fixed.status, 0)
})

test('preserves the README filename when checking another directory', t => {
  const root = fixture(t)
  writeFileSync(join(root, 'readme.md'), '# Overview')
  const result = run(tmpdir(), '--json', root)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), { file: 'readme.md', findings: [] })
})

test('help and version work outside a project', t => {
  const root = fixture(t)
  const help = run(root, '--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--json/)
  assert.match(run(root, '--version').stdout, /^\d+\.\d+\.\d+/)
})

test('invalid input exits with status 2 without exposing arguments or file contents', t => {
  const root = fixture(t)
  for (const args of [[], ['--bad=sentinel'], ['one', 'two'], ['missing-sentinel']]) {
    const result = run(root, ...args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /readme-rivet/)
    assert.doesNotMatch(result.stderr, /node_modules|at file:|rivet-cli-|sentinel/)
  }
  writeFileSync(join(root, 'README.md'), '# Overview')
  writeFileSync(join(root, 'package.json'), '{ "sentinel": }')
  const result = run(root, '--json')
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /package\.json/)
  assert.doesNotMatch(result.stderr, /sentinel|rivet-cli-/)
})

test('a missing directory named package.json is not a manifest error', t => {
  const result = run(fixture(t), '--json', 'package.json')
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /directory/)
  assert.doesNotMatch(result.stderr, /package\.json/)
})

test('a path correction cannot insert terminal controls or extra lines', t => {
  const root = fixture(t)
  writeFileSync(join(root, 'Guide.md'), '# Guide')
  writeFileSync(join(root, 'README.md'), '[Guide](<guide.md?x=\u001b[31m\u2028\u202e.md>)\n')
  const result = run(root)
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  const lines = result.stdout.trimEnd().split('\n')
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^README\.md:1 \[/)
  assert.doesNotMatch(result.stdout, /[\r\u001b\u2028\u202e]/)
})

test('--fix corrects the README, reports the rest and then settles', t => {
  const root = fixture(t)
  writeFileSync(join(root, 'Guide.md'), '# Guide')
  writeFileSync(join(root, 'README.md'), '[A](guide.md)\n[B](gone.md)\n')
  const first = run(root, '--fix')
  assert.equal(first.stderr, '')
  assert.equal(first.stdout, [
    'Corrected 1 link in README.md.',
    'README.md:2 [missing-path] Check the path or add the missing file gone.md.',
    '1 finding.',
    '',
  ].join('\n'))
  assert.equal(first.status, 1)
  assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), '[A](Guide.md)\n[B](gone.md)\n')
  assert.doesNotMatch(run(root, '--fix').stdout, /Corrected/)
  writeFileSync(join(root, 'README.md'), '[A](guide.md)')
  const json = run(root, '--fix', '--json')
  assert.equal(json.status, 0)
  assert.deepEqual(JSON.parse(json.stdout), { file: 'README.md', findings: [] })
})

test('--fix explains why it will not rewrite a README in another encoding', t => {
  const root = fixture(t)
  writeFileSync(join(root, 'Guide.md'), '')
  writeFileSync(join(root, 'README.md'), Buffer.from('[A](guide.md) \xe9', 'latin1'))
  const result = run(root, '--fix')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /UTF-8/)
})

// util-linux script gives the command a real terminal.
test('colours appear in a terminal and respect NO_COLOR', { skip: process.platform !== 'linux' }, t => {
  const root = fixture(t)
  writeFileSync(join(root, 'README.md'), '[A](gone.md)')
  const terminal = env => spawnSync('script', ['-qec', `"${process.execPath}" "${bin}"`, '/dev/null'], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, TERM: 'xterm-256color', ...env },
  }).stdout
  assert.match(terminal(), /\u001b\[33m\[missing-path\]\u001b\[0m/)
  assert.doesNotMatch(terminal({ NO_COLOR: '1' }), /\u001b/)
  assert.doesNotMatch(run(root).stdout, /\u001b/)
})

test('exit code 2 comes with the real reason', t => {
  const root = fixture(t)
  const file = join(root, 'README.md')
  const reason = (...args) => {
    const { status, stdout, stderr } = run(root, ...args)
    assert.equal(status, 2)
    assert.equal(stdout, '')
    return stderr
  }
  assert.match(reason(), /No README\.md/)
  assert.match(reason('gone'), /directory/)
  writeFileSync(file, '# Fine')
  assert.match(reason('README.md'), /directory/)
  writeFileSync(file, 'x'.repeat(2 * 1024 * 1024 + 1))
  assert.match(reason(), /README\.md.*2 MiB/)
  writeFileSync(file, Buffer.from('\ufeff[A](gone.md)', 'utf16le'))
  assert.match(reason(), /README\.md.*UTF-8/)
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs/big.md'), 'x'.repeat(2 * 1024 * 1024 + 1))
  writeFileSync(file, '[A](docs/big.md#x)')
  assert.match(reason(), /docs\/big\.md.*2 MiB/)
})
