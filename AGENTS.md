# AGENTS.md: Family Gift Tracker (gift-list)

Private gift tracker for one family. Live at https://gifts.nielsonlife.com.

## Stack
- Cloudflare Workers + Hono + D1 (Drizzle ORM) + zod, TypeScript (`src/worker/`, `migrations/`).
- Web app in `web/`: React 18 + Vite + Tailwind + React Router + TanStack Query. Served by Workers Static Assets.
- Tests: Vitest (`npm test`, `npm --prefix web test`); Playwright for e2e.
- PWA: `web/public/manifest.webmanifest` and `web/public/sw.js`.

## Commands
- Checks: `npm run typecheck && npm test`; in `web/`: `npm run typecheck && npm test && npm run build`.
- Local dev: see README.md.

## Rules
- **Surprise rule is the core privacy feature.** A gift is hidden from its recipients until the season is past or archived (family gifts excepted). Logic lives in `src/worker/rules.ts` and `gift-access.ts`. Never return hidden gifts from any endpoint, and add a test for every new endpoint that reads gifts.
- Wishlist owner view is built only from the owner's own `wishes` rows. Edits by others must not change it.
- Money is integer cents.
- Every query checks the signed-in user; no destructive endpoint without an ownership check.
- Two auth paths share one `sessions` table: cookie (`/auth/login`, web) and bearer (`/auth/token`, app). Never put a token in the cookie login response. CORS is allowed only for `APP_ORIGINS`.
- The service worker must never cache or intercept `/api/*`.
- No secrets, real emails or passwords in the repo. Users are created with `scripts/create-user.mjs`.
- Contracts live in `docs/API.md`; update it when endpoints change.
- Migrations are auto-applied on deploy. Never edit a shipped migration; add a new one.

## Deploy
- Pushing `main` triggers Cloudflare Workers Builds (build, apply migrations, deploy). Only push `main` with Darrin's explicit OK.
- Do not create new services, spend money or deploy without Darrin's OK.
