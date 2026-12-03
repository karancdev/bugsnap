# BugSnap

An embeddable bug-report button with a local inbox. Reports can include a viewport snapshot, browser details, and the last 20 errors seen after the widget loads.

## Run locally

With Node 24: `npm ci`, `npm run build`, `npm test`, then `npm start`. Open `http://127.0.0.1:3000/`; file a fictional report and open `/dashboard` to inspect it. Set `PORT` to change the port or `BUGSNAP_DATA` to change the JSON store location. The server listens only on loopback. Stop it with Ctrl+C.

The inbox generates a complete script tag for each project. The widget supports `data-project-key`, `data-api-url` (API origin), `data-position="bottom-left"`, `data-accent="#175846"`, and `data-hide-badge="true"`. The embed needs permission to load the script and send requests to the API, and to display inline styles and JPEG data images under the host page's content security policy.

Snapshots redraw visible page backgrounds and text, rather than capturing browser pixels. They omit form values, frames, images and subtrees marked `data-bugsnap-private`; they can be unavailable or imperfect. The reporter can preview or omit the snapshot. Page URL query strings and fragments are omitted. Error messages and visible page text can still contain private data; use fictional data in this demo.

The API allows cross-origin report submissions only. Other operations are for the local inbox. There is no login, quota enforcement, or billing; do not expose this milestone publicly. The storage interface is separate from the Node HTTP server so a future runtime can supply another adapter.

Webhooks are optional, best-effort alerts with no report content or email. Production-mode delivery (the default) requires a public HTTPS address, pins DNS resolution for each delivery, and does not follow redirects. `NODE_ENV=development` permits a local test webhook. The inbox never returns stored webhook URLs.
