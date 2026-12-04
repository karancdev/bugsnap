import { maxScreenshotChars } from '../shared/model.js';

export type Area = { x: number; y: number; width: number; height: number };
export type SnapshotOptions = { selectors?: string[]; allInputs?: boolean; area?: Area; highlight?: Element };
export type ScreenshotMode = 'element' | 'viewport' | 'none';

export const screenshotMode = (value: unknown): ScreenshotMode => value === 'viewport' || value === 'none' ? value : 'element';

/** A padded box around a target, at least 360 × 220 where the viewport allows; undefined when the target is not visible. */
export function cropArea(rect: { left: number; top: number; right: number; bottom: number }, width: number, height: number): Area | undefined {
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height || rect.right <= rect.left || rect.bottom <= rect.top) return;
  const axis = (start: number, end: number, size: number, min: number) => {
    const span = Math.min(size, Math.max(min, end - start + 192));
    const from = Math.min(Math.max(0, (start + end - span) / 2), size - span);
    return [Math.round(from), Math.round(span)] as const;
  };
  const [x, w] = axis(Math.max(0, rect.left), Math.min(width, rect.right), width, 360);
  const [y, h] = axis(Math.max(0, rect.top), Math.min(height, rect.bottom), height, 220);
  return { x, y, width: w, height: h };
}

const fields = /^(INPUT|TEXTAREA|SELECT)$/;
const sensitiveField = /passw|cc-|card|cvc|cvv|csc|billing|iban|ssn|secret|token/i;
const paymentFrame = /stripe|braintree|paypal|adyen|squareup|klarna|checkout\.com|razorpay|recurly|chargebee|paddle|authorize\.net/i;
const paymentWidget = /StripeElement|braintree-hosted|adyen-checkout|paypal-button/;

/** True when an element must be drawn as a solid redaction block instead of its content. */
export function isMasked(el: Element, custom: string, unmasked: boolean, allInputs = false): boolean {
  const attr = (name: string) => el.getAttribute(name) ?? '';
  const type = attr('type').toLowerCase();
  if (el.hasAttribute('data-bugsnap-mask') || el.hasAttribute('data-bugsnap-private') || type === 'password') return true;
  if (custom && el.matches(custom)) return true;
  if (unmasked) return false;
  if (fields.test(el.tagName)) {
    return allInputs && !/^(hidden|submit|button|reset|image)$/.test(type) || type === 'email' || type === 'tel'
      || sensitiveField.test(`${attr('autocomplete')} ${attr('name')} ${attr('id')} ${attr('placeholder')}`);
  }
  if (el.tagName === 'IFRAME') return paymentFrame.test(`${attr('src')} ${attr('name')} ${attr('title')}`);
  return paymentWidget.test(attr('class'));
}

function validSelectors(selectors: string[]): string {
  const probe = document.createDocumentFragment();
  return selectors.filter(selector => {
    try { probe.querySelector(selector); return selector.trim() !== ''; } catch { return false; }
  }).join(',');
}

/** Approximate the visible page without reading form fields, fetching assets, or copying cross-origin content. */
export function snapshot(width: number, height: number, { selectors = [], allInputs = false, area, highlight }: SnapshotOptions = {}): string | undefined {
  try {
    const { x, y, width: w, height: h } = area ?? { x: 0, y: 0, width, height };
    // Crops are small, so they are drawn at up to 2x for legibility.
    const scale = Math.min(area ? 2 : 1, 1000 / w, 800 / h);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.translate(-x, -y);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x, y, w, h);

    const custom = validSelectors(selectors);
    const excluded = 'script,style,noscript,iframe,input,textarea,select,canvas,video,svg,[contenteditable],[data-bugsnap-widget]';
    // Each entry carries whether a data-bugsnap-unmask ancestor opted its subtree out of the automatic rules.
    const stack: [Node, boolean][] = [[document.documentElement, false]];
    const range = document.createRange();
    const inView = (rect: DOMRect) => rect.right > x && rect.bottom > y && rect.left < x + w && rect.top < y + h;
    for (let count = 0; stack.length && count < 2000; count++) {
      const [node, parentUnmasked] = stack.pop()!;
      if (node instanceof Element) {
        if (node.hasAttribute('data-bugsnap-widget')) continue;
        const unmasked = parentUnmasked || node.hasAttribute('data-bugsnap-unmask');
        const masked = isMasked(node, custom, unmasked, allInputs);
        if (!masked && node.matches(excluded)) continue;
        const css = getComputedStyle(node);
        if (css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) === 0) continue;
        const rect = node.getBoundingClientRect();
        if (masked) {
          if (inView(rect) && rect.width && rect.height) {
            ctx.fillStyle = '#cbd5e1';
            ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
            if (rect.width > 48 && rect.height > 12) {
              ctx.fillStyle = '#475569';
              ctx.font = '600 11px system-ui,sans-serif';
              ctx.textBaseline = 'middle';
              ctx.fillText('Hidden', rect.left + 6, rect.top + rect.height / 2, rect.width - 12);
            }
          }
          continue;
        }
        if (inView(rect)) {
          ctx.fillStyle = css.backgroundColor;
          ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
        }
        for (let i = Math.min(node.childNodes.length, 2000) - 1; i >= 0 && stack.length < 2000; i--) {
          const child = node.childNodes[i];
          if (child) stack.push([child, unmasked]);
        }
      } else if (node instanceof Text && node.parentElement && node.length <= 2000) {
        const css = getComputedStyle(node.parentElement);
        ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
        ctx.fillStyle = css.color;
        ctx.textBaseline = 'middle';
        for (const match of node.data.matchAll(/\S+/g)) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const rect = range.getBoundingClientRect();
          if (rect.width && rect.height && inView(rect)) {
            ctx.fillText(match[0], rect.left, rect.top + rect.height / 2, rect.width);
          }
        }
      }
    }
    if (highlight) {
      const rect = highlight.getBoundingClientRect();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 3;
      ctx.strokeRect(rect.left - 3, rect.top - 3, rect.width + 6, rect.height + 6);
    }
    const image = canvas.toDataURL('image/jpeg', 0.72);
    if (image.startsWith('data:image/jpeg;base64,') && image.length <= maxScreenshotChars) return image;
  } catch { /* A blocked snapshot does not block the form. */ }
}
