import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectReadme } from '../lib/check.js'
import { fixReadme } from '../lib/fix.js'

function fixture(t, readme) {
  const root = mkdtempSync(join(tmpdir(), 'rivet-fix-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  mkdirSync(join(root, 'docs/@team'), { recursive: true })
  writeFileSync(join(root, 'docs/First Run.md'), '# Setup')
  writeFileSync(join(root, 'docs/@team/a (b).md'), '')
  writeFileSync(join(root, 'logo.svg'), '')
  writeFileSync(join(root, 'README.md'), readme)
  return root
}

const read = root => readFileSync(join(root, 'README.md'), 'utf8')

test('corrects every certain mistake and leaves all other bytes alone', t => {
  const root = fixture(t, [
    '\uFEFF# Docs/first%20run.md',
    '',
    'Text `Docs/first%20run.md` stays. [Docs/first%20run.md](Docs/first%20run.md#setup "Docs/first%20run.md")',
    '[![Logo](LOGO.svg)](Docs/First%20Run.md)',
    '[B](docs\\First%20Run.md) [C](docs/First Run.md) [D](<Docs/@Team/A (b).md>)',
    '',
    '> <img src="LOGO.svg">',
    '',
    '<p>',
    '<img alt="LOGO.svg" src="LOGO.svg">',
    '</p>',
    '',
    '[gone]: Docs/gone.md',
    '[run]: Docs/first%20run.md',
    '[team]: ./Docs/@Team/',
    '[root]: /LOGO.svg',
  ].join('\r\n'))
  const { fixed, report } = fixReadme(root)
  assert.equal(read(root), [
    '\uFEFF# Docs/first%20run.md',
    '',
    'Text `Docs/first%20run.md` stays. [Docs/first%20run.md](docs/First%20Run.md#setup "Docs/first%20run.md")',
    '[![Logo](logo.svg)](docs/First%20Run.md)',
    '[B](docs/First%20Run.md) [C](docs/First%20Run.md) [D](<docs/@team/a%20%28b%29.md>)',
    '',
    '> <img src="logo.svg">',
    '',
    '<p>',
    '<img alt="LOGO.svg" src="logo.svg">',
    '</p>',
    '',
    '[gone]: Docs/gone.md',
    '[run]: docs/First%20Run.md',
    '[team]: ./docs/@team/',
    '[root]: /logo.svg',
  ].join('\r\n'))
  assert.equal(fixed, 11)
  assert.deepEqual(report.findings.map(f => [f.rule, f.line]), [['missing-path', 13]])
  assert.deepEqual(inspectReadme(root).findings, report.findings)
})

test('does not guess at headings, scripts or missing files', t => {
  const text = '# Common options\n\n[A](#common) [B](guide/First%20Run.md) `npm run biuld`\n'
  const root = fixture(t, text)
  writeFileSync(join(root, 'package.json'), '{"scripts":{"build":"x"}}')
  const { fixed, report } = fixReadme(root)
  assert.equal(fixed, 0)
  assert.equal(report.findings.length, 3)
  assert.equal(read(root), text)
})

test('leaves ignored lines alone', t => {
  const text = '[A](LOGO.svg) <!-- rivet-ignore -->\n'
  const root = fixture(t, text)
  assert.equal(fixReadme(root).fixed, 0)
  assert.equal(read(root), text)
})

test('refuses to rewrite a README that is not UTF-8', t => {
  const root = fixture(t, Buffer.from('[A](LOGO.svg) caf\xe9', 'latin1'))
  assert.throws(() => fixReadme(root), { code: 'ERR_RIVET', message: /UTF-8/ })
  assert.equal(readFileSync(join(root, 'README.md')).at(-1), 0xe9)
})

test('never edits an image inside a link when the link itself is written differently', t => {
  const text = '[![Logo](LOGO&.svg)](LOGO&amp;.svg)\n[![Logo](LOGO.svg "a")](L&#79;GO.svg "b")\n'
  const root = fixture(t, text)
  writeFileSync(join(root, 'logo&.svg'), '')
  const { fixed, report } = fixReadme(root)
  assert.equal(read(root), '[![Logo](logo%26.svg)](LOGO&amp;.svg)\n[![Logo](logo.svg "a")](L&#79;GO.svg "b")\n')
  assert.equal(fixed, 2)
  assert.deepEqual(report.findings.map(f => [f.rule, f.line]), [['path-case', 1], ['path-case', 2]])
})
