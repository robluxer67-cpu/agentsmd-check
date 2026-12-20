// Tests for agentsmd-check. Run: node test/run.js
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { check } = require("../lib/core.js");
const repo = require("../lib/repo.js");

let failed = 0, passed = 0;
function ok(name, cond, info) {
  if (cond) passed++;
  else { failed++; console.log("FAIL", name, info === undefined ? "" : JSON.stringify(info).slice(0, 400)); }
}
function mkrepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "amc-"));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return root;
}
const labels = (r) => r.findings.map((f) => f.label).join(" | ");

// ---------------------------------------------------------------- scoring
const samples = path.join(__dirname, "samples");
for (const f of fs.readdirSync(samples)) {
  const r = check(fs.readFileSync(path.join(samples, f), "utf8"));
  ok(`score in range: ${f}`, r.score >= 0 && r.score <= 100, r.score);
  if (f.startsWith("bad-") || f === "empty.md") ok(`weak file scores low: ${f}`, r.score < 40, r.score);
}
ok("generated example scores high", check(fs.readFileSync(path.join(samples, "go-gin-realworld.AGENTS.md"), "utf8")).score >= 80);
ok("secret is penalised", check("# x\n\nOPENAI_KEY=sk-abcdefghijklmnopqrstuvwxyz123456\n").penalties.some((p) => p.id === "secret"));
ok("pointer: @AGENTS.md", check("@AGENTS.md\n").pointsTo === "AGENTS.md");
ok("pointer: follow AGENTS.md", check("# Claude Guide\n\nFollow the repository guidance in `AGENTS.md`.\n").pointsTo === "AGENTS.md");
ok("pointer: copilot file", check("# CLAUDE.md\n\n@.github/copilot-instructions.md\n").pointsTo === ".github/copilot-instructions.md");
ok("no pointer for home imports only", check("@~/.claude/me.md\n").pointsTo === null);
ok("long file is not a pointer", check(fs.readFileSync(path.join(samples, "real-gin.md"), "utf8")).pointsTo === null);

// ---------------------------------------------------------------- repo: scripts
let root = mkrepo({ "package.json": JSON.stringify({ scripts: { test: "vitest", lint: "eslint ." }, devDependencies: { "@biomejs/biome": "1", vitest: "1" } }), "pnpm-lock.yaml": "" });
let r = repo.check(root, "```bash\npnpm test\npnpm lint\npnpm typecheck\npnpm biome check .\npnpm vitest run\npnpm exec tsc\npnpm install\n```\n");
ok("missing script found", /no "typecheck" script/.test(labels(r)), labels(r));
ok("existing scripts match", r.summary.join(" ").includes("2 commands match"), r.summary);
ok("binaries are not scripts", !/biome|vitest/.test(labels(r)), labels(r));
ok("only one finding", r.findings.length === 1, labels(r));

r = repo.check(root, "Run `npm install` then `npm run lint`.\nGlobal tool: `npm i -g corepack`. Users: `npm i mylib`.\n");
ok("npm in a pnpm repo", /uses npm, but this repo uses pnpm/.test(labels(r)) && r.findings.length === 1, labels(r));

root = mkrepo({ "package.json": JSON.stringify({ name: "root", workspaces: ["api"] }), "api/package.json": JSON.stringify({ scripts: { dev: "tsx watch" } }), "yarn.lock": "" });
r = repo.check(root, "```bash\ncd api && yarn dev\ncd api\nyarn dev\nyarn --cwd api dev\nyarn workspace api dev\nyarn dev\n```\n");
ok("cd and --cwd resolve to the sub-package", r.summary.join(" ").includes("api/package.json"), r.summary);
ok("script in another package is not flagged", r.findings.length === 0, labels(r));

root = mkrepo({ "package.json": JSON.stringify({ scripts: {} }) });
r = repo.check(root, "```bash\nnpm start\nnpm test\npnpm run --filter <package> build\nyarn …\nmake <target>\n```\n");
ok("npm start / npm test without scripts are flagged", /"start"/.test(labels(r)) && /"test"/.test(labels(r)), labels(r));
ok("placeholders ignored", !/filter|…|target/.test(labels(r)), labels(r));

// ---------------------------------------------------------------- repo: make, just, python managers
root = mkrepo({ Makefile: "test:\n\tgo test ./...\nlint fmt:\n\tgolangci-lint run\n", "go.mod": "module x\n" });
r = repo.check(root, "```\nmake test\nmake lint\nmake fmt\nmake bench\n```\n");
ok("make targets", r.findings.length === 1 && /"bench"/.test(labels(r)), labels(r));
root = mkrepo({ Makefile: "include common.mk\ntest:\n\tgo test\n" });
ok("make with include stays quiet", repo.check(root, "`make vet`").findings.length === 0);
root = mkrepo({ justfile: "alias f := format\nformat:\n  cargo fmt\ngen-grammar *args='':\n  echo\nversion := \"1\"\n" });
r = repo.check(root, "`just f` `just format` `just gen-grammar js` `just version` `just deploy`");
ok("just recipes, aliases and args", /"version"/.test(labels(r)) && /"deploy"/.test(labels(r)) && r.findings.length === 2, labels(r));
root = mkrepo({ "uv.lock": "", "pyproject.toml": "[project]\nname='x'\n" });
r = repo.check(root, "```\npoetry install\nuv run pytest\n```\n");
ok("poetry in a uv repo", /uses poetry, but this repo uses uv/.test(labels(r)), labels(r));

