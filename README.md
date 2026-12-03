# BugSnap

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

BugSnap is a free, open-source bug-report button for any website. Visitors click it, describe the problem, and send. You get the report in an inbox with a page snapshot, browser details, and the last 20 JavaScript errors, ready to copy as Markdown into an issue.

No SDK, no build step, no tracking. One script tag.

## Embed

```html
<script src="https://your-bugsnap-host/widget.js" data-project-key="YOUR_PROJECT_KEY" defer></script>
```

The dashboard generates this tag for each project. Optional attributes: `data-api-url` (API origin, if different from the script origin), `data-position="bottom-left"`, `data-accent="#175846"`, and `data-trigger`:

- `data-trigger="floating"` (default): a "Report Bug" button always sits in the corner.
- `data-trigger="on-error"`: nothing shows until the page logs an error or throws, then a small "Something broke? Report bug" popup appears. Visitors can dismiss it.
- `data-trigger="custom"`: no built-in button. Add `data-bugsnap-open` to any element, such as `<button data-bugsnap-open>Report a bug</button>`.

In every mode, clicking an element with `data-bugsnap-open` or calling `window.BugSnap.open()` opens the report form. After a report is sent, the widget closes and hides its button or popup for the rest of the page visit.

## Hosted or self-hosted

- **Free hosted:** sign up and paste the snippet. Each account gets up to 5 projects and 100 reports a month (fair use). The "Powered by BugSnap" badge is optional.
- **Self-host (MIT):** run it on Node 24 or Cloudflare Workers with D1. No limits beyond the ones you set. Slack and Discord webhook alerts work on Node.

## Quickstart: Node 24

```sh
git clone https://github.com/karancdev/bugsnap.git
cd bugsnap
npm ci
npm run build
export BUGSNAP_ADMIN_KEY="$(openssl rand -hex 32)"
export BUGSNAP_SESSION_SECRET="$(openssl rand -hex 32)"
npm start
```

Open `http://127.0.0.1:3000/signup` to create an account, or sign in with the owner key through the "Owner key" link at `/login`. The server listens only on loopback (127.0.0.1); put a reverse proxy with HTTPS in front of it for public use and set `BUGSNAP_PUBLIC_ORIGIN` to that origin. Data is stored in a JSON file (`.bugsnap/data.json` by default). Stop the server with Ctrl+C.

For a local demo with fictional data, run `BUGSNAP_PUBLIC_ORIGIN=http://127.0.0.1:3000 BUGSNAP_DEMO_MODE=true npm start`. This turns on the homepage widget and skips sign-in. It is refused unless the origin is plain HTTP on `localhost` or `127.0.0.1`.

## Quickstart: Cloudflare Workers + D1

```sh
npm ci && npm run build
npx wrangler d1 create bugsnap            # copy the database_id into wrangler.toml
npx wrangler d1 migrations apply bugsnap --remote
npx wrangler secret put BUGSNAP_SESSION_SECRET
npx wrangler secret put BUGSNAP_ADMIN_KEY # optional owner account
npx wrangler secret put RESEND_API_KEY # optional, enables password reset emails
npx wrangler deploy
```

Before deploying, set `BUGSNAP_PUBLIC_ORIGIN` in `wrangler.toml` to the HTTPS origin of your route and replace the placeholder `database_id`. The Worker refuses to start without `BUGSNAP_SESSION_SECRET` or `BUGSNAP_ADMIN_KEY`. For local testing, use `npx wrangler d1 migrations apply bugsnap --local`, put secrets in an ignored `.dev.vars` file, and run `npx wrangler dev`.

Migrations, applied in order:

- `0001_init.sql`: projects, reports, monthly per-project usage
- `0002_revoked_sessions.sql`: signed-out sessions
- `0003_users_and_billing.sql`: accounts and `projects.user_id` (its old plan and Stripe columns are no longer used; the filename stays so existing databases do not re-run it)
- `0004_account_usage.sql`: monthly per-account report counter
- `0005_rate_limits.sql`: sign-in and sign-up rate-limit counters shared by all Worker isolates

