// agentsmd-check: compares an agent instructions file with the repo it lives in.
// Read-only: it only reads files. It never runs the commands it checks.
//
// It reports only what it can be sure of. When a command could be valid in a way it can't see
// (a binary from node_modules, a script in another package, a generated Makefile target),
// it stays quiet rather than guess.
"use strict";

const fs = require("fs");
const path = require("path");

const JS_LOCKS = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lockb", "bun"], ["bun.lock", "bun"], ["package-lock.json", "npm"]];
const PY_LOCKS = [["uv.lock", "uv"], ["poetry.lock", "poetry"], ["Pipfile.lock", "pipenv"], ["pdm.lock", "pdm"]];
// subcommands that belong to the package manager itself, not to package.json scripts
const PM_BUILTINS = new Set([
  "install", "i", "ci", "add", "remove", "rm", "uninstall", "un", "update", "up", "upgrade", "outdated", "audit",
  "exec", "x", "dlx", "create", "init", "link", "unlink", "list", "ls", "why", "info", "view", "pack", "publish",
  "config", "store", "prune", "rebuild", "dedupe", "patch", "patch-commit", "import", "env", "setup", "version",
  "fetch", "workspace", "workspaces", "cache", "global", "bin", "root", "help", "login", "logout", "whoami",
  "set", "plugin", "constraints", "node", "dedup", "approve-builds", "self-update", "licenses", "pm", "--version", "-v",
  "recursive", "run", "change", "deploy", "fund", "doctor", "explain", "query", "dist-tag", "deprecate", "unpublish",
  "search", "sbom", "shrinkwrap",
]);
// command-line tools people run through `pnpm <tool>` / `yarn <tool>` without a script of that name
const KNOWN_BINS = new Set(["biome", "changeset", "playwright", "tsc", "vitest", "jest", "nx", "turbo", "eslint", "prettier",
  "tsx", "ts-node", "vite", "next", "nuxt", "astro", "svelte-kit", "prisma", "drizzle-kit", "lerna", "knip", "oxlint",
  "storybook", "cypress", "webpack", "rollup", "esbuild", "jiti", "vue-tsc", "svelte-check", "expo", "react-native", "wrangler"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".output", "target", "coverage",
  "vendor", ".venv", "venv", "__pycache__", ".cache", ".turbo", ".gradle", "Pods", "DerivedData", "tmp"]);
const GENERATED_SEG = /(^|\/)(node_modules|dist|build|out|\.next|\.nuxt|\.output|target|coverage|vendor|venv|\.venv|__pycache__|tmp|\.cache|generated|gen|logs?|test-results)(\/|$)/;

function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch (e) { return null; } }
function readJson(p) { const t = readText(p); if (t == null) return null; try { return JSON.parse(t); } catch (e) { return null; } }
function exists(p) { try { fs.accessSync(p); return true; } catch (e) { return false; } }

// one walk of the repo: folders (for the folder map), package.json files, Makefiles
function indexRepo(root, maxEntries = 30000) {
  const dirs = new Set();
  const pkgs = [];
  const makefiles = [];
  let count = 0;
  (function walk(dir, rel, depth) {
    if (count > maxEntries) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      count++;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        dirs.add(r);
        if (depth < 5) walk(path.join(dir, e.name), r, depth + 1);
      } else if (depth <= 3 && e.name === "package.json") pkgs.push(r);
      else if (depth <= 3 && /^(GNUmakefile|Makefile|makefile)$/.test(e.name)) makefiles.push(r);
    }
  })(root, "", 0);
  return { dirs, pkgs, makefiles };
}

