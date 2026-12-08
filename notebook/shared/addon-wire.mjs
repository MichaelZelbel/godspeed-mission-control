import {addonIdPattern,addonJobPattern} from './addon-routes.mjs';

const text = value => typeof value === 'string';
const id = value => text(value) && addonIdPattern.test(value);

const boundedText = (value, max) => text(value) && value.length <= max && value.trim().length > 0;

const choiceFields = { id, title: value => boundedText(value, 120) };
const discussionFields = { ...choiceFields, prompt: value => boundedText(value, 500) };

/** @typedef {Record<keyof typeof discussionFields, string>} PersonDiscussion */

function readOptions(value, fields) {
  const validators = Object.entries(fields);
  const seen = new Set();
  if (!Array.isArray(value) || value.length > 5 || !value.every(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).length !== validators.length ||
        !validators.every(([key, valid]) => Object.hasOwn(row, key) && valid(row[key])) ||
        seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  })) throw new Error('The add-on returned invalid choices or discussions.');
  return value;
}

export const readChoices = value => readOptions(value, choiceFields);
/** @returns {PersonDiscussion[]} */
export const readDiscussions = value => readOptions(value, discussionFields);

/** @typedef {{person:string,id:string}} DiscussionSelector */
/** @returns {DiscussionSelector} */
export function readDiscussionSelector(value) {
  if (value && typeof value === 'object' && Object.keys(value).length === 2 &&
      Object.hasOwn(value, 'person') && Object.hasOwn(value, 'id') &&
      boundedText(value.person, 120) && id(value.id)) return value;
  throw new Error('The discussion could not be read.');
}

/** @typedef {{id:string,title:string,confirm:boolean,continuable?:boolean,icon?:'remove'}} PublicFileAction */
/** @returns {PublicFileAction} */
export function readPublicFileAction(value) {
  const keys=Object.keys(value??{});
  if (value && typeof value === 'object' && keys.every(key=>['id','title','confirm','continuable','icon'].includes(key)) &&
      keys.includes('id') && keys.includes('title') && keys.includes('confirm') && id(value.id) &&
      text(value.title) && typeof value.confirm === 'boolean' &&
      (value.continuable === undefined || typeof value.continuable === 'boolean') &&
      (value.icon === undefined || value.icon === 'remove')) return value;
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
