export function errorBuffer() {
  const entries: string[] = [];
  return {
    add(message: string) {
      if (entries.length === 20) entries.shift();
      entries.push(message.slice(0, 500));
    },
    read() { return [...entries]; },
  };
}

function errorText(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value === null || ['string', 'number', 'boolean', 'undefined', 'bigint'].includes(typeof value)) return String(value);
  return '[non-text value]';
}

type Point = { t: number; x: number; y: number };
const interactive = 'button,a,input,select,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[onclick],[tabindex]';

/** Short visible name of the element a visitor keeps clicking. Never reads input values. */
function clickTarget(event: PointerEvent): string {
  const stack = document.elementsFromPoint?.(event.clientX, event.clientY) ?? [];
  const candidates = [...stack, event.target as Element | null];
  let element: Element | null = null;
  for (const node of candidates) {
    element = node?.closest?.(interactive) ?? null;
    if (element) break;
  }
  element ??= candidates[0] ?? null;
  if (!element) return 'page';
  const tag = element.tagName.toLowerCase();
  const text = (element.getAttribute('aria-label') || element.getAttribute('title') ||
    (tag === 'input' || tag === 'select' ? '' : element.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return text ? `${tag} "${text}"` : tag;
}

/** Ignores clicks that only select text; counts anything that looks clickable, including disabled controls. */
function looksClickable(event: PointerEvent): boolean {
  const stack = document.elementsFromPoint?.(event.clientX, event.clientY) ?? [];
  return [...stack, event.target as Element | null].some(node =>
    node?.closest?.(interactive) || (typeof Element !== 'undefined' && node instanceof Element && getComputedStyle(node).cursor === 'pointer'));
}

export function captureErrors(onError?: (rage: boolean) => void, endpoint?: URL) {
  const store = errorBuffer();
  const record = (message: string, rage = false) => {
    store.add(message);
    try { onError?.(rage); } catch { /* never let widget UI break the host's error path */ }
  };
  const buffer = { read: store.read, add: (message: string) => record(message) };
  const original = console.error;
  console.error = function (...args: unknown[]) {
    try { buffer.add(args.slice(0, 8).map(value => errorText(value).slice(0, 500)).join(' ')); }
    catch { buffer.add('[unreadable console error]'); }
    original.apply(this, args);
  };
  window.addEventListener('error', event => buffer.add(event.message || 'A window error occurred.'));
  window.addEventListener('unhandledrejection', event => {
    try { buffer.add(`Unhandled rejection: ${errorText(event.reason)}`); }
    catch { buffer.add('Unhandled rejection.'); }
  });

  // Dead or disabled buttons throw nothing, so repeated clicks on one spot are the signal.
  // pointerdown still fires on disabled buttons, unlike click.
  let clicks: Point[] = [];
  let spots: Point[] = [];
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', event => {
    try {
      if ((event.target as Element | null)?.closest?.('[data-bugsnap-widget]')) return;
      const now = Date.now();
      const point = { t: now, x: event.clientX, y: event.clientY };
      const near = (other: Point) => Math.hypot(other.x - point.x, other.y - point.y) <= 32;
      clicks = clicks.filter(click => now - click.t <= 1500);
      clicks.push(point);
      spots = spots.filter(spot => now - spot.t < 5000);
      if (clicks.filter(near).length < 3 || spots.some(near) || !looksClickable(event)) return;
      clicks = clicks.filter(click => !near(click));
      spots.push(point);
      record(`Dead/rage click detected (3x on ${clickTarget(event)})`, true);
    } catch { /* detection must never break the host page */ }
  }, true);

  // Failed requests that the page swallows never reach the console, so watch fetch itself.
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const result = nativeFetch.apply(this, args);
      try {
        const [input, init] = args;
        const request = typeof Request !== 'undefined' && input instanceof Request ? input : undefined;
        const url = new URL(request ? request.url : String(input), globalThis.location?.href);
        const own = endpoint && url.origin === endpoint.origin && (url.pathname === endpoint.pathname || url.pathname.startsWith('/api/widget/'));
        if (!own) {
          // Query strings and fragments often carry tokens, so only origin and path are kept.
          const label = `${(init?.method || request?.method || 'GET').toUpperCase()} ${url.origin}${url.pathname}`;
          result.then(
            response => { if (response.status >= 500) record(`Network error: ${label} (HTTP ${response.status})`); },
            (error: unknown) => { if ((error as Error)?.name !== 'AbortError') record(`Network error: ${label} (request failed)`); },
          );
        }
      } catch { /* an unparseable URL is the page's own problem */ }
      return result;
    };
  }
  return buffer;
}
