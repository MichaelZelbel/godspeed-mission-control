import {addonIdPattern, type JobScope} from './addon-routes.mjs';
import {validPersonPresentation, type ProjectedPersonRow} from './addon-people.mts';
import {readDiscussions, readPublicFileAction, validJobId, validJobScope} from './addon-wire.mjs';

export type AddonPartModel = {
  kind: string; id?: string; title?: string; binding?: string;
  people?: ProjectedPersonRow[]; [key: string]: any;
};
export type AddonPageModel = {
  id: string; title: string; intro?: string; walk?: boolean;
  chat?: {label: string; prompt?: string};
  parts: AddonPartModel[]; jobs?: (JobScope & {job: string})[];
};

const text = (value: unknown): value is string => typeof value === 'string';
const id = (value: unknown) => text(value) && addonIdPattern.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const entries = (value: unknown, valid: (entry: unknown) => boolean) => Array.isArray(value) && value.every(valid);
const boundedText = (value: unknown, max: number) => text(value) && value.length <= max && value.trim().length > 0;

function validProjectedPersonRow(row: unknown): row is ProjectedPersonRow {
  if (!validPersonPresentation(row)) return false;
  const discussions = 'discussions' in row ? row.discussions : undefined;
  return discussions === undefined || Boolean(readDiscussions(discussions));
}

function validAddonPage(value: unknown): value is AddonPageModel {
  return record(value) && id(value.id) && text(value.title) &&
    (value.chat === undefined || (record(value.chat) && text(value.chat.label) &&
      (value.chat.prompt === undefined || text(value.chat.prompt)))) &&
    entries(value.parts, part => record(part) && text(part.kind) &&
      (part.continuable === undefined || typeof part.continuable === 'boolean') &&
      (part.kind !== 'files' || validFilesPart(part)) &&
      (part.kind !== 'app-board' || validAppBoardPart(part)) &&
      (part.kind !== 'steps' || validStepsPart(part)) &&
      (part.kind !== 'people' || entries(part.people, validProjectedPersonRow))) &&
    (value.jobs === undefined || entries(value.jobs, job => record(job) && validJobScope(job) && validJobId(job.job)));
}

export function readAddonPage(value: unknown): AddonPageModel {
  if (validAddonPage(value)) return value;
  throw new Error('The add-on returned a page the notebook could not read.');
}

function validStepsPart(part: Record<string, unknown>) {
  return id(part.id) && entries(part.steps, step => record(step) && text(step.title) && text(step.state) &&
    ((step.page === undefined && step.part === undefined) || (id(step.page) && id(step.part))) &&
    (step.action === undefined || id(step.action)) && (step.sub === undefined || text(step.sub)));
}

function validFilesPart(part: Record<string, unknown>) {
  return id(part.id) && entries(part.files, file => record(file) && id(file.id) && text(file.title) && text(file.state) &&
    text(file.download) && (file.preview === undefined || text(file.preview)) &&
    entries(file.actions, action => { try { readPublicFileAction(action); return true; } catch { return false; } }) &&
    entries(part.uploads, upload => record(upload) && id(upload.kind) && text(upload.title) && text(upload.url)) &&
    (part.downloadAll === undefined || (record(part.downloadAll) && text(part.downloadAll.title) && text(part.downloadAll.url))));
}

// The app board saves only through `savePatch` (core/addon-notebook.mjs says why).
const appActions = ['add', 'move', 'savePatch', 'remove', 'restore', 'talk', 'useText'];

function validAppField(field: unknown) {
  return record(field) && id(field.id) && boundedText(field.label, 120) &&
    (field.input === undefined || field.input === 'text' || field.input === 'textarea') &&
    text(field.value) && text(field.hint) && text(field.language) && text(field.proposal) &&
    entries(field.conversation, turn => record(turn) && (turn.role === 'user' || turn.role === 'assistant') && text(turn.text));
}

function validAppBoardPart(part: Record<string, unknown>) {
  const fileIds = new Set<unknown>((Array.isArray(part.files) ? part.files : []).map(file => record(file) ? file.id : undefined));
  const appIds = new Set<unknown>();
  const validApp = (app: unknown) => {
    if (!record(app) || !id(app.id) || appIds.has(app.id) || !boundedText(app.name, 120) ||
        !text(app.url) || !text(app.source) || !record(app.assessment) ||
        !text(app.assessment.why) || !text(app.assessment.watch) ||
        typeof app.assessment.checked !== 'boolean' || !text(app.assessment.source) ||
        !text(app.formatAdvice) || !entries(app.photoIds, photo => id(photo) && fileIds.has(photo)) ||
        !entries(app.fields, validAppField)) return false;
    appIds.add(app.id);
    return true;
  };
  return id(part.id) && text(part.instruction) && part.instruction.length <= 1000 &&
    text(part.assistantName) && part.assistantName.length <= 80 &&
    validFilesPart(part) &&
    record(part.actions) && Object.entries(part.actions).every(([key, value]) => appActions.includes(key) && id(value)) &&
    entries(part.sections, section => record(section) && id(section.id) && boundedText(section.title, 120) &&
      (section.empty === undefined || text(section.empty)) && entries(section.apps, validApp));
}
