import {addonIdPattern,addonJobPattern} from './addon-routes.mjs';

const text = value => typeof value === 'string';
const id = value => text(value) && addonIdPattern.test(value);
const entries = (value, valid) => Array.isArray(value) && value.every(valid);

const boundedText = (value, max) => text(value) && value.length <= max && value.trim().length > 0;

function readOptions(value, discussion) {
  const keys = discussion ? ['id','title','prompt'] : ['id','title'];
  const seen = new Set();
  if (!Array.isArray(value) || value.length > 5 || !value.every(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).length !== keys.length ||
        !keys.every(key => Object.hasOwn(row, key)) || !id(row.id) || seen.has(row.id) ||
        !boundedText(row.title, 120) || discussion && !boundedText(row.prompt, 500)) return false;
    seen.add(row.id);
    return true;
  })) throw new Error('The add-on returned invalid choices or discussions.');
  return value;
}

export const readChoices = value => readOptions(value, false);
export const readDiscussions = value => readOptions(value, true);

/** @typedef {{person:string,id:string}} DiscussionSelector */
/** @returns {DiscussionSelector} */
export function readDiscussionSelector(value) {
  if (value && typeof value === 'object' && Object.keys(value).length === 2 &&
      Object.hasOwn(value, 'person') && Object.hasOwn(value, 'id') &&
      boundedText(value.person, 120) && id(value.id)) return value;
  throw new Error('The discussion could not be read.');
}

/** @typedef {{id:string,title:string,confirm:boolean,continuable?:boolean}} PublicFileAction */
/** @returns {PublicFileAction} */
export function readPublicFileAction(value) {
  const keys=Object.keys(value??{});
  if (value && typeof value === 'object' && keys.every(key=>['id','title','confirm','continuable'].includes(key)) &&
      keys.includes('id') && keys.includes('title') && keys.includes('confirm') && id(value.id) &&
      text(value.title) && typeof value.confirm === 'boolean' &&
      (value.continuable === undefined || typeof value.continuable === 'boolean')) return value;
  throw new Error('The add-on returned an invalid file action.');
}

export const validJobId = value => text(value) && value !== '.' && value !== '..' && addonJobPattern.test(value);

export const validJobPhase = value => text(value) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function validJobScope(value) {
  return id(value?.part) && (
    (value.file === undefined && value.fileAction === undefined) ||
    (id(value.file) && id(value.fileAction))
  );
}

export function readAddonPage(value) {
  if (id(value?.id) && text(value.title) &&
      (value.chat === undefined || (text(value.chat?.label) && (value.chat.prompt === undefined || text(value.chat.prompt)))) &&
      entries(value.parts, part => text(part?.kind) &&
        (part.continuable === undefined || typeof part.continuable === 'boolean') &&
        (part.kind !== 'files' || validFilesPart(part)) &&
        (part.kind !== 'app-board' || validAppBoardPart(part)) &&
        (part.kind !== 'steps' || validStepsPart(part)) &&
        (part.kind !== 'people' || entries(part.people, person =>
          text(person?.id) && !!person.id.trim() && text(person.name) &&
          (person.discussions === undefined || readDiscussions(person.discussions))))) &&
      (value.jobs === undefined || entries(value.jobs, job => validJobScope(job) && validJobId(job.job)))) return value;
  throw new Error('The add-on returned a page the notebook could not read.');
}

function validStepsPart(part) {
  return id(part.id) && entries(part.steps, step => text(step?.title) && text(step.state) &&
    ((step.page === undefined && step.part === undefined) || (id(step.page) && id(step.part))));
}

function validFilesPart(part) {
  return id(part.id) && entries(part.files, file => id(file?.id) && text(file.title) && text(file.state) &&
    text(file.download) && (file.preview === undefined || text(file.preview)) &&
    entries(file.actions, action => { try { readPublicFileAction(action); return true; } catch { return false; } }) &&
    entries(part.uploads, upload => id(upload?.kind) && text(upload.title) && text(upload.url)) &&
    (part.downloadAll === undefined || (text(part.downloadAll?.title) && text(part.downloadAll.url))));
}

const appActions = ['add','move','save','savePatch','remove','restore','talk','useText'];

function validAppBoardPart(part) {
  const fileIds=new Set(part.files?.map(file=>file.id));
  const appIds=new Set();
  return id(part.id) && text(part.instruction) && part.instruction.length <= 1000 &&
    text(part.assistantName) && part.assistantName.length <= 80 &&
    validFilesPart(part) &&
    part.actions && typeof part.actions === 'object' && !Array.isArray(part.actions) &&
    Object.keys(part.actions).every(key=>appActions.includes(key) && id(part.actions[key])) &&
    entries(part.sections, section => id(section?.id) && boundedText(section.title,120) &&
      (section.empty === undefined || text(section.empty)) && entries(section.apps, app => {
        if(!id(app?.id) || appIds.has(app.id) || !boundedText(app.name,120) ||
            !text(app.url) || !text(app.source) || !app.assessment ||
            !text(app.assessment.why) || !text(app.assessment.watch) ||
            typeof app.assessment.checked !== 'boolean' || !text(app.assessment.source) ||
            !text(app.formatAdvice) || !entries(app.photoIds, photo=>id(photo) && fileIds.has(photo)) ||
            !entries(app.fields, field => id(field?.id) && boundedText(field.label,120) &&
              (field.input === undefined || ['text','textarea'].includes(field.input)) &&
              text(field.value) && text(field.hint) && text(field.language) && text(field.proposal) &&
              entries(field.conversation, turn => ['user','assistant'].includes(turn?.role) && text(turn.text)))) return false;
        appIds.add(app.id);
        return true;
      }));
}

/** @typedef {{state:'done'|'failed'|'working'|'ask',message:string,refresh?:boolean,job?:string,phase?:string,progress?:number,choices?:Array<{id:string,title:string}>}} ActionReply */
/** @returns {ActionReply} */
export function readActionReply(value, {terminal = false, observation = false} = {}) {
  const states = terminal ? ['done','failed'] : ['done','failed','working','ask'];
  if (states.includes(value?.state) && text(value.message) &&
      (value.job === undefined || validJobId(value.job)) &&
      (value.phase === undefined || validJobPhase(value.phase) && validJobId(value.job)) &&
      (!observation || value.state !== 'ask' || validJobPhase(value.phase)) &&
      (value.refresh === undefined || typeof value.refresh === 'boolean') &&
      (value.progress === undefined || Number.isFinite(value.progress))) {
    if (value.choices !== undefined) {
      if (value.state !== 'ask') throw new Error('The add-on returned choices without a question.');
      readChoices(value.choices);
    }
    return value;
  }
  throw new Error('The add-on returned an answer the notebook could not read.');
}
