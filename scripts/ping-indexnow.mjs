// Submits every URL in the live sitemap to IndexNow (Bing, Yandex, Seznam, Naver and others share submissions).
import { readFile } from 'node:fs/promises';

const origin = new URL(process.env.BUGSNAP_PUBLIC_ORIGIN ?? 'https://getbugsnap.pages.dev').origin;
const source = await readFile(new URL('../src/shared/indexnow.ts', import.meta.url), 'utf8');
const key = /indexNowKey = '([0-9a-f]{32})'/.exec(source)?.[1];
if (!key) throw new Error('No IndexNow key found in src/shared/indexnow.ts.');

const keyLocation = `${origin}/${key}.txt`;
const served = await fetch(keyLocation);
if (!served.ok || (await served.text()).trim() !== key) throw new Error(`${keyLocation} does not serve the key (HTTP ${served.status}). Deploy first.`);

const sitemap = await fetch(`${origin}/sitemap.xml`);
if (!sitemap.ok) throw new Error(`Sitemap answered HTTP ${sitemap.status}.`);
const urlList = [...(await sitemap.text()).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(match => match[1]);
if (!urlList.length) throw new Error('Sitemap has no URLs.');

const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: new URL(origin).host, key, keyLocation, urlList }),
});
console.log(`IndexNow answered HTTP ${response.status} for ${urlList.length} URLs.`);
for (const url of urlList) console.log(`  ${url}`);
if (response.status !== 200 && response.status !== 202) {
  console.error(await response.text());
  process.exitCode = 1;
}
