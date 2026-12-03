import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Report } from '../shared/model.js';
import { ApiError, webUrl } from './validation.js';

const denied = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) denied.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  denied.addSubnet(address, prefix, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !denied.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6');
}

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const resolve: Lookup = host => lookup(host, { all: true });

export async function webhookTarget(value: unknown, production: boolean, resolveHost = resolve) {
  const url = webUrl(value, 'webhook URL');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.hash || (production && (url.protocol !== 'https:' || url.port ||
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')))) {
    throw new ApiError(400, 'Use a public HTTPS webhook URL.');
  }
  const literal = isIP(host);
  const addresses = literal ? [{ address: host, family: literal }] : await resolveWithTimeout(resolveHost, host);
  const target = addresses[0];
  if (!target || (production && addresses.some(entry => !isPublicAddress(entry.address)))) {
    throw new ApiError(400, 'Webhook must resolve only to public addresses.');
  }
  return { url, host, ...target };
}

async function resolveWithTimeout(resolveHost: Lookup, host: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolveHost(host),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, 3000); }),
    ]);
  } catch { throw new ApiError(400, 'Webhook hostname could not be resolved.'); }
  finally { clearTimeout(timer); }
}

export async function deliverWebhook(value: string, report: Report, production: boolean): Promise<void> {
  // Resolve again at delivery; connect to the vetted IP without another DNS lookup.
  const { url, host, address, family } = await webhookTarget(value, production);
  const message = `New BugSnap ${report.category} report (${report.id}). Open the BugSnap inbox for details.`;
  const payload = JSON.stringify(
    host === 'hooks.slack.com' ? { text: message } :
    ['discord.com', 'discordapp.com'].includes(host) ? { content: message, allowed_mentions: { parse: [] } } :
    { event: 'report.created', id: report.id, projectKey: report.projectKey, category: report.category },
  );
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  await new Promise<void>((resolve, reject) => {
    const req = request({
      protocol: url.protocol, hostname: address, family, port: url.port || undefined,
      servername: isIP(host) ? '' : host, method: 'POST', path: url.pathname + url.search, agent: false,
      headers: { Host: url.host, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      signal: AbortSignal.timeout(5000),
    }, res => {
      // Node's request never follows redirects. Do not read arbitrary response bodies.
      res.destroy();
      if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) resolve();
      else reject(new Error('Webhook rejected the notification.'));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
