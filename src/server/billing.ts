import type { User } from '../shared/model.js';
import { timingSafeEqualBytes } from './accounts.js';
import type { Storage } from './storage.js';
import { ApiError } from './validation.js';

export type StripeConfig = {
  secretKey?: string; priceId?: string; webhookSecret?: string;
  fetch?: typeof fetch; apiBase?: string;
};

const encoder = new TextEncoder();
export const signatureToleranceSeconds = 300;

async function hmacHex(secret: string, payload: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Buffer.from(await crypto.subtle.sign('HMAC', key, payload)).toString('hex');
}

/** Verifies a Stripe-Signature header (t=..., v1=...) against the raw request body. */
export async function verifyStripeSignature(raw: Uint8Array, header: string | undefined, secret: string,
  now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || header.length > 2048) return false;
  const pairs = header.split(',').map(part => part.trim().split('='));
  const timestamp = pairs.find(([name]) => name === 't')?.[1];
  const signatures = pairs.filter(([name, value]) => name === 'v1' && value).map(([, value]) => value!);
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signatures.length) return false;
  if (Math.abs(now - Number(timestamp)) > signatureToleranceSeconds) return false;
  const prefix = encoder.encode(`${timestamp}.`);
  const payload = new Uint8Array(prefix.length + raw.length);
  payload.set(prefix);
  payload.set(raw, prefix.length);
  const expected = encoder.encode(await hmacHex(secret, payload));
  let valid = false;
  for (const signature of signatures) valid = timingSafeEqualBytes(encoder.encode(signature), expected) || valid;
  return valid;
}

export async function stripePost(config: StripeConfig, path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await (config.fetch ?? fetch)(`${config.apiBase ?? 'https://api.stripe.com'}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
  } catch { throw new ApiError(502, 'Could not reach Stripe. Try again shortly.'); }
  if (!response.ok) throw new ApiError(502, 'Stripe could not start this billing session. Try again shortly.');
  const data = await response.json() as Record<string, unknown>;
  if (typeof data.url !== 'string' || !data.url.startsWith('https://')) throw new ApiError(502, 'Stripe returned an unexpected response.');
  return data;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const activeStatuses = ['active', 'trialing', 'past_due'];

/** Applies a verified Stripe event to the matching user's plan. Unknown users and events are ignored. */
export async function applyStripeEvent(store: Pick<Storage, 'getUser' | 'getUserByCustomer' | 'updateUser'>, event: unknown): Promise<void> {
  const { type, data } = (event && typeof event === 'object' ? event : {}) as { type?: unknown; data?: { object?: unknown } };
  const object = data?.object;
  if (typeof type !== 'string' || !object || typeof object !== 'object') throw new ApiError(400, 'Invalid Stripe event.');
  const item = object as Record<string, unknown>;
  const metadata = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>;
  const customer = text(item.customer);
  const find = async (userId: string | undefined): Promise<User | undefined> =>
    (userId ? await store.getUser(userId) : undefined) ?? (customer ? await store.getUserByCustomer(customer) : undefined);
  if (type === 'checkout.session.completed') {
    if (item.mode !== 'subscription') return;
    const user = await find(text(item.client_reference_id) ?? text(metadata.userId));
    if (!user) return;
    await store.updateUser(user.id, {
      plan: 'pro', stripeCustomerId: customer ?? user.stripeCustomerId,
      stripeSubscriptionId: text(item.subscription) ?? user.stripeSubscriptionId,
    });
  } else if (type === 'customer.subscription.created' || type === 'customer.subscription.updated' || type === 'customer.subscription.deleted') {
    const user = await find(text(metadata.userId));
    if (!user) return;
    const subscription = text(item.id);
    const active = type !== 'customer.subscription.deleted' && activeStatuses.includes(String(item.status));
    // A late cancellation of an older subscription must not downgrade a newer active one.
    if (!active && user.stripeSubscriptionId && subscription && subscription !== user.stripeSubscriptionId) return;
    await store.updateUser(user.id, {
      plan: active ? 'pro' : 'free', stripeCustomerId: customer ?? user.stripeCustomerId,
      stripeSubscriptionId: active ? subscription ?? user.stripeSubscriptionId : undefined,
    });
  }
}
