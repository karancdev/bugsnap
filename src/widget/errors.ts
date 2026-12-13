import { redactPath } from '../shared/url-path.js';

const luhn = (digits: string) => [...digits].reverse()
  .reduce((sum, d, i) => sum + (i % 2 ? (+d * 2 > 9 ? +d * 2 - 9 : +d * 2) : +d), 0) % 10 === 0;

/** Redacts credentials, card numbers, emails, URL query strings, and token-like URL path segments that pages often log in error text. */
export function scrub(message: string): string {
  return message
    .replace(/\b([\w-]*?(?:authorization|cookie|api[_-]?key|token|secret|passw\w*|pwd|cv[cv]|card[_-]?number|ssn|session[_-]?id))(["']?\s*[:=]\s*)(bearer\s+|basic\s+)?("[^"]*"|'[^']*'|[^\s,;&})\]]+)/gi,
      (_, key: string, separator: string, _scheme, value: string) => `${key}${separator}${/^["']/.test(value) ? `${value[0]}[redacted]${value[0]}` : '[redacted]'}`)
    .replace(/\bbearer\s+[\w.~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted jwt]')
    .replace(/(https?:\/\/[^\s/?#"']+)([^\s?#"')]*)(?:[?#][^\s"']*)?/gi, (_, origin: string, path: string) => origin + redactPath(path))
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, match => luhn(match.replace(/\D/g, '')) ? '[card]' : match);
}

export function errorBuffer() {
  const entries: string[] = [];
  return {
    add(message: string) {
      if (entries.length === 20) entries.shift();
      entries.push(scrub(message.slice(0, 1000)).slice(0, 500));
    },
    read() { return [...entries]; },
  };
}

function errorText(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value === null || !/^[of]/.test(typeof value)) return String(value);
  return '[non-text value]';
}

type Spot = { t: number; x: number; y: number; target: Element };
type Click = Spot & { href: string };
const interactive = 'button,a,input,select,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[onclick],[tabindex]';
const widget = '[data-bugsnap-widget]';
const near = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y) <= 32;
const href = () => String(globalThis.location?.href);

/** Remembers reported spots so one broken control is reported once per cooldown. */
function cooldown(ms: number) {
  let spots: Spot[] = [];
  return {
    busy(spot: Spot) {
      spots = spots.filter(other => spot.t - other.t < ms);
      return spots.some(other => other.target === spot.target || near(other, spot));
    },
    add(spot: Spot) { spots.push(spot); },
  };
}

/** The control under the pointer, even when disabled; null for plain text, so text selection never counts. */
function clickable(event: PointerEvent): Element | null {
  const stack = [...document.elementsFromPoint?.(event.clientX, event.clientY) ?? [], event.target as Element | null];
  for (const node of stack) {
    const control = node?.closest?.(interactive);
    if (control) return control;
  }
  return stack.find(node => typeof Element !== 'undefined' && node instanceof Element && getComputedStyle(node).cursor === 'pointer') ?? null;
}

/** Short visible name of a control. Never reads input values. */
export function label(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const text = (element.getAttribute('aria-label') || element.getAttribute('title') ||
    (tag === 'input' || tag === 'select' ? '' : element.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return text ? `${tag} "${text}"` : tag;
}

/**
 * Enabled buttons whose click should visibly do something. Disabled ones are left to the 2-click rule,
 * form buttons have native behavior, and links can open tabs or downloads that change nothing here.
 */
function watchable(button: Element) {
  const tag = button.tagName;
  if (['INPUT', 'LABEL', 'SUMMARY', 'SELECT', 'TEXTAREA'].includes(tag) || (tag === 'A' && button.getAttribute('href') !== null)) return false;
  if (button.getAttribute('disabled') !== null || button.getAttribute('aria-disabled') === 'true') return false;
  const type = (button.getAttribute('type') || 'submit').toLowerCase();
  return !(tag === 'BUTTON' && type !== 'button' && (button.getAttribute('form') || button.closest('form')));
}

/** 5xx always; 404/422/429 only from API routes, where they mean a broken call rather than a missing page. */
const failed = (status: number, path: string) => status >= 500 || ([404, 422, 429].includes(status) && path.startsWith('/api/'));
// Query strings and fragments often carry tokens, so only origin and path are kept.
const where = (url: URL) => `${url.origin}${url.pathname}`;

export function captureErrors(onError?: (rage: boolean) => void, endpoint?: URL) {
  const store = errorBuffer();
  let focus: Element | undefined;
  let pressed: { t: number; target: Element } | undefined;
  // Errors without their own element are tied to a control pressed just before, so screenshots can crop around it.
  const record = (message: string, rage = false, target?: Element) => {
    store.add(message);
    focus = target ?? (pressed && Date.now() - pressed.t <= 3000 ? pressed.target : undefined) ?? focus;
    try { onError?.(rage); } catch { /* never let widget UI break the host's error path */ }
  };
  const buffer = { read: store.read, add: (message: string) => record(message),
    /** The element tied to the latest issue that has one, while it is still on the page. */
    target: () => focus?.isConnected ? focus : undefined };
  const own = (url: URL) => !!endpoint && url.origin === endpoint.origin &&
    (url.pathname === endpoint.pathname || url.pathname.startsWith('/api/widget/'));
  let requests = 0;
  // Start times of requests still in flight. Clicks while one is working are impatience, not a dead control,
  // but requests open for 10 s or more (streams, long polls, hung calls) stop counting.
  const jobs = new Set<{ t: number }>();
  const busy = () => [...jobs].some(job => Date.now() - job.t < 10_000);
  const begin = () => { const job = { t: Date.now() }; jobs.add(job); return job; };

  const original = console.error;
  console.error = function (...args: unknown[]) {
    try { buffer.add(args.slice(0, 8).map(value => errorText(value).slice(0, 500)).join(' ')); }
    catch { buffer.add('[unreadable console error]'); }
    original.apply(this, args);
  };
  watchResources(record, endpoint);
  window.addEventListener('error', event => buffer.add(event.message || 'A window error occurred.'));
  window.addEventListener('unhandledrejection', event => {
    try { buffer.add(`Unhandled rejection: ${errorText(event.reason)}`); }
    catch { buffer.add('Unhandled rejection.'); }
  });

  const rage = cooldown(5000);
  const quiet = cooldown(10_000);
  const reported = (spot: Spot) => rage.busy(spot) || quiet.busy(spot);

  // Dead or disabled buttons throw nothing, so a second click on the same control with no navigation is the signal.
  // pointerdown still fires on disabled buttons, unlike click.
  let clicks: Click[] = [];
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', event => {
    try {
      if ((event.target as Element | null)?.closest?.(widget)) return;
      const target = clickable(event);
      if (!target) return;
      const now = Date.now();
      const click = { t: now, x: event.clientX, y: event.clientY, href: href(), target };
      pressed = { t: now, target };
      clicks = clicks.filter(other => now - other.t <= 2500);
      const first = clicks.find(other => near(other, click) && other.target === target && other.href === click.href);
      clicks.push(click);
      if (!first || reported(click) || busy()) return;
      clicks = clicks.filter(other => !near(other, click));
      rage.add(click);
      record(`Dead/rage click detected (2x on ${label(target)})`, true, target);
    } catch { /* detection must never break the host page */ }
  }, true);

  // An enabled button that changes nothing at all (DOM, URL, focus, scroll, network) within 900 ms is broken.
  if (typeof document !== 'undefined') document.addEventListener('click', event => {
    try {
      const target = (event.target as Element | null)?.closest?.('button,[role=button]');
      if (!target || target.closest(widget) || !watchable(target) || typeof MutationObserver !== 'function') return;
      const root = document.documentElement;
      const before = { href: href(), requests, active: document.activeElement, x: scrollX, y: scrollY,
        dialogs: document.querySelectorAll('dialog[open]').length };
      let changed = false;
      const outside = (records: MutationRecord[]) => records.some(({ target: node }) => {
        const element = node.nodeType === 1 ? node as Element : node.parentElement;
        return !element?.closest(widget);
      });
      const observer = new MutationObserver(records => { changed ||= outside(records); });
      observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
      setTimeout(() => {
        try {
          changed ||= outside(observer.takeRecords());
          observer.disconnect();
          const active = document.activeElement;
          const focused = active !== before.active && active !== target && !!active?.closest?.(`${interactive},dialog`);
          // A lost focus means a new tab, file picker, or print dialog opened.
          if (changed || focused || busy() || href() !== before.href || requests !== before.requests || scrollX !== before.x ||
            scrollY !== before.y || document.querySelectorAll('dialog[open]').length > before.dialogs || !document.hasFocus()) return;
          // Keyboard clicks have no real pointer position, so they match by control only.
          const spot = { t: Date.now(), x: event.detail ? event.clientX : NaN, y: event.detail ? event.clientY : NaN, target };
          if (reported(spot)) return;
          quiet.add(spot);
          record(`Unresponsive button: ${label(target)} (no UI, URL, or network response)`, true, target);
        } catch { /* detection must never break the host page */ }
      }, 900);
    } catch { /* detection must never break the host page */ }
  }, true);

  // Failed requests that the page swallows never reach the console, so watch fetch and XHR themselves.
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const result = nativeFetch.apply(this, args);
      try {
        const [input, init] = args;
        const request = typeof Request !== 'undefined' && input instanceof Request ? input : undefined;
        const url = new URL(request ? request.url : String(input), href());
        if (!own(url)) {
          requests++;
          const job = begin();
          const name = `${(init?.method || request?.method || 'GET').toUpperCase()} ${where(url)}`;
          result.then(
            response => { jobs.delete(job); if (failed(response.status, url.pathname)) record(`Network error: ${name} (HTTP ${response.status})`); },
            (error: unknown) => { jobs.delete(job); if ((error as Error)?.name !== 'AbortError') record(`Network error: ${name} (request failed)`); },
          );
        }
      } catch { /* an unparseable URL is the page's own problem */ }
      return result;
    };
  }
  const XHR = globalThis.XMLHttpRequest;
  if (typeof XHR === 'function' && XHR.prototype) {
    const { open, send } = XHR.prototype;
    const targets = new WeakMap<XMLHttpRequest, { name: string; path: string }>();
    const watched = new WeakSet<XMLHttpRequest>();
    const inflight = new WeakMap<XMLHttpRequest, { t: number }>();
    const settle = (xhr: XMLHttpRequest) => { jobs.delete(inflight.get(xhr)!); inflight.delete(xhr); };
    XHR.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        const url = new URL(String(args[1]), href());
        if (own(url)) targets.delete(this);
        else targets.set(this, { name: `${String(args[0] || 'GET').toUpperCase()} ${where(url)}`, path: url.pathname });
      } catch { targets.delete(this); }
      return (open as (...rest: unknown[]) => void).apply(this, args);
    };
    XHR.prototype.send = function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        if (targets.has(this)) {
          requests++;
          settle(this);
          inflight.set(this, begin());
          if (!watched.has(this)) {
            watched.add(this);
            this.addEventListener('loadend', () => settle(this));
            const report = (problem: (target: { name: string; path: string }) => string | undefined) => () => {
              try {
                const target = targets.get(this);
                const message = target && problem(target);
                if (message) record(`Network error: ${target.name} (${message})`);
              } catch { /* never break the host's request handling */ }
            };
            this.addEventListener('load', report(({ path }) => failed(this.status, path) ? `HTTP ${this.status}` : undefined));
            this.addEventListener('error', report(() => 'request failed'));
            this.addEventListener('timeout', report(() => 'timed out'));
          }
        }
      } catch { /* never break the host's request */ }
      try { return (send as (...rest: unknown[]) => void).apply(this, args); }
      // A send that throws fires no loadend, so it must not stay pending.
      catch (error) { settle(this); throw error; }
    };
  }

  watchFreezes(record);
  return buffer;
}

