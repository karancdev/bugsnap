import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrub } from '../src/widget/errors.js';
import { cropArea, isMasked, screenshotMode, snapshot } from '../src/widget/snapshot.js';

type Rect = { left: number; top: number; width: number; height: number };
class FakeNode {}
class FakeText extends FakeNode {
  parentElement: FakeElement | null = null;
  constructor(public data: string) { super(); }
  get length() { return this.data.length; }
}
class FakeElement extends FakeNode {
  childNodes: FakeNode[];
  tagName: string;
  constructor(tag: string, public attrs: Record<string, string> = {}, children: (FakeNode | string)[] = [],
    public box: Rect = { left: 0, top: 0, width: 100, height: 20 }, public style: Record<string, string> = {}) {
    super();
    this.tagName = tag.toUpperCase();
    this.childNodes = children.map(child => typeof child === 'string' ? new FakeText(child) : child);
    for (const child of this.childNodes) if (child instanceof FakeText) child.parentElement = this;
  }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  hasAttribute(name: string) { return name in this.attrs; }
  // Enough selector support for tag, #id, .class, and [attr] lists.
  matches(selector: string) {
    return selector.split(',').some(part => {
      const s = part.trim();
      if (s.startsWith('#')) return this.attrs.id === s.slice(1);
      if (s.startsWith('.')) return (this.attrs.class ?? '').split(' ').includes(s.slice(1));
      if (s.startsWith('[')) return s.slice(1, -1) in this.attrs;
      return this.tagName.toLowerCase() === s;
    });
  }
  getBoundingClientRect() { const b = this.box; return { ...b, right: b.left + b.width, bottom: b.top + b.height }; }
}
const el = (tag: string, attrs: Record<string, string> = {}, children: (FakeNode | string)[] = [], box?: Rect, style?: Record<string, string>) =>
  new FakeElement(tag, attrs, children, box, style);
const at = (top: number, left = 10, width = 200, height = 30): Rect => ({ left, top, width, height });

function render(root: FakeElement, options?: Parameters<typeof snapshot>[2]) {
  const calls: { op: string; style: string; args: unknown[] }[] = [];
  const ops: { op: string; args: unknown[] }[] = [];
  const ctx = { fillStyle: '', font: '', textBaseline: '', strokeStyle: '', lineWidth: 0, scale() {},
    translate(...args: unknown[]) { ops.push({ op: 'translate', args }); },
    strokeRect(...args: unknown[]) { ops.push({ op: 'strokeRect', args }); },
    fillRect(...args: unknown[]) { calls.push({ op: 'rect', style: ctx.fillStyle, args }); },
    fillText(...args: unknown[]) { calls.push({ op: 'text', style: ctx.fillStyle, args }); } };
  let current: FakeText | undefined;
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('Text', FakeText);
  vi.stubGlobal('getComputedStyle', (node: FakeElement) => ({ display: 'block', visibility: 'visible', opacity: '1',
    backgroundColor: 'rgb(255, 255, 255)', color: '#111', fontWeight: '400', fontSize: '14px', fontFamily: 'x', ...node.style }));
  vi.stubGlobal('document', {
    documentElement: root,
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: () => 'data:image/jpeg;base64,AAAA' }),
    createRange: () => ({ setStart(node: FakeText) { current = node; }, setEnd() {},
      getBoundingClientRect: () => current!.parentElement!.getBoundingClientRect() }),
    createDocumentFragment: () => ({ querySelector(selector: string) { if (/\[\[|^\s*>/.test(selector)) throw new SyntaxError(selector); return null; } }),
  });
  const image = snapshot(1000, 800, options);
  const texts = calls.filter(call => call.op === 'text' && call.style !== '#475569').map(call => call.args[0]);
  const blocks = calls.filter(call => call.op === 'rect' && call.style === '#cbd5e1').map(call => (call.args as number[])[1]);
  return { image, texts, blocks, ops };
}

function checkoutPage() {
  return el('html', {}, [el('body', {}, [
    el('h1', {}, ['Checkout'], at(0)),
    el('input', { type: 'email', name: 'email' }, [], at(40)),
    el('input', { name: 'cardnumber', autocomplete: 'cc-number' }, [], at(80)),
    el('input', { name: 'coupon' }, [], at(120)),
    el('iframe', { src: 'https://js.stripe.com/v3/elements-inner-card.html', name: '__privateStripeFrame1' }, [], at(160)),
    el('div', { 'data-bugsnap-mask': '' }, [el('p', {}, ['Jane Doe, 12 Main St'], at(200))], at(200)),
    el('div', { 'data-bugsnap-unmask': '' }, [
      el('input', { type: 'email', name: 'support' }, [], at(240)),
      el('input', { type: 'password' }, [], at(280)),
    ], at(240, 0, 400, 80)),
    el('div', { class: 'order-summary' }, ['Total $48.00'], at(320)),
    el('p', { id: 'promo' }, ['SAVE20 applied'], at(360)),
    el('div', { 'data-bugsnap-mask': '' }, ['hidden'], at(400), { display: 'none' }),
    el('div', { 'data-bugsnap-widget': '' }, ['widget text'], at(440)),
  ], at(0, 0, 1000, 800))], at(0, 0, 1000, 800));
}

