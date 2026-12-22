# Working on Readme Rivet

- Keep it small: one command, offline, no new dependencies.
- Never run commands found in a README and never fetch a URL.
- `--fix` only makes changes with one right answer. Everything else is a
  suggestion in the message.
- The JSON output and exit codes are public. Don't change them by accident.
- Start a bug fix with a failing test that uses a small made-up project.
- Before a commit, run `npm test` and `npm run check`.
- Work on a branch and open a pull request. Don't push to `main`.
- Write commit messages, the README and tool output in short, plain English.
  Only claim what was tested.
