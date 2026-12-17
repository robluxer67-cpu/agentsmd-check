# agentsmd-check

Checks the instructions you give AI coding agents (`AGENTS.md`, `CLAUDE.md`, Cursor rules, Copilot instructions) and tells you what to fix.

It does two things:

1. **Scores the file out of 100.** Does it give the exact commands to install, test and lint? Can the agent run a single test? Are there clear "don't touch" rules, a definition of done, a folder map? It also flags vague lines ("write clean code"), leftover TODOs and anything that looks like a secret.
2. **Checks it against your repo.** Agent files go stale. A script gets renamed, a folder moves, the team switches from npm to pnpm, and the agent keeps following the old instructions. agentsmd-check reads your `package.json` files, Makefiles and justfile, and tells you when a command or folder in the file doesn't exist anymore.

No dependencies, nothing is uploaded, and it never runs the commands it checks.

## Try it

In your browser, no install: **[getagentready.netlify.app/check](https://getagentready.netlify.app/check)** (scoring only; the repo checks need the command line).

From your project folder, with Node 16 or newer:

```bash
npx github:robluxer67-cpu/agentsmd-check
```

Or clone it and run the file directly:

```bash
git clone https://github.com/robluxer67-cpu/agentsmd-check
node agentsmd-check/bin/agentsmd-check.js path/to/your/repo
```

## What the output looks like

This is the real output for the small project in [`example/`](example), which has a few stale lines on purpose:

```
AGENTS.md  75/100  Good  (19 lines, 5 commands)
  ○ How to run a single test +10 pts
    Show how to run ONE test (for example `pytest path/to/test_file.py::test_name`). It lets the agent iterate in seconds instead of running the whole suite.
  ○ A definition of done +10 pts
    End with a short Definition of done: tests added, checks passing, no debug output, summary written.
  ○ Project-specific conventions +5 pts
    Add the conventions specific to your stack (for example: Server Components by default, no `any`, wrap errors with context).
  ✓ Exact commands an agent can run · How to run the tests · Lint / type-check / format commands · Which package manager to use · Clear boundaries (what not to do) · A rule about secrets and .env files · Says what the project is and its stack · A map of the important folders · Organised with headings

  Checked against the repo
  ✗ `npm run lint` uses npm, but this repo uses pnpm
    The repo has pnpm-lock.yaml and no npm lockfile, so an agent following this line may install with the wrong tool and rewrite the lockfile.
  ✗ `pnpm typecheck`: no "typecheck" script in package.json or any other package here
    Scripts in package.json: dev, test, lint, build.
  ✗ `src/jobs/` is in the folder map but doesn't exist
  ✓ 3 commands match package.json · 3 folders in the map exist

CLAUDE.md  points to AGENTS.md (scored separately)
```

## Options

```
agentsmd-check                 check the agent files in this folder
agentsmd-check path/to/repo    check the agent files in another folder
agentsmd-check AGENTS.md       check one file

--json         results as JSON
--min <score>  exit with code 1 if a file scores below this (handy in CI)
--no-repo      score the text only
--no-color     plain output (NO_COLOR=1 works too)
```

It looks for `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.cursor/rules/*.mdc` and `.github/copilot-instructions.md`. A file that only points somewhere else (like a `CLAUDE.md` that just says `@AGENTS.md`) is recognised as a pointer and not scored on its own.

### In CI

```yaml
- run: npx github:robluxer67-cpu/agentsmd-check --min 60
```

## How the repo checks stay quiet when they should

A linter that cries wolf gets ignored, so the repo checks only report what they can be sure of:

- `pnpm vitest` or `yarn biome check .` run a tool, not a script, so they're not flagged.
- In a monorepo, a script that exists in any package counts, and `cd api && pnpm dev`, `--cwd`, `--prefix` and `-C` are followed to the right `package.json`.
- Makefiles with `include`, `define` or pattern rules are trusted, since their targets can't be listed safely.
- Folder-map entries only count if they're anchored in a real folder; gitignored and build-output folders are skipped.
- Global installs (`npm i -g ...`) are fine with any package manager.

We ran it over the agent files in about 150 real open-source repos, and tuned it until every repo finding left was a real stale line.

## Scores are a guide

The score checks for the facts agents most often miss. A short file can be exactly right for a small project, and a high score doesn't make the advice in a file correct. Use the list of fixes, not the number.

## License

MIT

---

<sub>Made by the people behind [agentready](https://getagentready.netlify.app/check), which writes these files from your repo.</sub>
