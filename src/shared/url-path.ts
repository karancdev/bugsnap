// Whole words only, so /authors or /tokenomics do not count.
const keyword = /(?:^|[-_.])(?:reset|invites?|invitation|verify|verification|magic|activate|activation|confirm|confirmation|recover|recovery|unsubscribe|tokens?|otp|auth|signin|sign-in|login|passwordless|sso|claim|accept|share|join)(?:$|[-_.])/i;
const slug = /^[a-z]+(?:-[a-z\d]+){2,}$/i;
const secret = (s: string) => /^eyJ[\w-]{4,}\.[\w-]+/.test(s) || /^(?:sk|pk|rk)_(?:live|test)_|^gh[opsur]_\w{8}|^github_pat_|^xox[abpr]-|^AKIA[\dA-Z]{12}/.test(s)
  || /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(s) || /^(?=.*[a-f])[\da-f]{16,}$/i.test(s)
  || /^[\w~.=+%-]{20,}$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)
  || /^[a-z\d]{24,}$/.test(s) && (s.match(/\d/g)?.length ?? 0) > 3;

/**
 * Replaces path segments that look like tokens (JWTs, UUIDs, long hex, API keys, random strings) with [redacted].
 * After a segment like /reset, /otp or /invite, values of 6+ chars with a digit count too, but readable multi-word
 * slugs (/share/whats-new-in-2026) and plain words (/auth/login) stay.
 */
export function redactPath(path: string): string {
  let after = 0;
  return path.split('/').map(s => {
    const near = after-- > 0;
    if (secret(s) || near && /^[\w~.=+%-]+$/.test(s) && !slug.test(s) && (s.length >= 6 && /\d/.test(s) || s.length >= 20)) return '[redacted]';
    if (keyword.test(s)) after = 2;
    return s;
  }).join('/');
}
