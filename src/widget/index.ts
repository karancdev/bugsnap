import { categories, type Context } from '../shared/model.js';
import { captureErrors } from './errors.js';
import { snapshot } from './snapshot.js';

const script = document.currentScript;
const marker = 'data-bugsnap-initialized';
if (script instanceof HTMLScriptElement && script.dataset.projectKey && !document.documentElement.hasAttribute(marker)) {
  const config = script.dataset;
  const endpoint = new URL('/api/reports', new URL(config.apiUrl || script.src, location.href));
  if (/^https?:$/.test(endpoint.protocol)) {
    document.documentElement.setAttribute(marker, '');
    const errors = captureErrors();
    const mount = () => {
      const host = document.createElement('div');
      host.dataset.bugsnapWidget = '';
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host{all:initial;color-scheme:light;font:16px system-ui;color:#18232d}
        *,*::before,*::after{box-sizing:border-box}
        button,input,textarea,select{font:inherit}
        button{cursor:pointer;border:0;border-radius:.55rem;padding:.65rem .9rem;background:#eaf0ee;color:#18232d}
        button.primary{background:var(--bs-accent,#175846);color:white;font-weight:650}
        .trigger{position:fixed;bottom:1rem;right:1rem;z-index:2147483647;box-shadow:0 .25rem 1rem #0003}
        .left{right:auto;left:1rem}
        dialog{width:min(30rem,calc(100% - 2rem));max-height:calc(100% - 2rem);padding:1.25rem;border:1px solid #c4d4ce;border-radius:.8rem;background:#fff;color:#18232d}
        dialog::backdrop{background:#132b29aa}
        h2{margin:0 0 1rem;font-size:1.25rem}
        label,summary{display:block;margin:.55rem 0;font-weight:600}
        input:not([type=checkbox]),textarea,select{width:100%;display:block;padding:.45rem;border:1px solid #798d85;border-radius:.35rem}
        textarea{min-height:4.5rem;resize:vertical}
        pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:7rem;overflow:auto;font-size:.8rem}
        img{max-width:100%;max-height:10rem;display:block}
        [hidden]{display:none}.actions{display:flex;gap:.5rem;margin-top:.5rem}.badge{font-size:.75rem;margin:.7rem 0 0}
      `;
      if (config.accent && /^#[\da-f]{6}$/i.test(config.accent)) host.style.setProperty('--bs-accent', config.accent);
      const trigger = document.createElement('button');
      trigger.className = `trigger primary${config.position === 'bottom-left' ? ' left' : ''}`;
      trigger.textContent = 'Report Bug';
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-labelledby', 'bs-heading');
      // Static markup only. User and host text is assigned with textContent below.
      dialog.innerHTML = `<h2 id="bs-heading">Report a bug</h2><form>
        <label>Description <textarea name="description" required maxlength="4000"></textarea></label>
        <label>Category <select name="category"><option value="bug">Bug</option><option value="ui">UI</option><option value="idea">Idea</option></select></label>
        <label>Email (optional) <input name="email" type="email" maxlength="254"></label>
        <details><summary>Captured context</summary><pre></pre><img alt="Approximate viewport snapshot" hidden></details>
        <label><input type="checkbox" name="includeScreenshot" checked> Include viewport snapshot</label>
        <div class="actions"><button class="primary" type="submit">Send report</button><button type="button">Close</button></div>
        <p role="status" aria-live="polite"></p></form>
        <p class="badge">Powered by BugSnap</p>`;
      root.append(style, trigger, dialog);
      document.body.append(host);
      const settings = new URL(`/api/widget/${encodeURIComponent(config.projectKey!)}`, endpoint);
      void fetch(settings, { credentials: 'omit', signal: AbortSignal.timeout(5000) })
        .then(response => response.ok ? response.json() : null)
        .then(data => { if (data?.hideBadge === true) dialog.querySelector('.badge')?.remove(); })
        .catch(() => {});
      const form = dialog.querySelector('form')!;
      const preview = dialog.querySelector('pre')!;
      const image = dialog.querySelector('img')!;
      const toggle = form.querySelector<HTMLInputElement>('input[type=checkbox]')!;
      const status = form.querySelector<HTMLParagraphElement>('[role=status]')!;
      const send = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
      let context: Context | undefined;
      trigger.addEventListener('click', () => {
        const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
        const url = new URL(location.href);
        url.search = ''; url.hash = ''; url.username = ''; url.password = '';
        const screenshot = snapshot(width, height);
        context = { url: url.href, viewport: { width, height }, userAgent: navigator.userAgent.slice(0, 512),
          capturedAt: new Date().toISOString(), errors: errors.read(), ...(screenshot && { screenshot }) };
        form.reset();
        toggle.disabled = !screenshot;
        image.hidden = !screenshot;
        if (screenshot) image.src = screenshot;
        else image.removeAttribute('src');
        preview.textContent = [context.url, `${width} × ${height}`, context.userAgent, context.capturedAt,
          screenshot ? 'Approximate viewport snapshot available.' : 'Snapshot unavailable.',
          ...context.errors].join('\n');
        status.textContent = '';
        dialog.showModal();
      });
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
          status.textContent = 'Report sent. Thank you!';
          form.querySelector('textarea')!.value = '';
        } catch { status.textContent = 'Could not send the report. Your note is still here; try again.'; }
        finally { send.disabled = close.disabled = false; }
      });
    };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
}
