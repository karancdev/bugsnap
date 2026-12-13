import { describe, expect, it } from 'vitest';
import { reportInput } from '../src/server/validation.js';
import { redactPath } from '../src/shared/url-path.js';
import { scrub } from '../src/widget/errors.js';

const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';

describe('URL path token redaction', () => {
  it('redacts token-like segments after reset, invite, verify, magic, and similar steps', () => {
    const cases: [string, string][] = [
      ['/reset-password/8f3k2j9d1x', '/reset-password/[redacted]'],
      ['/reset/MQ/5xk-1a2b3c4d5e6f7a8b9c0d', '/reset/MQ/[redacted]'],
      ['/invite/a1b2c3d4', '/invite/[redacted]'],
      ['/auth/verify-email/Zx81kq0Pw2', '/auth/verify-email/[redacted]'],
      ['/magic-link/abcdefghijklmnopqrstuv', '/magic-link/[redacted]'],
      ['/account/activate/u7y6t5r4e3', '/account/activate/[redacted]'],
      ['/unsubscribe/12345678', '/unsubscribe/[redacted]'],
      ['/confirm/9d8c7b6a/done', '/confirm/[redacted]/done'],
      ['/reset/abc123', '/reset/[redacted]'],
      ['/otp/482910', '/otp/[redacted]'],
      ['/auth/token/x9y8z7', '/auth/token/[redacted]'],
      ['/share/k2j3h4', '/share/[redacted]'],
    ];
    for (const [input, output] of cases) expect(redactPath(input), input).toBe(output);
  });

  it('redacts JWTs, UUIDs, long hex, API keys, and random strings anywhere', () => {
    const cases: [string, string][] = [
      [`/app/session/${jwt}/view`, '/app/session/[redacted]/view'],
      ['/files/3f2504e0-4f89-11d3-9a0c-0305e82c3301', '/files/[redacted]'],
      ['/d/9f86d081884c7d659a2feaa0c55ad015', '/d/[redacted]'],
      ['/hooks/sk_live_51HxYz', '/hooks/[redacted]'],
      ['/repo/ghp_abcdefgh12345678', '/repo/[redacted]'],
      ['/s/Ab3dEf9hIjK2mNoPqR5t', '/s/[redacted]'],
      ['/doc/k3j4h5g6f7d8s9a0q1w2e3r4', '/doc/[redacted]'],
    ];
    for (const [input, output] of cases) expect(redactPath(input), input).toBe(output);
  });

  it('keeps ordinary paths intact', () => {
    for (const path of ['/', '/reset-password', '/auth/login', '/blog/my-slug', '/invite/team-members', '/verify/email',
      '/api/cart', '/orders/12345', '/status/1712345678901234567', '/blog/how-we-scaled-to-10000-users-in-2024',
      '/products/iphone-15-pro-max', '/docs/getting-started', '/checkout', '/api/404', '/settings/notifications',
      '/docs/share/whats-new-in-2026', '/share/my-launch-recap-2026', '/authors/jdoe2024x', '/reset/12345', '/otp/verify'])
      expect(redactPath(path), path).toBe(path);
  });

  it('applies to URLs inside error text, along with query strings', () => {
    expect(scrub('GET https://api.example/reset-password/8f3k2j9d1x?x=1 failed'))
      .toBe('GET https://api.example/reset-password/[redacted] failed');
    expect(scrub('Network error: POST https://shop.example/api/invite/a1b2c3d4 (HTTP 500)'))
      .toBe('Network error: POST https://shop.example/api/invite/[redacted] (HTTP 500)');
    expect(scrub('Broken resource: img failed to load (https://cdn.example/files/3f2504e0-4f89-11d3-9a0c-0305e82c3301)'))
      .toBe('Broken resource: img failed to load (https://cdn.example/files/[redacted])');
    expect(scrub('GET https://shop.example/api/cart (HTTP 503)')).toBe('GET https://shop.example/api/cart (HTTP 503)');
  });

  it('server strips query, hash, and path tokens from the page URL even if a widget sent them', () => {
    const input = (url: string) => reportInput({ projectKey: 'demo', description: 'x', category: 'bug',
      context: { url, viewport: { width: 1, height: 1 }, capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'T', errors: [] } });
    expect(input('https://app.example/reset-password/8f3k2j9d1x?email=a@b.co#t').context.url).toBe('https://app.example/reset-password/[redacted]');
    expect(input('https://app.example/blog/my-slug').context.url).toBe('https://app.example/blog/my-slug');
    expect(input('https://app.example').context.url).toBe('https://app.example/');
  });
});
