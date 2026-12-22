import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { check, inspectReadme } from '../lib/check.js'

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'rivet-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  return root
}

test('preserves the filename and checks local fragments against that file', t => {
  const root = fixture(t, {
    'readme.md': '# Start `here`!\n\n[Here](#start-here)\n[Gone](#removed)',
  })
  const { file, findings } = inspectReadme(root)
  assert.equal(file, 'readme.md')
  assert.deepEqual(findings.map(f => [f.rule, f.line]), [['missing-anchor', 4]])
  assert.match(findings[0].message, /#removed.*readme\.md/)
})

test('combines link and script findings in source order without copying script values', t => {
  const root = fixture(t, {
    'README.md': '`npm run biuld`\n[Guide](missing.md)\n`npm run build`\n`npm test`',
    'package.json': JSON.stringify({ scripts: { build: 'private-sentinel' } }),
  })
  const { findings } = inspectReadme(root)
  assert.deepEqual(findings.map(f => [f.rule, f.line]), [
    ['missing-script', 1], ['missing-path', 2], ['missing-script', 4],
  ])
  assert.match(findings[0].message, /npm run build/)
  assert.doesNotMatch(JSON.stringify(findings), /private-sentinel/)
  assert.deepEqual(check(root), findings)
})

test('reports the exact spelling from disk even on case-insensitive hosts', t => {
  const root = fixture(t, {
    'README.md': '# Guide\n\n[Start](Docs/SETUP.md#install)',
    'docs/setup.md': '## Install',
  })
  const results = check(root)
  assert.equal(results.length, 1)
  assert.equal(results[0].line, 3)
  assert.equal(results[0].rule, 'path-case')
  assert.match(results[0].message, /docs\/setup\.md#install/)
  writeFileSync(join(root, 'README.md'), '[Start](docs/setup.md#install)')
  assert.deepEqual(check(root), [])
})

test('links, reference definitions and images point to useful source lines', t => {
  const root = fixture(t, {
    'README.md': '[First][doc]\n[Second][doc]\n![Badge](logo.png)\n\n[doc]: notes.md\n',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [
    ['missing-path', 3],
    ['missing-path', 5],
  ])
})

test('handles encoded paths, fragments in other Markdown files and duplicate headings', t => {
  const root = fixture(t, {
    'README.md': [
      '# Intro',
      '## Intro',
      '[A](#intro-1)',
      '[B](<docs/Local tips.md#hello-world>)',
      '[C](/docs/Local%20tips.md?plain=1#%E0%B9%84%E0%B8%97%E0%B8%A2)',
      '[Bad](docs/Local%20tips.md#old-name)',
    ].join('\n'),
    'docs/Local tips.md': '# Hello *World*!\n\n## ไทย',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [['missing-anchor', 6]])
})

test('ignores web links, images in code, comments and non-Markdown fragments', t => {
  const root = fixture(t, {
    'README.md': [
      '[Web](https://example.invalid/path) [Mail](mailto:me@example.invalid) [CDN](//example.invalid)',
      '~~~markdown', '[Ignored](absent.md)', '~~~',
      '<!-- [Ignored](missing) -->', '[Source](code.js#L12)', '[Directory](.)',
    ].join('\n'),
    'code.js': '',
  })
  assert.deepEqual(check(root), [])
})

test('rejects links that traverse the project boundary and malformed escapes', t => {
  const root = fixture(t, { 'README.md': '[A](../private.md)\n[B](%2e%2e%2ffile)\n[C](a%ZZ.md)' })
  assert.deepEqual(check(root).map(f => f.rule), ['unsafe-path', 'unsafe-path', 'invalid-link'])
})

test('suggests forward slashes for a Windows-style path inside the project', t => {
  const root = fixture(t, {
    'README.md': '[A](docs\\setup.md)\n[B](docs%5Csetup.md)\n[C](../setup.md)',
    'docs/setup.md': '# Setup',
  })
  const findings = check(root)
  assert.deepEqual(findings.map(f => f.rule), ['unsafe-path', 'unsafe-path', 'unsafe-path'])
  assert.match(findings[0].message, /forward slashes/)
  assert.match(findings[1].message, /forward slashes/)
  assert.match(findings[2].message, /inside this checkout/)
})

test('rejects encoded control characters without echoing them in findings', t => {
  const root = fixture(t, {
    'README.md': '[A](#one%0Atwo)\n[B](#%1B%5B31m)\n[C](#one%E2%80%A8two)',
  })
  const findings = check(root)
  assert.deepEqual(findings.map(f => f.rule), ['invalid-link', 'invalid-link', 'invalid-link'])
  for (const { message } of findings) assert.doesNotMatch(message, /[\r\n\x1b\u2028]/)
})

test('rejects line breaks decoded from HTML entities in a query', t => {
  const root = fixture(t, { 'README.md': '[Guide](readme.md?a=one&#10;two)' })
  const issues = check(root)
  assert.deepEqual(issues.map(f => f.rule), ['invalid-link'])
  assert.doesNotMatch(issues[0].message, /[\r\n]/)
})

test('never follows directory links to read a document outside the project', t => {
  const outside = fixture(t, { 'private.md': '# Secret' })
  const root = fixture(t, { 'README.md': '[A](share/private.md#secret)\n[B](share/../README.md)' })
  symlinkSync(outside, join(root, 'share'), 'junction')
  assert.deepEqual(check(root).map(f => f.rule), ['unsafe-path', 'unsafe-path'])
})

test('only reads regular Markdown files when checking fragments', t => {
  const root = fixture(t, {
    'README.md': '[Folder](examples.md/#list)\n[File](guide.md/)\n[Other](guide.md/missing)',
    'examples.md/index.md': '# List',
    'guide.md': '# Guide',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [
    ['missing-path', 2], ['missing-path', 3],
  ])
})

test('handles named anchors and heading labels with formatting', t => {
  const root = fixture(t, {
    'README.md': [
      '## <a id="one"></a> **Read** [this](#one)',
      '[Heading](#read-this) [Alias](#one)',
      '<a name = "legacy"></a>',
      '[Alias](#legacy)',
    ].join('\n'),
  })
  assert.deepEqual(check(root), [])
})

test('reports a missing README as an input error and never quotes broken manifest contents', t => {
  const root = fixture(t, {})
  assert.throws(() => check(root), /README\.md/)
  writeFileSync(join(root, 'README.md'), '# Hello')
  writeFileSync(join(root, 'package.json'), '{ private-sentinel')
  assert.throws(() => check(root), e => e.code === 'ERR_RIVET' && /package\.json/.test(e.message) &&
    /package\.json/.test(e.message) && !e.message.includes('sentinel'))
  for (const contents of ['null', '[]', '{"scripts": []}', '{"scripts": null}', '{"scripts":{"build":null,"test":42}}']) {
    writeFileSync(join(root, 'package.json'), contents)
    assert.throws(() => check(root), { code: 'ERR_RIVET', message: /package\.json/ })
  }
})

test('accepts HTML headings, any element id, page-top links and GitHub letter case', t => {
  const root = fixture(t, {
    'README.md': [
      '<h1 align="center">',
      '',
      'Tide *Notes*',
      '',
      '</h1>',
      '',
      '<h2><img src="logo.svg"> Q&amp;A</h2>',
      '',
      '<p id="usage">Usage</p>',
      '',
      '### `CloseEvent`',
      '',
      '[A](#tide-notes) [B](#qa) [C](#usage) [D](#CloseEvent) [E](#top) [F](#readme)',
      '[G](#Usage-notes)',
    ].join('\n'),
    'logo.svg': '',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [['missing-anchor', 14]])
})

test('checks local HTML links and images on their own lines', t => {
  const root = fixture(t, {
    'README.md': [
      '<p align="center">',
      '  <a href="#start"><img alt="a > b" src="Docs/logo.svg"></a>',
      '  <source media="dark" srcset="docs/logo.svg 1x, docs/gone.svg 2x">',
      "  <a href='https://example.invalid/x'><img src=\"https://example.invalid/w_1,h_2/x.png\"></a>",
      '</p>',
      '',
      '<!-- <img src="old.png"> -->',
      '',
      '# Start',
      '',
      'See <a href="docs/setup.md">setup</a>.',
    ].join('\n'),
    'docs/logo.svg': '',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [
    ['path-case', 2], ['missing-path', 3], ['missing-path', 11],
  ])
})

test('reports a link that GitHub shows as text because its path has spaces', t => {
  const root = fixture(t, {
    'README.md': '[Guide](docs/First Run.md#setup)\n[Case](docs/first run.md)\n[Note](see the docs) and f[0](a b)',
    'docs/First Run.md': '# Setup',
  })
  const findings = check(root)
  assert.deepEqual(findings.map(f => [f.rule, f.line]), [['unescaped-space', 1], ['unescaped-space', 2]])
  assert.match(findings[0].message, /docs\/First%20Run\.md#setup$/)
  assert.match(findings[1].message, /docs\/First%20Run\.md$/)
})

test('an ignore comment covers its own line and the block below it, nothing else', t => {
  const root = fixture(t, {
    'README.md': [
      '<!-- rivet-ignore -->',
      '```sh',
      'npm start',
      '```',
      '',
      '`npm start`',
      '',
      '[A](gone.md) <!-- rivet-ignore -->',
      '[B](gone.md)',
    ].join('\n'),
    'package.json': '{}',
  })
  assert.deepEqual(check(root).map(f => [f.rule, f.line]), [['missing-script', 6], ['missing-path', 9]])
})

test('suggests a moved file or a renamed heading only when there is one candidate', t => {
  const root = fixture(t, {
    'README.md': [
      '## Common options',
      '## ⚡️ Motion',
      '## Install on Linux',
      '## Install on Windows',
      '[A](docs/getting-started.md)',
      '[B](docs/index.md)',
      '[C](#common)',
      '[D](#-motion)',
      '[E](#install)',
      '[F](rfcs/README.md)',
    ].join('\n'),
    'guides/Getting Started.md': '',
    'a/index.md': '',
    'b/index.md': '',
    'node_modules/x/getting-started.md': '',
  })
  const [moved, twice, renamed, emoji, both, itself] = check(root).map(f => f.message)
  assert.match(moved, /Did you mean guides\/Getting%20Started\.md\?$/)
  assert.doesNotMatch(twice, /Did you mean/)
  assert.match(renamed, /Did you mean #common-options\?$/)
  assert.match(emoji, /Did you mean #%EF%B8%8F-motion\?$/)
  assert.doesNotMatch(both, /Did you mean/)
  assert.doesNotMatch(itself, /Did you mean/)
})

test('accepts relative links to GitHub pages but not to files outside the project', t => {
  const pages = ['issues', 'issues/new?template=bug.md', 'pulls', 'actions/workflows/ci.yml/badge.svg', 'releases/latest', 'wiki', 'tree/main/docs']
  const root = fixture(t, {
    'README.md': pages.map(page => `[A](../../${page})`).join('\n') +
      '\n[B](../../secret.txt)\n[C](../issues)',
  })
  assert.deepEqual(check(root).map(({ line, rule }) => [line, rule]), [[8, 'unsafe-path'], [9, 'unsafe-path']])
})

test('accepts line links into Markdown files and the ids GitHub puts on headings', t => {
  const root = fixture(t, {
    'README.md': '# Install\n[A](docs/G.md?plain=1#L14) [B](docs/G.md?plain=1#L1C1-L2C3) [C](#user-content-install)\n[D](docs/G.md#L14)',
    'docs/G.md': '# Guide',
  })
  assert.deepEqual(check(root).map(({ line, rule }) => [line, rule]), [[3, 'missing-anchor']])
})

test('accepts a heading that starts or ends with an icon', t => {
  const root = fixture(t, {
    'README.md': [
      '## <img src="a.svg"> Features', '', '## Usage ![Icon](a.svg)', '', '<h2><img src="a.svg"> Setup</h2>', '',
      '[A](#-features) [B](#features) [C](#usage-) [D](#-setup)', '[E](#-usage)',
    ].join('\n'),
    'a.svg': '',
  })
  assert.deepEqual(check(root).map(({ line, rule }) => [line, rule]), [[8, 'missing-anchor']])
})

test('does not read a one-word footnote as a link', t => {
  const root = fixture(t, { 'README.md': 'Old[^1]\n\n[^1]: Deprecated.\n[a]: gone.md\n' })
  assert.deepEqual(check(root).map(({ line, rule }) => [line, rule]), [[4, 'missing-path']])
})

test('every ignore comment in a block of HTML counts', t => {
  const root = fixture(t, {
    'README.md': '<p>\n<img src="a.png"> <!-- rivet-ignore -->\n<img src="b.png"> <!-- rivet-ignore -->\n<img src="c.png">\n</p>',
  })
  assert.deepEqual(check(root).map(({ line }) => line), [4])
})

// Windows has no such mode, and root can read everything.
test('a folder that cannot be read does not stop the check', { skip: !process.getuid?.() }, t => {
  const root = fixture(t, { 'README.md': '[A](gone.md)', 'data/gone.md': '' })
  chmodSync(join(root, 'data'), 0)
  try {
    assert.deepEqual(check(root).map(({ rule }) => rule), ['missing-path'])
  } finally {
    chmodSync(join(root, 'data'), 0o755)
  }
})
