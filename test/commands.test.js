import assert from 'node:assert/strict'
import test from 'node:test'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { checkCommands } from '../lib/commands.js'

function check(markdown, scripts = {}, hasServer = false) {
  return checkCommands(fromMarkdown(markdown), scripts, hasServer)
}

test('reports inline commands with the matching line and an obvious correction', () => {
  const issues = check('## Setup\n\n- Try `npm run buidl` or `npm run build`.', {
    build: 'vite build',
  })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].line, 3)
  assert.equal(issues[0].rule, 'missing-script')
  assert.match(issues[0].message, /buidl.*npm run build/)
})

test('finds commands in prompted shell examples and unlabeled fences with exact lines', () => {
  const issues = check([
    '~~~bash',
    '$ npm ci && npm run build  # First build',
    'npm run-script test:unit',
    '',
    'npm run ok && npm test',
    '~~~',
    '',
    '~~~',
    '> npm stop',
    '~~~',
  ].join('\r\n'), { ok: 'echo ok' })

  assert.deepEqual(issues.map(issue => issue.line), [2, 3, 5, 9])
  for (const [index, name] of ['build', 'test:unit', 'test', 'stop'].entries()) {
    assert.equal(issues[index].rule, 'missing-script')
    assert.ok(issues[index].message.includes(name))
    assert.match(issues[index].message, /package\.json/)
  }
})

test('recognizes npm defaults and ignores listing commands', () => {
  const markdown = '`npm start` `npm run start` `npm restart` `npm run env` `npm run`'
  assert.equal(check(markdown).length, 3)
  assert.deepEqual(check(markdown, {}, true), [])
  assert.deepEqual(check(markdown, { start: 'node index.js' }), [])
  assert.deepEqual(check('`npm restart`', { stop: 'node stop.js' }), [])
})

test('skips optional scripts, workspaces and custom directories', () => {
  assert.deepEqual(check([
    '~~~sh',
    'npm run lint --if-present',
    'npm run --if-present build',
    'npm test --workspace=web',
    'npm run dev -w web',
    'npm run check --workspaces',
    'npm run check -ws',
    'npm --prefix ./site run format',
    'npm run start --prefix ./site',
    '~~~',
  ].join('\n')), [])
})

test('counts physical command lines and distinguishes forwarded options from npm flags', () => {
  const issues = check([
    '~~~sh',
    'npm ci && \\',
    '  npm run build -- --if-present',
    'npm run lint \\',
    '  --workspace=web',
    '~~~',
    '',
    '    npm run "watch"',
  ].join('\n'))
  assert.deepEqual(issues.map(issue => issue.line), [3, 8])
  assert.match(issues[0].message, /build/)
  assert.match(issues[1].message, /watch/)
})

test('stops comparing scripts after cd and resumes with the next example', () => {
  const issues = check([
    '~~~console',
    '$ cd "sample app" && npm run prepare',
    '$ npm run test:sample',
    '~~~',
    '',
    'Try `npm test`.',
  ].join('\n'))
  assert.deepEqual(issues.map(issue => issue.line), [6])
})

test('stops comparing scripts after PowerShell and cmd directory changes', () => {
  for (const move of ['Push-Location packages/api', 'Pop-Location', 'chdir packages\\api', 'cd..', 'cd\\api']) {
    assert.deepEqual(check(`~~~powershell\n${move}\nnpm run migrate\n~~~`), [], move)
  }
})

test('skips a one-line subshell that changes directory and checks the next line', () => {
  const issues = check([
    '~~~sh',
    '(cd packages/api && npm run migrate && npm start)',
    'npm run lint',
    '~~~',
  ].join('\n'))
  assert.deepEqual(issues.map(issue => issue.line), [3])
})

test('ignores prose, other languages, examples inside strings, comments and dynamic scripts', () => {
  assert.deepEqual(check([
    'Example npm run outside. `run npm test`',
    '`npm run build compiles the app`',
    '`npm test runs the unit tests`',
    '~~~js',
    'npm run inside',
    '~~~',
    '~~~shell',
    '# npm run skipped',
    'npm ci # install && npm run skipped',
    'echo "example && npm run skipped --silent"',
    'npm run $TASK',
    'npm run build:${TARGET}',
    'npm run "test:$target"',
    'npm run <script>',
    '~~~',
  ].join('\n')), [])
})

test('checks only own script keys and never repeats command arguments', () => {
  const issues = check('`npm run constructor -- --value=private-argument`')
  assert.equal(issues.length, 1)
  assert.match(issues[0].message, /constructor/)
  assert.doesNotMatch(issues[0].message, /private-argument/)
})

test('checks pnpm run commands and skips recursive or filtered ones', () => {
  const issues = check([
    '~~~sh',
    'pnpm run biuld',
    'pnpm test',
    'pnpm run build -r',
    'pnpm run build --filter=web',
    'pnpm --filter web run dev',
    'pnpm eslint .',
    '~~~',
  ].join('\n'), { build: 'vite build' })
  assert.deepEqual(issues.map(issue => issue.line), [2, 3])
  assert.match(issues[0].message, /"pnpm run build"/)
})
