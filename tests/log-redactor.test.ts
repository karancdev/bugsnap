import { describe, expect, it } from 'vitest';
import { aiPrompt, countLabel, luhn, redactCategories, redactLog, replacement, sampleDirtyLog, summarize } from '../src/shared/log-redactor.js';

// Split literals keep repository secret scanners from flagging these fake keys.
const stripe = ['sk', 'live', '51HxFakeKeyForTests000000'].join('_');
const github = 'ghp_' + 'FakeGithubTokenForTests0000000000000';
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.dGVzdHNpZ25hdHVyZTEyMw';

describe('log privacy redactor', () => {
  it('scrubs JWTs on their own and inside Bearer headers, counting each once', () => {
    const result = redactLog(`token ${jwt}\nAuthorization: Bearer ${jwt}`);
    expect(result.text).toBe('token [REDACTED]\nAuthorization: Bearer [REDACTED]');
    expect(result.counts.tokens).toBe(2);
    expect(result.kinds).toEqual({ JWT: 1, BEARER: 1 });
    expect(redactLog('"authorization":"Bearer abcdefgh12345678"').text).toBe('"authorization":"Bearer [REDACTED]"');
    expect(redactLog('Authorization: Basic dXNlcjpwYXNzd29yZA==').text).toBe('Authorization: Basic [REDACTED]');
  });

  it('leaves prose that only mentions tokens alone', () => {
    const prose = 'Token refreshed successfully for the bearer of this session';
    expect(redactLog(prose).text).toBe(prose);
  });

  it('scrubs API key prefixes, secret key-value pairs and cookie headers', () => {
    const log = [`key ${stripe}`, `GITHUB_TOKEN=${github}`, 'aws AKIAIOSFODNN7EXAMPLE', 'password=hunter2 secret: s3cr3t', '{"api_key":"abc123"}', 'Cookie: sid=1; theme=dark'].join('\n');
    const result = redactLog(log, { style: 'typed' });
    expect(result.text).toBe([
      'key [API_KEY_REDACTED]', 'GITHUB_TOKEN=[API_KEY_REDACTED]', 'aws [API_KEY_REDACTED]',
      'password=[SECRET_REDACTED] secret: [SECRET_REDACTED]', '{"api_key":"[SECRET_REDACTED]"}', 'Cookie: [COOKIE_REDACTED]',
    ].join('\n'));
    expect(result.counts.secrets).toBe(7);
  });

  it('scrubs emails and phone numbers but not dates or times', () => {
    const result = redactLog('user jane.doe+test@example.co.uk called +1 415-555-0132 or (020) 7946 0958 on 2026-12-06 at 12:04:51');
    expect(result.text).toBe('user [REDACTED] called [REDACTED] or [REDACTED] on 2026-12-06 at 12:04:51');
    expect(result.kinds).toEqual({ EMAIL: 1, PHONE: 2 });
  });

  it('scrubs IPv4 and IPv6 addresses without touching versions or C++ scopes', () => {
    const result = redactLog('from 203.0.113.42 and 10.0.0.1. via 2001:db8::8a2e:370:7334, ::1 and fe80:0:0:0:0:0:0:1; v1.2.3 std::vector 999.1.1.1');
    expect(result.text).toBe('from *** and ***. via ***, *** and ***; v1.2.3 std::vector 999.1.1.1'.replace(/\*\*\*/g, '[REDACTED]'));
    expect(result.counts.ip).toBe(5);
  });

  it('scrubs card numbers that pass the Luhn check and keeps other long numbers', () => {
    const result = redactLog('card 4242 4242 4242 4242, amex 3782-822463-10005, order 4242424242424241, ts 1733500000000');
    expect(result.text).toBe('card [REDACTED], amex [REDACTED], order 4242424242424241, ts 1733500000000');
    expect(result.counts.cards).toBe(2);
    expect(luhn('4111111111111111')).toBe(true);
    expect(luhn('4111111111111112')).toBe(false);
    expect(luhn('42')).toBe(false);
  });

  it('scrubs query string tokens and keeps other parameters', () => {
    const result = redactLog('GET /reset?token=rst_77c1&ref=mail&key=abc#top /cb?code=xyz&state=1&session=s1', { style: 'typed' });
    expect(result.text).toBe('GET /reset?token=[QUERY_TOKEN_REDACTED]&ref=mail&key=[QUERY_TOKEN_REDACTED]#top /cb?code=[QUERY_TOKEN_REDACTED]&state=1&session=[QUERY_TOKEN_REDACTED]');
    expect(result.counts.query).toBe(4);
  });

  it('supports all three replacement styles', () => {
    expect(replacement('JWT', 'redacted')).toBe('[REDACTED]');
    expect(replacement('JWT', 'typed')).toBe('[JWT_REDACTED]');
    expect(replacement('EMAIL', 'stars')).toBe('***');
    expect(redactLog(`a@b.io ${jwt}`, { style: 'stars' }).text).toBe('*** ***');
    expect(redactLog(`a@b.io ${jwt}`, { style: 'typed' }).text).toBe('[EMAIL_REDACTED] [JWT_REDACTED]');
  });

  it('only applies enabled categories', () => {
    const log = `a@b.io 203.0.113.42 ${jwt} /x?token=abc`;
    expect(redactLog(log, { categories: ['contact'] }).text).toBe(`[REDACTED] 203.0.113.42 ${jwt} /x?token=abc`);
    expect(redactLog(log, { categories: [] }).text).toBe(log);
    expect(redactLog(log, { categories: ['ip', 'query'] }).text).toBe(`a@b.io [REDACTED] ${jwt} /x?token=[REDACTED]`);
  });

  it('cleans every secret in the sample dirty log', () => {
    const result = redactLog(sampleDirtyLog, { style: 'typed' });
    for (const category of redactCategories) expect([category, result.counts[category] > 0]).toEqual([category, true]);
    for (const leak of ['eyJ', 'sk_live_', 'ghp_', 'jane.doe@example.com', '4242 4242', 'hunter2', '203.0.113.42', '2001:db8', 'rst_77c1d0e9', 'cs_demo_8f2a91', 'sid=9f8e'])
      expect([leak, result.text.includes(leak)]).toEqual([leak, false]);
    expect(result.text).toContain("TypeError: Cannot read properties of undefined (reading 'total')");
    expect(result.text).toContain('&ref=cart 500');
  });

  it('summarizes counts and wraps the clean log in an AI prompt', () => {
    expect(summarize({ tokens: 3, secrets: 0, contact: 2, ip: 1, cards: 0, query: 0 })).toBe('3 tokens · 2 emails/phones · 1 IP scrubbed — 0 bytes sent to server');
    expect(summarize({ tokens: 0, secrets: 1, contact: 0, ip: 0, cards: 1, query: 1 })).toBe('1 key/secret · 1 card · 1 query token scrubbed — 0 bytes sent to server');
    expect(summarize({ tokens: 0, secrets: 0, contact: 0, ip: 0, cards: 0, query: 0 })).toBe('Nothing scrubbed — 0 bytes sent to server');
    expect([countLabel('tokens', 1), countLabel('cards', 2), countLabel('ip', 1)]).toEqual(['1 token', '2 cards', '1 IP']);
    const prompt = aiPrompt('see ```x``` [REDACTED]');
    expect(prompt).toContain('Secrets and personal data were redacted');
    expect(prompt).toContain('````text\nsee ```x``` [REDACTED]\n````');
  });
});
