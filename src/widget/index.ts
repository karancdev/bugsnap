import { categories, type Context } from '../shared/model.js';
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
      style.textContent = `
        :host{all:initial;color-scheme:light;font:16px system-ui;color:#0f172a}
        *,*::before,*::after{box-sizing:border-box}
        button,input,textarea,select{font:inherit}
        button{cursor:pointer;border:0;border-radius:99px;padding:.65rem 1rem;background:#f1f5f9;color:#0f172a}
        button.primary{background:var(--bs-accent,#0f172a);color:#fff;font-weight:650}
        .trigger{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.45rem 1rem .45rem .45rem;box-shadow:0 .5rem 1.5rem #0f172a40}
        .trigger svg{width:28px;height:28px;padding:4px;background:#fff;border-radius:99px}
        .popup{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;display:flex;align-items:center;gap:.5rem;padding:.4rem .4rem .4rem 1rem;background:#fff;border:1px solid #e2e8f0;border-radius:99px;box-shadow:0 .5rem 1.5rem #0f172a40;font-size:.9rem}
        .popup button{padding:.45rem .9rem}.popup .x{padding:.45rem .6rem;background:none;line-height:1}
        .left{right:auto;left:1rem}
        dialog{width:min(30rem,calc(100% - 2rem));max-height:calc(100% - 2rem);padding:1.5rem;border:1px solid #e2e8f0;border-radius:1.25rem;background:#fff;color:#0f172a}
        dialog::backdrop{background:#0f172a66}
        h2{margin:0 0 1rem;font-size:1.25rem}
        label,summary{display:block;margin:.55rem 0;font-weight:600}
        input:not([type=checkbox]),textarea,select{width:100%;display:block;padding:.5rem .6rem;border:1px solid #cbd5e1;border-radius:.6rem}
        textarea{min-height:4.5rem;resize:vertical}
        pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:7rem;overflow:auto;font-size:.8rem}
        img{max-width:100%;max-height:10rem;display:block}
        .shot{margin:.2rem 0 0;padding:.35rem;border:1px solid #e2e8f0;border-radius:.6rem;background:#f8fafc}.shot img{margin:auto;max-height:9rem}
        .note{margin:.3rem 0 0;font-size:.75rem;color:#64748b}
        [hidden]{display:none}.actions{display:flex;gap:.5rem;margin-top:.5rem}.badge{font-size:.75rem;margin:.7rem 0 0;color:#64748b}
        .badge a{color:inherit;text-decoration:none;border-radius:4px}.badge a:hover{color:#0f172a;text-decoration:underline;text-underline-offset:2px}
        .badge a:focus-visible{outline:2px solid var(--bs-accent,#0f172a);outline-offset:2px}
      `;
      if (config.accent && /^#[\da-f]{6}$/i.test(config.accent)) host.style.setProperty('--bs-accent', config.accent);
      const trigger = document.createElement('button');
      trigger.className = `trigger primary${config.position === 'bottom-left' ? ' left' : ''}`;
      // Static pixel-art mascot markup; no user or host text is involved.
      trigger.innerHTML = '<svg viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true"><path fill="#0f172a" d="M2 0h1v1H2zM9 0h1v1H9zM3 1h1v1H3zM8 1h1v1H8zM3 2h6v1H3zM2 3h8v3H2zM1 6h10v5H1zM0 7h12v3H0zM2 11h1v1H2zM4 11h1v1H4zM7 11h1v1H7zM9 11h1v1H9z"/><path fill="#fff" d="M4 4h1v2H4zM7 4h1v2H7z"/><path fill="#10b981" d="M2 6h3v5H2zM7 6h3v5H7zM1 7h1v3H1zM10 7h1v3h-1z"/></svg>Report Bug';
      const popup = document.createElement('div');
      popup.className = `popup${config.position === 'bottom-left' ? ' left' : ''}`;
      popup.setAttribute('role', 'alert');
      popup.innerHTML = '<span>Something broke?</span><button class="primary" type="button">Report bug</button><button class="x" type="button" aria-label="Dismiss">×</button>';
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-labelledby', 'bs-heading');
      // Static markup only. User and host text is assigned with textContent below.
      dialog.innerHTML = `<h2 id="bs-heading">Report a bug</h2><form>
        <label>Description <textarea name="description" required maxlength="4000"></textarea></label>
        <label>Category <select name="category"><option value="bug">Bug</option><option value="ui">UI</option><option value="idea">Idea</option></select></label>
        <label>Email (optional) <input name="email" type="email" maxlength="254"></label>
        <label><input type="checkbox" name="includeScreenshot" checked> Include screenshot</label>
        <div class="shot"><img alt="Screenshot preview with sensitive fields hidden"></div><p class="note"></p>
        <details><summary>Captured context</summary><pre></pre></details>
        <div class="actions"><button class="primary" type="submit">Send report</button><button type="button">Close</button></div>
        <p role="status" aria-live="polite"></p></form>
        <p class="badge"><a href="https://getbugsnap.pages.dev?ref=widget" target="_blank" rel="noopener noreferrer">Powered by BugSnap</a></p>`;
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
      let caption = '';
      const showShot = () => {
        shot.hidden = !toggle.checked;
        note.textContent = toggle.disabled ? 'No screenshot will be attached.'
          : toggle.checked ? caption : 'Screenshot excluded. Only technical details will be sent.';
      };
      const toggle = form.querySelector<HTMLInputElement>('input[type=checkbox]')!;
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
        const screenshot = mode === 'none' ? undefined : snapshot(width, height, {
          selectors: [config.mask ?? '', ...(Array.isArray(extra?.mask) ? extra.mask.filter(item => typeof item === 'string') : [])],
          allInputs: extra?.maskAllInputs === true || (config.maskAllInputs !== undefined && config.maskAllInputs !== 'false'),
          ...(area && { area, highlight: target }),
        });
        caption = `${area ? `Cropped around ${label(target!)}` : 'Visible page'}. Sensitive fields are hidden.`;
        context = { url: url.href, viewport: { width, height }, userAgent: navigator.userAgent.slice(0, 512),
          capturedAt: new Date().toISOString(), errors: errors.read(), ...(screenshot && { screenshot }) };
        form.reset();
        toggle.disabled = !screenshot;
        toggle.checked = !!screenshot;
        if (screenshot) image.src = screenshot;
        else image.removeAttribute('src');
        showShot();
        preview.textContent = [context.url, `${width} × ${height}`, context.userAgent, context.capturedAt,
          screenshot ? `Screenshot: ${area ? 'cropped to the broken element' : 'visible page'}, sensitive fields hidden.` : 'No screenshot.',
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
      trigger.addEventListener('click', open);
      popup.querySelector('.primary')!.addEventListener('click', open);
      popup.querySelector('.x')!.addEventListener('click', () => { state.dismissed = true; render(); });
      document.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('[data-bugsnap-open]')) { event.preventDefault(); open(); }
      });
      Object.assign(window, { BugSnap: { open } });
      form.querySelector('button[type=button]')!.addEventListener('click', () => dialog.close());
      dialog.addEventListener('cancel', event => { if (send.disabled) event.preventDefault(); });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!context || send.disabled) return;
        const values = new FormData(form);
        const description = String(values.get('description') ?? '').trim();
        if (!description) { status.textContent = 'Enter a description first.'; return; }
        const category = categories.find(value => value === values.get('category'));
        if (!category) return;
        const close = form.querySelector<HTMLButtonElement>('button[type=button]')!;
        send.disabled = close.disabled = true;
        status.textContent = 'Sending…';
        try {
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
