const id = '[a-z0-9-]{1,60}';
const jobId = '[A-Za-z0-9._-]{1,80}';
const root = '/api/addons';
export const addonIdPattern = new RegExp('^'+id+'$');
export const addonJobPattern = new RegExp('^'+jobId+'$');
const paths = {files:'files',item:'item',upload:'upload',archive:'archive',stop:'stop',answer:'answer'};
const pages = 'pages';
const job = 'job';
export const downloadParam = 'download';
export const fileRoute = new RegExp(`^${root}/(${id})/${pages}/(${id})/${paths.files}/(${id})/(${paths.archive}|${paths.item}/(${id})|${paths.upload}/(${id}))$`);
export const answerRoute = new RegExp(`^${root}/(${id})/${job}/(${jobId})/${paths.answer}$`);
export const stopRoute = new RegExp(`^${root}/(${id})/${job}/(${jobId})/${paths.stop}$`);
export const addonRoute = new RegExp(`^${root}/(${id})/(${pages}|field|field-proposal|action|${job})(?:/(${jobId}))?$`);
export const fileBase = (pageRoute, part) => `${pageRoute}/${paths.files}/${part}`;
export const itemUrl = (base, file) => `${base}/${paths.item}/${file}`;
export const uploadUrl = (base, kind) => `${base}/${paths.upload}/${kind}`;
export const archiveUrl = base => `${base}/${paths.archive}`;
export const jobUrl = (addon, id) => `${root}/${addon}/${job}/${encodeURIComponent(id)}`;
export const answerUrl = (addon, id) => `${jobUrl(addon,id)}/${paths.answer}`;
export const stopUrl = (addon, id) => `${jobUrl(addon,id)}/${paths.stop}`;

/** @typedef {{part: string, file?: string, fileAction?: string}} JobScope */
export const jobScopeFields = /** @type {const} */ (['part','file','fileAction']);

/** @param {JobScope} scope */
export function jobScope({part,file,fileAction}) {
  return {part,file,fileAction};
}

/** @param {JobScope} a @param {JobScope} b */
export function sameJobScope(a,b) {
  return jobScopeFields.every(field=>a[field]===b[field]);
}

/** @param {string} addon @param {string} page @param {JobScope} scope */
export function jobKey(addon,page,scope) {
  return JSON.stringify([addon,page,...jobScopeFields.map(field=>scope[field])]);
}
