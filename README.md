<h1 align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/banner-still.webp">
    <img src="docs/banner.webp" width="100%" alt="Readme Rivet">
  </picture>
</h1>

<p align="center">
  Finds broken links, headings and npm scripts in your README and docs, and fixes the ones it can.
</p>

<p align="center">
  <a href="https://github.com/iTz-LENNY/readme-rivet/actions/workflows/ci.yml"><img src="https://github.com/iTz-LENNY/readme-rivet/actions/workflows/ci.yml/badge.svg" alt="Check"></a>
</p>

<p>
  <picture>
    <source media="(max-width: 600px)" srcset="docs/example-small.svg">
    <img src="docs/example.svg" width="100%" alt="Rivet finds a link with the wrong letter case and a missing npm script. With --fix it corrects the link and still reports the script.">
  </picture>
</p>

A link can open fine on your computer and still be a 404 on GitHub. Rivet
compares your Markdown with the files in your project, so you find out before
your readers do.

🔗 &nbsp;**Links and images** that point to a missing file or use the wrong letter case<br>
⚓ &nbsp;**Headings** that were renamed, so `#links` to them stopped working<br>
📦 &nbsp;**npm and pnpm scripts** that aren't in your `package.json`<br>
📚 &nbsp;**Every Markdown file** in the project, or only the README<br>
🔧 &nbsp;**One command to fix** the mistakes that have one right answer<br>
🔒 &nbsp;**Works offline** and never runs the commands in your README

## ⚡ Try it

Run this in your project. You need Git and Node.js 22 or newer.

```sh
npx github:iTz-LENNY/readme-rivet --all
```

## 🚀 Install

You need Git and Node.js 22 or newer. The commands are the same in PowerShell
and in a POSIX shell.

```sh
git clone https://github.com/iTz-LENNY/readme-rivet.git
cd readme-rivet
npm ci --ignore-scripts
npm install --global .
```

Keep the folder, because the `readme-rivet` command runs from it.

## 🔩 Use

Run it in the folder that contains your README.

```sh
# Check the README
readme-rivet

# Check every Markdown file
readme-rivet --all

# Skip a file or folder
readme-rivet --all --ignore test/samples

# Fix links with one right answer
readme-rivet --fix

# Check before every Git commit
readme-rivet --install-hook

# Check another folder
readme-rivet ../my-project

# Print the findings as JSON
readme-rivet --json
```

To try it on a broken README, run `readme-rivet examples/broken` in the folder
you cloned.

**Check every file.** In a Git repository, `--all` leaves out files that Git
ignores. Add it to `--fix`, `--json` or `--install-hook` to use them on every
file.

**Check every commit.** Run `readme-rivet --install-hook` once in a project.
Git then stops a commit when Rivet has a finding, and stays silent when it
doesn't. It reads the files in your folder, not the staged copies, and it never
replaces a hook you already have.

**Skip something.** Put `<!-- rivet-ignore -->` at the end of a line, or on its
own line above a block.

## ✅ Use it on GitHub

Save this as `.github/workflows/docs.yml`. Rivet then checks every push and pull
request, and marks each finding on its line.

```yaml
name: Docs
on: [push, pull_request]
permissions:
  contents: read
jobs:
  rivet:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: iTz-LENNY/readme-rivet@v1
        with:
          # Optional. One file or folder per line.
          ignore: |
            test/samples
```

Set `all: false` to check only the README, or `directory` to check one folder.

## 🔍 What it finds

| Finding | Meaning | Fixable |
| --- | --- | :-: |
| `missing-path` | The file or image isn't there. | |
| `path-case` | The letter case differs from the name on disk. | ✅ |
| `unescaped-space` | Spaces in the path make GitHub show plain text. | ✅ |
| `missing-anchor` | No heading matches the `#link`. | |
| `missing-script` | A command names a script you don't have. | |
| `unsafe-path` | The link leaves the project, follows a symlink or uses `\`. | `\` only |
| `invalid-link` | The link has broken percent encoding. | |

When a file has moved or a heading was renamed, Rivet suggests the closest
match but leaves the change to you. `--fix` also skips a link it can't edit
safely, such as some HTML inside a list.

**It doesn't check** web addresses, Yarn or Bun scripts, workspaces, commands that run after `cd`, or
whether a linked file is committed to Git. In a sparse checkout, files that are not
on disk count as missing. For web addresses, use a tool such as
[lychee](https://github.com/lycheeverse/lychee) next to it.

<details>
<summary>Exit codes for scripts and CI</summary>

| Code | Meaning |
| --- | --- |
| `0` | Nothing to report. |
| `1` | There are findings. |
| `2` | Rivet couldn't check a file, for example because it is over 2 MiB. The reason is on standard error. |

</details>

## 🤝 Contributing

Run `npm test` before you open a pull request. For a bug, add a small made-up
project that shows it. Tests run on Linux with Node.js 22 and on Windows with
Node.js 24. macOS isn't tested yet.

[MIT license](LICENSE)
