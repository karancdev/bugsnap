import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;
export const githubStateCookie = 'bugsnap_github_state';
export const githubStateSeconds = 10 * 60;
const callbackPath = '/api/auth/github/callback';

/** Only same-origin relative paths, so the sign-in flow cannot be turned into an open redirect. */
export function safeNext(value: string | null | undefined): string {
  if (!value || value.length > 200 || !/^\/(?![/\\])[\w\-./?=&%#]*$/.test(value)) return '/dashboard';
  return value;
}

const sign = (value: string, secret: string) => createHmac('sha256', secret).update(`bugsnap-github-state:${value}`).digest('base64url');

/**
 * Builds the signed state cookie value: state, the next path, whether the visitor confirmed they are 13 or older,
 * and an expiry, so the callback needs no server storage.
 */
export function makeGithubState(secret: string, next: string, ageConfirmed = false, now = Math.floor(Date.now() / 1000)) {
  const state = randomBytes(24).toString('base64url');
  const value = `${state}.${Buffer.from(safeNext(next)).toString('base64url')}.${ageConfirmed ? 1 : 0}.${now + githubStateSeconds}`;
  return { state, cookie: `${value}.${sign(value, secret)}` };
}

export function readGithubState(cookieHeader: string | undefined, queryState: string | null, secret: string, now = Math.floor(Date.now() / 1000)) {
  const prefix = `${githubStateCookie}=`;
  const token = cookieHeader?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
  const [, state, next, age, expiry, signature] = /^([\w-]{32})\.([\w-]{1,300})\.([01])\.(\d{10,12})\.([\w-]{43})$/.exec(token ?? '') ?? [];
  if (!state || !next || !age || !expiry || !signature || !queryState || Number(expiry) <= now) return undefined;
  const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (!equal(signature, sign(`${state}.${next}.${age}.${expiry}`, secret)) || !equal(state, queryState)) return undefined;
  return { next: safeNext(Buffer.from(next, 'base64url').toString()), ageConfirmed: age === '1' };
}

export const githubRedirectUri = (origin: string) => `${origin}${callbackPath}`;

export function githubAuthorizeUrl(clientId: string, origin: string, state: string): string {
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: githubRedirectUri(origin), scope: 'read:user user:email', state, allow_signup: 'true' }).toString();
  return url.href;
}

type GithubEmail = { email?: unknown; primary?: unknown; verified?: unknown };

/** Primary verified email, else any verified email, else a stable GitHub noreply address that cannot match another account. */
export function pickGithubEmail(id: number, emails: unknown): string {
  const list = Array.isArray(emails) ? emails as GithubEmail[] : [];
  const verified = list.filter(entry => entry.verified === true && typeof entry.email === 'string');
  const chosen = verified.find(entry => entry.primary === true) ?? verified[0];
  return (typeof chosen?.email === 'string' ? chosen.email : `github-${id}@users.noreply.github.com`).trim().toLowerCase();
}

/** Exchanges the OAuth code and returns the account email to sign in with; throws on any GitHub failure. */
export async function githubAccountEmail(fetcher: GithubFetch, clientId: string, clientSecret: string, code: string, origin: string): Promise<string> {
  const token = await fetcher('https://github.com/login/oauth/access_token', {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'BugSnap' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: githubRedirectUri(origin) }),
  });
  const { access_token: accessToken } = await token.json().catch(() => ({})) as { access_token?: unknown };
  if (!token.ok || typeof accessToken !== 'string' || !accessToken) throw new Error('GitHub token exchange failed.');
  const api = (path: string) => fetcher(`https://api.github.com${path}`, {
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${accessToken}`, 'User-Agent': 'BugSnap', 'X-GitHub-Api-Version': '2022-11-28' },
  });
  const userResponse = await api('/user');
  const user = await userResponse.json().catch(() => ({})) as { id?: unknown };
  if (!userResponse.ok || typeof user.id !== 'number' || !Number.isSafeInteger(user.id)) throw new Error('GitHub user lookup failed.');
  const emailsResponse = await api('/user/emails');
  // A missing user:email grant only loses the verified address; the noreply fallback still signs the user in.
  return pickGithubEmail(user.id, emailsResponse.ok ? await emailsResponse.json().catch(() => []) : []);
}
