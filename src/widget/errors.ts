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

type Click = { t: number; x: number; y: number; href: string; target: Element };
const interactive = 'button,a,input,select,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[onclick],[tabindex]';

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
function label(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const text = (element.getAttribute('aria-label') || element.getAttribute('title') ||
    (tag === 'input' || tag === 'select' ? '' : element.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return text ? `${tag} "${text}"` : tag;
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

  // Dead or disabled buttons throw nothing, so a second click on the same control with no navigation is the signal.
  // pointerdown still fires on disabled buttons, unlike click.
  let clicks: Click[] = [];
  let spots: Click[] = [];
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', event => {
    try {
      if ((event.target as Element | null)?.closest?.('[data-bugsnap-widget]')) return;
      const target = clickable(event);
      if (!target) return;
      const now = Date.now();
      const click = { t: now, x: event.clientX, y: event.clientY, href: String(globalThis.location?.href), target };
      const near = (other: Click) => Math.hypot(other.x - click.x, other.y - click.y) <= 32;
      clicks = clicks.filter(other => now - other.t <= 2500);
      spots = spots.filter(spot => now - spot.t < 5000);
      const repeat = clicks.some(other => near(other) && other.target === target && other.href === click.href);
      clicks.push(click);
      if (!repeat || spots.some(near)) return;
      clicks = clicks.filter(other => !near(other));
      spots.push(click);
      record(`Dead/rage click detected (2x on ${label(target)})`, true);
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
