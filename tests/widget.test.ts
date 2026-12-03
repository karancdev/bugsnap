import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiPrompt, embedSnippet, triggerModes } from '../src/shared/embed.js';
import { captureErrors } from '../src/widget/errors.js';
import { noteError, triggerMode, triggerView } from '../src/widget/trigger.js';

const base = '<script src="https://bugsnap.example/widget.js" data-project-key="bs_demo" defer></script>';
const fresh = { errored: false, dismissed: false, submitted: false };

describe('widget trigger modes', () => {
  it('defaults to floating for missing or unknown data-trigger values', () => {
    expect(triggerMode(undefined)).toBe('floating');
    expect(triggerMode('')).toBe('floating');
    expect(triggerMode('sideways')).toBe('floating');
    expect(triggerMode('on-error')).toBe('on-error');
    expect(triggerMode('custom')).toBe('custom');
  });

  it('always shows the floating button until a report is sent', () => {
    expect(triggerView('floating', fresh)).toBe('button');
    expect(triggerView('floating', { ...fresh, errored: true })).toBe('button');
    expect(triggerView('floating', { ...fresh, submitted: true })).toBe('hidden');
  });

  it('hides on-error until an error, then shows the popup until dismissed or sent', () => {
    expect(triggerView('on-error', fresh)).toBe('hidden');
    expect(triggerView('on-error', { ...fresh, errored: true })).toBe('popup');
    expect(triggerView('on-error', { ...fresh, errored: true, dismissed: true })).toBe('hidden');
    expect(triggerView('on-error', { ...fresh, errored: true, submitted: true })).toBe('hidden');
  });

  it('never shows a built-in trigger in custom mode', () => {
    for (const errored of [false, true]) expect(triggerView('custom', { ...fresh, errored })).toBe('hidden');
  });
});

describe('embed snippets', () => {
  it('adds data-trigger for each dashboard mode and a page button for custom', () => {
    expect(triggerModes.map(entry => entry.mode)).toEqual(['on-error', 'custom', 'floating']);
    expect(embedSnippet(base, 'on-error')).toBe(base.replace(' defer>', ' data-trigger="on-error" defer>'));
    expect(embedSnippet(base, 'floating')).toBe(base.replace(' defer>', ' data-trigger="floating" defer>'));
    expect(embedSnippet(base, 'custom')).toBe(`${base.replace(' defer>', ' data-trigger="custom" defer>')}\n<button data-bugsnap-open>Report a bug</button>`);
  });

  it('wraps the chosen snippet in a ready-to-paste AI prompt for each mode', () => {
    const onError = embedSnippet(base, 'on-error');
    expect(aiPrompt(onError, 'on-error')).toBe(`Add this BugSnap script to my website's main HTML/layout file before </body> so it pops up only when a bug happens:\n\n${onError}`);
    for (const { mode } of triggerModes) {
      const prompt = aiPrompt(embedSnippet(base, mode), mode);
      expect(prompt.startsWith("Add this BugSnap script to my website's main HTML/layout file before </body>")).toBe(true);
      expect(prompt.endsWith(`\n\n${embedSnippet(base, mode)}`)).toBe(true);
      expect(prompt).toContain(`data-trigger="${mode}"`);
    }
    expect(aiPrompt(embedSnippet(base, 'custom'), 'custom')).toContain('data-bugsnap-open');
    expect(aiPrompt(embedSnippet(base, 'floating'), 'floating')).toContain('in the corner');
  });
});

describe('error capture', () => {
  const original = console.error;
  afterEach(() => { console.error = original; vi.unstubAllGlobals(); });

  it('notifies on console errors, window errors, and unhandled rejections', () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    vi.stubGlobal('window', { addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } });
    console.error = () => {};
    const onError = vi.fn();
    const buffer = captureErrors(onError);
    console.error(new Error('boom'));
    listeners.error!({ message: 'Script error' });
    listeners.unhandledrejection!({ reason: 'nope' });
    expect(onError).toHaveBeenCalledTimes(3);
    expect(buffer.read()).toEqual(['Error: boom', 'Script error', 'Unhandled rejection: nope']);
  });

  it('keeps recording when the error callback throws', () => {
    vi.stubGlobal('window', { addEventListener() {} });
    console.error = () => {};
    const buffer = captureErrors(() => { throw new Error('ui broke'); });
    expect(() => console.error('first')).not.toThrow();
    expect(buffer.read()).toEqual(['first']);
  });
});