// ---------------------------------------------------------------- repo: folder map
root = mkrepo({ "src/api/x.ts": "", "packages/web/src/app/page.tsx": "", ".gitignore": "/server\n", "README.md": "" });
r = repo.check(root, [
  "## Layout", "- `src/api/`: routes", "- `src/jobs/`: background jobs", "- `src/app/`: pages (inside packages/web)",
  "- `server/`: local clone (gitignored)", "- `feat/my-branch`: branch naming", "- `dist/`: build output",
  "- `@acme/ui`: shared components", "- `README.md`: docs",
].join("\n"));
ok("stale folder found", /`src\/jobs\/` is in the folder map/.test(labels(r)), labels(r));
ok("only the stale folder", r.findings.length === 1, labels(r));
ok("relative map entries accepted", r.summary.join(" ").includes("2 folders in the map exist"), r.summary);

// ---------------------------------------------------------------- CLI
const cli = path.join(__dirname, "..", "bin", "agentsmd-check.js");
root = mkrepo({ "AGENTS.md": fs.readFileSync(path.join(samples, "bad-generic.md"), "utf8"), "CLAUDE.md": "@AGENTS.md\n", "package.json": "{}" });
let out = spawnSync(process.execPath, [cli, root, "--no-color"], { encoding: "utf8" });
ok("cli exit 0", out.status === 0, out.stderr);
ok("cli shows pointer", /CLAUDE\.md\s+points to AGENTS\.md/.test(out.stdout), out.stdout);
out = spawnSync(process.execPath, [cli, root, "--min", "80"], { encoding: "utf8" });
ok("--min fails a weak file", out.status === 1);
out = spawnSync(process.execPath, [cli, root, "--json"], { encoding: "utf8" });
const js = JSON.parse(out.stdout);
ok("--json", js.length === 2 && js[1].pointsTo === "AGENTS.md" && js[1].score === null && typeof js[0].score === "number", js);
out = spawnSync(process.execPath, [cli, mkrepo({ "x.txt": "" })], { encoding: "utf8" });
ok("no agent files → exit 2", out.status === 2 && /no AGENTS\.md/.test(out.stderr), out.stderr);
out = spawnSync(process.execPath, [cli, "--bogus"], { encoding: "utf8" });
ok("unknown option → exit 2", out.status === 2);
root = mkrepo({ ".cursor/rules/style.mdc": "---\ndescription: x\n---\n# Style\n\nUse `pnpm lint`.\n", "package.json": JSON.stringify({ scripts: { lint: "eslint" } }) });
out = spawnSync(process.execPath, [cli, path.join(root, ".cursor/rules/style.mdc"), "--json"], { encoding: "utf8" });
ok("cursor rule file checks against the repo root", JSON.parse(out.stdout)[0].repo.summary.join(" ").includes("1 command match"), out.stdout);
ok("--version", execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).trim() === require("../package.json").version);

const hasPh = (txt) => check(txt).penalties.some((p) => p.id === "placeholders");
ok("template syntax in code isn't a placeholder", !hasPh("# Docs\n\nUse `{{< foo >}}` in content.\n\n```sh\ngit checkout -b <your-branch>\n```\n"));
ok("placeholder in prose still caught", hasPh("# Docs\n\nThis project is <your project name>. TODO: commands.\n"));
ok("hugo counts as a command", check("# Site\n\n```sh\nhugo server\n```\n").stats.commands === 1);
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "amc-"));
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x", scripts: { build: "tsc" } }));
  fs.writeFileSync(path.join(tmp, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const r = repo.check(tmp, "Images are built with `pnpm deploy`.\n\n```sh\npnpm build\n```\n");
  ok("pnpm deploy is a pnpm command, not a missing script", !r.findings.some((f) => /deploy/.test(f.label)));
}
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "amc-"));
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x", scripts: { build: "tsc" } }));
  fs.writeFileSync(path.join(tmp, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  fs.mkdirSync(path.join(tmp, "scripts", "size"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "scripts", "size", "package.json"), JSON.stringify({ name: "size", scripts: { size: "node bundle.mjs" } }));
  fs.writeFileSync(path.join(tmp, "scripts", "size", ".npmrc"), "package-lock=false\n");
  let r = repo.check(tmp, "Run `npm run size` from `scripts/size/` after `pnpm build`.\n");
  ok("npm inside a sub-folder with its own setup isn't a mismatch", !r.findings.some((f) => f.kind === "pm"));
  r = repo.check(tmp, "Lint with `npm run lint`.\n");
  ok("npm at the root of a pnpm repo is still flagged", r.findings.some((f) => f.kind === "pm"));
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
