// agentsmd-check: scores an AGENTS.md / CLAUDE.md / Cursor rules file.
// Pure function, no dependencies; used by the web page and by the test script.

(function (root) {
  const CMD_TOKENS = [
    "npm", "pnpm", "yarn", "bun", "npx", "bunx", "node", "deno", "uv", "pip", "pipenv", "poetry", "pytest",
    "python", "python3", "ruff", "mypy", "go", "cargo", "make", "bundle", "rails", "bin/rails", "rake", "rspec",
    "php", "composer", "./vendor/bin/phpunit", "./vendor/bin/pest", "./mvnw", "mvn", "./gradlew", "gradle",
    "dotnet", "flutter", "dart", "docker", "turbo", "nx", "tsc", "eslint", "prettier", "biome", "vitest", "jest",
    "playwright", "mix", "swift", "xcodebuild", "just", "task", "tox", "nox", "hatch", "pdm", "symfony", "standardrb", "hugo", "zola",
  ];
  const VAGUE = [
    "clean code", "best practices", "best practice", "high quality", "high-quality", "good code", "write good",
    "be careful", "readable code", "maintainable code", "well-structured", "production-ready", "production ready",
    "industry standard", "elegant",
  ];
  const PLACEHOLDERS = /\b(TODO|TBD|FIXME|lorem ipsum)\b|<your[^>]*>|\[insert[^\]]*\]|\{\{[^}]+\}\}|\bxxx+\b/i;
  const SECRETS = /(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[bap]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(password|passwd|secret|api[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9!@#$%^&*_\-]{8,})/i;

  function codeLines(text) {
    const lines = [];
    const fence = /```[^\n]*\n([\s\S]*?)```/g;
    let m;
    while ((m = fence.exec(text))) {
      for (const l of m[1].split("\n")) lines.push(l.trim());
    }
    // inline `code` spans too
    const inline = /`([^`\n]{2,120})`/g;
    while ((m = inline.exec(text))) lines.push(m[1].trim());
    return lines.filter(Boolean);
  }

  function isCommand(line) {
    let l = line.replace(/^\$\s*/, "");
    l = l.replace(/^cd\s+\S+\s*&&\s*/, ""); // cd ../.. && pnpm test
    l = l.replace(/^\(\s*cd\s+\S+\s*&&\s*/, "");
    l = l.replace(/^([A-Z_][A-Z0-9_]*=\S+\s+)+/, ""); // leading env vars, e.g. TZ=UTC yarn test
    if (l.startsWith("#") || l.startsWith("//")) return false;
    const first = l.split(/\s+/)[0];
    return CMD_TOKENS.includes(first) || /^\.?\/?(vendor\/bin|scripts?|bin|tools)\/[\w.-]+$/.test(first);
  }

  function check(text) {
    const raw = String(text || "");
    const t = raw.replace(/\r\n/g, "\n");
    const low = t.toLowerCase();
    const nonEmpty = t.split("\n").filter((l) => l.trim()).length;
    const cmds = [...new Set(codeLines(t).filter(isCommand).map((l) => l.replace(/^\$\s*/, "").replace(/^\(?cd\s+\S+\s*&&\s*/, "").replace(/\s+#.*$/, "")))];
    const results = [];
    let score = 0;

    function item(id, label, ok, pts, fix, detail) {
      if (ok) score += pts;
      results.push({ id, label, ok, pts, fix, detail: detail || "" });
    }

    // 1. real commands
    item("commands", "Exact commands an agent can run", cmds.length >= 3, 20,
      "Add a Commands section with the exact commands in a code block (install, dev, test, lint). Agents that guess commands waste turns or run the wrong tool.",
      cmds.length ? `Found ${cmds.length}: ${cmds.slice(0, 4).join(" · ")}${cmds.length > 4 ? " …" : ""}` : "No runnable commands found.");

    // 2. test command
    const hasTest = cmds.some((c) => /\b(test|tests|pytest|rspec|vitest|jest|phpunit|pest|spec)\b/i.test(c));
    item("test", "How to run the tests", hasTest, 10,
      "Give the exact test command (for example `pnpm test` or `uv run pytest`) so the agent can check its own work.");

    // 3. single test
    const single = /(::|\s-k\s|--tests?\b|\s-run\s|-Dtest=|--filter\b|\s-t\s|path\/to\/|single test|one test|a single test|specific test)/i.test(t);
    item("single", "How to run a single test", single, 10,
      "Show how to run ONE test (for example `pytest path/to/test_file.py::test_name`). It lets the agent iterate in seconds instead of running the whole suite.");

    // 4. checks beyond tests
    const hasLint = cmds.some((c) => /\b(lint|eslint|ruff|clippy|rubocop|phpstan|vet|biome|tsc|typecheck|type-check|mypy|pyright|analyze|format|fmt|prettier|spotless\w*|credo|detekt|ktlint\w*|php-cs-fixer|phpcs|pint|standardrb)\b/i.test(c));
    item("lint", "Lint / type-check / format commands", hasLint, 10,
      "List the lint, type-check and format commands, and say they must pass before a task is done.");

    // 5. package manager
    const pm = /\b(npm|pnpm|yarn|bun|uv|poetry|pipenv|pip|cargo|go modules|bundler|composer|maven|gradle|nuget|pub)\b/i.test(t) &&
      /(package manager|use (npm|pnpm|yarn|bun|uv|poetry|pipenv|pip)\b|install|lock ?files?|monorepo)/i.test(t);
    item("pm", "Which package manager to use", pm, 5,
      "Name the package manager and tell the agent never to mix them. A wrong `npm install` in a pnpm repo rewrites the lockfile.");

    // 6. boundaries
    const donts = (low.match(/\b(never|do not|don't|must not|avoid|no )\b/g) || []).length;
    item("boundaries", "Clear boundaries (what not to do)", donts >= 3, 10,
      "Add a short Boundaries list: no secrets in commits, no editing lockfiles or generated files, no destructive commands, no weakening tests to make them pass.",
      `${donts} \"never / do not\" rules found.`);

    // 7. secrets rule
    const secretsRule = /(secret|\.env|credential|api key|token)/i.test(t);
    item("secrets", "A rule about secrets and .env files", secretsRule, 5,
      "Say explicitly that secrets and `.env` files are never committed or printed.");

    // 8. definition of done
    const done = /(definition of done|before (you )?(finish|finishing|saying|marking|committing)|done when|- \[ \]|checklist|before a task is done)/i.test(t);
    item("done", "A definition of done", done, 10,
      "End with a short Definition of done: tests added, checks passing, no debug output, summary written.");

    // 9. project overview / stack
    const stack = /\b(next\.?js|react|vue|nuxt|svelte|angular|django|fastapi|flask|rails|laravel|spring|express|nestjs|go|rust|typescript|python|kotlin|swift|flutter|\.net|php|ruby|java)\b/i.test(t);
    item("stack", "Says what the project is and its stack", stack, 5,
      "Open with one or two sentences on what the project does and its stack, so the agent picks the right conventions.");

    // 10. layout
    const layout = /`[\w.@-]+\/`/.test(t) || /^#{1,3}\s*(layout|structure|project structure|directory|folders?|repo(sitory)? (map|layout))/im.test(t) ||
      /\b(src|app|lib|packages|apps|internal|cmd|tests?|components|server|api)\//.test(t);
    item("layout", "A map of the important folders", layout, 5,
      "Add a short folder map (for example `src/` = app code, `tests/` = tests) so the agent finds things without searching everything.");

    // 11. structure (headings)
    const headings = (t.match(/^#{1,3}\s+\S/gm) || []).length;
    item("structure", "Organised with headings", headings >= 3, 5,
      "Split the file into short sections with headings (Commands, Conventions, Boundaries…). Agents and humans scan headings.");

    // 12. conventions
    const conventions = /(convention|style|naming|pattern|prefer|always use|use .* instead of)/i.test(t);
    item("conventions", "Project-specific conventions", conventions, 5,
      "Add the conventions specific to your stack (for example: Server Components by default, no `any`, wrap errors with context).");

    // penalties
    const penalties = [];
    // the project's own one-line description is quoted from its README; don't grade its wording
    const lowNoDesc = low.replace(/^## project\n\n[^\n]*\n/m, "");
    const vagueHits = VAGUE.filter((v) => lowNoDesc.includes(v));
    if (vagueHits.length) {
      const p = Math.min(10, vagueHits.length * 3);
      score -= p;
      penalties.push({ id: "vague", pts: -p, label: "Vague instructions",
        fix: `Replace vague phrases (${vagueHits.slice(0, 4).map((v) => `"${v}"`).join(", ")}) with specific, checkable rules. "Write clean code" tells an agent nothing.` });
    }
    // Template syntax and <arg> examples inside code (Hugo shortcodes, Jinja, `git checkout -b <branch>`) aren't placeholders.
    const prose = t.replace(/```[\s\S]*?```/g, " ").replace(/~~~[\s\S]*?~~~/g, " ").replace(/`[^`\n]+`/g, " ");
    if (PLACEHOLDERS.test(prose)) {
      score -= 10;
      penalties.push({ id: "placeholders", pts: -10, label: "Unfilled placeholders",
        fix: "Fill in or remove placeholders like TODO, TBD, <your project>. Agents may copy them literally." });
    }
    if (nonEmpty < 12) {
      score -= 10;
      penalties.push({ id: "short", pts: -10, label: "Very short",
        fix: "This file is too thin to guide an agent. Aim for 30–150 lines of specific facts." });
    } else if (nonEmpty > 400) {
      score -= 5;
      penalties.push({ id: "long", pts: -5, label: "Very long",
        fix: "Over 400 lines: agents read the whole file on every task, so long files cost time and attention. Move rarely needed detail into linked docs." });
    }
    if (SECRETS.test(t)) {
      score -= 30;
      penalties.push({ id: "secret", pts: -30, label: "Looks like it contains a secret",
        fix: "This text appears to contain a key, token or password. Remove it and rotate that secret now." });
    }

    // a short file that only imports or points to another instructions file (CLAUDE.md -> "@AGENTS.md")
    let pointsTo = null;
    if (nonEmpty <= 10) {
      const imp = /(?:^|\s)@((?!~)[\w./-]+\.(?:md|mdc))\b/m.exec(t) ||
        /\b(?:follow|see|read|use)\b[^\n]{0,60}?`?((?:[\w.-]+\/)*(?:AGENTS|CLAUDE|GEMINI)\.md|\.github\/copilot-instructions\.md)`?/i.exec(t);
      if (imp) pointsTo = imp[1];
    }

    score = Math.max(0, Math.min(100, score));
    const grade = score >= 85 ? "Excellent" : score >= 70 ? "Good" : score >= 50 ? "Needs work" : score >= 25 ? "Weak" : "Missing the basics";
    return { score, grade, results, penalties, pointsTo, stats: { lines: nonEmpty, commands: cmds.length } };
  }

  root.agentsmdCheck = check;
  if (typeof module !== "undefined") module.exports = { check };
})(typeof window !== "undefined" ? window : globalThis);
