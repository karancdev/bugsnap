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

const funnel = document.querySelector<HTMLElement>('#funnel');
if (funnel) setupFunnel(funnel);

function setupFunnel(root: HTMLElement) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role=tab]')];
  const beats = tabs.map((_, i) => [...root.querySelectorAll<HTMLElement>(`.frame[data-beat="${i + 1}"]`)]);
  const duo = root.querySelector<HTMLElement>('#funnel-duo')!;
  const panels = { visitor: root.querySelector<HTMLElement>('.panel-visitor')!, owner: root.querySelector<HTMLElement>('.panel-owner')! };
  const caption = root.querySelector<HTMLElement>('#funnel-caption')!;
  const url = root.querySelector<HTMLElement>('#stage-url')!;
  const play = root.querySelector<HTMLButtonElement>('#funnel-play')!;
  const playLabel = play.querySelector<HTMLElement>('.play-label')!;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let index = 0;
  let playing = !reduceMotion;
  let visible = !('IntersectionObserver' in window);
  let timer: number | undefined;

  const stepMs = (i: number) => {
    const raw = tabs[i]?.style.getPropertyValue('--dur') || '3.6s';
    const sec = Number.parseFloat(raw);
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 3600;
  };
  const clearTimer = () => {
    if (timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
  };
  const restart = (node: Element, className: string) => {
    node.classList.remove(className);
    void (node as HTMLElement).offsetWidth;
    node.classList.add(className);
  };
  const restartBar = () => {
    const bar = tabs[index]!.querySelector('.fs-bar i') as HTMLElement;
    bar.style.animation = 'none';
    void bar.offsetWidth;
    bar.style.animation = '';
  };
  const restartBeat = () => beats[index]!.forEach(frame => restart(frame, 'is-active'));

  // Point each demo cursor at its targets using layout offsets, which ignore the entrance transforms still running.
  function aim(frames: HTMLElement[]) {
    for (const frame of frames) {
      const cursor = frame.querySelector<HTMLElement>('.demo-cursor');
      if (!cursor) continue;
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
    play.setAttribute('aria-label', playing ? 'Auto-play on. Pause walkthrough' : 'Manual mode. Resume auto-play');
    playLabel.textContent = playing ? 'Auto-play' : 'Manual';
    if (running) schedule();
    else clearTimer();
  }

  function show(next: number, focus = false) {
    index = (next + tabs.length) % tabs.length;
    tabs.forEach((tab, i) => {
      const active = i === index;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle('is-done', i < index);
      for (const frame of beats[i]!) {
        frame.inert = !active;
        if (!active) frame.classList.remove('is-active');
      }
    });
    const tab = tabs[index]!;
    aim(beats[index]!);
    restartBeat();
    restartBar();
    duo.setAttribute('aria-labelledby', tab.id);
    panels.visitor.classList.toggle('is-lead', tab.dataset.side === 'visitor');
    panels.owner.classList.toggle('is-lead', tab.dataset.side !== 'visitor');
    url.textContent = tab.dataset.ourl ?? '';
    const lead = document.createElement('b');
    lead.textContent = tab.dataset.lead ?? '';
    caption.replaceChildren(lead, tab.dataset.caption ?? '');
    if (focus) tab.focus();
    schedule();
  }

  const takeControl = (next: number, focus = false) => { playing = false; sync(); show(next, focus); };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => takeControl(i));
  });
  root.querySelector('[role=tablist]')!.addEventListener('keydown', event => {
    const key = (event as KeyboardEvent).key;
    const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
    if (key === 'Home' || key === 'End') { event.preventDefault(); takeControl(key === 'Home' ? 0 : tabs.length - 1, true); }
    else if (step) { event.preventDefault(); takeControl(index + step, true); }
  });
  root.querySelector('#funnel-prev')!.addEventListener('click', () => takeControl(index - 1));
  root.querySelector('#funnel-next')!.addEventListener('click', () => takeControl(index + 1));
  play.addEventListener('click', () => {
    playing = !playing;
    if (playing) {
      restartBeat();
      restartBar();
    }
    sync();
  });
  let aimFrame = 0;
  const reaim = () => { cancelAnimationFrame(aimFrame); aimFrame = requestAnimationFrame(() => aim(beats[index]!)); };
  addEventListener('resize', reaim);
  addEventListener('load', reaim);
  if (!visible) {
    new IntersectionObserver(entries => {
      const nextVisible = entries.some(entry => entry.isIntersecting);
      if (nextVisible === visible) return;
      visible = nextVisible;
      if (visible && playing) {
        restartBeat();
        restartBar();
      }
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
const funnelCaption = document.querySelector<HTMLElement>('#funnel-caption');
if (funnelSnippet && funnelCopy && funnelCaption) {
  const prompt = () => `${funnelPrompt?.textContent?.trim() ?? ''}\n\n${funnelSnippet.textContent?.trim() ?? ''}`;
  funnelCopy.onclick = () => void copy(prompt(), funnelCaption, 'AI prompt copied. Paste it into Cursor, Claude, Droid or Lovable.', funnelCopy);
}
if (funnelMd && funnelMdCopy && funnelCaption) {
  funnelMdCopy.onclick = () => void copy(funnelMd.textContent ?? '', funnelCaption, 'Example Markdown copied.', funnelMdCopy);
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
