// AN AREA'S NEWS SEARCH AS A SOURCE (2.0.0-beta.44, ticket 12, #1460; brief-collectors.mjs says what a
// collector is, brief-world.mjs what the world part of the brief reads and why).
//
// A `search` source {query, lang, area} is one phrasing of the area, searched with Hermes's own web
// search (assistant-files/web-search.py), never with anything of the person's mail, calendar or
// notebook. Each result is an item {kind:'search', at: when Godspeed first saw that address, from: the
// outlet's domain, what: title and description, link}. Searches go one at a time, at least 20 seconds
// apart, at most 6 per area a day (20 with the person's own key), and a query answered today is not
// searched again. A refusal fails this source alone, as error_kind 'refused' with the service's reason.
import {searchSource} from '../brief-world.mjs';

// The searches of every area wait for each other, 20 seconds apart, so a search may wait its turn for
// several minutes before it runs.
export const timeoutMs=10*60000;

export async function collect({store,source,now=new Date(),signal}){
 return searchSource(source,{store,now,signal});
}