describe('dead-click and network failure detection', () => {
  const original = console.error;
  afterEach(() => { console.error = original; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  type Fake = { tagName: string; textContent: string; attrs?: Record<string, string>; widget?: boolean; clickable?: boolean };
  const element = ({ tagName, textContent, attrs = {}, widget = false, clickable = true }: Fake) => {
    const el = {
      tagName, textContent, getAttribute: (name: string) => attrs[name] ?? null,
      closest: (selector: string) => selector === '[data-bugsnap-widget]' ? (widget ? el : null) : (clickable ? el : null),
    };
    return el;
  };
  function setup(nativeFetch?: (...args: unknown[]) => Promise<unknown>, endpoint?: URL) {
    let pointerdown: ((event: unknown) => void) | undefined;
    let under: unknown[] = [];
    vi.stubGlobal('window', { addEventListener() {}, ...(nativeFetch && { fetch: nativeFetch }) });
    vi.stubGlobal('document', {
      addEventListener: (type: string, listener: (event: unknown) => void, capture: boolean) => { if (type === 'pointerdown' && capture) pointerdown = listener; },
      elementsFromPoint: () => under,
    });
    vi.stubGlobal('location', { href: 'https://shop.example/checkout?coupon=SECRET' });
    console.error = () => {};
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const onError = vi.fn();
    const buffer = captureErrors(onError, endpoint);
    const click = (x: number, y: number, target: unknown, after = 100) => {
      now += after;
      under = [target];
      pointerdown!({ clientX: x, clientY: y, target });
    };
    return { buffer, onError, click, window: globalThis.window as unknown as { fetch: typeof fetch } };
  }
  const button = element({ tagName: 'BUTTON', textContent: '  Pay   $48.00 now, please, this label is long ok  ', attrs: { disabled: '' } });

  it('reports 2 clicks on the same control within 2.5 s, even when disabled, with a 5 s cooldown', () => {
    const { buffer, onError, click } = setup();
    click(100, 100, button);
    expect(onError).not.toHaveBeenCalled();
    click(120, 110, button, 2400);
    expect(onError).toHaveBeenCalledExactlyOnceWith(true);
    expect(buffer.read()).toEqual(['Dead/rage click detected (2x on button "Pay $48.00 now, please, this label is lo")']);
    for (let i = 0; i < 6; i++) click(100, 100, button, 300);
    expect(onError).toHaveBeenCalledTimes(1);
    click(100, 100, button, 3300);
    click(100, 100, button);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('ignores slow, far-apart, different-control, text-only, and widget clicks', () => {
    const { onError, click } = setup();
    for (let i = 0; i < 3; i++) click(100, 100, button, 2600);
    for (let i = 0; i < 3; i++) click(100 + i * 50, 100, button, i === 0 ? 3000 : 100);
    const other = element({ tagName: 'BUTTON', textContent: 'Other' });
    click(300, 300, button, 3000);
    click(305, 300, other);
    const paragraph = element({ tagName: 'P', textContent: 'Some text', clickable: false });
    for (let i = 0; i < 3; i++) click(400, 400, paragraph, i === 0 ? 3000 : 100);
    const widget = element({ tagName: 'DIV', textContent: '', widget: true });
    for (let i = 0; i < 3; i++) click(600, 600, widget, i === 0 ? 3000 : 100);
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not count a repeat click after the URL changed (the first click worked)', () => {
    const { onError, click } = setup();
    const link = element({ tagName: 'A', textContent: 'Next page' });
    click(100, 100, link);
    (globalThis.location as { href: string }).href = 'https://shop.example/page-2';
    click(100, 100, link);
    expect(onError).not.toHaveBeenCalled();
    click(100, 100, link);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('labels inputs by aria-label only, never by their value', () => {
    const { buffer, click } = setup();
    const input = element({ tagName: 'INPUT', textContent: 'hunter2', attrs: { 'aria-label': 'Apply coupon' } });
    for (let i = 0; i < 2; i++) click(50, 50, input);
    expect(buffer.read()).toEqual(['Dead/rage click detected (2x on input "Apply coupon")']);
  });
  it('reports 5xx responses and network failures without query strings, and keeps fetch semantics', async () => {
    const failure = new TypeError('Failed to fetch');
    const response = { status: 503 };
    const native = vi.fn(async (input: unknown) => {
      if (String(input).includes('offline')) throw failure;
      return String(input).includes('/ok') ? { status: 200 } : response;
    });
    const { buffer, onError, window } = setup(native);
    await expect(window.fetch('https://api.example/cart?token=abc#x', { method: 'post' })).resolves.toBe(response);
    await expect(window.fetch('/offline?session=1')).rejects.toBe(failure);
    await expect(window.fetch('/ok')).resolves.toEqual({ status: 200 });
    await Promise.resolve();
    expect(native).toHaveBeenCalledTimes(3);
    expect(buffer.read()).toEqual([
      'Network error: POST https://api.example/cart (HTTP 503)',
      'Network error: GET https://shop.example/offline (request failed)',
    ]);
    expect(onError).toHaveBeenCalledWith(false);
    expect(buffer.read().join()).not.toMatch(/token|session|SECRET/);
  });

  it("ignores BugSnap's own report and settings requests and aborted requests", async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const native = vi.fn(async (input: unknown) => { if (String(input).includes('abort')) throw abort; return { status: 500 }; });
    const { onError, window } = setup(native, new URL('https://bugsnap.example/api/reports'));
    await window.fetch('https://bugsnap.example/api/reports', { method: 'POST' });
    await window.fetch('https://bugsnap.example/api/widget/key');
    await expect(window.fetch('https://shop.example/abort')).rejects.toBe(abort);
    await Promise.resolve();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('popup re-surfacing', () => {
  it('brings back a dismissed popup on a rage click, but not on other errors or after a report is sent', () => {
    const state = { errored: true, dismissed: true, submitted: false };
    noteError(state, false);
    expect(triggerView('on-error', state)).toBe('hidden');
    noteError(state, true);
    expect(triggerView('on-error', state)).toBe('popup');
    const sent = { errored: true, dismissed: true, submitted: true };
    noteError(sent, true);
    expect(triggerView('on-error', sent)).toBe('hidden');
  });
});
