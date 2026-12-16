# iOS app wrapper (Capacitor)

Status: scaffolded, **not built**. The sandbox is Linux with Node 22, and Capacitor 9's CLI needs
Node >= 24 plus macOS tooling, so `ios/` is generated on Darrin's Mac. Nothing here can ship to
TestFlight or the App Store until the SandFire Apple developer org account (D-U-N-S pending) exists.

## Why Capacitor
- Reuses the React app as-is (one codebase for web and app).
- Plugins cover what Apple's guideline 4.2 ("not just a website") looks for: push notifications,
  share sheet, haptics, offline storage, widgets via a native extension.
- Studio builds iOS locally in Xcode on the Mac mini, so no cloud build service is needed.

## How the app differs from the website
- Loads the **bundled** web build (`npm run build:native` -> `web/dist-native`), not the live site.
- Signs in with `POST /api/auth/token` and sends `Authorization: Bearer <token>` (no cookies).
  The token is a normal 90-day session (same `sessions` table), revoked by logout or a password change.
- The Worker allows CORS only for the exact origin `capacitor://localhost` (`APP_ORIGINS` in
  `src/worker/app.ts`).
- Hidden in the app: passkeys (need the site's own origin; revisit with associated domains once the
  Apple Team ID exists), the Install section, and CSV export (file downloads need the website).
- No service worker in the app.

## Mac runbook (first time)
Needs Node >= 24, Xcode, and (for signing) the Apple Team.

```
cd web
npm ci
npx cap add ios          # generates web/ios; commit it
npm run cap:sync         # build:native + cap sync ios
npx cap open ios         # opens Xcode: set Team, run on a device or simulator
```
After web changes: `npm run cap:sync` and rebuild in Xcode.

## Check on a device
1. Sign in with email and password.
2. Reload/kill and reopen: still signed in.
3. Open a gift's link with Visit: it should open in Safari (test this; if not, add `@capacitor/browser`).
4. Log out, then confirm the old token is rejected.

## Before App Store submission (all blocked on the org account)
- Native value for guideline 4.2: push (price drops, birthdays), share sheet, offline read cache.
- Privacy policy URL, App Privacy answers (no tracking, no ads), a demo login for reviewers.
- Move the token from localStorage to the iOS Keychain (secure-storage plugin).
- Passkeys: Associated Domains entitlement + `apple-app-site-association` on gifts.nielsonlife.com.
- App icon 1024px, splash, screenshots.
