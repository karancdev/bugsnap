import type { TriggerMode } from '../widget/trigger.js';

export const triggerModes: { mode: TriggerMode; label: string; hint: string }[] = [
  { mode: 'on-error', label: 'Popup on error', hint: 'Stays hidden until your page throws an error, then offers a small "Report bug" popup.' },
  { mode: 'custom', label: 'Page button', hint: 'No floating button. Any element with data-bugsnap-open opens the form, or call window.BugSnap.open().' },
  { mode: 'floating', label: 'Floating', hint: 'A "Report Bug" button always sits in the corner of the page.' },
];

export function embedSnippet(base: string, mode: TriggerMode) {
  const tag = base.replace(/(\s+defer)?><\/script>$/, (end) => ` data-trigger="${mode}"${end}`);
  return mode === 'custom' ? `${tag}\n<button data-bugsnap-open>Report a bug</button>` : tag;
}

const promptGoals: Record<TriggerMode, string> = {
  'on-error': ' so it pops up only when a bug happens',
  custom: ' and keep the "Report a bug" button below (or add data-bugsnap-open to an existing link or button instead)',
  floating: ' so a "Report bug" button shows in the corner of every page',
};

export function aiPrompt(snippet: string, mode: TriggerMode) {
  return `Add this BugSnap script to my website's main HTML/layout file before </body>${promptGoals[mode]}:\n\n${snippet}`;
}
