import {assertAssistantRecord} from '../core/assistant-mutations.mjs';
import {linkTargets} from '../core/graph.mjs';
import {visibleRows} from '../core/visibility.mjs';

const connectionType = 'note_connections';
const linkType = 'manual_link';
const bodyLinkSource = 'mcp-wikilink';
const relatedLinkSource = 'mcp-related';
const titleKey = title => String(title || '').trim().toLowerCase();

export function resolveRelatedNotes(input, notes) {
  const unknown = [];
  if (!Array.isArray(input)) return {related: input, unknown};
  const related = new Set();
  for (const ref of input) {
    if (typeof ref !== 'string' || notes.some(note => note.id === ref)) {
      related.add(ref);
      continue;
    }
    const matches = notes.filter(note => titleKey(note.title) === titleKey(ref));
    if (matches.length === 1) related.add(matches[0].id);
    else unknown.push(ref);
  }
  return {related: [...related], unknown};
}

// Called with the staged note inside the same record transaction. The links
// shown by the notebook go in with it, or neither write goes through.
export function saveMcpNoteLinks(query, note, expected = {}) {
  const notes = visibleRows(query, 'notes').filter(target => !target.is_trashed);
  const byId = new Map(notes.map(target => [target.id, target]));
  const unknown = [];
  const linked = new Map();
  if (!byId.has(note.id)) return {linked, unknown};

  const permissions = new Map();
  const canLink = id => {
    if (!byId.has(id)) return false;
    if (!permissions.has(id)) {
      try {
        assertAssistantRecord(query, 'notes', id);
        permissions.set(id, true);
      } catch {
        // A visible note can still refer to records this assistant cannot link.
        permissions.set(id, false);
      }
    }
    return permissions.get(id);
  };
  for (const id of note.related || []) {
    const target = byId.get(id);
    if (target && id !== note.id) linked.set(id, {id, title: target.title});
  }
  const explicitIds = new Set(linked.keys());
  const explicitTitles = new Set([...linked.values()].map(link => titleKey(link.title)));
  const byTitle = new Map();
  for (const target of notes) {
    if (target.id === note.id) continue;
    const key = titleKey(target.title);
    byTitle.set(key, byTitle.has(key) ? null : target);
  }
  for (const title of linkTargets(note.content)) {
    const key = titleKey(title);
    const target = byTitle.get(key);
    if (target && canLink(target.id)) linked.set(target.id, {id: target.id, title: target.title});
    else if (!explicitTitles.has(key) && key !== titleKey(note.title)) unknown.push(title);
  }

  const {store} = query;
  const current = query.rows(connectionType).filter(row =>
    row.source_note_id === note.id && row.connection_type === linkType);
  const existing = new Set(current.map(row => row.target_note_id));
  const changes = [];

  for (const id of linked.keys()) {
    if (existing.has(id)) continue;
    store.guardRecord(byId.get(id));
    const value = {
      source_note_id: note.id,
      target_note_id: id,
      connection_type: linkType,
      strength: 1,
      metadata: {source: explicitIds.has(id) ? relatedLinkSource : bodyLinkSource},
    };
    changes.push(store.prepare(connectionType, {...value, references: query.references(connectionType, value)}));
  }
  // Only links maintained by this writer may be retired. A hidden target can
  // no longer be compared, and a link made separately is the owner's to keep.
  for (const row of current) {
    if (![bodyLinkSource, relatedLinkSource].includes(row.metadata?.source) || linked.has(row.target_note_id) || !canLink(row.target_note_id)) continue;
    expected[connectionType + '/' + row.id] = row._hash;
    changes.push(store.prepare(connectionType, {removed_at: new Date().toISOString()}, row));
  }
  if (changes.length) store.commit(changes);
  return {linked, unknown};
}
