// Keys sorted, so the same value compares equal however it was read back.
export const canonical = value => JSON.stringify(value, (key, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(name => [name, v[name]])) : v);
