// THE BRIEF'S SHAPE, written by the program (2.0.0-beta.44, ticket 06). The writer answers in data
// (main items, world lines, day lines); this module checks that answer and turns it into the plain
// text of the brief. Pure: no AI, no files, no clock. The same draft and items give the same text.
//
// The program, not the writer, owns every number and every address:
//  - options are numbered on through the whole brief (the first item's 1 to 3, the second's from 4),
//    so one number names one option; a recommendation names an option by its place in its own item
//    (1 is the item's first option) and is printed with the brief's number;
//  - links are numbered [1], [2] in order of first citation and listed at the end; an item without a
//    link shows its sender instead and gets no number;
//  - the writer never writes an address (checkDraft refuses one), so none can be invented.
// Standard: the President's Daily Brief (main point first, sources named, fact apart from judgment,
// options with cost and risk and one recommendation).
//
// Labels come from the brief's language table, given as an object. Keys: happened, means, judgment,
// options, cost, risk, recommendation, option, sources, more (with {n}), quiet, reply. The module
// adds the punctuation around them (a full stop after "What happened"), so a label is a bare word.
import {hasCoverageLine} from './brief-words.mjs';
import {isVerifiedDevelopment} from './brief-publication.mjs';
import {withoutReleaseTiming} from './brief-language.mjs';

export const MAX_MAIN = 3;
export const MIN_OPTIONS = 2;
export const DEFAULT_LIMIT = {words: 1200};
export const ENGLISH_LABELS = {
  happened: 'What happened', means: 'What it means', judgment: 'judgment', options: 'Options', cost: 'Cost', risk: 'Risk',
  recommendation: 'Recommendation', option: 'option', sources: 'Sources', more: 'Not shown here: {n} more from today; ask me and I\'ll tell you.', quiet: 'Quiet',
  reply: 'Answer an option by its number.', background: day => 'Background from ' + day,
  reporting: day => 'Published ' + day + '. Event timing unverified.',
  releaseDate: (day,stamp) => 'Released ' + day + ' ' + new Date(stamp).toISOString().slice(11,16) + ' UTC',
  releaseText: text => withoutReleaseTiming(text)
};

const words = s => (String(s).match(/\S+/g) || []).length;
const measure = (s, limit) => limit && limit.chars != null ? s.length : words(s);
const cap = limit => limit && (limit.chars ?? limit.words) != null ? (limit.chars ?? limit.words) : null;
const str = v => typeof v === 'string' ? v.trim() : '';
// A quiet area's words after its label, which is said once: a writer that began its own text with the label
// too ("Quiet: no material new development") made "Personal AI: Quiet. Quiet: no material new development"
// on a real install (13 December 2026). Only the label itself is taken off, never a word that starts like it.
function quietLine(text, label) {
  const t = str(text), l = str(label);
  const after = l && t.toLocaleLowerCase().startsWith(l.toLocaleLowerCase()) ? t.slice(l.length) : null;
  if (after === null || /^[\p{L}\p{N}]/u.test(after)) return l + '. ' + t;
  const rest = after.replace(/^[\s.:;,!\-\u2013]+/u, '');
  return rest ? l + '. ' + rest.charAt(0).toLocaleUpperCase() + rest.slice(1) : l + '.';
}
const arr = v => Array.isArray(v) ? v : [];
const stop = s => { s = str(s); return !s || /[.!?。！？]$/.test(s) ? s : s + '.'; };
const labelsOf = labels => ({...ENGLISH_LABELS, ...(labels || {})});
const ADDRESS = /\bhttps?\b|www\./i;

