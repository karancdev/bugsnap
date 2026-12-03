import { categories, type Category } from '../shared/model.js';
import { markdown } from './markdown.js';

const form = document.querySelector<HTMLFormElement>('#demo-form')!;
const note = document.querySelector<HTMLTextAreaElement>('#demo-note')!;
const output = document.querySelector<HTMLElement>('#demo-output')!;
const copyReport = document.querySelector<HTMLButtonElement>('#copy-demo')!;
const announcement = document.querySelector<HTMLElement>('#demo-status')!;
const snippet = document.querySelector<HTMLElement>('#install-snippet')!;
const snippetStatus = document.querySelector<HTMLElement>('#snippet-status')!;
const copyInstall = document.querySelector<HTMLButtonElement>('#copy-install')!;
const tabInbox = document.querySelector<HTMLButtonElement>('#tab-inbox');
const tabMd = document.querySelector<HTMLButtonElement>('#tab-md');
const panelInbox = document.querySelector<HTMLElement>('#panel-inbox');
const panelMd = document.querySelector<HTMLElement>('#panel-md');
const mockMdCode = document.querySelector<HTMLElement>('#mock-md-code');
const copyMockMd = document.querySelector<HTMLButtonElement>('#copy-mock-md');
const mockCopyStatus = document.querySelector<HTMLElement>('#mock-copy-status');

if (snippet.textContent?.includes('__BUGSNAP_ORIGIN__')) {
  snippet.textContent = `<script src="${location.origin}/widget.js" data-project-key="YOUR_PROJECT_KEY" defer></script>`;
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
copyMockMd?.addEventListener('click', () => {
  if (mockMdCode && mockCopyStatus) {
    void copy(mockMdCode.textContent ?? '', mockCopyStatus, 'Example Markdown copied to clipboard.', copyMockMd);
  }
});
