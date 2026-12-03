# BugSnap

An embeddable bug-report button with a local inbox. Reports can include a viewport snapshot, browser details, and the last 20 errors seen after the widget loads.

## Run locally

With Node 24: `npm ci`, `npm run build`, `npm test`, then `npm start`. Set a strong random `BUGSNAP_ADMIN_KEY` (or `ADMIN_PASSWORD`) in your environment before starting, then sign in at `http://127.0.0.1:3000/dashboard`. Without a key, owner access stays locked. For fictional local data only, run `BUGSNAP_PUBLIC_ORIGIN=http://127.0.0.1:3000 BUGSNAP_DEMO_MODE=true npm start` to enable the homepage widget and bypass sign-in. Demo mode is refused without a configured HTTP origin on `localhost` or `127.0.0.1`; HTTPS always requires normal sign-in. Set `PORT` to change the port or `BUGSNAP_DATA` to change the JSON store location. The server listens only on loopback. Stop it with Ctrl+C.

The inbox generates a complete script tag for each project. The widget supports `data-project-key`, `data-api-url` (API origin), `data-position="bottom-left"`, and `data-accent="#175846"`. The badge stays on unless the server confirms the project is Pro and badge removal is enabled. The embed needs permission to load the script and send requests to the API, and to display inline styles and JPEG data images under the host page's content security policy.

Snapshots redraw visible page backgrounds and text, rather than capturing browser pixels. They omit form values, frames, images and subtrees marked `data-bugsnap-private`; they can be unavailable or imperfect. The reporter can preview or omit the snapshot. Page URL query strings and fragments are omitted. Error messages and visible page text can still contain private data; use fictional data in this demo.

Only report submission and badge configuration are available cross-origin. Owner sessions last eight hours. Signing out clears the browser cookie and revokes that session. Workers persist revocations in D1; self-hosted Node keeps revocations only until process restart, so rotate the owner key if you need to invalidate all outstanding sessions. Free projects accept 25 reports per UTC calendar month by default (`BUGSNAP_FREE_REPORT_CAP`), including reports later deleted. An IP can submit 30 requests per minute by default (`BUGSNAP_REPORTS_PER_MINUTE`). Worker rate counters are per isolate, not a global abuse limit.

## Accounts and plans

Anyone can create an account at `/signup` with an email and a password of at least 10 characters. Passwords are stored as PBKDF2-SHA256 hashes (100,000 iterations, random 16-byte salt). Sign-up and sign-in share a limit of 8 attempts per IP per minute. Each account sees only its own projects and reports; another account's project or report answers 404. The owner key still works through the "Owner key" link on the sign-in page (`POST /api/session`); the owner account is always Pro and owns projects created before accounts existed.

- Free: 1 project, 25 reports per project per month, BugSnap badge always shown. Creating a second project returns 402.
- Pro ($19/month): unlimited projects and reports, badge removal.

Set `BUGSNAP_SESSION_SECRET` to a long random value so sessions are signed with it rather than the owner key and survive restarts. `GET /api/me` returns the signed-in account's email, plan, limits, and whether billing is configured. `DELETE /api/projects/:key` permanently deletes a project and its reports.

## Stripe billing (optional)

Billing stays off until these are set (Worker secrets in production, or environment variables for Node):

- `STRIPE_SECRET_KEY`: a restricted or secret API key.
- `STRIPE_PRO_PRICE_ID`: the recurring $19/month Price ID.
- `STRIPE_WEBHOOK_SECRET`: the signing secret of a webhook endpoint pointing at `https://<your origin>/api/billing/webhook`, subscribed to `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`.

Without the key and price, `POST /api/billing/checkout` and `/api/billing/portal` return 501 and the dashboard shows "Pro checkout launching soon". Without the webhook secret, the webhook returns 501. The webhook checks the `Stripe-Signature` HMAC against the raw body and rejects timestamps more than 5 minutes old. A completed subscription checkout or an active subscription upgrades the account to Pro; a deleted subscription moves it back to Free. Enable the Stripe customer portal in your Stripe dashboard before using "Manage billing". BugSnap calls the Stripe REST API with `fetch` and has no Stripe SDK dependency.

Webhooks are optional, best-effort alerts with no report content or email. Production-mode delivery (the default) requires a public HTTPS address, pins DNS resolution for each delivery, and does not follow redirects. `NODE_ENV=development` permits a local test webhook. The inbox never returns stored webhook URLs.

## Cloudflare Workers and D1

Build static assets first. For local testing, run `npx wrangler d1 migrations apply bugsnap --local` (this includes `0003_users_and_billing.sql`, which adds the `users` table and `projects.user_id`) and `npx wrangler dev`. Set the owner key in an ignored `.dev.vars` file; keep demo mode off outside local testing. The production configuration needs a real D1 database ID, an HTTPS `BUGSNAP_PUBLIC_ORIGIN` that matches its route, and an owner key and `BUGSNAP_SESSION_SECRET` stored as Worker secrets (plus the Stripe secrets above if billing is on). Do not deploy with the placeholder values.

The Worker uses the same HTTP router and validation as Node. Webhooks are disabled on the Worker until the runtime has a vetted DNS-pinned outbound transport. Self-hosted Node delivery is unchanged.
