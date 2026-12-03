# BugSnap

An embeddable bug-report button with a local inbox. Reports can include a viewport snapshot, browser details, and the last 20 errors seen after the widget loads.

## Run locally

With Node 24: `npm ci`, `npm run build`, `npm test`, then `npm start`. Set a strong random `BUGSNAP_ADMIN_KEY` (or `ADMIN_PASSWORD`) in your environment before starting, then sign in at `http://127.0.0.1:3000/dashboard`. Without a key, owner access stays locked. For fictional local data only, run `BUGSNAP_PUBLIC_ORIGIN=http://127.0.0.1:3000 BUGSNAP_DEMO_MODE=true npm start` to enable the homepage widget and bypass sign-in. Demo mode is refused without a configured HTTP origin on `localhost` or `127.0.0.1`; HTTPS always requires normal sign-in. Set `PORT` to change the port or `BUGSNAP_DATA` to change the JSON store location. The server listens only on loopback. Stop it with Ctrl+C.

The inbox generates a complete script tag for each project. The widget supports `data-project-key`, `data-api-url` (API origin), `data-position="bottom-left"`, and `data-accent="#175846"`. The badge stays on unless the server confirms the project is Pro and badge removal is enabled. The embed needs permission to load the script and send requests to the API, and to display inline styles and JPEG data images under the host page's content security policy.

Snapshots redraw visible page backgrounds and text, rather than capturing browser pixels. They omit form values, frames, images and subtrees marked `data-bugsnap-private`; they can be unavailable or imperfect. The reporter can preview or omit the snapshot. Page URL query strings and fragments are omitted. Error messages and visible page text can still contain private data; use fictional data in this demo.

Only report submission and badge configuration are available cross-origin. Owner sessions last eight hours. Signing out clears the browser cookie and revokes that session. Workers persist revocations in D1; self-hosted Node keeps revocations only until process restart, so rotate the owner key if you need to invalidate all outstanding sessions. Free projects accept 25 reports per UTC calendar month by default (`BUGSNAP_FREE_REPORT_CAP`), including reports later deleted. An IP can submit 30 requests per minute by default (`BUGSNAP_REPORTS_PER_MINUTE`). Worker rate counters are per isolate, not a global abuse limit. Checkout, automatic upgrades, and billing are not implemented.

Webhooks are optional, best-effort alerts with no report content or email. Production-mode delivery (the default) requires a public HTTPS address, pins DNS resolution for each delivery, and does not follow redirects. `NODE_ENV=development` permits a local test webhook. The inbox never returns stored webhook URLs.

## Cloudflare Workers and D1

Build static assets first. For local testing, run `npx wrangler d1 migrations apply bugsnap --local` and `npx wrangler dev`. Set the owner key in an ignored `.dev.vars` file; keep demo mode off outside local testing. The production configuration needs a real D1 database ID, an HTTPS `BUGSNAP_PUBLIC_ORIGIN` that matches its route, and an owner key stored as a Worker secret. Do not deploy with the placeholder values.

The Worker uses the same HTTP router and validation as Node. Webhooks are disabled on the Worker until the runtime has a vetted DNS-pinned outbound transport. Self-hosted Node delivery is unchanged.