function freeze(node: FakeNode): void {
  Object.freeze(node);
  if (node instanceof FakeElement) { Object.freeze(node.attrs); Object.freeze(node.childNodes); Object.freeze(node.style); node.childNodes.forEach(freeze); }
}

describe('screenshot privacy masking', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('auto-masks email, card, and password fields and payment iframes as solid blocks', () => {
    const { image, texts, blocks } = render(checkoutPage());
    expect(image).toBe('data:image/jpeg;base64,AAAA');
    expect(blocks).toEqual([40, 80, 160, 200, 280]);
    expect(texts).toEqual(['Checkout', 'Total', '$48.00', 'SAVE20', 'applied']);
  });

  it('masks data-bugsnap-mask containers without drawing their text, and honors data-bugsnap-unmask except for passwords', () => {
    const { texts, blocks } = render(checkoutPage());
    expect(texts.join(' ')).not.toMatch(/Jane|Main St/);
    expect(blocks).toContain(200);
    expect(blocks).not.toContain(240);
    expect(blocks).toContain(280);
  });

  it('masks custom selectors and skips invalid ones without breaking the snapshot', () => {
    const { image, texts, blocks } = render(checkoutPage(), { selectors: ['.order-summary', '[[bad', '#promo'] });
    expect(image).toBeDefined();
    expect(blocks).toEqual([40, 80, 160, 200, 280, 320, 360]);
    expect(texts).toEqual(['Checkout']);
  });

  it('masks every visible form field with maskAllInputs', () => {
    const { blocks } = render(checkoutPage(), { allInputs: true });
    expect(blocks).toEqual([40, 80, 120, 160, 200, 280]);
  });

  it('never touches the live DOM: a frozen page snapshots the same as a mutable one', () => {
    const page = checkoutPage();
    const before = JSON.stringify(page, (key, value) => key === 'parentElement' ? undefined : value);
    freeze(page);
    const frozen = render(page, { selectors: ['.order-summary'], allInputs: true });
    const fresh = render(checkoutPage(), { selectors: ['.order-summary'], allInputs: true });
    expect(frozen.image).toBe('data:image/jpeg;base64,AAAA');
    expect(frozen).toEqual(fresh);
    const cropped = render(page, { area: { x: 0, y: 0, width: 400, height: 300 }, highlight: page.childNodes[0] as unknown as Element });
    expect(cropped.image).toBe('data:image/jpeg;base64,AAAA');
    expect(JSON.stringify(page, (key, value) => key === 'parentElement' ? undefined : value)).toBe(before);
  });

  it('detects sensitive fields by autocomplete, name, id, and placeholder, plus payment widgets', () => {
    const yes = [
      el('textarea', { placeholder: 'CVV' }), el('select', { autocomplete: 'cc-exp-month' }), el('input', { id: 'billing-zip' }),
      el('input', { name: 'api_token' }), el('input', { name: 'ssn' }), el('input', { type: 'tel' }), el('input', { name: 'client_secret' }),
      el('iframe', { title: 'Secure card payment input frame', src: 'https://assets.braintreegateway.com/hosted-fields' }),
      el('iframe', { src: 'https://www.paypal.com/smart/buttons' }), el('div', { class: 'StripeElement StripeElement--focus' }),
    ];
    const no = [el('input', { name: 'search', placeholder: 'Search products' }), el('iframe', { src: 'https://www.youtube.com/embed/x' }), el('div', { class: 'card-grid' })];
    for (const node of yes) expect(isMasked(node as unknown as Element, '', false), JSON.stringify(node.attrs)).toBe(true);
    for (const node of no) expect(isMasked(node as unknown as Element, '', false), JSON.stringify(node.attrs)).toBe(false);
    expect(isMasked(el('input', { name: 'search' }) as unknown as Element, '', false, true)).toBe(true);
  });

  it('masks card containers that payment SDKs mount into, but not look-alike class names', () => {
    const yes = [
      el('div', { class: '__PrivateStripeElement' }), el('div', { id: 'card-element' }), el('div', { id: 'payment-element' }),
      el('div', { class: 'braintree-hosted-fields-focused' }), el('div', { id: 'dropin-container' }), el('div', { class: 'braintree-dropin' }),
      el('div', { class: 'adyen-checkout__card-input' }), el('div', { class: 'sq-card-wrapper' }), el('div', { class: 'card-frame' }),
      el('div', { class: 'recurly-element recurly-element-card' }), el('input', { 'data-stripe': 'number' }),
      el('div', { 'data-recurly': 'number' }), el('input', { 'data-braintree-name': 'cvv' }),
    ];
    const no = [
      el('div', { class: 'card-grid' }), el('div', { class: 'product-card-frame' }), el('div', { class: 'faq-card' }),
      el('div', { id: 'card-list' }), el('div', { id: 'my-payment-element-help' }), el('div', { class: 'checkout-summary' }),
      el('p', { class: 'card' }), el('div', { 'data-card': 'x' }),
    ];
    for (const node of yes) expect(isMasked(node as unknown as Element, '', false), JSON.stringify(node.attrs)).toBe(true);
    for (const node of no) expect(isMasked(node as unknown as Element, '', false), JSON.stringify(node.attrs)).toBe(false);
    expect(isMasked(el('div', { id: 'card-element' }) as unknown as Element, '', true)).toBe(false);
    expect(isMasked(el('input', { type: 'submit' }) as unknown as Element, '', false, true)).toBe(false);
  });
});

