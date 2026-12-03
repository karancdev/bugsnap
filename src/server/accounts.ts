import { ApiError, string } from './validation.js';

const encoder = new TextEncoder();
export const passwordIterations = 100_000; // Cloudflare Workers cap PBKDF2 at 100,000 iterations.
export const minPassword = 6;
const maxPassword = 256;

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function accountEmail(value: unknown): string {
  const email = string(value, 254, 'email').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'Enter a valid email address.');
  return email;
}

export function newPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < minPassword || value.length > maxPassword) {
    throw new ApiError(400, `Use a password with ${minPassword} to ${maxPassword} characters.`);
  }
  return value;
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${passwordIterations}$${b64(salt)}$${b64(await derive(password, salt, passwordIterations))}`;
}

let dummyHash: Promise<string> | undefined;

/** Verifies a password; pass undefined to spend the same time when no account exists. */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const hash = stored ?? await (dummyHash ??= hashPassword('bugsnap-dummy-password'));
  const [scheme, rounds, salt, expected] = hash.split('$');
  const iterations = Number(rounds);
  if (scheme !== 'pbkdf2-sha256' || !salt || !expected || !Number.isSafeInteger(iterations) ||
      iterations < 1 || iterations > passwordIterations) return false;
  const actual = await derive(password.slice(0, maxPassword), new Uint8Array(Buffer.from(salt, 'base64')), iterations);
  return timingSafeEqualBytes(actual, new Uint8Array(Buffer.from(expected, 'base64'))) && stored !== undefined;
}
