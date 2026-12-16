# STUDIO_NOTES: Family Gift Tracker

For the sandfire-studio registry.

- **App:** Family Gift Tracker (repo `gift-list`)
- **Repo:** github.com/darrin912/gift-list (personal account; move to SandFire-designs is undecided)
- **Live:** https://gifts.nielsonlife.com (Cloudflare zone nielsonlife.com)
- **Proposed bundle ID:** com.sandfire.gifttracker
- **Status:** web app complete (Phases 1-5, deployed). PWA added (manifest, service worker, install hint). Native wrapper not started.

## Stack and services
- Cloudflare Workers + D1, Hono, Drizzle, zod; React + Vite + Tailwind frontend.
- Deploy via Cloudflare Workers Builds from `main`; migrations auto-apply.
- Auth: own email/password (PBKDF2) with session cookie, plus passkeys. No sign-up page; users created by script.
- Email: none sent today. If added later, use Brevo SMTP (sandfire.xyz sender).
- No Supabase (decided: keep D1, same pattern as Trivia Rush).

## Costs
- Cloudflare free tier so far. Apple Developer fee will come from the SandFire org account, not this app.

## Decisions
- One shared pot; no who-paid tracking. Stocking budget is separate from gift budget.
- Surprise-keeping is enforced server-side; wishes are owner-only ideas.
- Kids added manually; Santa is a giver-only label.
- Mobile: PWA first, then a Capacitor wrapper built on Darrin's Mac. Wrapper needs token auth (cookies won't work across the wrapper origin) and passkey domain association. TestFlight and App Store wait on the SandFire D-U-N-S / org account.

## Risks
- Apple guideline 4.2 (thin wrapper): plan native value (push, share sheet, offline, widgets).
- Gift lists are surprise-sensitive and may include children's data: no ads, no tracking.
- Link auto-fill and price checks were never tested against real stores from the sandbox.
- Open question: gifts.sandfire.xyz needs DNS on Hostinger pointed at Cloudflare.