describe('element-focused screenshots', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parses screenshot modes, defaulting to element', () => {
    expect(screenshotMode(undefined)).toBe('element');
    expect(screenshotMode('zoom')).toBe('element');
    expect(screenshotMode('viewport')).toBe('viewport');
    expect(screenshotMode('none')).toBe('none');
  });

  it('pads a target into a crop box clamped to the viewport, or none when off-screen', () => {
    const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
    expect(cropArea(box(500, 400, 100, 40), 1280, 800)).toEqual({ x: 370, y: 304, width: 360, height: 232 });
    expect(cropArea(box(10, 5, 600, 300), 1280, 800)).toEqual({ x: 0, y: 0, width: 792, height: 492 });
    expect(cropArea(box(1200, 760, 60, 30), 1280, 800)).toEqual({ x: 920, y: 578, width: 360, height: 222 });
    expect(cropArea(box(0, 0, 3000, 2000), 1280, 800)).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(cropArea(box(100, 900, 50, 20), 1280, 800)).toBeUndefined();
    expect(cropArea(box(100, 100, 0, 0), 1280, 800)).toBeUndefined();
    expect(cropArea(box(600, 300, 20, 10), 1280, 800)).toEqual({ x: 430, y: 195, width: 360, height: 220 });
  });

  it('draws only what is inside the crop, still masks there, and outlines the target', () => {
    const pay = el('button', {}, ['Pay $48'], at(400, 300, 120, 40));
    const page = el('html', {}, [el('body', {}, [
      el('h1', {}, ['Far away header'], at(0)),
      el('input', { type: 'email' }, [], at(350, 300)),
      pay,
      el('p', {}, ['Footer text'], at(780)),
    ], at(0, 0, 1000, 800))], at(0, 0, 1000, 800));
    const area = cropArea(pay.getBoundingClientRect(), 1000, 800)!;
    const { image, texts, blocks, ops } = render(page, { area, highlight: pay as unknown as Element });
    expect(image).toBe('data:image/jpeg;base64,AAAA');
    expect(texts).toEqual(['Pay', '$48']);
    expect(blocks).toEqual([350]);
    expect(ops).toContainEqual({ op: 'translate', args: [-area.x, -area.y] });
    expect(ops).toContainEqual({ op: 'strokeRect', args: [297, 397, 126, 46] });
  });
});
describe('error payload scrubbing', () => {
  it('redacts auth headers, cookies, tokens, passwords, card numbers, emails, and query strings', () => {
    const cases: [string, string][] = [
      ['Request failed: Authorization: Bearer abc.def-123', 'Request failed: Authorization: [redacted]'],
      ['headers {"authorization":"Basic dXNlcjpwYXNz","cookie":"sid=1; theme=dark"}', 'headers {"authorization":"[redacted]","cookie":"[redacted]"}'],
      ['login failed password=hunter2&user=bob', 'login failed password=[redacted]&user=bob'],
      ['csrf_token: x9 session_id=77 apiKey=sk_live_1', 'csrf_token: [redacted] session_id=[redacted] apiKey=[redacted]'],
      ['sent bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig', 'sent Bearer [redacted]'],
      ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln leaked', 'jwt [redacted jwt] leaked'],
      ['Charge failed for 4242 4242 4242 4242 (cvc: 123)', 'Charge failed for [card] (cvc: [redacted])'],
      ['Order 1712345678901 for jane.doe+shop@example.com', 'Order 1712345678901 for [email]'],
      ['GET https://api.example/me?access=abc#x failed', 'GET https://api.example/me failed'],
      ['TypeError: Cannot read properties of undefined', 'TypeError: Cannot read properties of undefined'],
    ];
    for (const [input, output] of cases) expect(scrub(input)).toBe(output);
  });
});