/** Images, scripts, and stylesheets that fail to load fire a non-bubbling error event, visible only in capture. */
function watchResources(record: (message: string, rage?: boolean, target?: Element) => void, endpoint?: URL) {
  const seen = new Set<string>();
  window.addEventListener('error', event => {
    try {
      const element = event.target;
      if (typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement)) return;
      const tag = element.tagName;
      // Favicons, preloads, and prefetches fail harmlessly, so only stylesheets count among links.
      if (!['IMG', 'SCRIPT', 'LINK'].includes(tag) || (tag === 'LINK' && !/\bstylesheet\b/i.test(element.getAttribute('rel') || ''))) return;
      const source = (element as HTMLImageElement).currentSrc || (element as HTMLImageElement).src || (element as HTMLLinkElement).href;
      if (!source) return;
      const url = new URL(source, href());
      if (!/^https?:$/.test(url.protocol) || url.origin === endpoint?.origin || seen.has(where(url))) return;
      seen.add(where(url));
      record(`Broken resource: ${tag.toLowerCase()} failed to load (${where(url)})`, false, element);
    } catch { /* detection must never break the host page */ }
  }, true);
}

function watchFreezes(record: (message: string) => void) {
  try {
    if (typeof PerformanceObserver !== 'function' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
    let last = -Infinity;
    new PerformanceObserver(list => {
      try {
        for (const entry of list.getEntries()) {
          const now = Date.now();
          if (entry.duration < 2500 || now - last < 15_000) continue;
          last = now;
          record(`UI freeze detected (${Math.round(entry.duration)}ms main-thread stall)`);
        }
      } catch { /* detection must never break the host page */ }
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* long tasks are unsupported in this browser */ }
}
