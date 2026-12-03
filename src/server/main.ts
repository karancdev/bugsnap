import { fileURLToPath } from 'node:url';
import { createBugSnapServer } from './server.js';
import { openStorage } from './storage.js';

const store = await openStorage(process.env.BUGSNAP_DATA ?? '.bugsnap/data.json');
if (!await store.getProject('demo')) await store.putProject({ projectKey: 'demo', name: 'Demo inbox', hideBadge: false });
const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const server = createBugSnapServer({
  store, assets: fileURLToPath(new URL('.', import.meta.url)),
  publicOrigin: process.env.BUGSNAP_ORIGIN, production: process.env.NODE_ENV !== 'development',
});
server.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`BugSnap listening at http://${host}:${address.port}`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
