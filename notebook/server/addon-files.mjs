import {archiveUrl,downloadParam,itemUrl,uploadUrl} from '../shared/addon-routes.mjs';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {readPublicFileAction} from '../shared/addon-wire.mjs';

const previews=new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif']);

export function publicFiles(part,base){
  return {kind:part.kind,id:part.id,title:part.title,...publicPartFiles(part,base)};
}

export function publicPartFiles(part,base){
  return {
    files:part.files.map(({id,title,state,mediaType,actions})=>{
      const url=itemUrl(base,id);
      return {id,title,state,download:url+'?'+downloadParam+'=1',...(previews.has(mediaType)?{preview:url}:{}),
        actions:actions.map(({id,title,confirm,continuable,icon})=>readPublicFileAction({id,title,confirm,...(continuable===undefined?{}:{continuable}),...(icon==='remove'?{icon}:{})}))};
    }),
    uploads:part.uploads.map(({kind,title})=>({kind,title,url:uploadUrl(base,kind)})),
    ...(part.downloadAll?{downloadAll:{title:part.downloadAll.title,url:archiveUrl(base)}}:{}),
  };
}

export async function openListedFile(file){
  let handle;
  try{
    if(await fs.promises.realpath(file)!==file)return null;
    const before=await fs.promises.stat(file);
    if(!before.isFile())return null;
    const {O_RDONLY,O_NOFOLLOW=0,O_NONBLOCK=0}=fs.constants;
    handle=await fs.promises.open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
    const opened=await handle.stat(),current=await fs.promises.stat(file);
    const same=other=>other.dev===opened.dev&&other.ino===opened.ino;
    if(opened.isFile()&&same(before)&&same(current)&&await fs.promises.realpath(file)===file)return handle;
  }catch{}
  await handle?.close();
  return null;
}

export function fileHeaders(file,download){
  const preview=!download&&previews.has(file.mediaType);
  const base=file.title.replace(/[\x00-\x1f\x7f/\\]/g,'_').replace(/^\.+/,'').trim()||'download';
  // A download keeps the ending of the file on disk, so the saved file opens in the right program.
  const ending=path.extname(file.path??'');
  const title=ending&&!base.toLowerCase().endsWith(ending.toLowerCase())?base+ending:base;
  const name=title.replace(/[^a-zA-Z0-9._ -]/g,'_');
  const encoded=encodeURIComponent(title.toWellFormed()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
  const attachment=`attachment; filename="${name}"`+(title===name?'':`; filename*=UTF-8''${encoded}`);
  return {
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; sandbox",
    'Content-Type':preview?file.mediaType:'application/octet-stream',
    ...(!preview?{'Content-Disposition':attachment}:{}),
  };
}

export async function handOffUpload(notebook,addonId,upload,file,input={}){
  const temp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'godspeed-addon-upload-'));
  try{
    const staged=path.join(temp,randomUUID());
    await fs.promises.writeFile(staged,Buffer.from(await file.arrayBuffer()),{mode:0o600});
    const answer=await notebook.action(addonId,upload.action,{...input,kind:upload.kind,path:staged,name:file.name,mediaType:file.type});
    if(answer?.state==='done'||answer?.state==='failed'){
      // The add-on may include the staging path in its diagnostic.
      const message=answer.message.replaceAll(staged,'the upload').replaceAll(temp,'the upload folder');
      return {state:answer.state,message,refresh:answer.refresh};
    }
    return {state:'failed',message:'The add-on did not accept the upload.',refresh:false};
  }finally{
    await fs.promises.rm(temp,{recursive:true,force:true}).catch(error=>{
      console.error('Godspeed Mission Control: could not clean up an add-on upload:',error.code||'unknown error');
    });
  }
}
