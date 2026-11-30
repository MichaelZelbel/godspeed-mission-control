import {addonIdPattern,addonJobPattern} from './addon-routes.mjs';

const text = value => typeof value === 'string';
const id = value => text(value) && addonIdPattern.test(value);
const entries = (value, valid) => Array.isArray(value) && value.every(valid);

export const validJobId = value => text(value) && value !== '.' && value !== '..' && addonJobPattern.test(value);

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
        (part.kind !== 'files' || validFilesPart(part)) &&
        (part.kind !== 'steps' || validStepsPart(part))) &&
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
    entries(file.actions, action => id(action?.id) && text(action.title) && typeof action.confirm === 'boolean')) &&
    entries(part.uploads, upload => id(upload?.kind) && text(upload.title) && text(upload.url)) &&
    (part.downloadAll === undefined || (text(part.downloadAll?.title) && text(part.downloadAll.url)));
}

export function readActionReply(value, {terminal = false, observation = false} = {}) {
  const states = terminal ? ['done','failed'] : observation ? ['done','failed','working'] : ['done','failed','working','ask'];
  if (states.includes(value?.state) && text(value.message) &&
      (value.job === undefined || validJobId(value.job)) &&
      (value.progress === undefined || Number.isFinite(value.progress))) return value;
  throw new Error('The add-on returned an answer the notebook could not read.');
}
