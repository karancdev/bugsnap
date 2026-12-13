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
    vi.stubGlobal('window', { addEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => { if (!capture) listeners[type] = listener; } });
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

  it('does not count repeat clicks while a request is in flight, unless it has hung for 10 s', async () => {
    let finish: (value: unknown) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    const native = vi.fn((input: unknown) => new Promise((resolve, reject) => {
      if (String(input).includes('fail')) fail = reject; else finish = resolve;
    }));
    const { onError, click, window } = setup(native);
    const pay = element({ tagName: 'BUTTON', textContent: 'Pay' });
    click(100, 100, pay);
    const slow = window.fetch('/api/pay');
    click(100, 100, pay, 1500);
    click(100, 100, pay, 500);
    expect(onError).not.toHaveBeenCalled();
    finish({ status: 200 });
    await slow;
    click(100, 100, pay, 3000);
    click(100, 100, pay);
    expect(onError).toHaveBeenCalledOnce();

    const save = element({ tagName: 'BUTTON', textContent: 'Save' });
    const reused = window.fetch('/api/fail').catch(() => {});
    click(300, 300, save, 6000);
    click(300, 300, save);
    expect(onError).toHaveBeenCalledOnce();
    click(300, 300, save, 4000);
    click(300, 300, save);
    expect(onError).toHaveBeenCalledTimes(2);
    fail(new TypeError('Failed to fetch'));
    await reused;

    const retry = element({ tagName: 'BUTTON', textContent: 'Retry' });
    click(500, 500, retry, 6000);
    const failed = window.fetch('/api/fail').catch(() => {});
    fail(new TypeError('Failed to fetch'));
    await failed;
    click(500, 500, retry);
    expect(onError).toHaveBeenCalledWith(true);
    expect(onError.mock.calls.filter(([rage]) => rage)).toHaveLength(3);
  });

  it('labels inputs by aria-label only, never by their value', () => {
    const { buffer, click } = setup();
    const input = element({ tagName: 'INPUT', textContent: 'hunter2', attrs: { 'aria-label': 'Apply coupon' } });
    for (let i = 0; i < 2; i++) click(50, 50, input);
    expect(buffer.read()).toEqual(['Dead/rage click detected (2x on input "Apply coupon")']);
  });
  it('remembers the element behind the latest issue for cropped screenshots', () => {
    const { buffer, click } = setup();
    expect(buffer.target()).toBeUndefined();
    const pay = Object.assign(element({ tagName: 'BUTTON', textContent: 'Pay' }), { isConnected: true });
    click(100, 100, pay);
    click(100, 100, pay);
    expect(buffer.target()).toBe(pay);
    pay.isConnected = false;
    expect(buffer.target()).toBeUndefined();
  });

  it('ties a console error to a control pressed within 3 s, and keeps the earlier target otherwise', () => {
    const { buffer, click } = setup();
    const save = Object.assign(element({ tagName: 'BUTTON', textContent: 'Save' }), { isConnected: true });
    click(100, 100, save);
    console.error('save failed');
    expect(buffer.target()).toBe(save);
    const other = Object.assign(element({ tagName: 'BUTTON', textContent: 'Other' }), { isConnected: true });
    click(400, 400, other, 3000);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3001);
    console.error('later, unrelated');
    expect(buffer.target()).toBe(save);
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

  it('reports 404, 422, and 429 only from /api/ routes', async () => {
    const native = vi.fn(async (input: unknown) => ({ status: Number(String(input).match(/\d{3}/)![0]) }));
    const { buffer, window } = setup(native);
    for (const url of ['/api/404?q=1', '/api/422', '/api/429', '/page/404', '/api/401', '/api/200']) await window.fetch(url);
    await Promise.resolve();
    expect(buffer.read()).toEqual([
      'Network error: GET https://shop.example/api/404 (HTTP 404)',
      'Network error: GET https://shop.example/api/422 (HTTP 422)',
      'Network error: GET https://shop.example/api/429 (HTTP 429)',
    ]);
  });

  class FakeXHR {
    static instances: FakeXHR[] = [];
    declare open: (...args: unknown[]) => void;
    declare send: (...args: unknown[]) => void;
    status = 0;
    listeners: Record<string, (() => void)[]> = {};
    addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
    fire(type: string, status = 0) { this.status = status; for (const listener of this.listeners[type] ?? []) listener(); }
  }
  const nativeOpen = vi.fn();
  const nativeSend = vi.fn(function (this: FakeXHR) { FakeXHR.instances.push(this); });
  Object.assign(FakeXHR.prototype, { open: nativeOpen, send: nativeSend });

  it('reports XHR 5xx, errors, and timeouts without query strings, skipping its own endpoint', () => {
    FakeXHR.prototype.open = nativeOpen;
    FakeXHR.prototype.send = nativeSend;
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const { buffer, onError } = setup(undefined, new URL('https://bugsnap.example/api/reports'));
    const request = (method: string, url: string) => {
      const xhr = new FakeXHR() as unknown as XMLHttpRequest & FakeXHR;
      xhr.open(method, url, true);
      xhr.send('body');
      return xhr;
    };
    request('post', '/api/save?token=abc').fire('load', 502);
    request('GET', 'https://api.example/list').fire('error');
    request('GET', '/slow#x').fire('timeout');
    request('GET', '/fine').fire('load', 200);
    request('GET', '/api/missing').fire('load', 404);
    request('POST', 'https://bugsnap.example/api/reports').fire('load', 500);
    const reused = request('GET', '/again');
    reused.open('GET', '/again');
    reused.send();
    reused.fire('load', 500);
    expect(nativeOpen).toHaveBeenCalledWith('post', '/api/save?token=abc', true);
    expect(nativeSend).toHaveBeenCalledWith('body');
    expect(buffer.read()).toEqual([
      'Network error: POST https://shop.example/api/save (HTTP 502)',
      'Network error: GET https://api.example/list (request failed)',
      'Network error: GET https://shop.example/slow (timed out)',
      'Network error: GET https://shop.example/api/missing (HTTP 404)',
      'Network error: GET https://shop.example/again (HTTP 500)',
    ]);
    expect(onError).toHaveBeenCalledWith(false);
    expect(buffer.read().join()).not.toMatch(/token/);
  });
});

