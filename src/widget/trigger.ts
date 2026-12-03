export type TriggerMode = 'floating' | 'on-error' | 'custom';
export type TriggerView = 'button' | 'popup' | 'hidden';

export function triggerMode(value: string | undefined): TriggerMode {
  return value === 'on-error' || value === 'custom' ? value : 'floating';
}

export function triggerView(mode: TriggerMode, state: { errored: boolean; dismissed: boolean; submitted: boolean }): TriggerView {
  if (state.submitted || mode === 'custom') return 'hidden';
  if (mode === 'floating') return 'button';
  return state.errored && !state.dismissed ? 'popup' : 'hidden';
}