Apply new migrations before deploying code that needs them. Webhook alerts are disabled on Workers until the runtime has a vetted DNS-pinned outbound transport, so the dashboard hides the webhook form there (`GET /api/me` returns `webhooksSupported: false`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `BUGSNAP_SESSION_SECRET` | none | Long random value that signs session cookies. Required on Workers (unless an owner key is set); recommended on Node so sessions survive restarts. |
| `BUGSNAP_ADMIN_KEY` (or `ADMIN_PASSWORD`) | none | Owner key. The owner account has no project or report limits and owns projects created before accounts existed. Without it, owner sign-in stays locked. |
| `BUGSNAP_PUBLIC_ORIGIN` | none | Public origin, such as `https://bugs.example.com`. Required on Workers. |
| `BUGSNAP_MONTHLY_REPORT_CAP` | `100` | Reports each account can receive per UTC calendar month, across all its projects. Deleted reports and projects still count. |
| `BUGSNAP_MAX_PROJECTS` | `5` | Projects each account can create. |
| `BUGSNAP_REPORTS_PER_MINUTE` | `30` | Report submissions per IP per minute. |
| `BUGSNAP_TRUST_PROXY` | `false` | Node only. Set to `true` behind a single reverse proxy so rate limits use the last `X-Forwarded-For` address instead of the proxy's. Leave it off when clients can reach Node directly. |
| `RESEND_API_KEY` | none | [Resend](https://resend.com) API key for password reset emails. Without it, "Forgot password?" answers that reset email is not configured yet. Set it as a Worker secret. |
| `RESEND_FROM_EMAIL` | `BugSnap <onboarding@resend.dev>` | Sender for reset emails. Use an address on a domain verified in Resend. |
| `BUGSNAP_DATA` | `.bugsnap/data.json` | JSON store path (Node only). |
| `PORT` | `3000` | Listen port (Node only). |
| `BUGSNAP_DEMO_MODE` | `false` | Local demo mode, described above. |
| `NODE_ENV` | `production` | `development` allows webhooks to local addresses for testing. |

Self-hosters can raise the caps as high as they like.

## API

- `POST /api/reports`: submit a report (the only write allowed cross-origin).
- `GET /api/projects/:key/config`: badge setting for the widget.
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/session` (owner key), `DELETE /api/session`.
- `GET /api/me`: email, project count and limit, and reports this month and limit.
- `GET|POST /api/projects`, `PATCH|DELETE /api/projects/:key`, plus report list, resolve, reopen, and delete routes used by the dashboard.

Over the project limit, project creation returns 403. Over the monthly report limit, submission returns 429.

## Security

- Passwords are hashed with PBKDF2-SHA256 (100,000 iterations, random 16-byte salt). Passwords need at least 6 characters.
- Password reset links are single-use, expire after one hour, and are stored only as SHA-256 hashes. Reset requests are limited to 5 an hour per network and per email, and the answer is the same whether or not the account exists.
- Sign-in allows 10 failed attempts per IP and 10 per email address in a 15-minute window, for both email and owner-key sign-in. Sign-up allows 5 attempts per IP per hour. Over a limit, the API answers 429 with `Retry-After`. These counters live in the database (D1 on Workers, the JSON store on Node), so every Worker isolate shares them. IPv6 clients are grouped by /64, and keys are stored as hashes, not raw IPs or emails. A per-isolate burst limit of 8 auth requests per IP per minute also applies.
- On Workers and HTTPS origins, responses include `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
- Sessions are signed, HTTP-only cookies that last eight hours. Signing out revokes the session. Workers keep revocations in D1; Node keeps them in memory until restart, so rotate `BUGSNAP_SESSION_SECRET` to end every session.
- Each account sees only its own projects and reports. Another account's project or report answers 404.
- Snapshots redraw visible page backgrounds and text instead of capturing browser pixels. They omit form values, frames, images, and anything inside `data-bugsnap-private`. Reporters can preview or remove the snapshot. Page URL query strings and fragments are dropped. Error messages and visible text can still contain private data.
- Webhooks carry no report content or email. In production they require a public HTTPS address, pin DNS for each delivery, and do not follow redirects. Stored webhook URLs are never returned by the API.
- The widget needs the host page's content security policy to allow the script, requests to the API, inline styles, and JPEG data images.

Please report security issues privately through GitHub security advisories rather than public issues.

## Development

```sh
npm ci
npm run build   # type check + bundle
npm test        # vitest
```

## License

[MIT](LICENSE) © 2026 Karan Choudhary
