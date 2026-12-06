import { aiPrompt, countLabel, redactCategories, redactLog, redactStyles, sampleDirtyLog, summarize, type RedactCategory, type RedactStyle } from '../shared/log-redactor.js';

const form = document.querySelector<HTMLFormElement>('#redact-form')!;
const input = document.querySelector<HTMLTextAreaElement>('#redact-input')!;
const output = document.querySelector<HTMLElement>('#redact-output')!;
const summary = document.querySelector<HTMLElement>('#redact-summary')!;
const badges = document.querySelector<HTMLElement>('#redact-badges')!;
const copy = document.querySelector<HTMLButtonElement>('#redact-copy')!;
const copyPrompt = document.querySelector<HTMLButtonElement>('#redact-copy-prompt')!;
const open = document.querySelector<HTMLAnchorElement>('#redact-open')!;
const sample = document.querySelector<HTMLButtonElement>('#redact-sample')!;
const clear = document.querySelector<HTMLButtonElement>('#redact-clear')!;
const status = document.querySelector<HTMLElement>('#redact-status')!;

function current() {
  const data = new FormData(form);
  const categories = data.getAll('category').filter((value): value is RedactCategory => redactCategories.includes(value as RedactCategory));
  const style = redactStyles.includes(data.get('style') as RedactStyle) ? data.get('style') as RedactStyle : 'redacted';
  return redactLog(input.value, { categories, style });
}

function render() {
  const result = current();
  const hasInput = input.value.trim().length > 0;
  output.textContent = hasInput ? result.text : '';
  output.dataset.empty = String(!hasInput);
  summary.textContent = hasInput ? summarize(result.counts) : 'Paste a log to see what gets scrubbed — 0 bytes sent to server';
  badges.replaceChildren(...redactCategories.filter(category => result.counts[category] > 0).map(category =>
    Object.assign(document.createElement('span'), { className: 'redact-badge', textContent: countLabel(category, result.counts[category]) })));
  for (const button of [copy, copyPrompt]) button.disabled = !hasInput;
  open.setAttribute('aria-disabled', String(!hasInput));
}

function say(message: string) {
  status.textContent = message;
  window.setTimeout(() => { if (status.textContent === message) status.textContent = ''; }, 2500);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API is unavailable on some http or embedded contexts; fall back to a selection copy.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

form.addEventListener('input', render);
form.addEventListener('change', render);
form.addEventListener('submit', event => event.preventDefault());

sample.addEventListener('click', () => {
  input.value = sampleDirtyLog;
  render();
  say('Sample loaded. Every secret in it is fake.');
});

clear.addEventListener('click', () => {
  input.value = '';
  render();
  input.focus();
  say('Cleared.');
});

copy.addEventListener('click', async () => {
  say(await copyText(current().text) ? 'Clean log copied.' : 'Copy failed. Select the output and copy it manually.');
});

copyPrompt.addEventListener('click', async () => {
  say(await copyText(aiPrompt(current().text)) ? 'AI prompt with the clean log copied.' : 'Copy failed. Select the output and copy it manually.');
});

open.addEventListener('click', event => {
  if (!input.value.trim()) { event.preventDefault(); say('Paste a log first.'); return; }
  try {
    // Session storage hands the cleaned log to the prompt generator without any network request.
    sessionStorage.setItem('bugsnap:clean-log', current().text.slice(0, 12000));
  } catch {
    // Storage can be blocked; the generator still opens, just without the log prefilled.
  }
});

render();
