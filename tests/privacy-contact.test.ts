import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage } from '../src/server/storage.js';

describe('privacy and contact pages', () => {
  let server: ReturnType<ReturnType<typeof createBugSnapServer>['listen']>;
  let port = 0;
  const get = (path: string) => new Promise<{ status: number; type: string; body: string }>((done, fail) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, headers: { host: 'bugsnap.example' } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk as Buffer));
      res.on('end', () => done({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), body: Buffer.concat(chunks).toString() }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end();
  });

  beforeAll(async () => {
    const store = await openStorage();
    server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin: 'https://bugsnap.example' }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    port = address.port;
  });
  afterAll(() => new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done())));

  it('serves GET /privacy with the privacy policy sections', async () => {
    const page = await get('/privacy');
    expect([page.status, page.type]).toEqual([200, 'text/html; charset=utf-8']);
    const html = page.body;
    expect(html).toContain('<title>Privacy Policy | BugSnap</title>');
    expect(html).toContain('<link rel="canonical" href="https://bugsnap.example/privacy">');
    expect(html).not.toContain('__BUGSNAP_ORIGIN__');
    for (const heading of ['<h1>BugSnap Privacy Policy</h1>', '<h2>What we collect</h2>', '<h2>What we never collect</h2>',
      '<h2>Where data is stored</h2>', '<h2>Data retention and deletion</h2>', '<h2>Self-hosting (MIT)</h2>']) expect(html).toContain(heading);
    for (const fact of ['getbugsnap.pages.dev', 'GitHub OAuth', 'query strings and fragments removed', 'Up to 20 scrubbed error entries',
      'No session replay', 'fetches the project\'s public settings', 'Watches clicks locally', 'switch to No screenshot', 'No third-party tracking or advertising cookies', 'URL path tokens', 'Cloudflare Workers', 'Cloudflare D1',
      'href="/dashboard"', 'href="/contact"', 'MIT license']) expect(html).toContain(fact);
  });

  it('serves GET /contact with the maintainer contact links', async () => {
    const page = await get('/contact');
    expect([page.status, page.type]).toEqual([200, 'text/html; charset=utf-8']);
    const html = page.body;
    expect(html).toContain('<title>Contact &amp; Maintainer Info | BugSnap</title>');
    expect(html).toContain('<link rel="canonical" href="https://bugsnap.example/contact">');
    expect(html).toContain('Karan Choudhary');
    for (const href of ['https://github.com/karancdev/bugsnap/issues', 'https://x.com/karanC_12', 'mailto:karanchoudharyyt@gmail.com', '/privacy'])
      expect(html).toContain(`href="${href}"`);
  });

  it('lists /privacy and /contact in the sitemap', async () => {
    const sitemap = await get('/sitemap.xml');
    expect(sitemap.status).toBe(200);
    expect(sitemap.body).toContain('<loc>https://bugsnap.example/privacy</loc>');
    expect(sitemap.body).toContain('<loc>https://bugsnap.example/contact</loc>');
  });

  it('links privacy and contact from the footer of every public page', async () => {
    for (const path of ['/', '/login', '/blog', '/blog/silent-bugs', '/guides/nextjs-bug-report-widget', '/alternatives/bugherd',
      '/tools/log-privacy-redactor', '/privacy', '/contact']) {
      const footer = (await get(path)).body.match(/<footer class="[^"]*footer[^"]*">[\s\S]*?<\/footer>/)?.[0] ?? '';
      expect([path, footer.includes('<a href="/privacy">privacy</a>'), footer.includes('<a href="/contact">contact</a>')]).toEqual([path, true, true]);
    }
  });
});
