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

export function captureErrors(onError?: () => void) {
  const store = errorBuffer();
  const buffer = {
    read: store.read,
    add(message: string) {
      store.add(message);
      try { onError?.(); } catch { /* never let widget UI break the host's error path */ }
    },
  };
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
  return buffer;
}
