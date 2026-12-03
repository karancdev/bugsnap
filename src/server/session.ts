import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const sessionSeconds = 8 * 3600;
export type Session = { sid: string; expiresAt: number; userId: string };
export interface SessionRevocations {
  revoke(session: Pick<Session, 'sid' | 'expiresAt'>): Promise<void>;
  isRevoked(sid: string): Promise<boolean>;
}
export const sessionTime = () => Math.floor(Date.now() / 1000);

export function memorySessionRevocations(): SessionRevocations {
  const revoked = new Map<string, number>();
  return {
    async revoke({ sid, expiresAt }) {
      const now = sessionTime();
      for (const [id, expiry] of revoked) if (expiry <= now) revoked.delete(id);
      if (expiresAt > now) revoked.set(sid, expiresAt);
    },
    async isRevoked(sid) {
      const expiry = revoked.get(sid);
      if (expiry === undefined) return false;
      if (expiry > sessionTime()) return true;
      revoked.delete(sid);
      return false;
    },
  };
}

const digest = (value: string) => createHash('sha256').update(value).digest();
export const matchesPassword = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));
const sign = (value: string, secret: string) => createHmac('sha256', secret).update(`bugsnap-session:${value}`).digest('base64url');

export function makeSession(secret: string, userId: string): string {
  if (!/^[a-z0-9-]{1,64}$/.test(userId)) throw new Error('Invalid session user.');
  const sid = randomBytes(16).toString('hex');
  const value = `${sessionTime() + sessionSeconds}.${sid}.${userId}`;
  return `${value}.${sign(value, secret)}`;
}

export function readSession(cookie: string | undefined, secret: string | undefined): Session | undefined {
  const token = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('bugsnap_session='))?.slice(16);
  const [, expiry, sid, userId, signature] = /^(\d{10,12})\.([a-f0-9]{32})\.([a-z0-9-]{1,64})\.([\w-]{43})$/.exec(token ?? '') ?? [];
  const expiresAt = Number(expiry);
  if (!secret || !sid || !userId || !signature || expiresAt <= sessionTime()) return;
  if (!matchesPassword(signature, sign(`${expiry}.${sid}.${userId}`, secret))) return;
  return { sid, expiresAt, userId };
}
