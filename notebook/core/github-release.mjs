function githubRepositoryPage(value){
 let url;
 try{url=new URL(value);}catch{return null;}
 if(url.origin!=='https://github.com'||url.username||url.password)return null;
 const page=/^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})(\/.*)$/.exec(url.pathname);
 if(!page)return null;
 const [,owner,repo,pathname]=page;
 return {repository:owner.toLowerCase()+'/'+repo.toLowerCase(),pathname};
}

// The repository is case-insensitive. A release belongs to the exact, case-sensitive tag.
export function githubReleaseIdentity(value){
 const page=githubRepositoryPage(value);
 const release=/^\/releases\/tag\/([^/]+)\/?$/.exec(page?.pathname);
 if(!release)return null;
 let tag;
 try{tag=decodeURIComponent(release[1]);}catch{return null;}
 if(!tag||/[\u0000-\u0020\u007f]/.test(tag))return null;
 return {repository:page.repository,tag};
}

export function githubReleaseFeedRepository(value){
 const page=githubRepositoryPage(value);
 return page?.pathname==='/releases.atom'?page.repository:null;
}
