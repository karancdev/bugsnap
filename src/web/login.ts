type Mode = 'signup' | 'signin' | 'forgot' | 'reset';
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = get<HTMLFormElement>('account-form');
const ownerForm = get<HTMLFormElement>('owner-form');
const forgotForm = get<HTMLFormElement>('forgot-form');
const resetForm = get<HTMLFormElement>('reset-form');
const submit = get<HTMLButtonElement>('account-submit');
const password = form.querySelector<HTMLInputElement>('input[name=password]')!;
const age = form.querySelector<HTMLInputElement>('input[name=ageConfirmed]')!;
const toggles = { signup: get<HTMLButtonElement>('mode-signup'), signin: get<HTMLButtonElement>('mode-signin') };
const copy: Record<Mode, [title: string, intro: string, doc: string]> = {
  signup: ['Create your account', 'Start free. Add the widget to your app in two minutes.', 'Sign up'],
  signin: ['Welcome back', 'Sign in to open your BugSnap inbox.', 'Sign in'],
  forgot: ['Reset your password', 'Enter your account email and we will send you a reset link.', 'Forgot password'],
  reset: ['Choose a new password', 'Enter a new password for your BugSnap account.', 'Reset password'],
};

const githubErrors: Record<string, string> = {
  github_denied: 'GitHub sign-in was cancelled. Try again or use email.',
  github_failed: 'GitHub sign-in did not finish. Try again or use email.',
  github_unavailable: 'GitHub sign-in is not available right now. Use email instead.',
  github_age: 'To create an account, confirm you are at least 13 years old, then continue with GitHub.',
};
let githubEnabled = false;
let resetToken = '';
let mode: Mode = location.pathname === '/signup' ? 'signup' : 'signin';
if (location.pathname === '/reset-password') {
  mode = 'reset';
  resetToken = new URLSearchParams(location.search).get('token') ?? '';
  // Keep the token out of history and referrers once it has been read.
  history.replaceState(null, '', '/reset-password');
}

function clearStatus(target: HTMLFormElement) {
  const status = target.querySelector('[role=status]')!;
  status.textContent = '';
  status.classList.remove('is-error');
}

function setMode(next: Mode, updateUrl = true) {
  mode = next;
  const account = next === 'signup' || next === 'signin';
  const signup = next === 'signup';
  for (const [name, node] of Object.entries(toggles)) node.setAttribute('aria-pressed', String(name === next));
  const [title, intro, doc] = copy[next];
  get('login-title').textContent = title;
  get('login-intro').textContent = intro;
  document.title = `${doc} | BugSnap`;
  form.hidden = !account;
  forgotForm.hidden = next !== 'forgot';
  resetForm.hidden = next !== 'reset';
  get('reset-done').hidden = true;
  get('auth-toggle').hidden = get('owner-key').hidden = !account;
  get('oauth').hidden = !account || !githubEnabled;
  get('forgot-row').hidden = next !== 'signin';
  get('back-to-signin').hidden = account;
  submit.textContent = signup ? 'Create free account' : 'Sign in';
  password.autocomplete = signup ? 'new-password' : 'current-password';
  password.minLength = signup ? 6 : 0;
  get('password-hint').hidden = get('signup-note').hidden = get('age-row').hidden = get('oauth-age').hidden = !signup;
  age.required = signup;
  for (const target of [form, forgotForm, resetForm]) clearStatus(target);
  if (next === 'reset' && !resetToken) {
    const status = resetForm.querySelector('[role=status]')!;
    status.textContent = 'This reset link is invalid. Request a new one.';
    status.classList.add('is-error');
  }
  if (updateUrl && location.pathname !== '/dashboard') history.replaceState(null, '', signup ? '/signup' : '/login');
}

async function post(target: HTMLFormElement, path: string, data: Record<string, unknown>, pending: string, fallback: string) {
  const status = target.querySelector('[role=status]')!;
  const button = target.querySelector('button')!;
  button.disabled = true;
  status.classList.remove('is-error');
  status.textContent = pending;
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const payload = await response.json().catch(() => ({})) as { error?: string; message?: string };
    if (response.ok) return payload;
    status.textContent = response.status === 429 ? 'Too many attempts. Try again shortly.' : payload.error ?? fallback;
  } catch {
    status.textContent = 'Could not connect. Try again.';
  } finally {
    button.disabled = false;
  }
  status.classList.add('is-error');
  return undefined;
}

async function signIn(target: HTMLFormElement, path: string, data: Record<string, unknown>, fallback: string) {
  const pending = mode === 'signup' && target === form ? 'Creating your account…' : 'Signing in…';
  if (await post(target, path, data, pending, fallback)) location.replace('/dashboard');
}

// A new GitHub account needs the same 13+ confirmation as email sign-up; returning users in Sign in mode skip it.
get<HTMLAnchorElement>('github-login').onclick = event => {
  const link = event.currentTarget as HTMLAnchorElement;
  const url = new URL(link.href);
  url.searchParams.delete('ageConfirmed');
  if (mode === 'signup' && !age.checked) {
    event.preventDefault();
    age.reportValidity();
    return;
  }
  if (mode === 'signup') url.searchParams.set('ageConfirmed', '1');
  link.href = url.pathname + url.search;
};
toggles.signup.onclick = () => setMode('signup');
toggles.signin.onclick = () => setMode('signin');
get('show-forgot').onclick = () => setMode('forgot', false);
get('show-signin').onclick = () => setMode('signin');
form.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(form);
  void signIn(form, mode === 'signup' ? '/api/auth/register' : '/api/auth/login',
    { email: values.get('email'), password: values.get('password'), ...(mode === 'signup' && { ageConfirmed: age.checked }) },
    'Could not sign in with those details.');
};
ownerForm.onsubmit = event => {
  event.preventDefault();
  void signIn(ownerForm, '/api/session', { password: new FormData(ownerForm).get('password') }, 'Could not sign in with that owner key.');
};
forgotForm.onsubmit = async event => {
  event.preventDefault();
  const payload = await post(forgotForm, '/api/auth/forgot-password', { email: new FormData(forgotForm).get('email') },
    'Sending reset link…', 'Could not send a reset link.');
  if (payload) forgotForm.querySelector('[role=status]')!.textContent = payload.message ?? 'Check your email for a reset link.';
};
resetForm.onsubmit = async event => {
  event.preventDefault();
  const payload = await post(resetForm, '/api/auth/reset-password',
    { token: resetToken, newPassword: new FormData(resetForm).get('newPassword') }, 'Saving…', 'Could not reset your password.');
  if (!payload) return;
  resetForm.hidden = true;
  get('back-to-signin').hidden = true;
  get('reset-done').hidden = false;
};
const authError = new URLSearchParams(location.search).get('error') ?? '';
setMode(mode, false);
if (githubErrors[authError]) {
  const status = form.querySelector('[role=status]')!;
  status.textContent = githubErrors[authError];
  status.classList.add('is-error');
  history.replaceState(null, '', location.pathname);
}
fetch('/api/auth/providers').then(response => response.ok ? response.json() : {}).then((providers: { github?: boolean }) => {
  githubEnabled = providers.github === true;
  get('oauth').hidden = !githubEnabled || form.hidden;
}).catch(() => {});
export {};