// What the writer must fix, one sentence each. [] means the draft can be rendered.
export function checkDraft(draft, {items = [], labels, limit, likelihoods} = {}) {
  const errors = [];
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return ['Answer with the one JSON object asked for: main, world and day.'];
  const known = new Set(arr(items).map(i => String(i?.id)));
  const main = arr(draft.main), world = arr(draft.world), day = arr(draft.day);
  if (main.length > MAX_MAIN) errors.push('Write at most ' + MAX_MAIN + ' main items; you wrote ' + main.length + '. Move the rest to world or day lines.');
  const allowed = arr(likelihoods).map(w => String(w).toLowerCase());
  const checkCites = (where, cites) => { for (const id of arr(cites)) if (!known.has(String(id))) errors.push(where + ' cites "' + id + '", which is not one of the collected items. Cite only ids from the list you were given.'); };
  const texts = [];
  main.forEach((m, k) => {
    const where = 'Main item ' + (k + 1);
    texts.push(m?.headline, m?.happened?.text, m?.means?.text, m?.means?.likelihood, m?.recommend?.why, m?.recommend?.when);
    if (!str(m?.headline)) errors.push(where + ' has no headline.');
    if (!str(m?.happened?.text) || !arr(m?.happened?.cites).length) errors.push(where + ': "happened" must cite at least one collected item by id.');
    checkCites(where + ' ("happened")', m?.happened?.cites);
    const options = arr(m?.options);
    if (options.length < MIN_OPTIONS) errors.push(where + ' needs at least ' + MIN_OPTIONS + ' options; it has ' + options.length + '.');
    options.forEach((o, j) => {
      texts.push(o?.text, o?.cost, o?.risk);
      if (!str(o?.text)) errors.push(where + ', option ' + (j + 1) + ' has no text.');
      if (!str(o?.cost) || !str(o?.risk)) errors.push(where + ', option ' + (j + 1) + ' needs both a cost and a risk.');
    });
    const likelihood = str(m?.means?.likelihood).toLowerCase();
    if (allowed.length && !allowed.includes(likelihood)) errors.push(where + ': the likelihood "' + (m?.means?.likelihood ?? '') + '" is not allowed; use one of: ' + arr(likelihoods).join(', ') + '.');
    const pick = Number(m?.recommend?.option);
    if (!Number.isInteger(pick) || pick < 1 || pick > options.length) errors.push(where + ': the recommendation must name one of its own options, 1 to ' + options.length + '.');
  });
  world.forEach((w, k) => { texts.push(w?.area, w?.text); checkCites('World line ' + (k + 1), w?.cites); });
  day.forEach((d, k) => { texts.push(d?.text); checkCites('Day line ' + (k + 1), d?.cites); });
  if (typeof draft.more === 'string') texts.push(draft.more);
  if (texts.some(hasCoverageLine)) errors.push('Leave check coverage notices to the program.');
  if (texts.some(t => ADDRESS.test(String(t ?? '')))) errors.push('Write no web address (http or www) anywhere; the program adds every link from the cited items.');
  if (texts.some(t => String(t ?? '').includes('\u2014'))) errors.push('Write no em dash; use a comma, a colon or a full stop.');
  const max = cap(limit ?? DEFAULT_LIMIT);
  if (main.length && max != null) {
    const alone = build({main, world: [], day: [], more: 0}, items, labelsOf(labels), {}, 0);
    const size = measure(alone.body, limit ?? DEFAULT_LIMIT);
    if (size > max) errors.push('The main items alone are ' + size + (limit?.chars != null ? ' characters' : ' words') + ', over the limit of ' + max + '. Shorten them.');
  }
  return errors;
}

