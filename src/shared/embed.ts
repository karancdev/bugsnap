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
