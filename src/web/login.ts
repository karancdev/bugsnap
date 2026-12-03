type Mode = 'signup' | 'signin';
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = get<HTMLFormElement>('account-form');
const ownerForm = get<HTMLFormElement>('owner-form');
const submit = get<HTMLButtonElement>('account-submit');
const password = form.querySelector<HTMLInputElement>('input[name=password]')!;
const toggles: Record<Mode, HTMLButtonElement> = { signup: get('mode-signup'), signin: get('mode-signin') };
let mode: Mode = location.pathname === '/signup' ? 'signup' : 'signin';

function setMode(next: Mode, updateUrl = true) {
  mode = next;
  const signup = next === 'signup';
  for (const [name, node] of Object.entries(toggles)) node.setAttribute('aria-pressed', String(name === next));
  get('login-title').textContent = signup ? 'Create your account' : 'Welcome back';
  get('login-intro').textContent = signup ? 'Start free. Add the widget to your app in two minutes.' : 'Sign in to open your BugSnap inbox.';
  submit.textContent = signup ? 'Create free account' : 'Sign in';
  password.autocomplete = signup ? 'new-password' : 'current-password';
  password.minLength = signup ? 10 : 0;
  get('password-hint').hidden = get('signup-note').hidden = !signup;
  document.title = `${signup ? 'Sign up' : 'Sign in'} | BugSnap`;
  const status = form.querySelector('[role=status]')!;
  status.textContent = '';
  status.classList.remove('is-error');
  if (updateUrl && location.pathname !== '/dashboard') history.replaceState(null, '', signup ? '/signup' : '/login');
}

async function send(target: HTMLFormElement, path: string, data: Record<string, unknown>, fallback: string) {
  const status = target.querySelector('[role=status]')!;
  const button = target.querySelector('button')!;
  button.disabled = true;
  status.classList.remove('is-error');
  status.textContent = mode === 'signup' && target === form ? 'Creating your account…' : 'Signing in…';
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (response.ok) return location.replace('/dashboard');
    const payload = await response.json().catch(() => ({})) as { error?: string };
    status.textContent = response.status === 429 ? 'Too many attempts. Try again shortly.' : payload.error ?? fallback;
    status.classList.add('is-error');
  } catch {
    status.textContent = 'Could not connect. Try again.';
    status.classList.add('is-error');
  }
  finally { button.disabled = false; }
}

toggles.signup.onclick = () => setMode('signup');
toggles.signin.onclick = () => setMode('signin');
form.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(form);
  void send(form, mode === 'signup' ? '/api/auth/register' : '/api/auth/login',
    { email: values.get('email'), password: values.get('password') }, 'Could not sign in with those details.');
};
ownerForm.onsubmit = event => {
  event.preventDefault();
  void send(ownerForm, '/api/session', { password: new FormData(ownerForm).get('password') }, 'Could not sign in with that owner key.');
};
setMode(mode, false);
export {};
