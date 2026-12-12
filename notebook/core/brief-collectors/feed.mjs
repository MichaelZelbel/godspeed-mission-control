// THE MAKERS' AND NAMED SITES' FEEDS AS A SOURCE (2.0.0-beta.44, ticket 12, #1460; brief-collectors.mjs
// says what a collector is, brief-world.mjs what the world part of the brief reads and why).
//
// A `feed` source {url, site, maker, area} is read with Hermes's own feed reader (the rss-feeds skill's
// feed.py, installed once when missing): the entries of the last three days, the 20 newest, each an
// item {kind:'feed', at: published, from: the site, what: title and summary, link}. No AI is called.
import {readFeed} from '../brief-world.mjs';

// Room for the one-time install of the feed reader as well as the read itself.
export const timeoutMs=180000;

export async function collect({store,source,now=new Date(),signal}){
 return readFeed(source,{store,now,signal});
}
