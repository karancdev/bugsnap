const form = document.querySelector('form')!;
const status = form.querySelector('[role=status]')!;
const button = form.querySelector('button')!;
form.onsubmit = async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = 'Signing in…';
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: new FormData(form).get('password') }),
    });
    if (response.ok) location.replace('/dashboard');
    else status.textContent = response.status === 429 ? 'Too many attempts. Try again shortly.' : 'Could not sign in with that password.';
  } catch { status.textContent = 'Could not connect. Try again.'; }
  finally { button.disabled = false; }
};
export {};
