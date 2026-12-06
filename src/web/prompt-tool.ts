import { buildPrompt, describeEnvironment, promptFilename, promptFormats, type PromptFormat } from '../shared/bug-prompt.js';

const form = document.querySelector<HTMLFormElement>('#prompt-form')!;
const output = document.querySelector<HTMLElement>('#prompt-output')!;
const copy = document.querySelector<HTMLButtonElement>('#prompt-copy')!;
const download = document.querySelector<HTMLButtonElement>('#prompt-download')!;
const detect = document.querySelector<HTMLButtonElement>('#prompt-detect')!;
const environment = document.querySelector<HTMLInputElement>('#prompt-env')!;
const status = document.querySelector<HTMLElement>('#prompt-status')!;
const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? '';

function current() {
  const value = new FormData(form).get('format');
  const format: PromptFormat = promptFormats.includes(value as PromptFormat) ? value as PromptFormat : 'claude';
  return buildPrompt(format, {
    summary: field('summary'), url: field('url'), steps: field('steps'), expected: field('expected'),
    actual: field('actual'), errors: field('errors'), environment: field('environment'),
  });
}

function render() {
  output.textContent = current();
  const ready = field('summary').trim().length > 0;
  copy.disabled = !ready;
  download.disabled = !ready;
}

function say(message: string) {
  status.textContent = message;
  window.setTimeout(() => { if (status.textContent === message) status.textContent = ''; }, 2500);
}

form.addEventListener('input', render);
form.addEventListener('change', render);
form.addEventListener('submit', event => event.preventDefault());
form.addEventListener('reset', () => window.setTimeout(() => { render(); say('Cleared.'); }));

detect.addEventListener('click', () => {
  environment.value = describeEnvironment(navigator.userAgent, window.innerWidth, window.innerHeight);
  render();
  say('Browser and viewport filled in. Nothing left this page.');
});

copy.addEventListener('click', async () => {
  const text = current();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API is unavailable on some http or embedded contexts; fall back to a selection copy.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) { say('Copy failed. Select the preview and copy it manually.'); return; }
  }
  copy.textContent = 'Copied!';
  say('Markdown prompt copied.');
  window.setTimeout(() => { copy.textContent = 'Copy Markdown prompt'; }, 1800);
});

download.addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([current()], { type: 'text/markdown;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: promptFilename(field('summary')) });
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  say('Downloaded .md file.');
});

try {
  const handoff = sessionStorage.getItem('bugsnap:clean-log');
  if (handoff) {
    sessionStorage.removeItem('bugsnap:clean-log');
    const errors = form.elements.namedItem('errors') as HTMLTextAreaElement | null;
    if (errors && !errors.value) { errors.value = handoff; say('Cleaned log added from the log privacy redactor.'); }
  }
} catch {
  // Storage can be blocked; the generator works without the handoff.
}

render();
