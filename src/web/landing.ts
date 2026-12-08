import { categories, type Category } from '../shared/model.js';
import { aiPrompt } from '../shared/embed.js';
import { markdown } from './markdown.js';

const form = document.querySelector<HTMLFormElement>('#demo-form')!;
const note = document.querySelector<HTMLTextAreaElement>('#demo-note')!;
const output = document.querySelector<HTMLElement>('#demo-output')!;
const copyReport = document.querySelector<HTMLButtonElement>('#copy-demo')!;
const announcement = document.querySelector<HTMLElement>('#demo-status')!;
const snippet = document.querySelector<HTMLElement>('#install-snippet')!;
const snippetStatus = document.querySelector<HTMLElement>('#snippet-status')!;
const copyInstall = document.querySelector<HTMLButtonElement>('#copy-install')!;
const copyInstallAi = document.querySelector<HTMLButtonElement>('#copy-install-ai');
const tabInbox = document.querySelector<HTMLButtonElement>('#tab-inbox');
const tabMd = document.querySelector<HTMLButtonElement>('#tab-md');
const panelInbox = document.querySelector<HTMLElement>('#panel-inbox');
const panelMd = document.querySelector<HTMLElement>('#panel-md');
const mockMdCode = document.querySelector<HTMLElement>('#mock-md-code');
const copyMockMd = document.querySelector<HTMLButtonElement>('#copy-mock-md');
const mockCopyStatus = document.querySelector<HTMLElement>('#mock-copy-status');

const phBar = document.querySelector<HTMLElement>('#ph-bar');
if (phBar) setupProductHuntBar(phBar);

function setupProductHuntBar(bar: HTMLElement) {
  const dismissedKey = 'bugsnap_ph_bar_dismissed';
  const params = new URLSearchParams(location.search);
  const viaParam = [params.get('ref'), params.get('utm_source')].some(value => value?.toLowerCase() === 'producthunt');
  let viaReferrer = false;
  try {
    viaReferrer = ['producthunt.com', 'www.producthunt.com'].includes(new URL(document.referrer).hostname);
  } catch { /* no or invalid referrer */ }
  // sessionStorage can throw in locked-down browsers; then the bar just reappears on reload.
  const storage = (() => { try { return window.sessionStorage; } catch { return undefined; } })();
  const dismissed = (() => { try { return storage?.getItem(dismissedKey) === '1'; } catch { return false; } })();
  if (!(viaParam || viaReferrer) || dismissed) return;
  bar.hidden = false;
  bar.querySelector<HTMLButtonElement>('#ph-bar-close')?.addEventListener('click', () => {
    bar.hidden = true;
    try { storage?.setItem(dismissedKey, '1'); } catch { /* ignore */ }
    document.querySelector<HTMLElement>('.masthead .brand')?.focus();
  });
}


function generatePreview() {
  if (!note.value.trim()) {
    note.setCustomValidity('Enter a short note first.');
    note.reportValidity();
    return;
  }
  const category = new FormData(form).get('category') as Category;
  if (!categories.includes(category)) return;
  output.textContent = markdown({
    category, description: note.value.trim(), status: 'open',
    context: {
      url: location.origin + location.pathname,
      viewport: { width: innerWidth, height: innerHeight },
      userAgent: navigator.userAgent, capturedAt: new Date().toISOString(),
      errors: ["[Simulated] TypeError: Cannot read properties of undefined (reading 'total')"],
    },
  });
  copyReport.disabled = false;
  announcement.textContent = 'Markdown report generated.';
}

form.addEventListener('submit', event => {
  event.preventDefault();
  generatePreview();
});
note.addEventListener('input', () => note.setCustomValidity(''));

for (const preset of document.querySelectorAll<HTMLButtonElement>('.preset-btn')) {
  preset.addEventListener('click', () => {
    const cat = preset.dataset.category;
    const radio = cat ? form.querySelector<HTMLInputElement>(`input[name="category"][value="${cat}"]`) : null;
    if (radio) radio.checked = true;
    if (preset.dataset.note) note.value = preset.dataset.note;
    note.setCustomValidity('');
    generatePreview();
  });
}

function selectTab(showMd: boolean) {
  if (!tabInbox || !tabMd || !panelInbox || !panelMd) return;
  tabInbox.setAttribute('aria-selected', String(!showMd));
  tabMd.setAttribute('aria-selected', String(showMd));
  panelInbox.hidden = showMd;
  panelMd.hidden = !showMd;
}
tabInbox?.addEventListener('click', () => selectTab(false));
tabMd?.addEventListener('click', () => selectTab(true));