// One pass over the kept lines. Numbers links by first citation among what is kept, so a line that
// was dropped never leaves a link behind. Returns the text (body = everything before Sources).
function build(draft, items, L, drop, extra, linkOffset=0) {
  const byId = new Map(arr(items).map(i => [String(i?.id), i]));
  const links = [], urlNumber = new Map(), cited = [], verifiedDevelopments = new Set(), reportingLabels={}, releaseLabels={};
  const reportedIds=new Set();
  const releaseText=(text,cites)=>arr(cites).some(id=>byId.get(String(id))?.event_at)?L.releaseText(text):str(text);
  const eventStatus = cites => {
    const sources = arr(cites).map(id => byId.get(String(id))).filter(Boolean);
    const stories = sources.filter(item => item.kind === 'story');
    const reporting = stories.length > 0 && !sources.every(isVerifiedDevelopment);
    for (const story of stories) (reporting?reportedIds:verifiedDevelopments).add(story.id);
    return reporting;
  };
  const mark = (cites, reporting) => {
    let out = '';const seen=new Set();
    for (const id of arr(cites).map(String)) {
      const item = byId.get(id);
      if (!item) continue;
      if (!cited.includes(id)) cited.push(id);
      const url = str(item.link);
      if (!url) { out += ' (' + (str(item.from) || str(item.source) || id) + ')'; continue; }
      if (!urlNumber.has(url)) { const n=linkOffset+links.length+1; urlNumber.set(url,n); links.push({n,id,url,item}); }
      const tag = '[' + urlNumber.get(url) + ']';
      if (!seen.has(tag) && seen.add(tag)) {
        out += (out.endsWith(']') ? '' : ' ') + tag;
        if (item.event_at && item.publication_day) {
          const release=L.releaseDate(item.publication_day,item.event_at);
          const label=item.freshness==='background'?L.background(item.publication_day)+'. '+release:release;
          releaseLabels[urlNumber.get(url)]=label;
          out += ' (' + label + ')';
        }
        else if (reporting && item.kind === 'story' && item.publication_day) {
          const label=L.reporting(item.publication_day,item.published_at);
          reportingLabels[urlNumber.get(url)]=label;
          out += ' (' + label + ')';
        }
        else if (item.freshness === 'background' && item.publication_day) out += ' (' + L.background(item.publication_day) + ')';
      }
    }
    return out;
  };
  const blocks = [], options = [];
  let n = 0;
  arr(draft.main).forEach((m, k) => {
    const headline=releaseText(m.headline,m.happened?.cites);
    const lines = [headline];
    lines.push(L.happened + '. ' + stop(releaseText(m.happened?.text,m.happened?.cites)) + mark(m.happened?.cites,eventStatus(m.happened?.cites)));
    const lk = str(m.means?.likelihood);
    lines.push(L.means + ' (' + L.judgment + (lk ? ', ' + lk : '') + '). ' + stop(releaseText(m.means?.text,m.happened?.cites)));
    lines.push(L.options);
    const first = n + 1;
    for (const o of arr(m.options)) {
      n++;
      options.push({n, main: k + 1, headline: str(m.headline), text: str(o.text), cost: str(o.cost), risk: str(o.risk)});
      lines.push(n + '. ' + stop(o.text) + ' ' + L.cost + ': ' + stop(o.cost) + ' ' + L.risk + ': ' + stop(o.risk));
    }
    const pick = Number(m.recommend?.option), why = stop(m.recommend?.why), when = stop(m.recommend?.when);
    lines.push(L.recommendation + ': ' + L.option + ' ' + (Number.isInteger(pick) ? first + pick - 1 : '?') + (why ? '. ' + why : '.') + (when ? ' ' + when : ''));
    blocks.push(lines.join('\n'));
  });
  const world = arr(draft.world).filter((_, i) => !drop.world?.has(i)).map(row => ({row, reporting:eventStatus(row.cites)}));
  for (const reporting of [false,true]) {
    const lines = world.filter(w => w.reporting === reporting).map(({row:w}) =>
      str(w.area) + ': ' + (w.quiet ? quietLine(w.text, L.quiet) : releaseText(w.text,w.cites)) + mark(w.cites,reporting));
    if (lines.length) blocks.push(lines.join('\n'));
  }
  const day = arr(draft.day).filter((_, i) => !drop.day?.has(i)).map(d => releaseText(d.text,d.cites) + mark(d.cites,eventStatus(d.cites)));
  if (day.length) blocks.push(day.join('\n'));
  const more = extra + (Number.isFinite(Number(draft.more)) ? Math.max(0, Math.floor(Number(draft.more))) : 0);
  if (more > 0) blocks.push(L.more.replace('{n}', more));
  return {body: blocks.join('\n\n'), links, options, cited, more, reportingLabels, releaseLabels,
    verifiedDevelopments:[...verifiedDevelopments].filter(id=>!reportedIds.has(id))};
}

