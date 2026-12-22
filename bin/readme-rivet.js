#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { parseArgs } from 'node:util'
import { findMarkdown, findReadme, inspect } from '../lib/check.js'
import { fixReadme } from '../lib/fix.js'
import { installHook } from '../lib/hook.js'

const help = `readme-rivet [options] [directory]

Check links, heading anchors and npm scripts in a README or every Markdown file.
The directory defaults to the current working directory.

  --all            Check every Markdown file, not only the README
  --ignore <path>  With --all, skip a file or folder. Can be repeated
  --fix            Correct links that have one right answer
  --install-hook   Run this check before every Git commit
  --json           Print the filename and findings as JSON
  --github         Mark each finding on its line in GitHub Actions
  -h, --help       Show this help
  -v, --version    Show the installed version

Put <!-- rivet-ignore --> above a block, or at the end of a line, to skip it.

Exit codes: 0 clean, 1 findings, 2 invalid input`

// Colour only in a real terminal. hasColors also respects NO_COLOR.
const color = process.stdout.hasColors?.() ?? false
const paint = (code, text) => color ? `\x1b[${code}m${text}\x1b[0m` : text
const [green, yellow, grey] = [32, 33, 90]

// Names and links can contain terminal escapes, line breaks or direction overrides.
const safe = text => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, encodeURIComponent)

function fail(message) {
  console.error(`readme-rivet: ${safe(message)}`)
  return 2
}

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`
const publicFindings = findings => findings.map(({ line, rule, message }) => ({ line, rule, message }))

// GitHub Actions reads these lines and shows each finding beside the code.
function annotate(directory, file, { line, rule, message }) {
  const data = text => safe(text).replace(/%/g, '%25')
  const property = text => data(text).replace(/:/g, '%3A').replace(/,/g, '%2C')
  const path = posix.join(directory.replaceAll('\\', '/'), file)
  console.log(`::error file=${property(path)},line=${line},title=${property(rule)}::${data(message)}`)
}

function printReports(reports, { json, github, all }, directory = '.') {
  if (json) {
    const files = reports.map(({ file, findings }) => ({ file, findings: publicFindings(findings) }))
    console.log(JSON.stringify(all ? { files } : files[0]))
    return
  }
  const findings = reports.flatMap(report => report.findings)
  if (!findings.length) {
    console.log(paint(green, all ? `${count(reports.length, 'Markdown file')} passed.` : `${safe(reports[0].file)} passed.`))
    return
  }
  for (const { file, findings } of reports) {
    for (const finding of findings) {
      const { line, rule, message } = finding
      if (github) annotate(directory, file, finding)
      else console.log(`${paint(grey, `${safe(file)}:${line}`)} ${paint(yellow, `[${rule}]`)} ${safe(message)}`)
    }
  }
  const fixable = findings.filter(({ fix }) => fix).length
  const broken = reports.filter(({ findings }) => findings.length).length
  const total = count(findings.length, 'finding') + (all ? ` in ${broken} of ${count(reports.length, 'Markdown file')}.` : '.')
  const which = findings.length === 1 ? 'it' : `${fixable} of them`
  console.log(fixable ? `${total} Run with --fix to correct ${which}.` : total)
}

function main() {
  let args
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        json: { type: 'boolean' },
        fix: { type: 'boolean' },
        'install-hook': { type: 'boolean' },
        all: { type: 'boolean' },
        ignore: { type: 'string', multiple: true },
        github: { type: 'boolean' },
      },
    })
  } catch {
    return fail('Invalid option. Run readme-rivet --help for usage.')
  }

  const { values, positionals } = args
  if (positionals.length > 1) return fail('Specify at most one directory.')
  if (values.help) {
    console.log(help)
    return 0
  }
  if (values.version) {
    const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    console.log(JSON.parse(manifest).version)
    return 0
  }

  const [directory] = positionals
  const { all = false, ignore = [] } = values
  if (ignore.length && !all) return fail('Use --ignore together with --all.')
  if (values.json && values.github) return fail('Use either --json or --github.')

  let reports
  try {
    if (values['install-hook']) {
      const { checks } = installHook(directory, { all, ignore })
      console.log(`Rivet will check ${checks} before every commit. Delete the pre-commit hook to stop.`)
      return 0
    }
    const files = all ? findMarkdown(directory, ignore) : [findReadme(directory)]
    const project = { documents: new Map() }
    reports = files.map(file => {
      if (!values.fix) return inspect(directory, file, project)
      const { fixed, report } = fixReadme(directory, file)
      if (fixed && !values.json) console.log(paint(green, `Corrected ${count(fixed, 'link')} in ${safe(file)}.`))
      return report
    })
  } catch (error) {
    if (error.code === 'ERR_RIVET') return fail(error.message)
    return fail('Check that Rivet can read the Markdown files and the files they link to.')
  }

  printReports(reports, { ...values, all }, directory)
  return reports.some(({ findings }) => findings.length) ? 1 : 0
}

process.exitCode = main()
