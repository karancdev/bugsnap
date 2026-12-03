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

const originSnippets = [snippet, document.querySelector<HTMLElement>('#funnel-snippet')];
for (const node of originSnippets) {
  if (!node) continue;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text.nodeValue?.includes('__BUGSNAP_ORIGIN__')) text.nodeValue = text.nodeValue.replaceAll('__BUGSNAP_ORIGIN__', location.origin);
  }
}

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
document.querySelectorAll<HTMLElement>('#funnel .player').forEach(setupPlayer);

// Each card is its own carousel: timer, progress bar, caption and controls never touch the other card.
function setupPlayer(root: HTMLElement) {
  const frames = [...root.querySelectorAll<HTMLElement>('.frame')];
  const caps = [...root.querySelectorAll<HTMLElement>('.frame-caption')];
  const capsBox = root.querySelector<HTMLElement>('.player-caps')!;
  const capHtml = caps.map(cap => cap.innerHTML);
  const count = root.querySelector<HTMLElement>('.player-count')!;
  const url = root.querySelector<HTMLElement>('[data-url]');
  const bar = root.querySelector<HTMLElement>('.player-progress i')!;
  const play = root.querySelector<HTMLButtonElement>('[data-act=play]')!;
  const playLabel = play.querySelector<HTMLElement>('.play-label')!;
  const side = root.classList.contains('panel-visitor') ? 'Visitor side' : 'Your side';
  let index = 0;
  let playing = !reduceMotion;
  let visible = !('IntersectionObserver' in window);
  let timer: number | undefined;

  const stepMs = (i: number) => {
    const sec = Number.parseFloat(frames[i]?.dataset.dur ?? '');
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 4000;
  };
  const clearTimer = () => {
    if (timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
  };
  const restartBeat = () => {
    const frame = frames[index]!;
    frame.classList.remove('is-active');
    bar.style.animation = 'none';
    void frame.offsetWidth;
    frame.classList.add('is-active');
    bar.style.animation = '';
  };

  // Point the demo cursor at its targets using layout offsets, which ignore the entrance transforms still running.
  function aim() {
    const frame = frames[index]!;
    const cursor = frame.querySelector<HTMLElement>('.demo-cursor');
    if (!cursor) return;
    for (const n of ['1', '2']) {
      const target = frame.querySelector<HTMLElement>(cursor.dataset[`t${n}`] ?? '');
      if (!target) continue;
      let x = target.offsetWidth / 2;
      let y = target.offsetHeight / 2;
      for (let node: HTMLElement | null = target; node && node !== frame; node = node.offsetParent as HTMLElement | null) {
        x += node.offsetLeft;
        y += node.offsetTop;
      }
      cursor.style.setProperty(`--x${n}`, `${Math.round(x)}px`);
      cursor.style.setProperty(`--y${n}`, `${Math.round(y)}px`);
    }
  }

  function schedule() {
    clearTimer();
    if (!playing || !visible) return;
    timer = window.setTimeout(() => {
      if (playing && visible) show(index + 1);
    }, stepMs(index));
  }

  function sync() {
    const running = playing && visible;
    root.classList.toggle('is-stopped', !playing);
    root.classList.toggle('is-running', running);
    play.setAttribute('aria-pressed', String(playing));
    play.setAttribute('aria-label', playing ? `${side} auto-play on. Pause` : `${side} manual mode. Resume auto-play`);
    playLabel.textContent = playing ? 'Auto-play' : 'Manual';
    capsBox.setAttribute('aria-live', playing ? 'off' : 'polite');
    if (running) schedule();
    else clearTimer();
  }

  function show(next: number) {
    index = (next + frames.length) % frames.length;
    frames.forEach((frame, i) => {
      frame.inert = i !== index;
      if (i !== index) frame.classList.remove('is-active');
    });
    caps.forEach((cap, i) => {
      cap.classList.toggle('is-on', i === index);
      if (i === index) cap.innerHTML = capHtml[i]!;
    });
    count.textContent = `${index + 1} / ${frames.length}`;
    root.style.setProperty('--dur', `${stepMs(index)}ms`);
    if (url && frames[index]!.dataset.url) url.textContent = frames[index]!.dataset.url!;
    aim();
    restartBeat();
    schedule();
  }

  const takeControl = (next: number) => { playing = false; sync(); show(next); };
  root.querySelector('[data-act=prev]')!.addEventListener('click', () => takeControl(index - 1));
  root.querySelector('[data-act=next]')!.addEventListener('click', () => takeControl(index + 1));
  play.addEventListener('click', () => {
    playing = !playing;
    if (playing) restartBeat();
    sync();
  });
  let aimFrame = 0;
  const reaim = () => { cancelAnimationFrame(aimFrame); aimFrame = requestAnimationFrame(aim); };
  addEventListener('resize', reaim);
  addEventListener('load', reaim);
  if (!visible) {
    new IntersectionObserver(entries => {
      const nextVisible = entries.some(entry => entry.isIntersecting);
      if (nextVisible === visible) return;
      visible = nextVisible;
      if (visible && playing) restartBeat();
      sync();
    }, { threshold: 0.1 }).observe(root);
  }
  show(0);
  sync();
}
const funnelSnippet = document.querySelector<HTMLElement>('#funnel-snippet');
const funnelPrompt = document.querySelector<HTMLElement>('#funnel-prompt');
const funnelCopy = document.querySelector<HTMLButtonElement>('#funnel-copy');
const funnelMd = document.querySelector<HTMLElement>('#funnel-md');
const funnelMdCopy = document.querySelector<HTMLButtonElement>('#funnel-md-copy');
// Copy feedback replaces the owner card's visible caption; the next step restores it.
const ownerCaption = () => document.querySelector<HTMLElement>('#funnel .panel-owner .frame-caption.is-on')!;
if (funnelSnippet && funnelCopy) {
  const prompt = () => `${funnelPrompt?.textContent?.trim() ?? ''}\n\n${funnelSnippet.textContent?.trim() ?? ''}`;
  funnelCopy.onclick = () => void copy(prompt(), ownerCaption(), 'AI prompt copied. Paste it into Cursor, Claude, Droid or Lovable.', funnelCopy);
}
if (funnelMd && funnelMdCopy) {
  funnelMdCopy.onclick = () => void copy(funnelMd.textContent ?? '', ownerCaption(), 'Example Markdown copied.', funnelMdCopy);
}

const simulate = document.querySelector<HTMLButtonElement>('#simulate-bug');
if (simulate) setupSimulation(simulate);

function setupSimulation(trigger: HTMLButtonElement) {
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

  trigger.addEventListener('click', () => {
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
  });

  document.querySelector('#sim-report')!.addEventListener('click', () => {
    const chips = [location.pathname || '/', `${innerWidth}×${innerHeight}`, '1 console error', 'snapshot'].map(label => {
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
