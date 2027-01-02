// What is searched of a record. Apart from search.mjs, so that a program that only needs this runs on a Node without SQLite.
// Bookkeeping nobody searches for: earlier versions of records, receipts,
// schedules, settings. Their words would only push the notes and people
// they belong to further down.
export const UNSEARCHED = new Set(['record_history','jobs','job_receipts','command_receipts','work_tool_receipts','import_mappings','settings','connector_status','embeddings','review_queue_bulk_jobs','note_ai_jobs','gdrive_imports','approvals','mcp_api_tokens','mcp_preferences','notification_preferences','user_roles','github_sync_log','event_corrections','supervisor_state','reminder_record']);
const SKIPPED_KEYS = new Set(['id','uid','type','format','revision','device','user_id','references','metadata','embedding','embeddings','structured_fields','_hash','share_token','token','request_hash']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The words of a record a person would search for: every text it holds,
// not its field names, identifiers, dates or bookkeeping.
export function searchText(record) {
  const parts = [];
  const visit = (value, depth) => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') { if (value.trim() && !UUID.test(value)) parts.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (typeof value === 'object') for (const [key, next] of Object.entries(value)) { if (depth === 0 && (SKIPPED_KEYS.has(key) || /(_id|_uid|_at|_hash|_ids)$/.test(key))) continue; visit(next, depth + 1); }
  };
  visit(record, 0);
  return parts.join('\n');
}
