'use strict';
// A small stand-in for x.com, for tests only: same addresses, answers and button names, invented people.
const http = require('http');
const state = { likes: new Set(), hits: [], limit: false, refuse: false, slow: 120, page: 1200, pages: 0 };
const user = (h, i) => ({ result: { __typename: 'User', rest_id: String(900 + i), is_blue_verified: i % 2 === 0, core: { name: h.toUpperCase() + ' & co', screen_name: h, created_at: 'Sat Mar 04 10:00:00 +0000 2017' }, avatar: { image_url: '' }, legacy: { description: 'Bio of ' + h + ' <b>x</b>', followers_count: 1200 * (i + 1), friends_count: 88, statuses_count: 5400, entities: { description: { urls: [] } }, profile_banner_url: '' }, relationship_perspectives: { following: h === 'ann', muting: false } } });
const PPL = ['ann', 'bob', 'cat', 'dan'];
const user26 = (h) => { const u = user(h, 1).result; delete u.legacy; return { result: { ...u, profile_bio: { description: 'Bio of ' + h + ' <b>x</b>' }, relationship_counts: { followers: 2400, following: 88 }, tweet_counts: { tweets: 5400, media_tweets: 9 }, action_counts: { favorites_count: 7 }, banner: { image_url: 'https://pbs.twimg.com/profile_banners/1/2' }, website: { url: 'https://t.co/w' } } }; };
function tweet(id, o = {}) {
  const i = id % 97, h = o.h || PPL[id % 4], host = 'http://' + state.host;
  const pic = (k) => ({ type: 'photo', url: 'https://t.co/m' + id, media_url_https: `${host}/media/${id}${k}.jpg`, original_info: { width: 600, height: 600 } });
  const media = o.media === false ? [] : id % 19 === 0 ? [0, 1, 2, 3, 4, 5, 6, 7].map(pic) : id % 23 === 0 ? [{ type: 'animated_gif', url: 'https://t.co/g' + id, media_url_https: `${host}/media/${id}.jpg`, original_info: { width: 160, height: 120 }, video_info: { variants: [{ content_type: 'video/mp4', bitrate: 0, url: `${host}/clip/${id}.mp4` }] } }] : id % 3 === 0 ? [{ type: 'photo', url: 'https://t.co/p' + id, media_url_https: `${host}/media/${id}.jpg`, original_info: { width: 600, height: 400 + (id % 5) * 150 } }] : id % 7 === 0 ? [{ type: 'video', url: 'https://t.co/v' + id, media_url_https: `${host}/media/${id}.jpg`, original_info: { width: 400, height: 700 }, video_info: { variants: [{ content_type: 'application/x-mpegURL', url: 'x' }, { content_type: 'video/mp4', bitrate: 1, url: `${host}/low.mp4` }, { content_type: 'video/mp4', bitrate: 9, url: `${host}/media/${id}.mp4` }] } }] : [];
  const l = { id_str: String(id), created_at: new Date(1.79e12 - id * 60000).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1 $3 $2 $5 +0000 $4'), full_text: (id % 29 === 0 ? `これは ${id} の投稿です @${h} ` : `Tweet ${id} by @${h} &amp; friends`) + media.map((m) => ' ' + m.url).join(''), lang: id % 29 === 0 ? 'ja' : 'en', favorite_count: (id * 7919) % 5000, retweet_count: i, reply_count: 3, quote_count: 1, bookmark_count: 2, conversation_id_str: String(o.conv || id), in_reply_to_status_id_str: o.re, favorited: state.likes.has(String(id)), bookmarked: false, entities: { urls: [], media }, extended_entities: media.length ? { media } : undefined };
  const r = { __typename: 'Tweet', rest_id: String(id), core: { user_results: user(h, PPL.indexOf(h)) }, views: { count: String((id * 104729) % 90000) }, legacy: l };
  if (id % 11 === 0) r.note_tweet = { note_tweet_results: { result: { text: 'A long tweet '.repeat(40) + id, entity_set: { urls: [] } } } };
  if (id % 13 === 0) r.quoted_status_result = { result: tweet(id + 500000, { media: false }).result };
  if (id % 5 === 0 && !o.nort) return { result: { __typename: 'Tweet', rest_id: String(id + 900000), core: { user_results: user('ann', 0) }, legacy: { id_str: String(id + 900000), created_at: l.created_at, full_text: 'RT @' + h, entities: {}, retweeted_status_result: { result: r } } } };
  return { result: id % 17 === 0 ? { __typename: 'TweetWithVisibilityResults', tweet: r } : r };
}
const ent = (id, o) => ({ entryId: 'tweet-' + id, content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: tweet(id, o) } } });
function timeline(base, cur, pages, o) {
  const p = Number(cur || 0), e = []; if (p < pages) for (let i = 0; i < 20; i++) e.push(ent(base + p * 20 + i, o));
  if (p === 0) e.splice(3, 0, { entryId: 'promoted-tweet-1', content: { itemContent: { promotedMetadata: {}, tweet_results: tweet(1) } } });
  e.push({ entryId: 'cursor-top-1', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Top', value: 't' } }, { entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: String(p + 1) } });
  return { data: { x: { timeline: { instructions: [{ type: 'TimelineClearCache' }, { type: 'TimelineAddEntries', entries: e }] } } } };
}
// Replies the way X sends them: earlier tweets, the tweet, conversations, a wrapped "more" marker, and "Discover more".
function thread(f, cur) {
  const p = Number(cur || 0), c = f - 1, one = (id, o) => ({ itemType: 'TimelineTweet', tweet_results: tweet(id, { nort: true, conv: c, ...o }) }), e = [];
  if (!p) e.push({ entryId: 'tweet-' + c, content: { itemContent: one(c) } }, { entryId: 'tweet-' + f, content: { itemContent: one(f, { re: String(c) }) } });
  if (p < 3) for (let i = 0; i < 8; i++) { const b = 600000 + p * 100 + i * 5; e.push({ entryId: 'conversationthread-' + b, content: { items: [b, b + 1].slice(0, i % 3 ? 1 : 2).map((x) => ({ entryId: 'c' + x, item: { itemContent: one(x, { re: String(f) }) } })).concat(i === 0 ? [{ entryId: 'm', item: { itemContent: { itemType: 'TimelineTimelineCursor', cursorType: 'ShowMore', value: 'z' } } }] : []) } }); }
  if (p === 3) e.push({ entryId: 'tweetdetailrelatedtweets-9', content: { header: { text: 'Discover more' }, items: [700001, 700002].map((x) => ({ entryId: 'r' + x, item: { itemContent: one(x, { conv: x }) } })) } });
  if (p < 3) e.push({ entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTimelineCursor', cursorType: p === 1 ? 'ShowMoreThreads' : 'Bottom', value: String(p + 1) } } });
  return { data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries: e }] } } };
}
const page = `<!doctype html><meta charset=utf-8><title>X</title><style>article{height:300px;border:1px solid}</style><body><a data-testid="AppTabBar_Profile_Link"></a><div data-testid="primaryColumn"></div><div id="menu"></div><script>
const $=s=>document.querySelector(s),col=$('[data-testid=primaryColumn]'),P=location.pathname,me=(document.cookie.match(/me=(\\w+)/)||[])[1];if(me)$('[data-testid=AppTabBar_Profile_Link]').href='/'+me;
const api=(op,v,m)=>new Promise(r=>{const x=new XMLHttpRequest();x.open(m||'GET','/i/api/graphql/abc/'+op+'?variables='+encodeURIComponent(JSON.stringify(v)));x.onload=()=>r(x.status<400?JSON.parse(x.response):null);x.send()});
const v1=(p)=>fetch('/i/api/1.1/'+p+'.json',{method:'POST'});
let op,vars={},cur='',busy=false,end=false,seq=0,press=false;const kept={};let list=document.createElement('div');
async function load(){if(busy||end)return;busy=true;const q=seq,o=op;const j=await api(op,{...vars,cursor:cur||undefined});if(q!=seq)return;if(!j){busy=false;return}const S=JSON.stringify(j),e=S.match(/"cursorType":"(Bottom|ShowMoreThreads)","value":"(\\d+)"/);const n=(S.match(/"entryId":"(profile-grid-\\d+-)?(tweet-|conversationthread-)/g)||[]).length;cur=e?e[2]:'';press=!!e&&e[1]!='Bottom';if(!cur||(!n&&o!='SearchTimeline'))end=true;const K=kept[o+JSON.stringify(vars)];if(K){K.cur=cur;K.end=end;K.set=1}document.querySelectorAll('.pm').forEach(x=>x.remove());if(o=='TweetDetail'&&!list.childNodes.length&&vars.focalTweetId)list.insertAdjacentHTML('beforeend','<div data-testid=cellInnerDiv><article><a href="/bob/status/600001"><time>x</time></a></article></div><div data-testid=cellInnerDiv id=sm><button onclick="document.querySelector(\\'#sm\\').remove();api(\\'TweetDetail\\',{focalTweetId:vars.focalTweetId,cursor:\\'z\\'})">Show replies</button></div>');list.insertAdjacentHTML('beforeend','<article>x</article>'.repeat(n)+(press?'<div class=pm data-testid=cellInnerDiv><button onclick="press=false;load()">more</button></div>':''));busy=false}
function feed(o,v){const k=o+JSON.stringify(v||{});seq++;busy=false;op=o;vars=v||{};press=false;if(kept[k]){({list,cur,end}=kept[k]);col.appendChild(list);return}cur='';end=false;list=document.createElement('div');kept[k]={list,cur:'',end:false};col.appendChild(list);load()}
addEventListener('scroll',()=>{if(op&&!press&&scrollY+innerHeight>document.documentElement.scrollHeight-400)load()});
function route(){const P=location.pathname;let m;op=null;seq++;busy=false;col.innerHTML='';$('#menu').innerHTML='';
if(P=='/i/flow/login'){col.innerHTML='<button id=go>Log in</button>'}
else if(P=='/home'){col.innerHTML='<div role=tablist><div role=tab aria-selected=true>For you</div><div role=tab aria-selected=false>Following</div></div>';const t=[...document.querySelectorAll('[role=tab]')];t.forEach((x,i)=>x.onclick=()=>{t.forEach(y=>y.setAttribute('aria-selected',y==x));list.remove();feed(i?'HomeLatestTimeline':'HomeTimeline')});feed('HomeTimeline')}
else if(P.startsWith('/settings'))col.textContent='settings';
else if(m=P.match(/^\\/i\\/lists\\/(\\d+)/))feed('ListLatestTweetsTimeline',{listId:m[1]});
else if(P.startsWith('/explore'))feed('GenericTimelineById',{t:P});else if(P=='/i/bookmarks')feed('Bookmarks');else if(P=='/search')feed('SearchTimeline',{rawQuery:new URLSearchParams(location.search).get('q')});
else if(m=P.match(/^\\/(\\w+)\\/status\\/(\\d+)/)){const id=m[2];setTimeout(()=>{if(location.pathname!=P)return;const a=(i)=>'<article data-testid=tweet><a href="/ann/status/'+i+'"><time>now</time></a><button data-testid=like>like</button><button data-testid=bookmark>bm</button></article>';col.insertAdjacentHTML('afterbegin',a(1)+a(id));col.querySelectorAll('[data-testid=like]').forEach((b,i)=>b.onclick=async()=>{await api('FavoriteTweet',{tweet_id:i?id:'WRONG'},'POST')});col.querySelectorAll('[data-testid=bookmark]').forEach(b=>b.onclick=()=>api('CreateBookmark',{tweet_id:id},'POST'))},150);feed('TweetDetail',{focalTweetId:id})}
else if(m=P.match(/^\\/(\\w+)\\/lists/))feed('ListsManagementPageTimeline');else if(m=P.match(/^\\/(\\w+)\\/likes/))feed('Likes');
else if(m=P.match(/^\\/(\\w+)(\\/\\w+)?$/)){const h=m[1],k=m[2];col.innerHTML='<div data-testid=UserName>'+h.toUpperCase()+'<br>@'+h+'</div><div data-testid=placementTracking><button data-testid="900-follow">Follow</button></div><button data-testid=userActions>...</button><div role=tablist><a role=tab href="/'+h+'">Posts</a><a role=tab href="/'+h+'/with_replies">Replies</a><a role=tab href="/'+h+'/reposts">Reposts</a><a role=tab href="/'+h+'/media">Media</a></div>';col.querySelectorAll('a[role=tab]')[2].onclick=e=>{e.preventDefault();list.remove();feed('UserRepostsTimeline',{h})};$('[data-testid$="-follow"]').onclick=()=>v1('friendships/create');$('[data-testid=userActions]').onclick=()=>{$('#menu').innerHTML='<div role=menu><div role=menuitem data-testid=addToList>Add/remove from Lists</div><div data-testid=mute>Mute</div><div data-testid=block>Block</div></div>';$('[data-testid=addToList]').onclick=()=>{$('#menu').innerHTML='';setTimeout(()=>{const was={};$('#menu').innerHTML='<div role=dialog><div role=checkbox aria-checked=true>Art and more<br>12 members</div><div role=checkbox aria-checked=false>News<br>13 members</div><button>Save</button></div>';document.querySelectorAll('[role=checkbox]').forEach((c,i)=>{was[i]=c.getAttribute('aria-checked');c.onclick=()=>c.setAttribute('aria-checked',c.getAttribute('aria-checked')=='true'?'false':'true')});$('[role=dialog] button').onclick=()=>{document.querySelectorAll('[role=checkbox]').forEach((c,i)=>{const on=c.getAttribute('aria-checked');if(on!=was[i])api(on=='true'?'ListAddMember':'ListRemoveMember',{listId:String(77+i),userId:h},'POST')});$('#menu').innerHTML=''}},200)};$('[data-testid=mute]').onclick=()=>v1('mutes/users/create');$('[data-testid=block]').onclick=()=>{$('#menu').innerHTML='<button data-testid=confirmationSheetConfirm>Block</button>';$('[data-testid=confirmationSheetConfirm]').onclick=()=>v1('blocks/create')}};api('UserByScreenName',{screen_name:h}).then(()=>{if(location.pathname==P&&!op)feed(k=='/with_replies'?'UserRepliesTimeline':k=='/media'?'UserMedia':'UserOriginalsTimeline',k=='/media'?{h,filter:new URLSearchParams(location.search).get('filter')||''}:{h})})}}
addEventListener('popstate',route);route();
const go=$('#go');if(go)go.onclick=()=>{fetch('/login').then(()=>location.href='/home')};
</script>`;
function start(port = 0) {
  let logins = 0;
  const s = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), json = (o, c = 200, h = {}) => { setTimeout(() => { r.writeHead(c, { 'content-type': 'application/json', ...h }); r.end(JSON.stringify(o)); }, state.slow); };
    if (u.pathname === '/login') { logins++; const me = logins === 1 ? 'mainacct' : 'second'; r.writeHead(200, { 'set-cookie': ['auth_token=zz; HttpOnly; Path=/', `me=${me}; Path=/`] }); return r.end('ok'); }
    // Stand-in for Google Translate: "EN:" in front, tags kept, the language guessed from the letters.
    if (u.pathname === '/translate_a/t') { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const qs = new URLSearchParams(b).getAll('q'); state.tr = (state.tr || 0) + qs.length;
      r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(qs.map((x) => /[\u3040-\u30ff]/.test(x) ? ['EN: ' + x.replace(/[\u3040-\u30ff\u4e00-\u9fff]+/g, 'words'), 'ja'] : [x, 'en']))); }); return; }
    if (u.pathname.startsWith('/clip/')) { const b = require('fs').readFileSync(require('path').join(__dirname, 'clip.mp4')); r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': b.length, 'accept-ranges': 'none' }); return r.end(b); }
    if (u.pathname.startsWith('/media/')) {
      if (u.pathname.endsWith('.mp4')) { const b = require('fs').readFileSync(require('path').join(__dirname, 'clip.mp4')); r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': b.length }); return r.end(b); }
      const hue = (parseInt(u.pathname.slice(7), 10) * 47) % 360; r.writeHead(200, { 'content-type': 'image/svg+xml' }); return r.end(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500"><rect width="600" height="500" fill="hsl(${hue} 45% 40%)"/></svg>`);
    }
    const g = u.pathname.match(/graphql\/\w+\/(\w+)/) || u.pathname.match(/1\.1\/(.+)\.json/);
    if (g) {
      const op = g[1], v = JSON.parse(u.searchParams.get('variables') || '{}'); state.hits.push({ op, v, cookie: (q.headers.cookie || '').match(/me=(\w+)/)?.[1] });
      if (state.limit) return json({ errors: [{ message: 'Rate limit' }] }, 429, { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 600) });
      if (state.refuse) return json({ errors: [{ message: 'You are unable to do that.' }] });
      switch (op) {
        case 'HomeTimeline': return json(timeline(100000, v.cursor, 50)); case 'HomeLatestTimeline': return json(timeline(200000, v.cursor, 50));
        case 'ListLatestTweetsTimeline': return json(timeline(300000 + Number(v.listId) * 100, v.cursor, 4)); case 'Bookmarks': return json(timeline(400000, v.cursor, 2)); case 'Likes': return json(timeline(410000, v.cursor, 2));
        case 'UserByScreenName': return json({ data: { user: user26(v.screen_name) } });
        case 'UserOriginalsTimeline': if (v.h === 'dan') { const t = timeline(470000, 0, 1); return json(v.cursor ? timeline(470000, 5, 1) : t); }
        // falls through
        case 'UserRepliesTimeline': return json(timeline(420000, v.cursor, 6)); case 'SearchTimeline': if (/min_faves/.test(v.rawQuery || '')) { const p = Number(v.cursor || 0), k = [3, 0, 2, 0, 4, 0, 0, 3][p] || 0, e = Array.from({ length: k }, (_, i) => ent(435000 + p * 10 + i, { h: 'bob', nort: true }));
          e.push({ entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: String(p + 1) } }); return json({ data: { s: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: e }] } } } }); }
          return json(timeline(430000, v.cursor, 9, { h: 'bob', nort: true }));
        case 'UserMedia': { const p = Number(v.cursor || 0), pages = v.filter === 'video' ? 2 : 3, base = v.filter === 'video' ? 490023 : 480000, ids = p < pages ? Array.from({ length: 20 }, (_, i) => base + (p * 20 + i) * (v.filter === 'video' ? 23 : 1)) : [];
          const items = ids.map((id) => ({ entryId: 'profile-grid-0-tweet-' + id, item: { itemContent: { itemType: 'TimelineTweet', tweet_results: tweet(id, { h: v.h, nort: true }) } } })), cur = [{ entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: String(p + 1) } }];
          return json({ data: { user: { result: { timeline: { timeline: { instructions: p ? [{ type: 'TimelineAddToModule', moduleEntryId: 'profile-grid-0', moduleItems: items }, { type: 'TimelineAddEntries', entries: cur }] : [{ type: 'TimelineAddEntries', entries: [{ entryId: 'profile-grid-0', content: { entryType: 'TimelineTimelineModule', items } }, ...cur] }] } } } } } }); }
        case 'GenericTimelineById': return json(v.cursor ? timeline(460000, 9, 1) : { data: { timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [...['Big match', '#Winter', 'New film'].map((n, i) => ({ entryId: 'trend-' + i, content: { itemContent: { itemType: 'TimelineTrend', name: n, trend_url: { url: 'twitter://search/?query=' + encodeURIComponent(n) }, trend_metadata: { domain_context: 'Sports · Trending', meta_description: (i + 1) + '2K posts' } } } })), ent(450001), ent(450002), { entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: '1' } }] }] } } } });
        case 'UserRepostsTimeline': return json(timeline(425000, v.cursor, 2));
        case 'TweetDetail': return json(v.cursor === 'z' ? { data: { t: { instructions: [{ type: 'TimelineAddToModule', moduleEntryId: 'conversationthread-600000', moduleItems: [600050, 600051].map((x) => ({ entryId: 'c' + x, item: { itemContent: { itemType: 'TimelineTweet', tweet_results: tweet(x, { nort: true, conv: Number(v.focalTweetId) - 1, re: '600001' }) } } })) }] } } } : thread(Number(v.focalTweetId), v.cursor));
        case 'ListsManagementPageTimeline': return json({ data: { v: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [{ entryId: 'list-mod', content: { items: ['Art & more', 'News'].map((n, i) => ({ entryId: 'l' + i, item: { itemContent: { itemType: 'TimelineTwitterList', list: { id_str: String(77 + i), name: n, member_count: 12 + i, mode: i ? 'Private' : 'Public', user_results: user('mainacct', 1) } } } })) } }] }] } } } });
        case 'FavoriteTweet': state.likes.add(v.tweet_id); return json({ data: { favorite_tweet: 'Done' } });
        default: return json({ data: {} });
      }
    }
    state.pages++; setTimeout(() => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page); }, state.page);
  });
  return new Promise((res) => s.listen(port, '127.0.0.1', () => { state.host = 'localhost:' + s.address().port; res({ s, state }); }));
}
module.exports = { start, tweet, timeline, thread, user26, state };