// commands from code blocks and inline code, remembering a `cd somewhere` that comes before them
function commands(text) {
  const out = [];
  const add = (raw, dir) => {
    const l = raw.trim().replace(/^\$\s+/, "").replace(/\s+#\s.*$/, "");
    if (!l || l.startsWith("#") || l.startsWith("//")) return dir;
    for (const part of l.split(/\s*(?:&&|\|\||;)\s*/)) {
      const p = part.trim().replace(/^\(\s*/, "").replace(/\s*\)$/, "");
      if (!p) continue;
      const cd = /^cd\s+(\S+)$/.exec(p);
      if (cd) {
        dir = cd[1] === "-" ? "" : path.posix.normalize(path.posix.join(dir, cd[1].replace(/^["']|["']$/g, "")));
        if (dir === "." || dir.startsWith("..")) dir = "";
        continue;
      }
      out.push({ cmd: p, dir });
    }
    return dir;
  };
  const fence = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(text))) {
    let dir = "";
    for (const l of m[1].split("\n")) dir = add(l, dir);
  }
  const inline = /`([^`\n]{2,160})`/g;
  while ((m = inline.exec(text))) add(m[1], "");
  return out;
}

function makeInfo(file) {
  const text = readText(file);
  if (text == null) return null;
  const targets = new Set();
  // targets built from variables, includes or pattern rules can't be listed safely
  const dynamic = /^-?include\s|^define\s|\$\(eval|^[^\t#\n]*%[^\n]*:|^\$\(/m.test(text);
  for (const line of text.split("\n")) {
    if (line.startsWith("\t") || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_.\-/ ]+?)\s*::?(?!=)/.exec(line);
    if (m) for (const t of m[1].trim().split(/\s+/)) targets.add(t);
  }
  return { targets, dynamic };
}

function justInfo(root) {
  for (const n of ["justfile", "Justfile", ".justfile"]) {
    const text = readText(path.join(root, n));
    if (text == null) continue;
    const recipes = new Set();
    const dynamic = /^(import|mod)\s/m.test(text);
    for (const line of text.split("\n")) {
      const al = /^alias\s+([\w-]+)\s*:=/.exec(line);
      if (al) { recipes.add(al[1]); continue; }
      const m = /^@?([A-Za-z0-9_-]+)(?:\s+[^:]*)?:(?!=)/.exec(line);
      if (m && !/^\s*[A-Za-z0-9_-]+\s*:=/.test(line)) recipes.add(m[1]);
    }
    return { recipes, dynamic, name: n };
  }
  return null;
}

function check(root, text) {
  text = String(text || "");
  const findings = [];
  const seen = new Set();
  const once = (k) => (seen.has(k) ? false : (seen.add(k), true));
  const idx = indexRepo(root);
  const cmds = commands(text);
  let matched = 0;
  const matchedIn = new Set();

  // ---- all scripts and binaries anywhere in the repo (monorepos run scripts from sub-packages)
  const allScripts = new Set();
  const allBins = new Set();
  const pkgCache = {};
  for (const rel of idx.pkgs) {
    const pkg = readJson(path.join(root, rel));
    if (!pkg) continue;
    pkgCache[rel] = pkg;
    for (const s of Object.keys((pkg.scripts && typeof pkg.scripts === "object") ? pkg.scripts : {})) allScripts.add(s);
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const d of Object.keys(pkg[field] || {})) allBins.add(d.split("/").pop());
    }
    if (pkg.bin && typeof pkg.bin === "object") for (const b of Object.keys(pkg.bin)) allBins.add(b);
  }

  // ---- package managers
  const jsLocks = JS_LOCKS.filter(([f]) => exists(path.join(root, f)));
  const jsPm = new Set(jsLocks.map(([, pm]) => pm));
  const pyLocks = PY_LOCKS.filter(([f]) => exists(path.join(root, f)));
  const pyPm = new Set(pyLocks.map(([, pm]) => pm));
  // A folder with its own package setup (package.json plus .npmrc or a lockfile) may use a different manager on purpose,
  // e.g. "run `npm run size` from `scripts/size/`". Find folders named on the same line as the command.
  const ownSetup = (rel) => {
    const d = path.join(root, rel.replace(/^\.?\/+/, "").replace(/\/+$/, ""));
    return exists(path.join(d, "package.json")) &&
      (exists(path.join(d, ".npmrc")) || JS_LOCKS.some(([f]) => exists(path.join(d, f))));
  };
  const lines = text.split("\n");
  const subSetupNear = (cmd) => lines.some((ln) => ln.includes(cmd) &&
    (ln.match(/[\w.@-]+(?:\/[\w.@-]+)+\/?/g) || []).some((m) => ownSetup(m)));
  for (const { cmd, dir: cdDir } of cmds) {
    const toks = cmd.split(/\s+/);
    const pm = toks[0];
    if (["npm", "pnpm", "yarn", "bun"].includes(pm) && jsPm.size === 1 && !jsPm.has(pm)) {
      if (toks.some((t) => t === "-g" || t === "--global")) continue; // installing a global tool is fine with any manager
      if ((cdDir && ownSetup(cdDir)) || subSetupNear(cmd)) continue; // run inside a sub-folder with its own setup
      const sub = toks[1] || "";
      const positional = toks.slice(2).filter((t) => !t.startsWith("-"));
      const isInstall = ["install", "i", "ci"].includes(sub) && positional.length === 0;
      const isRun = sub === "run" || sub === "test" || sub === "start" || (pm === "npm" && sub === "t");
      if (!isInstall && !isRun) continue;
      if (once("pm:" + pm)) findings.push({ kind: "pm", label: `\`${cmd}\` uses ${pm}, but this repo uses ${[...jsPm][0]}`,
        detail: `The repo has ${jsLocks[0][0]} and no ${pm} lockfile, so an agent following this line may install with the wrong tool and rewrite the lockfile.` });
    }
    if (["uv", "poetry", "pipenv", "pdm"].includes(pm) && pyPm.size === 1 && !pyPm.has(pm)) {
      if (once("pypm:" + pm)) findings.push({ kind: "pm", label: `\`${cmd}\` uses ${pm}, but this repo uses ${[...pyPm][0]}`,
        detail: `The repo has ${pyLocks[0][0]}, so commands should go through ${[...pyPm][0]}.` });
    }
  }

  // ---- package.json scripts
  for (const { cmd, dir: cdDir } of cmds) {
    const toks = cmd.split(/\s+/);
    const pm = toks[0];
    if (!["npm", "pnpm", "yarn", "bun"].includes(pm)) continue;
    let i = 1, dir = cdDir, other = false;
    while (i < toks.length && toks[i].startsWith("-")) {
      const f = toks[i];
      if (/^(--filter|-F|--workspace|-w|-r|--recursive|-ws|--workspaces|-W)(=|$)/.test(f)) { other = true; break; }
      if (["-C", "--dir", "--prefix", "--cwd"].includes(f)) { dir = path.posix.join(dir, toks[i + 1] || ""); i += 2; continue; }
      const eq = /^--(prefix|dir|cwd)=(.+)$/.exec(f);
      if (eq) { dir = path.posix.join(dir, eq[2]); i += 1; continue; }
      i += 1;
    }
    if (other || i >= toks.length) continue;
    const sub = toks[i];
    let script = null, viaRun = false;
    if (sub === "run" || sub === "run-script") {
      let j = i + 1;
      while (j < toks.length && toks[j].startsWith("-")) { if (/^(--filter|-F|-w|--workspace|-r|--recursive)(=|$)/.test(toks[j])) other = true; j++; }
      if (other) continue;
      script = toks[j]; viaRun = true; i = j - 1;
    }
    else if (pm === "npm") { if (["test", "t", "start", "stop", "restart"].includes(sub)) script = sub === "t" ? "test" : sub; else continue; }
    else if (!PM_BUILTINS.has(sub)) script = sub;
    if (!script || !/^[\w:.@/-]+$/.test(script)) continue; // placeholders like <name>, build*, …
    const rest = toks.slice(i + (viaRun ? 2 : 1));
    if (rest.some((t) => /^(--filter|-F|-w|--workspace)(=|$)/.test(t))) continue;
    if (dir.startsWith("..")) continue;
    const pkgRel = (dir && dir !== "." ? dir.replace(/\/$/, "") + "/" : "") + "package.json";
    const pkg = pkgCache[pkgRel] || readJson(path.join(root, pkgRel));
    if (!pkg) continue;
    const scripts = (pkg.scripts && typeof pkg.scripts === "object") ? pkg.scripts : {};
    if (Object.prototype.hasOwnProperty.call(scripts, script)) { matched++; matchedIn.add(pkgRel); continue; }
    if (allScripts.has(script)) continue; // it exists in another package of this repo; the text may mean that one
    if (!viaRun && pm !== "npm") {
      if (KNOWN_BINS.has(script) || allBins.has(script)) continue; // `pnpm vitest` runs the vitest binary
      if (rest.some((t) => !t.startsWith("-"))) continue; // `yarn tool arg` is almost always a binary, not a script
    }
    if (pm === "npm" && script === "start" && exists(path.join(root, dir, "server.js"))) continue;
    if (once("script:" + pkgRel + ":" + script)) findings.push({ kind: "script", label: `\`${cmd}\`: no "${script}" script in ${pkgRel} or any other package here`,
      detail: `Scripts in ${pkgRel}: ${Object.keys(scripts).slice(0, 8).join(", ") || "none"}${Object.keys(scripts).length > 8 ? ", …" : ""}.` });
  }

  // ---- make and just
  const makes = idx.makefiles.map((rel) => ({ rel, info: makeInfo(path.join(root, rel)) })).filter((x) => x.info);
  const just = justInfo(root);
  for (const { cmd, dir } of cmds) {
    const toks = cmd.split(/\s+/);
    if (toks[0] === "make") {
      if (toks.slice(1).some((t) => /^(-C|-f|--directory|--file|--makefile)/.test(t))) continue;
      const target = toks.slice(1).find((t) => !t.startsWith("-") && !t.includes("="));
      if (!target || !/^[\w.\-/]+$/.test(target)) continue;
      const own = makes.find((x) => x.rel === (dir ? dir.replace(/\/$/, "") + "/" : "") + "Makefile");
      const holder = makes.find((x) => x.info.targets.has(target));
      if (holder) { matched++; matchedIn.add((own && own.info.targets.has(target) ? own : holder).rel); continue; }
      if (makes.some((x) => x.info.dynamic)) continue;
      if (!makes.length) {
        if (once("nomake")) findings.push({ kind: "make", label: `\`${cmd}\`: there is no Makefile in this repo`, detail: "" });
        continue;
      }
      if (once("make:" + target)) findings.push({ kind: "make", label: `\`${cmd}\`: no Makefile here has a "${target}" target`, detail: "" });
    }
    if (toks[0] === "just" && toks[1] && !toks[1].startsWith("-") && just && !dir) {
      if (!/^[\w-]+$/.test(toks[1])) continue;
      if (just.recipes.has(toks[1])) { matched++; matchedIn.add(just.name); continue; }
      if (just.dynamic) continue;
      if (once("just:" + toks[1])) findings.push({ kind: "just", label: `\`${cmd}\`: ${just.name} has no "${toks[1]}" recipe`, detail: "" });
    }
  }

  // ---- the folder map: list items that start with a folder, like "- `src/api/`: routes"
  const missing = [];
  let mapOk = 0;
  const ignored = (readText(path.join(root, ".gitignore")) || "").split("\n")
    .map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    .map((l) => l.replace(/^\/+|\/+$/g, "").replace(/\/\*+$/, ""));
  const mapLine = /^\s*(?:[-*+]|\d+\.|\|)\s*\**`([^`\n]+)`/gm;
  let m;
  while ((m = mapLine.exec(text))) {
    const raw = m[1].trim().replace(/^\.\//, "");
    if (!/^[\w.@+-]+(\/[\w.@+-]+)*\/?$/.test(raw) || raw.startsWith("@") || raw.startsWith(".")) continue;
    const isDir = raw.endsWith("/") || !/\.[A-Za-z0-9]{1,6}$/.test(raw);
    if (!isDir || (!raw.includes("/") && !raw.endsWith("/"))) continue; // a bare word is too likely to be a name, not a folder
    const p = raw.replace(/\/$/, "");
    if (GENERATED_SEG.test(p)) continue;
    if (idx.dirs.has(p) || exists(path.join(root, p))) { mapOk++; continue; }
    const first = p.split("/")[0];
    if (p.includes("/") && !idx.dirs.has(first)) continue; // not anchored in a real folder: likely a label, branch or rule name
    if (ignored.some((g) => g === first || g === p)) continue; // gitignored folders are meant to be missing from a clone
    // the map may be relative to a sub-package: accept any folder that ends with this path
    let found = false;
    for (const d of idx.dirs) if (d.endsWith("/" + p)) { found = true; break; }
    if (found) { mapOk++; continue; }
    if (once("dir:" + p)) missing.push(raw);
  }
  for (const p of missing.slice(0, 6)) findings.push({ kind: "path", label: `\`${p}\` is in the folder map but doesn't exist`, detail: "" });
  if (missing.length > 6) findings.push({ kind: "path", label: `…and ${missing.length - 6} more folders from the map that don't exist`, detail: "" });

  const summary = [];
  if (matched) summary.push(`${matched} command${matched === 1 ? "" : "s"} match ${[...matchedIn].slice(0, 3).join(", ")}${matchedIn.size > 3 ? "…" : ""}`);
  if (mapOk) summary.push(`${mapOk} folder${mapOk === 1 ? "" : "s"} in the map exist`);
  return { findings, summary };
}

module.exports = { check, commands };
