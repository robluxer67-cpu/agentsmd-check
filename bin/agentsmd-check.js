#!/usr/bin/env node
// agentsmd-check: score AGENTS.md / CLAUDE.md / Cursor rules files and check them against your repo.
"use strict";

const fs = require("fs");
const path = require("path");
const { check } = require("../lib/core.js");
const repo = require("../lib/repo.js");

const VERSION = require("../package.json").version;
const WEB = "https://getagentready.netlify.app/check";
const CANDIDATES = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", "GEMINI.md", ".cursorrules"];

function help() {
  return `agentsmd-check ${VERSION}
Scores your AI agent instructions (AGENTS.md, CLAUDE.md, Cursor rules, Copilot instructions)
and checks them against the repo: do the commands and folders they mention actually exist?

Usage:
  agentsmd-check                 check the agent files in this folder
  agentsmd-check path/to/repo    check the agent files in another folder
  agentsmd-check AGENTS.md       check one file (its folder is used as the repo)

Options:
  --json         print the results as JSON
  --min <score>  exit with code 1 if any file scores below this (for CI)
  --no-repo      only score the text, don't look at the repo
  --no-color     plain output (also: NO_COLOR=1)
  -h, --help     show this help
  -v, --version  show the version

Prefer the browser? ${WEB}`;
}

function parseArgs(argv) {
  const o = { paths: [], json: false, min: null, repo: true, color: process.stdout.isTTY && !process.env.NO_COLOR };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-v" || a === "--version") o.version = true;
    else if (a === "--json") o.json = true;
    else if (a === "--no-repo") o.repo = false;
    else if (a === "--no-color") o.color = false;
    else if (a === "--min") { o.min = Number(argv[++i]); if (!Number.isFinite(o.min)) o.bad = "--min needs a number"; }
    else if (a.startsWith("--min=")) { o.min = Number(a.slice(6)); if (!Number.isFinite(o.min)) o.bad = "--min needs a number"; }
    else if (a.startsWith("-")) o.bad = `unknown option ${a}`;
    else o.paths.push(a);
  }
  return o;
}

function findFiles(dir) {
  const out = [];
  for (const c of CANDIDATES) {
    const p = path.join(dir, c);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) out.push(p);
  }
  const rules = path.join(dir, ".cursor", "rules");
  try {
    for (const f of fs.readdirSync(rules).sort()) if (/\.mdc?$/.test(f)) out.push(path.join(rules, f));
  } catch (e) { /* no cursor rules */ }
  return out;
}

// the folder a file's instructions apply to: .cursor/rules/x.mdc and .github/... belong to the repo root above them
function repoRootFor(file) {
  let d = path.dirname(path.resolve(file));
  const parts = d.split(path.sep);
  const iCursor = parts.lastIndexOf(".cursor");
  if (iCursor > 0) return parts.slice(0, iCursor).join(path.sep) || path.sep;
  if (path.basename(d) === ".github") return path.dirname(d);
  return d;
}

function paint(on) {
  const c = (code) => (s) => (on ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return { bold: c("1"), dim: c("2"), red: c("31"), green: c("32"), yellow: c("33"), cyan: c("36") };
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { console.log(help()); return 0; }
  if (o.version) { console.log(VERSION); return 0; }
  if (o.bad) { console.error(`agentsmd-check: ${o.bad}\nRun agentsmd-check --help for usage.`); return 2; }

  const targets = o.paths.length ? o.paths : ["."];
  const files = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) { console.error(`agentsmd-check: ${t} not found`); return 2; }
    if (fs.statSync(t).isDirectory()) {
      const found = findFiles(t);
      if (!found.length) {
        console.error(`agentsmd-check: no AGENTS.md, CLAUDE.md, Cursor rules or Copilot instructions in ${path.resolve(t)}`);
        return 2;
      }
      files.push(...found);
    } else files.push(t);
  }

  const results = files.map((f) => {
    const text = fs.readFileSync(f, "utf8");
    const r = check(text);
    const root = repoRootFor(f);
    r.file = path.relative(process.cwd(), path.resolve(f)) || path.basename(f);
    r.repo = o.repo ? repo.check(root, text) : null;
    return r;
  });

  if (o.json) {
    console.log(JSON.stringify(results.map((r) => ({ file: r.file, score: r.pointsTo ? null : r.score, grade: r.pointsTo ? null : r.grade, pointsTo: r.pointsTo, stats: r.stats,
      passed: r.results.filter((x) => x.ok).map(({ id, label, pts }) => ({ id, label, pts })),
      missing: r.results.filter((x) => !x.ok).map(({ id, label, pts, fix }) => ({ id, label, pts, fix })),
      penalties: r.penalties, repo: r.repo })), null, 2));
  } else {
    const p = paint(o.color);
    for (const r of results) {
      if (r.pointsTo) {
        const target = path.join(path.dirname(path.resolve(r.file)), r.pointsTo);
        const scored = results.some((x) => path.resolve(x.file) === path.resolve(target));
        if (fs.existsSync(target)) {
          console.log(`\n${p.bold(r.file)}  ${p.dim("points to")} ${r.pointsTo}${scored ? p.dim(" (scored separately)") : p.dim(` (run agentsmd-check ${path.relative(process.cwd(), target)} to score it)`)}`);
        } else {
          console.log(`\n${p.bold(r.file)}  ${p.red("✗")} points to ${r.pointsTo}, but that file doesn't exist`);
        }
        continue;
      }
      const col = r.score >= 85 ? p.green : r.score >= 50 ? p.cyan : r.score >= 25 ? p.yellow : p.red;
      console.log(`\n${p.bold(r.file)}  ${col(p.bold(r.score + "/100"))}  ${r.grade}  ${p.dim(`(${r.stats.lines} lines, ${r.stats.commands} commands)`)}`);
      const misses = r.results.filter((x) => !x.ok).sort((a, b) => b.pts - a.pts);
      for (const pen of r.penalties) console.log(`  ${p.red("✗")} ${pen.label} ${p.dim(pen.pts + " pts")}\n    ${pen.fix}`);
      for (const x of misses) console.log(`  ${p.yellow("○")} ${x.label} ${p.dim("+" + x.pts + " pts")}\n    ${x.fix}`);
      const ok = r.results.filter((x) => x.ok);
      if (ok.length) console.log(`  ${p.green("✓")} ${ok.map((x) => x.label).join(p.dim(" · "))}`);
      if (r.repo) {
        if (r.repo.findings.length || r.repo.summary.length) console.log(`\n  ${p.bold("Checked against the repo")}`);
        for (const f of r.repo.findings) console.log(`  ${p.red("✗")} ${f.label}${f.detail ? "\n    " + p.dim(f.detail) : ""}`);
        if (r.repo.summary.length) console.log(`  ${p.green("✓")} ${r.repo.summary.join(p.dim(" · "))}`);
      }
    }
    console.log(p.dim(`\nScores are a guide, not a verdict. Browser version: ${WEB}`));
  }

  if (o.min != null && results.some((r) => !r.pointsTo && r.score < o.min)) return 1;
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`agentsmd-check: ${e && e.message ? e.message : e}`);
  process.exitCode = 2;
}
