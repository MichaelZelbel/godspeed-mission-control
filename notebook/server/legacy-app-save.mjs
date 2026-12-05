import {originalAppFieldValue} from '../core/addon-notebook.mjs';
import {hash} from '../core/records/store.mjs';

const invalid=()=>Object.assign(new Error('Send valid app edits.'),{status:400});
const conflict=()=>Object.assign(new Error('This app changed before Save. Your draft is still here.'),{status:409});

function readJson(value){
  if(typeof value!=='string')throw invalid();
  try{return JSON.parse(value);}catch{throw invalid();}
}

function readRecord(value){
  const decoded=readJson(value);
  if(!decoded||typeof decoded!=='object'||Array.isArray(decoded)||
    Object.values(decoded).some(item=>typeof item!=='string'))throw invalid();
  return decoded;
}

// The original add-on command takes a full profile. Assemble it here from
// the current listing so unchanged fields never go through the HTTP request.
export function legacyAppSaveValues(part,input){
  const app=part.sections.flatMap(section=>section.apps).find(app=>app.id===input.app);
  if(!app)throw conflict();
  const base=readRecord(input.base);
  const fields=new Map(app.fields.map(field=>[field.id,field]));
  const edits=Object.entries(input.fields===undefined?{}:readRecord(input.fields));
  const check=(key,current)=>{
    if(!Object.hasOwn(base,key))throw invalid();
    if(base[key]!==hash(current))throw conflict();
  };
  for(const [id,value] of edits){
    if(!fields.has(id))throw conflict();
    check('field:'+id,fields.get(id).value);
  }
  for(const key of ['name','url']){
    if(input[key]===undefined)continue;
    if(typeof input[key]!=='string')throw invalid();
    check(key,app[key]);
  }
  if(input.photos!==undefined){
    const photos=readJson(input.photos),available=new Set(part.files.map(file=>file.id));
    if(!Array.isArray(photos)||photos.some(id=>typeof id!=='string'))throw invalid();
    check('photos',JSON.stringify(app.photoIds));
    if(photos.some(id=>!available.has(id)))throw conflict();
  }
  return {
    app:app.id,name:input.name??app.name,url:input.url??app.url,
    fields:JSON.stringify(Object.fromEntries([
      ...app.fields.map(field=>[field.id,originalAppFieldValue(field)]),
      ...edits,
    ])),photos:input.photos??JSON.stringify(app.photoIds),
  };
}
