import {isDeepStrictEqual as equal} from 'node:util';
import {applyField,normalizeFieldValue,projectField} from './addon-fields.mjs';

function project(fields,bodies){
  return new Map([...fields].map(([id,{part,note}])=>[
    id,projectField(bodies.get(note.uid),part.bind.section,part.kind==='list')
  ]));
}

function overlaps(a,b){
  return a.start!==undefined&&b.start!==undefined&&a.start<b.end&&b.start<a.end;
}

function footprint(id,fields,projection){
  const {part,note}=fields.get(id);
  const {heading,base,range}=projection.get(id);
  const links=[];
  for(const [other,{note:linked}] of fields){
    if(other===id||linked.uid!==note.uid)continue;
    const {range:target}=projection.get(other);
    if(overlaps(range,target)){
      links.push([other,Math.sign(range.start-target.start),Math.sign(range.end-target.end)]);
    }
  }
  return {uid:note.uid,bind:part.bind,kind:part.kind,heading,ancestors:range.ancestors,base,links};
}

// The before/after footprints use relative relationships so inserting lines
// elsewhere in the note does not by itself invalidate an approved preview.
export function previewFields(fields,changes){
  const original=new Map([...fields.values()].map(({note})=>[note.uid,note.content]));
  const bodies=new Map(original),before=project(fields,bodies);
  const ordered=[...changes].sort(([a],[b])=>{
    const first=before.get(a).range,second=before.get(b).range;
    return (first.start??Infinity)-(second.start??Infinity)||second.end-first.end;
  });
  for(const [id,value] of ordered){
    const {part,note}=fields.get(id);
    bodies.set(note.uid,applyField(bodies.get(note.uid),part.bind.section,part.kind==='list',value));
  }
  const after=project(fields,bodies);
  for(const [id,value] of changes){
    if(!equal(after.get(id).value,normalizeFieldValue(value,fields.get(id).part.kind==='list'))){
      throw Object.assign(new Error('Those values cannot be saved together in the same note. Which field would you like to change?'),{code:'INCOMPATIBLE_FIELDS'});
    }
  }
  const affected=new Map();
  for(const id of fields.keys()){
    const previous=footprint(id,fields,before),next=footprint(id,fields,after);
    if(changes.has(id)||!equal(previous,next))affected.set(id,{
      previous,next,value:after.get(id).value,explicit:changes.has(id)
    });
  }
  for(const [uid,content] of bodies)if(content===original.get(uid))bodies.delete(uid);
  return {affected,bodies};
}
