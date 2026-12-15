export function appEnvironment(profile, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TKN_')));
  if (profile) env.TKN_PROFILE_DIR = profile;
  if (process.platform === 'win32' && !env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) {
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
      '--disable-background-networking --disable-component-update --disable-domain-reliability --disable-sync --metrics-recording-only --no-pings --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1"';
  }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined && v !== null) env[k] = String(v);
  }
  return env;
}
