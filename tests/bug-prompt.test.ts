import { describe, expect, it } from 'vitest';
import { buildPrompt, describeEnvironment, formatSteps, promptFilename } from '../src/shared/bug-prompt.js';

const fields = {
  summary: 'Checkout button spins forever after applying promo code',
  url: 'https://yourapp.com/checkout',
  steps: 'Add item to cart\nEnter SAVE20\nClick Pay Now',
  expected: 'Order submits and redirects to /success',
  actual: 'Button stays disabled; POST /api/checkout returns 422',
  errors: 'POST /api/checkout 422',
  environment: 'Chrome 131 on macOS, 1440×900 viewport',
};

describe('bug report prompt generator', () => {
  it('builds the agent prompt with every section and an agent-specific last step', () => {
    const claude = buildPrompt('claude', fields);
    expect(claude.startsWith('Fix the following bug in this codebase.\n\n## Bug Summary\nCheckout button spins forever')).toBe(true);
    expect(claude).toContain('- **URL:** https://yourapp.com/checkout');
    expect(claude).toContain('## Steps to Reproduce\n1. Add item to cart\n2. Enter SAVE20\n3. Click Pay Now');
    expect(claude).toContain('- **Actual:** Button stays disabled; POST /api/checkout returns 422');
    expect(claude).toContain('```text\nPOST /api/checkout 422\n```');
    expect(claude).toContain('4. Add or update a test that fails without the fix');
    expect(buildPrompt('cursor', fields)).toContain('4. List every file you changed');
    expect(buildPrompt('codex', fields)).toContain('4. Run the existing test suite');
  });

  it('builds a GitHub issue body with N/A placeholders when fields are empty', () => {
    const issue = buildPrompt('github', { summary: 'Login loops' });
    expect(issue).toContain('### Bug Description\nLogin loops');
    expect(issue).toContain('**Page URL:** N/A');
    expect(issue).toContain('### Steps to Reproduce\n1. ...');
    expect(issue).toContain('```text\nNone\n```');
    expect(issue).not.toContain('Fix the following bug');
  });

  it('marks missing agent fields as not provided', () => {
    const prompt = buildPrompt('claude', { summary: 'x' });
    expect(prompt).toContain('- **Environment:** Not provided');
    expect(prompt).toContain('```text\nNone pasted\n```');
  });

  it('uses a longer fence when pasted errors contain backticks', () => {
    const prompt = buildPrompt('codex', { summary: 'x', errors: 'see ```code``` here' });
    expect(prompt).toContain('````text\nsee ```code``` here\n````');
  });

  it('numbers plain step lines and keeps existing markers', () => {
    expect(formatSteps('open page\n\n2) click\n- note')).toBe('1. open page\n2) click\n- note');
  });

  it('detects browser, OS and viewport from common user agents', () => {
    expect(describeEnvironment('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 1440, 900))
      .toBe('Chrome 131 on macOS, 1440×900 viewport');
    expect(describeEnvironment('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 390, 844))
      .toBe('Safari 18 on iOS, 390×844 viewport');
    expect(describeEnvironment('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70', 1920, 1080))
      .toBe('Edge 131 on Windows, 1920×1080 viewport');
    expect(describeEnvironment('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 1280, 720))
      .toBe('Firefox 133 on Linux, 1280×720 viewport');
    expect(describeEnvironment('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 412, 915))
      .toBe('Chrome 131 on Android, 412×915 viewport');
  });

  it('makes a safe .md filename from the summary', () => {
    expect(promptFilename('Checkout button spins forever!')).toBe('bug-report-checkout-button-spins-forever.md');
    expect(promptFilename('  ')).toBe('bug-report.md');
  });
});
