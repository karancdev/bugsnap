import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const sessionSeconds = 8 * 3600;
const digest = (value: string) => createHash('sha256').update(value).digest();
export const matchesPassword = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));
const sign = (value: string, secret: string) => createHmac('sha256', secret).update(`bugsnap-session:${value}`).digest('base64url');

export function makeSession(secret: string): string {
  const value = `${Math.floor(Date.now() / 1000) + sessionSeconds}.${randomBytes(16).toString('hex')}`;
  return `${value}.${sign(value, secret)}`;
}

export function hasSession(cookie: string | undefined, secret: string | undefined): boolean {
  const token = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('bugsnap_session='))?.slice(16);
  const match = /^(\d{10,12})\.([a-f0-9]{32})\.([\w-]{43})$/.exec(token ?? '');
  if (!secret || !match || Number(match[1]) <= Date.now() / 1000) return false;
  return matchesPassword(match[3]!, sign(`${match[1]}.${match[2]}`, secret));
}
