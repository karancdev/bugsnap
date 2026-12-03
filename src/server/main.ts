import { fileURLToPath } from 'node:url';
import { localDemoMode } from './demo.js';
import { createBugSnapServer } from './server.js';
import { openStorage } from './storage.js';

const store = await openStorage(process.env.BUGSNAP_DATA ?? '.bugsnap/data.json');
const publicOrigin = process.env.BUGSNAP_PUBLIC_ORIGIN;
const demoMode = localDemoMode(process.env.BUGSNAP_DEMO_MODE === 'true', publicOrigin);
if (demoMode && !await store.getProject('demo')) await store.putProject({ projectKey: 'demo', name: 'Demo inbox', hideBadge: false });
const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const server = createBugSnapServer({
  store, assets: fileURLToPath(new URL('.', import.meta.url)),
  publicOrigin, production: process.env.NODE_ENV !== 'development',
  demoMode, adminKey: process.env.BUGSNAP_ADMIN_KEY || process.env.ADMIN_PASSWORD,
  sessionSecret: process.env.BUGSNAP_SESSION_SECRET,
  freeCap: Number(process.env.BUGSNAP_FREE_REPORT_CAP ?? 25), ipLimit: Number(process.env.BUGSNAP_REPORTS_PER_MINUTE ?? 30),
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY, priceId: process.env.STRIPE_PRO_PRICE_ID,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  },
});
server.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`BugSnap listening at http://${host}:${address.port}`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
