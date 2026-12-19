// Compare answers within a field without conflating punctuation, accents,
// quantities, or case-sensitive URL paths. Keep the original value for display.
export function factAnswerKey(value) {
  const text = String(value ?? '').normalize('NFC').trim();
  return /https?:\/\//i.test(text) ? text : text.toLowerCase();
}

/** @param {{value?: unknown, object_type?: string | null, object_id?: string | null}} row */
export function factRecordAnswerKey(row) {
  return JSON.stringify([factAnswerKey(row.value), row.object_type ?? null, row.object_id ?? null]);
}

/**
 * @template T
 * @param {T[]} rows
 * @param {(row: T) => string} key
 * @returns {T[][]}
 */
export function bucketAnswers(rows, key) {
  const buckets = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push(row);
  }
  return [...buckets.values()];
}
