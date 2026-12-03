import { categories, type Category } from '../shared/model.js';
import { markdown } from './markdown.js';

const form = document.querySelector<HTMLFormElement>('#demo-form')!;
const note = document.querySelector<HTMLTextAreaElement>('#demo-note')!;
const output = document.querySelector<HTMLElement>('#demo-output')!;
const copyReport = document.querySelector<HTMLButtonElement>('#copy-demo')!;
const announcement = document.querySelector<HTMLElement>('#demo-status')!;
const snippet = document.querySelector<HTMLElement>('#install-snippet')!;
const snippetStatus = document.querySelector<HTMLElement>('#snippet-status')!;
snippet.textContent = `<script src="${location.origin}/widget.js" data-project-key="YOUR_PROJECT_KEY" defer></script>`;

form.addEventListener('submit', event => {
  event.preventDefault();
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
      errors: ['[Simulated] TypeError: Cannot read properties of undefined (reading “total”)'],
    },
  });
  copyReport.disabled = false;
  announcement.textContent = 'Markdown report generated.';
});
note.addEventListener('input', () => note.setCustomValidity(''));

async function copy(text: string, message: HTMLElement, success: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.textContent = success;
  } catch {
    message.textContent = 'Clipboard unavailable. Select the text to copy it manually.';
  }
}

copyReport.onclick = () => void copy(output.textContent ?? '', announcement, 'Markdown copied.');
document.querySelector<HTMLButtonElement>('#copy-install')!.onclick =
  () => void copy(snippet.textContent ?? '', snippetStatus, 'Install snippet copied.');
