export function localDemoMode(requested: boolean, publicOrigin: string | undefined): boolean {
  if (!requested) return false;
  if (publicOrigin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(publicOrigin) && URL.canParse(publicOrigin)) return true;
  console.error('BugSnap refused BUGSNAP_DEMO_MODE=true: BUGSNAP_PUBLIC_ORIGIN must be an HTTP localhost or 127.0.0.1 origin. Owner sign-in remains required.');
  return false;
}
