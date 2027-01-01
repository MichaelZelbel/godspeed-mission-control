// Reading commit messages for journal evidence should never open a sign-in window.
export function gitEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (/^(GIT_TERMINAL_PROMPT|GCM_INTERACTIVE)$/i.test(key)) delete env[key];
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" };
}
