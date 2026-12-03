export type TriggerMode = 'floating' | 'on-error' | 'custom';
export type TriggerView = 'button' | 'popup' | 'hidden';

export function triggerMode(value: string | undefined): TriggerMode {
  return value === 'on-error' || value === 'custom' ? value : 'floating';
}

type TriggerState = { errored: boolean; dismissed: boolean; submitted: boolean };

/** A rage click brings a dismissed popup back, since the visitor is clearly stuck; a sent report still hides it. */
export function noteError(state: TriggerState, rage: boolean) {
  state.errored = true;
  if (rage) state.dismissed = false;
}

export function triggerView(mode: TriggerMode, state: { errored: boolean; dismissed: boolean; submitted: boolean }): TriggerView {
  if (state.submitted || mode === 'custom') return 'hidden';
  if (mode === 'floating') return 'button';
  return state.errored && !state.dismissed ? 'popup' : 'hidden';
}
