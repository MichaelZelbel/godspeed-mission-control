// A title another party wrote (an add-on's page.json) shown as one short line of plain text:
// no markup characters, no control or direction characters, bounded length (#1735).
// The notebook (server and screen) both read it through here.
export const TITLE_LIMIT = 80;
const hidden = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]/gu;
export function plainTitle(value, fallback = '') {
  const text = typeof value === 'string'
    ? value.replace(hidden, ' ').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
    : '';
  const chars = [...text];
  const bounded = chars.length > TITLE_LIMIT ? chars.slice(0, TITLE_LIMIT - 1).join('').trimEnd() + '\u2026' : text;
  return bounded || fallback;
}
