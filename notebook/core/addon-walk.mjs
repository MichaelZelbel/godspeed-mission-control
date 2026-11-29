// "Lead me through <page>" or "help me with my dating profile" in any notebook chat answers with the
// one link that opens that add-on page with Godspeed's walk started (#1184). Anything else, or a
// request that names no installed page with fields, stays an ordinary chat turn.
const ASK=/(?:lead|walk|guide|take)\s+me\s+through|help\s+me\s+(?:with|fill)|hilf\s+mir\s+(?:bei|mit)|führ(?:e)?\s+mich\s+durch/iu;
const fold=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const names=(text,title)=>{
  const wanted=fold(title).trim();
  return !!wanted&&new RegExp('(?<![\\p{L}\\p{N}])'+escape(wanted)+'(?![\\p{L}\\p{N}])','u').test(text);
};

export const walkPath=(addon,page)=>'/dashboard/addons/'+encodeURIComponent(addon)+'/'+encodeURIComponent(page)+'?guide=1';

export async function walkLink(addonNotebook,message,{signal}={}){
  const text=fold(message),asked=ASK.exec(text);
  if(!asked||typeof addonNotebook?.guidedPages!=='function')return null;
  const rest=text.slice(asked.index+asked[0].length);
  const found=await addonNotebook.guidedPages(signal);
  // A page named in the request wins; otherwise the add-on's menu name opens its first page with fields.
  for(const byPage of [true,false])for(const addon of found){
    const pages=addon.pages.filter(page=>page.walk);
    const page=byPage?pages.find(item=>names(rest,item.title)):names(rest,addon.menu)?pages[0]:undefined;
    if(page)return {reply:'Godspeed can lead you through '+page.title+' field by field: ['+page.title+']('+walkPath(addon.id,page.id)+')',addon_walk:{addon:addon.id,page:page.id}};
  }
  return null;
}