async function copy(text: string, message: HTMLElement, success: string, btn?: HTMLButtonElement) {
  try {
    await navigator.clipboard.writeText(text);
    message.textContent = success;
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      window.setTimeout(() => { btn.textContent = prev; }, 1600);
    }
  } catch {
    message.textContent = 'Clipboard unavailable. Select the text to copy it manually.';
  }
}

copyReport.onclick = () => void copy(output.textContent ?? '', announcement, 'Markdown copied.', copyReport);
copyInstall.onclick = () => void copy(snippet.textContent ?? '', snippetStatus, 'Install snippet copied.', copyInstall);
if (copyInstallAi) copyInstallAi.onclick = () => void copy(aiPrompt(snippet.textContent ?? '', 'on-error'), snippetStatus, 'AI prompt copied. Paste it into Cursor, Claude, Droid or Lovable.', copyInstallAi);
copyMockMd?.addEventListener('click', () => {
  if (mockMdCode && mockCopyStatus) {
    void copy(mockMdCode.textContent ?? '', mockCopyStatus, 'Example Markdown copied to clipboard.', copyMockMd);
  }
});

if (snippet.textContent?.includes('__BUGSNAP_ORIGIN__')) snippet.textContent = snippet.textContent.replaceAll('__BUGSNAP_ORIGIN__', location.origin);

const setupStatus = document.querySelector<HTMLElement>('#setup-status');
const funnelCopy = document.querySelector<HTMLButtonElement>('#funnel-copy');
if (setupStatus && funnelCopy) {
  funnelCopy.onclick = () => void copy(aiPrompt(snippet.textContent ?? '', 'on-error'), setupStatus,
    'AI prompt copied. Paste it into Cursor, Claude, Droid or Lovable, then swap in your project key from the dashboard.', funnelCopy);
}

const simulateTriggers = [...document.querySelectorAll<HTMLButtonElement>('[data-simulate-bug]')];
if (simulateTriggers.length && document.querySelector('#sim-dialog')) setupSimulation(simulateTriggers);

function setupSimulation(triggers: HTMLButtonElement[]) {
  const status = document.querySelector<HTMLElement>('#simulate-status')!;
  const toast = document.querySelector<HTMLElement>('#sim-toast')!;
  const pill = document.querySelector<HTMLElement>('#sim-pill')!;
  const dialog = document.querySelector<HTMLDialogElement>('#sim-dialog')!;
  const simForm = document.querySelector<HTMLFormElement>('#sim-form')!;
  const send = document.querySelector<HTMLButtonElement>('#sim-send')!;
  const close = document.querySelector<HTMLButtonElement>('#sim-close')!;
  const simStatus = document.querySelector<HTMLElement>('#sim-status')!;
  const context = document.querySelector<HTMLElement>('#sim-context')!;
  const timers: number[] = [];
  const later = (fn: () => void, ms: number) => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = () => { timers.splice(0).forEach(id => window.clearTimeout(id)); };

  const start = () => {
    clearTimers();
    if (dialog.open) dialog.close();
    status.textContent = '';
    pill.hidden = true;
    // A real console error, so the demo matches what the widget listens for.
    console.error("[BugSnap homepage demo] Simulated TypeError: Cannot read properties of undefined (reading 'total')");
    toast.hidden = false;
    later(() => {
      pill.classList.toggle('raised', Boolean(document.querySelector('[data-bugsnap-widget]')));
      pill.hidden = false;
    }, 700);
    later(() => { toast.hidden = true; }, 4200);
  };
  for (const trigger of triggers) trigger.addEventListener('click', start);

  document.querySelector('#sim-report')!.addEventListener('click', () => {
    const chips = [location.pathname || '/', `${innerWidth}×${innerHeight}`, '1 console error', 'masked snapshot'].map(label => {
      const chip = document.createElement('span');
      chip.textContent = label;
      return chip;
    });
    context.replaceChildren(...chips);
    simStatus.textContent = '';
    send.disabled = close.disabled = false;
    send.textContent = 'Send report';
    toast.hidden = true;
    dialog.showModal();
  });
  document.querySelector('#sim-dismiss')!.addEventListener('click', () => {
    clearTimers();
    pill.hidden = toast.hidden = true;
    status.textContent = 'Dismissed. On your site it stays hidden for the rest of the visit.';
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (send.disabled) event.preventDefault(); });
  simForm.addEventListener('submit', event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = close.disabled = true;
    send.textContent = 'Sending…';
    later(() => {
      send.textContent = '✓ Sent';
      simStatus.textContent = "Report sent! We'll resolve this ASAP.";
      later(() => {
        dialog.close();
        pill.hidden = true;
        status.textContent = 'The popup hid itself after sending, exactly as your visitors will see it. Nothing was sent anywhere.';
      }, 2200);
    }, 700);
  });
}
