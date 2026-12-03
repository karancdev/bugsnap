# BugSnap — 1-Page MVP Spec

## 1. Product Summary
**BugSnap** is a 1-line `<script>` widget that indie SaaS founders and small web agencies paste into any site. Visitors click **Report Bug**, write a quick note, and BugSnap automatically attaches a screenshot, page URL, viewport/browser info, and recent console errors—sending the report to the BugSnap Inbox (and optionally to Slack/Discord/webhook).

- **Model:** Free and open source (MIT). No paid plans.
  - **Free hosted:** up to 5 projects and 100 reports/month per account (fair use); "Powered by BugSnap" badge optional.
  - **Self-host:** Node 24 or Cloudflare Workers + D1, unlimited, Slack/Discord/webhook alerts on Node.
- **Hosting & cost:** $0 cash spend. Runs locally on Node 24 and targets Cloudflare Pages / Workers (or Vercel free tier) with zero paid third-party APIs.

## 2. MVP Scope (Milestone 1)
1. **Embeddable Widget (`src/widget/` -> built to `dist/widget.js`)**:
   - Single self-contained vanilla JS/TS bundle (< 20 KB minified, zero runtime dependencies).
   - Isolated in a **Shadow DOM** so host site CSS never breaks the widget and widget CSS never leaks out.
   - Floating "Report Bug" button (customizable via `data-project-key`, `data-api-url`, `data-position`, `data-accent`, `data-hide-badge`).
   - Automatically captures:
     - Ring buffer (last 20) of `console.error`, `window.onerror`, and `unhandledrejection` events.
     - Current page URL, viewport width/height, user agent, and ISO timestamp.
     - Client-side page snapshot/screenshot (clean canvas/SVG snapshot of the visible viewport without paid external screenshot APIs; falls back gracefully if blocked).
   - Modal form: description (required), category (`bug` | `ui` | `idea`), optional reporter email, preview of captured context, submit button with clear success/error feedback.
2. **Backend API + Storage (`src/server/`)**:
   - Clean TypeScript HTTP API with pluggable storage adapter (local JSON/SQLite store for local dev & tests; ready for Cloudflare D1/KV).
   - Endpoints:
     - `GET /api/health`
     - `GET /api/projects` & `POST /api/projects` (create project, return `projectKey` + copy-paste `<script>` snippet)
     - `POST /api/reports` (CORS-enabled for widget embeds; validates payload, enforces size limits, stores report, optionally fires configured Slack/Discord/generic webhook)
     - `GET /api/reports` (filter by `projectKey` and `status`: `open` | `resolved`)
     - `PATCH /api/reports/:id` (toggle `open` / `resolved`)
     - `DELETE /api/reports/:id`
   - Security hygiene: strict input validation, payload size cap, XSS-safe rendering (never `innerHTML` untrusted user text), sanitized webhook URLs (block private/localhost SSRF targets in production mode).
3. **Web App (`src/web/`)**:
   - **Landing Page (`/`)**: Plain-English pitch, 1-line `<script>` snippet preview, **live working BugSnap widget embedded right on the page** so visitors can submit a test bug and see it land in the demo inbox immediately, plus a "Free & Open Source (MIT)" section (Free hosted vs. Self-host).
   - **Inbox Dashboard (`/dashboard`)**: View reports list, filter open/resolved, inspect screenshot preview + console errors + device metadata, one-click "Copy as Markdown" (for GitHub/Linear), mark resolved, and manage project embed snippet + optional webhook URL.
4. **Tests & Verification (`tests/`)**:
   - Comprehensive `vitest` suite covering: console-error ring buffer, payload validation & size limits, API CRUD lifecycle, CORS headers, SSRF guard on webhook URLs, and widget bundle build output.
   - `npm run build` and `npm test` must both pass cleanly on Node 24.

## 3. Non-Goals for Milestone 1
- No user auth/OAuth yet (demo workspace + project keys first; add auth in Milestone 2).
- No billing; BugSnap is free and open source.
- No paid external services, no heavy databases, no Docker.
