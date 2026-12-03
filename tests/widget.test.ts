import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiPrompt, embedSnippet, triggerModes } from '../src/shared/embed.js';
import { captureErrors } from '../src/widget/errors.js';
import { triggerMode, triggerView } from '../src/widget/trigger.js';

const base = '<script src="https://bugsnap.example/widget.js" data-project-key="bs_demo" defer></script>';
const fresh = { errored: false, dismissed: false, submitted: false };

describe('widget trigger modes', () => {
  it('defaults to floating for missing or unknown data-trigger values', () => {
    expect(triggerMode(undefined)).toBe('floating');
    expect(triggerMode('')).toBe('floating');
    expect(triggerMode('sideways')).toBe('floating');
    expect(triggerMode('on-error')).toBe('on-error');
    expect(triggerMode('custom')).toBe('custom');
  });

  it('always shows the floating button until a report is sent', () => {
    expect(triggerView('floating', fresh)).toBe('button');
    expect(triggerView('floating', { ...fresh, errored: true })).toBe('button');
    expect(triggerView('floating', { ...fresh, submitted: true })).toBe('hidden');
  });

  it('hides on-error until an error, then shows the popup until dismissed or sent', () => {
    expect(triggerView('on-error', fresh)).toBe('hidden');
    expect(triggerView('on-error', { ...fresh, errored: true })).toBe('popup');
    expect(triggerView('on-error', { ...fresh, errored: true, dismissed: true })).toBe('hidden');
    expect(triggerView('on-error', { ...fresh, errored: true, submitted: true })).toBe('hidden');
  });

  it('never shows a built-in trigger in custom mode', () => {
    for (const errored of [false, true]) expect(triggerView('custom', { ...fresh, errored })).toBe('hidden');
  });
});

describe('embed snippets', () => {
  it('adds data-trigger for each dashboard mode and a page button for custom', () => {
    expect(triggerModes.map(entry => entry.mode)).toEqual(['on-error', 'custom', 'floating']);
    expect(embedSnippet(base, 'on-error')).toBe(base.replace(' defer>', ' data-trigger="on-error" defer>'));
    expect(embedSnippet(base, 'floating')).toBe(base.replace(' defer>', ' data-trigger="floating" defer>'));
    expect(embedSnippet(base, 'custom')).toBe(`${base.replace(' defer>', ' data-trigger="custom" defer>')}\n<button data-bugsnap-open>Report a bug</button>`);
  });

  it('wraps the chosen snippet in a ready-to-paste AI prompt for each mode', () => {
    const onError = embedSnippet(base, 'on-error');
    expect(aiPrompt(onError, 'on-error')).toBe(`Add this BugSnap script to my website's main HTML/layout file before </body> so it pops up only when a bug happens:\n\n${onError}`);
    for (const { mode } of triggerModes) {
      const prompt = aiPrompt(embedSnippet(base, mode), mode);
      expect(prompt.startsWith("Add this BugSnap script to my website's main HTML/layout file before </body>")).toBe(true);
      expect(prompt.endsWith(`\n\n${embedSnippet(base, mode)}`)).toBe(true);
      expect(prompt).toContain(`data-trigger="${mode}"`);
    }
    expect(aiPrompt(embedSnippet(base, 'custom'), 'custom')).toContain('data-bugsnap-open');
    expect(aiPrompt(embedSnippet(base, 'floating'), 'floating')).toContain('in the corner');
  });
});

describe('error capture', () => {
  const original = console.error;
  afterEach(() => { console.error = original; vi.unstubAllGlobals(); });

  it('notifies on console errors, window errors, and unhandled rejections', () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    vi.stubGlobal('window', { addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } });
    console.error = () => {};
    const onError = vi.fn();
    const buffer = captureErrors(onError);
    console.error(new Error('boom'));
    listeners.error!({ message: 'Script error' });
    listeners.unhandledrejection!({ reason: 'nope' });
    expect(onError).toHaveBeenCalledTimes(3);
    expect(buffer.read()).toEqual(['Error: boom', 'Script error', 'Unhandled rejection: nope']);
  });

  it('keeps recording when the error callback throws', () => {
    vi.stubGlobal('window', { addEventListener() {} });
    console.error = () => {};
    const buffer = captureErrors(() => { throw new Error('ui broke'); });
    expect(() => console.error('first')).not.toThrow();
    expect(buffer.read()).toEqual(['first']);
  });
});
