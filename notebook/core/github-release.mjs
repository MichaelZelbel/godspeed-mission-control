// The repository is case-insensitive. A release belongs to the exact, case-sensitive tag.
export function githubReleaseIdentity(value){
 let url;
 try{url=new URL(value);}catch{return null;}
 if(url.origin!=='https://github.com'||url.username||url.password)return null;
 const release=/^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})\/releases\/tag\/([^/]+)\/?$/.exec(url.pathname);
 if(!release)return null;
 const [,owner,repo,segment]=release;
 let tag;
 try{tag=decodeURIComponent(segment);}catch{return null;}
 if(!tag||/[\u0000-\u0020\u007f]/.test(tag))return null;
 return {repository:owner.toLowerCase()+'/'+repo.toLowerCase(),tag};
}
