export function appEnvironment(profile, extraEnv = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TKN_')));
  if (profile) env.TKN_PROFILE_DIR = profile;
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined && v !== null) env[k] = String(v);
  }
  return env;
}