describe('unresponsive button detection', () => {
  const original = console.error;
  afterEach(() => { console.error = original; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

  type Fake = { tagName?: string; attrs?: Record<string, string>; widget?: boolean; inForm?: boolean };
  const element = ({ tagName = 'BUTTON', attrs = { type: 'button' }, widget = false, inForm = false }: Fake = {}, text = 'Save') => {
    const el = {
      tagName, textContent: text, nodeType: 1, getAttribute: (name: string) => attrs[name] ?? null,
      closest: (selector: string): unknown => selector === '[data-bugsnap-widget]' ? (widget ? el : null)
        : selector === 'form' ? (inForm ? {} : null) : el,
    };
    return el;
  };
  function setup(nativeFetch?: (...args: unknown[]) => Promise<unknown>) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const observers: { callback: (records: unknown[]) => void; pending: unknown[] }[] = [];
    const page = { dialogs: 0, active: null as unknown, focus: true };
    vi.stubGlobal('window', { addEventListener() {}, ...(nativeFetch && { fetch: nativeFetch }) });
    vi.stubGlobal('document', {
      addEventListener: (type: string, listener: (event: unknown) => void, capture: boolean) => { if (capture) listeners[type] = listener; },
      elementsFromPoint: () => [],
      documentElement: {},
      get activeElement() { return page.active; },
      querySelectorAll: () => ({ length: page.dialogs }),
      hasFocus: () => page.focus,
    });
    const location = { href: 'https://shop.example/' };
    vi.stubGlobal('location', location);
    vi.stubGlobal('scrollX', 0);
    vi.stubGlobal('scrollY', 0);
    vi.stubGlobal('MutationObserver', class {
      entry = { callback: (_: unknown[]) => {}, pending: [] as unknown[] };
      constructor(callback: (records: unknown[]) => void) { this.entry.callback = callback; }
      observe() { observers.push(this.entry); }
      takeRecords() { const records = this.entry.pending; this.entry.pending = []; return records; }
      disconnect() { observers.splice(observers.indexOf(this.entry), 1); }
    });
    console.error = () => {};
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const onError = vi.fn();
    const buffer = captureErrors(onError);
    const press = (target: unknown, x = 100, y = 100, after = 100) => {
      now += after;
      listeners.pointerdown!({ clientX: x, clientY: y, target });
      listeners.click!({ clientX: x, clientY: y, target, detail: 1 });
    };
    const wait = (ms: number) => { now += ms; vi.advanceTimersByTime(ms); };
    const mutate = (target: unknown, live = false) => {
      for (const observer of observers) live ? observer.callback([{ target }]) : observer.pending.push({ target });
    };
    return { buffer, onError, press, wait, mutate, page, location, window: globalThis.window as unknown as { fetch: typeof fetch } };
  }

  it('reports an enabled button that does nothing for 900 ms, once per 10 s', () => {
    const { buffer, onError, press, wait } = setup();
    const save = element();
    press(save);
    wait(899);
    expect(onError).not.toHaveBeenCalled();
    wait(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(true);
    expect(buffer.read()).toEqual(['Unresponsive button: button "Save" (no UI, URL, or network response)']);
    wait(3000);
    press(save);
    wait(900);
    expect(onError).toHaveBeenCalledTimes(1);
    wait(7000);
    press(save);
    wait(900);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('stays quiet when the click changed the DOM, URL, focus, scroll, dialogs, network, or window focus', async () => {
    const native = vi.fn(async () => ({ status: 200 }));
    const { onError, press, wait, mutate, page, location, window } = setup(native);
    const effects: (() => unknown)[] = [
      () => mutate({ nodeType: 3, parentElement: element() }),
      () => mutate(element(), true),
      () => { location.href = `https://shop.example/${Math.random()}`; },
      () => { page.active = element({ tagName: 'INPUT' }); },
      () => { vi.stubGlobal('scrollY', 400); },
      () => { page.dialogs++; },
      () => window.fetch('/api/cart'),
      () => { page.focus = false; },
    ];
    effects.forEach((effect, i) => {
      press(element({}, `Button ${i}`), 100 + i * 100, 100);
      effect();
      wait(900);
      page.focus = true;
    });
    await Promise.resolve();
    expect(onError).not.toHaveBeenCalled();
  });

  it('stays quiet when a tap reuses a fetch or XHR that is already pending, until it hangs for 10 s', async () => {
    let finish: (value: unknown) => void = () => {};
    const native = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const { buffer, onError, press, wait, window } = setup(native);
    const save = element({}, 'Load more');
    press(save);
    const shared = window.fetch('/api/items?page=2');
    wait(900);
    press(save, 100, 100, 3000);
    wait(900);
    expect(onError).not.toHaveBeenCalled();
    finish({ status: 200 });
    await shared;
    press(save, 100, 100, 3000);
    wait(900);
    expect(buffer.read()).toEqual(['Unresponsive button: button "Load more" (no UI, URL, or network response)']);

    const hung = window.fetch('/api/stream');
    const other = element({}, 'Refresh');
    press(other, 400, 400, 3000);
    wait(900);
    expect(onError).toHaveBeenCalledOnce();
    press(other, 400, 400, 10_000);
    wait(900);
    expect(onError).toHaveBeenCalledTimes(2);
    void hung;
  });

  it('stays quiet while an XHR from an earlier tap is still pending, and counts it again after loadend', () => {
    class FakeXHR {
      listeners: Record<string, (() => void)[]> = {};
      addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
      fire(type: string) { for (const listener of this.listeners[type] ?? []) listener(); }
      open() {}
      send() {}
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const { onError, press, wait } = setup();
    const xhr = new FakeXHR() as unknown as XMLHttpRequest & FakeXHR;
    xhr.open('GET', '/api/report');
    xhr.send();
    const save = element({}, 'Export');
    press(save, 100, 100, 1000);
    wait(900);
    expect(onError).not.toHaveBeenCalled();
    xhr.fire('loadend');
    press(save, 100, 100, 3000);
    wait(900);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("ignores mutations inside BugSnap's own widget", () => {
    const { onError, press, wait, mutate } = setup();
    press(element());
    mutate(element({ widget: true }));
    wait(900);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('leaves disabled buttons to the 2-click rule and skips form buttons, links, labels, and the widget', () => {
    const { buffer, onError, press, wait } = setup();
    const skipped = [
      element({ attrs: { disabled: '' } }),
      element({ attrs: { 'aria-disabled': 'true', role: 'button' }, tagName: 'DIV' }),
      element({ attrs: {}, inForm: true }),
      element({ attrs: { type: 'reset' }, inForm: true }),
      element({ tagName: 'A', attrs: { role: 'button', href: '/file.pdf' } }),
      element({ tagName: 'LABEL', attrs: { role: 'button' } }),
      element({ tagName: 'SUMMARY', attrs: { role: 'button' } }),
      element({ tagName: 'INPUT', attrs: { role: 'button', type: 'checkbox' } }),
      element({ widget: true }),
    ];
    skipped.forEach((target, i) => { press(target, 100 + i * 100, 100); wait(1000); });
    expect(onError).not.toHaveBeenCalled();
    const locked = skipped[0]!;
    press(locked, 50, 50, 6000);
    press(locked, 50, 50);
    expect(buffer.read()).toEqual(['Dead/rage click detected (2x on button "Save")']);
  });

  it('reports a fast double click once, as a rage click, without a later unresponsive entry', () => {
    const { buffer, onError, press, wait } = setup();
    const save = element();
    press(save);
    press(save);
    wait(2000);
    expect(onError).toHaveBeenCalledOnce();
    expect(buffer.read()).toEqual(['Dead/rage click detected (2x on button "Save")']);
  });
});

describe('broken resource and UI freeze detection', () => {
  const original = console.error;
  afterEach(() => { console.error = original; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  class FakeElement {
    constructor(public tagName: string, public src = '', public href = '', private rel = '') {}
    currentSrc = '';
    isConnected = true;
    getAttribute(name: string) { return name === 'rel' ? this.rel : null; }
  }

  it('reports failed images, scripts, and stylesheets once each, without query strings', () => {
    let capture: ((event: unknown) => void) | undefined;
    vi.stubGlobal('window', { addEventListener: (type: string, listener: (event: unknown) => void, useCapture?: boolean) => { if (type === 'error' && useCapture) capture = listener; } });
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('location', { href: 'https://shop.example/' });
    console.error = () => {};
    const onError = vi.fn();
    const buffer = captureErrors(onError, new URL('https://bugsnap.example/api/reports'));
    const fail = (target: unknown) => capture!({ target });
    const hero = new FakeElement('IMG', 'https://cdn.example/hero.png?sig=SECRET');
    fail(hero);
    expect(buffer.target()).toBe(hero);
    fail(new FakeElement('IMG', 'https://cdn.example/hero.png?sig=OTHER'));
    fail(new FakeElement('SCRIPT', '/app.js'));
    fail(new FakeElement('LINK', '', 'https://shop.example/site.css?v=2', 'stylesheet'));
    fail(new FakeElement('LINK', '', 'https://shop.example/favicon.ico', 'icon'));
    fail(new FakeElement('SCRIPT', 'https://bugsnap.example/widget.js'));
    fail(new FakeElement('IMG', 'data:image/png;base64,xx'));
    fail(new FakeElement('VIDEO', 'https://cdn.example/clip.mp4'));
    fail({ tagName: 'IMG', src: 'https://cdn.example/not-an-element.png' });
    fail(globalThis.window);
    expect(buffer.read()).toEqual([
      'Broken resource: img failed to load (https://cdn.example/hero.png)',
      'Broken resource: script failed to load (https://shop.example/app.js)',
      'Broken resource: link failed to load (https://shop.example/site.css)',
    ]);
    expect(onError).toHaveBeenCalledWith(false);
  });

  it('reports main-thread stalls of 2.5 s or more, once per 15 s', () => {
    let callback: ((list: unknown) => void) | undefined;
    const observe = vi.fn();
    vi.stubGlobal('window', { addEventListener() {} });
    vi.stubGlobal('PerformanceObserver', Object.assign(function (this: unknown, fn: (list: unknown) => void) { callback = fn; return { observe }; }, { supportedEntryTypes: ['longtask'] }));
    console.error = () => {};
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const onError = vi.fn();
    const buffer = captureErrors(onError);
    const stall = (...durations: number[]) => callback!({ getEntries: () => durations.map(duration => ({ duration })) });
    expect(observe).toHaveBeenCalledWith({ type: 'longtask', buffered: true });
    stall(800, 2499);
    stall(3120.6);
    now += 14_000;
    stall(4000);
    now += 1000;
    stall(2500);
    expect(buffer.read()).toEqual(['UI freeze detected (3121ms main-thread stall)', 'UI freeze detected (2500ms main-thread stall)']);
    expect(onError).toHaveBeenCalledWith(false);
  });

  it('skips freeze detection when longtask is unsupported or the observer throws', () => {
    vi.stubGlobal('window', { addEventListener() {} });
    console.error = () => {};
    vi.stubGlobal('PerformanceObserver', Object.assign(function () { throw new Error('nope'); }, { supportedEntryTypes: ['longtask'] }));
    expect(() => captureErrors()).not.toThrow();
    vi.stubGlobal('PerformanceObserver', Object.assign(vi.fn(), { supportedEntryTypes: ['paint'] }));
    captureErrors();
    expect(PerformanceObserver).not.toHaveBeenCalled();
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
