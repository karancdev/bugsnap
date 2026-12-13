import { categories, type Context } from '../shared/model.js';
import { redactPath } from '../shared/url-path.js';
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
      style.textContent = `:host{all:initial;color-scheme:light;font:16px system-ui;color:#0f172a}*,*::before,*::after{box-sizing:border-box}button,input,textarea,select{font:inherit}button{cursor:pointer;border:0;border-radius:99px;padding:.65rem 1rem;background:#f1f5f9;color:#0f172a}button.primary{background:var(--bs-accent,#0f172a);color:#fff;font-weight:650}.trigger{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.45rem 1rem .45rem .45rem;box-shadow:0 .5rem 1.5rem #0f172a40}.trigger svg{width:28px;height:28px;padding:4px;background:#fff;border-radius:99px}.popup{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.4rem .4rem .4rem 1rem;background:#fff;border:1px solid #e2e8f0;border-radius:99px;box-shadow:0 .5rem 1.5rem #0f172a40;font-size:.9rem}.popup button{padding:.45rem .9rem}.popup .x{padding:.45rem .6rem;background:none;line-height:1}.left{right:auto;left:1rem}dialog{width:min(30rem,calc(100% - 2rem));max-height:calc(100% - 2rem);padding:1.5rem;border:1px solid #e2e8f0;border-radius:1.25rem;background:#fff;color:#0f172a}dialog::backdrop{background:#0f172a66}h2{margin:0 0 1rem;font-size:1.25rem}label,summary{display:block;margin:.55rem 0;font-weight:600}input:not([type=radio]),textarea,select{width:100%;display:block;padding:.5rem .6rem;border:1px solid #cbd5e1;border-radius:.6rem}textarea{min-height:4.5rem;resize:vertical}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:7rem;overflow:auto;font-size:.8rem}img{max-width:100%;max-height:10rem;display:block}.pick{display:flex;flex-wrap:wrap;gap:.2rem;width:max-content;max-width:100%;padding:.2rem;border-radius:99px;background:#f1f5f9}.pick label{margin:0;padding:.3rem .8rem;border-radius:99px;font-size:.85rem;color:#475569;cursor:pointer}.pick input{position:absolute;opacity:0}.pick label:has(:checked){background:#fff;color:#0f172a;box-shadow:0 1px 3px #0f172a33}.pick label:has(:disabled){opacity:.4;cursor:default}.pick label:has(:focus-visible){outline:2px solid var(--bs-accent,#0f172a)}.shot{margin:.4rem 0 0;padding:.35rem;border:1px solid #e2e8f0;border-radius:.6rem;background:#f8fafc}.shot img{margin:auto;max-height:9rem}.note{margin:.3rem 0 0;font-size:.75rem;color:#64748b}[hidden]{display:none}.actions{display:flex;gap:.5rem;margin-top:.5rem}.badge{font-size:.75rem;margin:.7rem 0 0;color:#64748b}.badge a{color:inherit;text-decoration:none;border-radius:4px}.badge a:hover{color:#0f172a;text-decoration:underline}.badge a:focus-visible{outline:2px solid var(--bs-accent,#0f172a);outline-offset:2px}`;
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
      dialog.innerHTML = `<h2 id="bs-heading">Report a bug</h2><form><label>Description <textarea name="description" required maxlength="4000"></textarea></label><div class="pick" role="radiogroup" aria-label="Screenshot"><label><input type="radio" name="shot" value="crop">Cropped</label><label><input type="radio" name="shot" value="full">Full</label><label><input type="radio" name="shot" value="none">No screenshot</label></div><div class="shot"><img alt="Masked screenshot preview"></div><p class="note"></p><label>Category <select name="category"><option value="bug">Bug</option><option value="ui">UI</option><option value="idea">Idea</option></select></label><label>Email (optional) <input name="email" type="email" maxlength="254"></label><details><summary>Captured context</summary><pre></pre></details><div class="actions"><button class="primary" type="submit">Send report</button><button type="button" class="close">Close</button></div><p role="status" aria-live="polite"></p></form><p class="badge"><a href="https://getbugsnap.pages.dev?ref=widget" target="_blank" rel="noopener noreferrer">Powered by BugSnap</a></p>`;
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
      const pick = dialog.querySelector<HTMLDivElement>('.pick')!;
      const choice = (value: string) => pick.querySelector<HTMLInputElement>(`[value=${value}]`)!;
      let shots: Record<string, string | undefined> = {};
      let take = (_: string): string | undefined => undefined;
      let caption = '';
      const showShot = () => {
        const value = pick.querySelector<HTMLInputElement>(':checked')!.value;
        const src = value === 'none' ? undefined : value in shots ? shots[value] : shots[value] = take(value);
        context!.screenshot = src;
        shot.hidden = !src;
        if (src) image.src = src;
        note.textContent = src ? `${value === 'crop' ? caption : 'Full visible page'}. Sensitive details are masked.`
          : value === 'none' ? 'No screenshot. Only the error details will be sent.' : 'Screenshot unavailable.';
      };
      const status = form.querySelector<HTMLParagraphElement>('[role=status]')!;
      const send = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
      let context: Context | undefined;
      const open = () => {
        if (dialog.open) return;
        const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
        // Query, hash, credentials, and token-like path segments (reset links, invites) never leave the page.
        const page = new URL(location.href);
        const url = `${page.origin}${redactPath(page.pathname)}`;
        const extra = (window as { BugSnapConfig?: { mask?: unknown; maskAllInputs?: unknown; screenshotMode?: unknown } }).BugSnapConfig;
        const mode = screenshotMode(extra?.screenshotMode ?? config.screenshotMode);
        const target = errors.target();
        const area = target && cropArea(target.getBoundingClientRect(), width, height);
        const options = {
          selectors: [config.mask ?? '', ...(Array.isArray(extra?.mask) ? extra.mask.filter(item => typeof item === 'string') : [])],
          allInputs: extra?.maskAllInputs === true || (config.maskAllInputs !== undefined && config.maskAllInputs !== 'false'),
        };
        take = value => snapshot(width, height, value === 'crop' ? { ...options, area, highlight: target } : options);
        shots = {};
        caption = area ? `Cropped around ${label(target!)}` : '';
        context = { url, viewport: { width, height }, userAgent: navigator.userAgent.slice(0, 512),
          capturedAt: new Date().toISOString(), errors: errors.read() };
        form.reset();
        choice('crop').disabled = !area;
        pick.hidden = mode === 'none';
        choice(mode === 'none' ? 'none' : area && mode === 'element' ? 'crop' : 'full').checked = true;
        showShot();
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
      pick.addEventListener('change', showShot);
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
          const response = await fetch(endpoint, { method: 'POST', credentials: 'omit',
            headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12_000),
            body: JSON.stringify({ projectKey: config.projectKey, description, category,
              email: values.get('email') || undefined,
              context }) });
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