// The plain text of the brief, held to the limit. Never drops a main item or a line marked stake.
export function renderBrief(draft, {items = [], labels, limit, linkOffset=0} = {}) {
  const L = labelsOf(labels), lim = limit ?? DEFAULT_LIMIT, max = cap(lim);
  const d = draft && typeof draft === 'object' ? draft : {};
  const drop = {world: new Set(), day: new Set()};
  const droppable = (list, set) => arr(list).map((l, i) => i).filter(i => !set.has(i) && !arr(list)[i]?.stake).reverse();
  let r = build(d, items, L, drop, 0, linkOffset);
  while (max != null && measure(r.body, lim) > max) {
    const day = droppable(d.day, drop.day), world = droppable(d.world, drop.world);
    if (day.length) drop.day.add(day[0]); else if (world.length) drop.world.add(world[0]); else break;
    r = build(d, items, L, drop, drop.day.size + drop.world.size, linkOffset);
  }
  const dropped = drop.day.size + drop.world.size;
  const tail = [];
  if (r.links.length) tail.push(L.sources + ':\n' + r.links.map(l => '[' + l.n + '] ' + (str(l.item.from) || str(l.item.source)) + ', ' + l.url).join('\n'));
  if (r.options.length) tail.push(L.reply);
  return {
    text: [r.body, ...tail].filter(Boolean).join('\n\n'),
    options: r.options,
    links: r.links.map(({n, id, url}) => ({n, id, url})),
    cited: r.cited,
    verifiedDevelopments: r.verifiedDevelopments,
    reportingLabels: r.reportingLabels,
    releaseLabels: r.releaseLabels,
    dropped,
    size: {words: words(r.body), chars: r.body.length}
  };
}

// Render one recovered story without asking the model to reproduce anything already checked.
// Insert it before Sources and keep the original body, source numbers, entries and reply hint.
export function appendWorldStory(text, row, {items, labels, limit=DEFAULT_LIMIT}) {
  const L=labelsOf(labels), sourceHeading=L.sources+':', lines=text.split('\n');
  const sourcesAt=lines.indexOf(sourceHeading), hintAt=lines.indexOf(L.reply);
  const at=sourcesAt>=0?sourcesAt:hintAt>=0?hintAt:lines.length;
  const oldBody=lines.slice(0,at).join('\n').trimEnd();
  const linkOffset=[...text.matchAll(/\[(\d+)\]/g)].reduce((max,[,n])=>Math.max(max,Number(n)),0);
  const rendered=renderBrief({world:[row]},{items,labels,limit,linkOffset});
  if(rendered.links.length!==1)return null;
  const [line,entry]=rendered.text.split('\n\n'+sourceHeading+'\n');
  if(!line||!entry)return null;
  let end=at;
  if(sourcesAt>=0){end++;while(/^\[\d+\] /.test(lines[end]))end++;}
  const oldEntries=sourcesAt>=0?lines.slice(at+1,end):[];
  const rest=lines.slice(end).join('\n').trimStart();
  const body=[oldBody,line,rest===L.reply?'':rest].filter(Boolean).join('\n\n');
  if(measure(body,limit)>cap(limit))return null;
  const sources=[sourceHeading,...oldEntries,entry].join('\n');
  return {...rendered,line,entry,text:[oldBody,line,sources,rest].filter(Boolean).join('\n\n')};
}
