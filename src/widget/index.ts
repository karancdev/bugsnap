import { categories, maxScreenshotChars, type Context } from '../shared/model.js';
import { captureErrors, label } from './errors.js';
import { cropArea, screenshotMode, snapshot } from './snapshot.js';
import { noteError, triggerMode, triggerView } from './trigger.js';

const script = document.currentScript;
const marker = 'data-bugsnap-initialized';
if (script instanceof HTMLScriptElement && script.dataset.projectKey && !document.documentElement.hasAttribute(marker)) {
  const config = script.dataset;
  const endpoint = new URL('/api/reports', new URL(config.apiUrl || script.src, location.href));
  if (/^https?:$/.test(endpoint.protocol)) {
    document.documentElement.setAttribute(marker, '');
    const mode = triggerMode(config.trigger);
    const state = { errored: false, dismissed: false, submitted: false };
    let render = () => {};
    const errors = captureErrors(rage => { noteError(state, rage); render(); }, endpoint);
    const mount = () => {
      const host = document.createElement('div');
      host.dataset.bugsnapWidget = '';
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `:host{all:initial;color-scheme:light;font:16px system-ui;color:#0f172a}*,*::before,*::after{box-sizing:border-box}button,input,textarea,select{font:inherit}button{cursor:pointer;border:0;border-radius:99px;padding:.65rem 1rem;background:#f1f5f9;color:#0f172a}button.primary{background:var(--bs-accent,#0f172a);color:#fff;font-weight:650}.trigger{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.45rem 1rem .45rem .45rem;box-shadow:0 .5rem 1.5rem #0f172a40}.trigger svg{width:28px;height:28px;padding:4px;background:#fff;border-radius:99px}.popup{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.4rem .4rem .4rem 1rem;background:#fff;border:1px solid #e2e8f0;border-radius:99px;box-shadow:0 .5rem 1.5rem #0f172a40;font-size:.9rem}.popup button{padding:.45rem .9rem}.popup .x{padding:.45rem .6rem;background:none;line-height:1}.left{right:auto;left:1rem}dialog{width:min(30rem,calc(100% - 2rem));max-height:calc(100% - 2rem);padding:1.5rem;border:1px solid #e2e8f0;border-radius:1.25rem;background:#fff;color:#0f172a}dialog::backdrop{background:#0f172a66}h2{margin:0 0 1rem;font-size:1.25rem}label,summary{display:block;margin:.55rem 0;font-weight:600}input:not([type=checkbox]),textarea,select{width:100%;display:block;padding:.5rem .6rem;border:1px solid #cbd5e1;border-radius:.6rem}textarea{min-height:4.5rem;resize:vertical}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:7rem;overflow:auto;font-size:.8rem}img{max-width:100%;max-height:10rem;display:block}.shot{margin:.2rem 0 0;padding:.35rem;border:1px solid #e2e8f0;border-radius:.6rem;background:#f8fafc}.shot img{margin:auto;max-height:9rem}.note,.hint{margin:.3rem 0 0;font-size:.75rem;color:#64748b}.mask{font-size:.85rem}.frame{position:relative;display:table;margin:auto;cursor:crosshair;touch-action:none;user-select:none}.frame i{position:absolute;background:#0f172a99}.clear{padding:0;background:none;color:inherit;font-size:inherit;text-decoration:underline}[hidden]{display:none}.actions{display:flex;gap:.5rem;margin-top:.5rem}.badge{font-size:.75rem;margin:.7rem 0 0;color:#64748b}.badge a{color:inherit;text-decoration:none;border-radius:4px}.badge a:hover{color:#0f172a;text-decoration:underline}.badge a:focus-visible{outline:2px solid var(--bs-accent,#0f172a);outline-offset:2px}`;
      if (config.accent && /^#[\da-f]{6}$/i.test(config.accent)) host.style.setProperty('--bs-accent', config.accent);
      const side = config.position === 'bottom-left' ? ' left' : '';
      const trigger = document.createElement('button');
      trigger.className = `trigger primary${side}`;
      // Static pixel-art mascot markup; no user or host text is involved.
      trigger.innerHTML = '<svg viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true"><path fill="#0f172a" d="M2 0h1v1H2zM9 0h1v1H9zM3 1h1v1H3zM8 1h1v1H8zM3 2h6v1H3zM2 3h8v3H2zM1 6h10v5H1zM0 7h12v3H0zM2 11h1v1H2zM4 11h1v1H4zM7 11h1v1H7zM9 11h1v1H9z"/><path fill="#fff" d="M4 4h1v2H4zM7 4h1v2H7z"/><path fill="#10b981" d="M2 6h3v5H2zM7 6h3v5H7zM1 7h1v3H1zM10 7h1v3h-1z"/></svg>Report Bug';
      const popup = document.createElement('div');
      popup.className = `popup${side}`;
      popup.setAttribute('role', 'alert');
      popup.innerHTML = '<span>Something broke?</span><button class="primary" type="button">Report bug</button><button class="x" type="button" aria-label="Dismiss">×</button>';
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-labelledby', 'bs-heading');
      // Static markup only. User and host text is assigned with textContent below.
      dialog.innerHTML = `<h2 id="bs-heading">Report a bug</h2><form><label>Description <textarea name="description" required maxlength="4000"></textarea></label><label>Category <select name="category"><option value="bug">Bug</option><option value="ui">UI</option><option value="idea">Idea</option></select></label><label>Email (optional) <input name="email" type="email" maxlength="254"></label><label><input type="checkbox" name="includeScreenshot" checked> Include screenshot</label><div class="shot"><span class="frame"><img alt="Screenshot preview"></span><label class="mask"><input type="checkbox" name="maskSensitive" checked> Mask sensitive details for your security</label><p class="hint">Drag on the image to black out more. <button type="button" class="clear" hidden>Clear boxes</button></p></div><p class="note"></p><details><summary>Captured context</summary><pre></pre></details><div class="actions"><button class="primary" type="submit">Send report</button><button type="button" class="close">Close</button></div><p role="status" aria-live="polite"></p></form><p class="badge"><a href="https://getbugsnap.pages.dev?ref=widget" target="_blank" rel="noopener noreferrer">Powered by BugSnap</a></p>`;
      root.append(style, trigger, popup, dialog);
      document.body.append(host);
      const settings = new URL(`/api/widget/${encodeURIComponent(config.projectKey!)}`, endpoint);
      void fetch(settings, { credentials: 'omit', signal: AbortSignal.timeout(5000) })
        .then(response => response.ok ? response.json() : null)
        .then(data => { if (data?.hideBadge === true) dialog.querySelector('.badge')?.remove(); })
        .catch(() => {});
      const form = dialog.querySelector('form')!;
      const preview = dialog.querySelector('pre')!;
      const image = dialog.querySelector('img')!;
      const shot = dialog.querySelector<HTMLDivElement>('.shot')!;
      const note = dialog.querySelector<HTMLParagraphElement>('.note')!;
      const frame = dialog.querySelector<HTMLSpanElement>('.frame')!;
      const clear = dialog.querySelector<HTMLButtonElement>('.clear')!;
      const toggle = form.querySelector<HTMLInputElement>('input[name=includeScreenshot]')!;
      const masking = form.querySelector<HTMLInputElement>('input[name=maskSensitive]')!;
      let caption = '';
      let take: () => string | undefined = () => undefined;
      let base: string | undefined;
      // Visitor black-out boxes as fractions of the image, so they survive a re-render.
      let boxes: number[][] = [];
      let painting = Promise.resolve();
      const showShot = () => {
        shot.hidden = !toggle.checked;
        clear.hidden = !boxes.length;
        note.textContent = toggle.disabled ? 'No screenshot will be attached.'
          : !toggle.checked ? 'Only technical details will be sent.'
          : `${caption}. ${masking.checked ? 'Sensitive fields are hidden.' : 'Automatic masking is off.'}`;
      };
      const paint = () => painting = (async () => {
        if (!base) throw 0;
        let result = base;
        if (boxes.length) {
          const source = new Image();
          source.src = base;
          await source.decode();
          const canvas = document.createElement('canvas');
          canvas.width = source.naturalWidth;
          canvas.height = source.naturalHeight;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(source, 0, 0);
          ctx.fillStyle = '#0f172a';
          for (const [x, y, w, h] of boxes) ctx.fillRect(x! * canvas.width, y! * canvas.height, w! * canvas.width, h! * canvas.height);
          result = canvas.toDataURL('image/jpeg', 0.72);
          // A covered image that cannot be sent must never fall back to the uncovered one.
          if (result.length > maxScreenshotChars) throw 0;
        }
        context!.screenshot = image.src = result;
        showShot();
      })().catch(() => { context!.screenshot = undefined; toggle.checked = false; toggle.disabled = true; showShot(); });
      const retake = () => { base = take(); void paint(); };
      const status = form.querySelector<HTMLParagraphElement>('[role=status]')!;
      const send = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
      let context: Context | undefined;
      const open = () => {
        if (dialog.open) return;
        const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
        const url = new URL(location.href);
        url.search = ''; url.hash = ''; url.username = ''; url.password = '';
        const extra = (window as { BugSnapConfig?: { mask?: unknown; maskAllInputs?: unknown; screenshotMode?: unknown } }).BugSnapConfig;
        const mode = screenshotMode(extra?.screenshotMode ?? config.screenshotMode);
        const target = mode === 'element' ? errors.target() : undefined;
        const area = target && cropArea(target.getBoundingClientRect(), width, height);
        const options = {
          selectors: [config.mask ?? '', ...(Array.isArray(extra?.mask) ? extra.mask.filter(item => typeof item === 'string') : [])],
          allInputs: extra?.maskAllInputs === true || (config.maskAllInputs !== undefined && config.maskAllInputs !== 'false'),
          ...(area && { area, highlight: target }),
        };
        take = () => mode === 'none' ? undefined : snapshot(width, height, { ...options, auto: masking.checked });
        caption = area ? `Cropped around ${label(target!)}` : 'Visible page';
        form.reset();
        boxes = [];
        const screenshot = base = take();
        context = { url: url.href, viewport: { width, height }, userAgent: navigator.userAgent.slice(0, 512),
          capturedAt: new Date().toISOString(), errors: errors.read() };
        toggle.disabled = !(toggle.checked = !!screenshot);
        void paint();
        preview.textContent = [context.url, `${width} × ${height}`, context.userAgent, context.capturedAt,
          ...context.errors].join('\n');
        status.textContent = '';
        dialog.showModal();
      };
      render = () => {
        const view = triggerView(mode, state);
        trigger.hidden = view !== 'button';
        popup.hidden = view !== 'popup';
      };
      render();
      toggle.addEventListener('change', showShot);
      masking.addEventListener('change', retake);
      clear.addEventListener('click', () => { boxes = []; void paint(); });
      let drag: { x: number; y: number; box: HTMLElement } | undefined;
      const point = (event: PointerEvent) => {
        const rect = image.getBoundingClientRect();
        const clamp = (value: number) => Math.min(1, Math.max(0, value));
        return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
      };
      const spanOf = (a: { x: number; y: number }, b: { x: number; y: number }) =>
        [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
      frame.addEventListener('pointerdown', event => {
        if (!image.src || !toggle.checked) return;
        event.preventDefault();
        frame.setPointerCapture(event.pointerId);
        drag = { ...point(event), box: frame.appendChild(document.createElement('i')) };
      });
      frame.addEventListener('pointermove', event => {
        if (!drag) return;
        const [x, y, w, h] = spanOf(drag, point(event));
        drag.box.style.cssText = `left:${x! * 100}%;top:${y! * 100}%;width:${w! * 100}%;height:${h! * 100}%`;
      });
      const drop = (event: PointerEvent) => {
        if (!drag) return;
        const span = spanOf(drag, point(event));
        drag.box.remove();
        drag = undefined;
        if (span[2]! > 0.01 && span[3]! > 0.01) { boxes.push(span); void paint(); }
      };
      frame.addEventListener('pointerup', drop);
      frame.addEventListener('pointercancel', drop);
      trigger.addEventListener('click', open);
      popup.querySelector('.primary')!.addEventListener('click', open);
      popup.querySelector('.x')!.addEventListener('click', () => { state.dismissed = true; render(); });
      document.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('[data-bugsnap-open]')) { event.preventDefault(); open(); }
      });
      Object.assign(window, { BugSnap: { open } });
      form.querySelector('.close')!.addEventListener('click', () => dialog.close());
      dialog.addEventListener('cancel', event => { if (send.disabled) event.preventDefault(); });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!context || send.disabled) return;
        const values = new FormData(form);
        const description = String(values.get('description') ?? '').trim();
        if (!description) { status.textContent = 'Enter a description first.'; return; }
        const category = categories.find(value => value === values.get('category'));
        if (!category) return;
        const close = form.querySelector<HTMLButtonElement>('.close')!;
        send.disabled = close.disabled = true;
        status.textContent = 'Sending…';
        try {
          await painting;
          const response = await fetch(endpoint, { method: 'POST', credentials: 'omit',
            headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12_000),
            body: JSON.stringify({ projectKey: config.projectKey, description, category,
              email: values.get('email') || undefined,
              context: { ...context, screenshot: toggle.checked ? context.screenshot : undefined } }) });
          if (!response.ok) throw new Error('Submission failed.');
          status.textContent = "Report sent! We'll resolve this ASAP.";
          form.querySelector('textarea')!.value = '';
          setTimeout(() => {
            send.disabled = close.disabled = false;
            dialog.close();
            state.submitted = true;
            render();
          }, 2200);
        } catch {
          status.textContent = 'Could not send the report. Your note is still here; try again.';
          send.disabled = close.disabled = false;
        }
      });
    };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
}
