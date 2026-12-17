# AGENTS.md

Invoices app: a React front end and a small Node API, written in TypeScript.

## Commands

```bash
pnpm install
pnpm dev
pnpm test
npm run lint
pnpm typecheck
```

## Layout

- `src/api/`: API routes
- `src/web/`: React app
- `src/jobs/`: background jobs
- `tests/`: tests

## Rules

- Never commit `.env` files or secrets.
- Do not edit generated files.
- Don't change the lockfile by hand.
