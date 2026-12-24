'use strict';
// The live connection. Each account has its own separate sign-in (its own cookies), holding X's real website in a
// hidden page. That page loads and scrolls by itself; this file only reads the answers it receives, tells it which
// page to show, and presses the page's own Like / Bookmark / Follow buttons when the owner presses ours.
const { WebContentsView, session, shell } = require('electron');
const P = require('./xparse');

const LOGIN = /\/(login|i\/flow)/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FEED_OPS = {
  foryou: /^HomeTimeline$/, following: /^HomeLatestTimeline$/, list: /^ListLatestTweetsTimeline$|^ListTimeline/, bookmarks: /^Bookmarks$|^BookmarkTimeline/,
  likes: /^Likes$/, search: /^SearchTimeline$/, media: /^SearchTimeline$/,
  // X renamed these in late 2026; both names are accepted.
  profile: /^User(OriginalsTimeline|Tweets)$/, replies: /^User(RepliesTimeline|TweetsAndReplies)$/, reposts: /^User(Reposts|Retweets)Timeline$/,
  thread: /^TweetDetail$/, lists: /^ListsManagementPageTimeline$|^CombinedLists$|^ListOwnerships$/,
};
const enc = encodeURIComponent, HANDLE = /^[A-Za-z0-9_]{1,20}$/, ID = /^\d{1,25}$/;

class Account {
  constructor(n, live) { this.n = n; this.live = live; this.partition = 'persist:x-account-' + n; this.user = null; this.signed = false; this.pages = {}; this.gen = 0; this.feed = null; this.busy = Promise.resolve(); this.limits = {}; }
  get ses() { return session.fromPartition(this.partition); }
  async refresh() {
    const cs = await this.ses.cookies.get({ url: this.live.origin }).catch(() => []);
    this.signed = cs.some((c) => c.name === 'auth_token' && c.value);
    if (!this.signed) this.user = null;
    return this.signed;
  }
}

class XLive {
  constructor({ win, send, log, origin, readSaved, writeSaved }) {
    Object.assign(this, { win, send, log, readSaved, writeSaved });
    this.origin = origin || 'https://x.com';
    this.accounts = [1, 2].map((n) => new Account(n, this));
    this.stats = {}; this.shapes = {}; this.other = {}; this.pending = 0; this.showing = null; this.waiters = new Set();
    const saved = readSaved() || {};
    this.accounts.forEach((a) => { a.user = (saved.users || {})[a.n] || null; });
    win.on('resize', () => this.layout());
  }
  acct(n) { const a = this.accounts.find((x) => x.n === Number(n)); if (!a) throw new Error('No such account.'); return a; }
  saveUsers() { const users = {}; this.accounts.forEach((a) => { if (a.user) users[a.n] = a.user; }); this.writeSaved({ users }); }
  async state() {
    await Promise.all(this.accounts.map((a) => a.refresh()));
    return { accounts: this.accounts.map((a) => ({ n: a.n, signed: a.signed, user: a.user })), showing: this.showing };
  }

  /* ---- the hidden pages ---- */
  page(a, kind) {
    let p = a.pages[kind];
    if (p && !p.wc.isDestroyed()) return p;
    const view = new WebContentsView({ webPreferences: { partition: a.partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    const wc = view.webContents;
    p = a.pages[kind] = { view, wc, a, kind, req: new Map(), gen: 0, visited: new Set(), stash: {}, loaded: 0 };
    this.lighten(a);
    wc.setAudioMuted(true);
    this.place(p);
    this.win.contentView.addChildView(view);
    wc.setWindowOpenHandler(({ url }) => {
      // "Sign in with Google / Apple" needs its own small window with the same sign-in; other links go to the browser.
      if (/^https:\/\/(accounts\.google\.com|appleid\.apple\.com)\//.test(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, webPreferences: { partition: a.partition, contextIsolation: true, nodeIntegration: false, sandbox: true } } };
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('did-navigate', () => this.checkSignIn(a));
    wc.on('did-navigate-in-page', () => this.checkSignIn(a));
    wc.on('did-fail-load', (_e, code, desc, _u, main) => { if (main && code !== -3) { this.log(`X page didn't load: ${desc}`); this.send('x:error', { n: a.n, message: `X's page didn't load (${desc}). Check your internet connection, then press Refresh.` }); } });
    wc.on('render-process-gone', (_e, d) => { this.log(`X page stopped: ${d.reason}`); this.drop(p); this.send('x:error', { n: a.n, message: "X's hidden page stopped. Press Refresh to start it again." }); });
    this.listen(p);
    return p;
  }
  // Hidden pages don't need pictures, videos or fonts: without them X's page starts and moves much faster.
  lighten(a) {
    if (a.light) return; a.light = true;
    a.ses.webRequest.onBeforeRequest({ urls: ['https://*.twimg.com/*', this.origin + '/media/*'] }, (d, cb) => {
      const p = Object.values(a.pages).find((x) => !x.wc.isDestroyed() && x.wc.id === d.webContentsId);
      const on = !p || (this.showing && this.showing.n === a.n && this.showing.kind === p.kind);
      if (!on && /^(image|media|font|imageset)$/i.test(d.resourceType)) { p.bare = true; return cb({ cancel: true }); }
      cb({});
    });
  }
  // Goes to one of X's pages. Once X is open this works like clicking a link inside it, so nothing is loaded again.
  async go(p, url, full) {
    const here = p.wc.getURL();
    if (!full && p.loaded && here.startsWith(this.origin) && !LOGIN.test(here)) {
      const ok = await this.js(p, `()=>{const u=${JSON.stringify(url)};if(location.pathname+location.search!==u){history.pushState({key:Math.random().toString(36).slice(2,8),state:{}},'',u);dispatchEvent(new PopStateEvent('popstate',{state:history.state}))}window.scrollTo(0,0);return 1}`).catch(() => 0);
      if (ok) return 'soft';
    }
    this.log(`Loading X's page (${p.kind}, account ${p.a.n})`);
    p.visited = new Set(); p.stash = {}; p.loaded = 0; p.bare = false;
    p.wc.loadURL(this.origin + url).catch(() => {}); p.loaded = Date.now();
    return 'full';
  }
  // Opens the two helper pages (replies, buttons) in the background, so the first click on either is quick too.
  warm(a) {
    if (a.warmed) return; a.warmed = true;
    ['act', 'thread'].forEach((k, i) => setTimeout(() => { if (this.win.isDestroyed() || !a.signed) return; const p = this.page(a, k); if (!p.loaded) this.go(p, '/settings/about', true); }, 600 + i * 1500));
  }
  drop(p) { try { this.win.contentView.removeChildView(p.view); } catch {} try { p.wc.close(); } catch {} if (p.a.pages[p.kind] === p) delete p.a.pages[p.kind]; if (p.kind !== 'feed') p.a.warmed = false; }
  place(p) {
    const [w, h] = this.win.getContentSize();
    const on = this.showing && this.showing.n === p.a.n && this.showing.kind === p.kind;
    // Pages added to a window always sit on top of the app, so a hidden one is kept at the window's bottom corner with a single dot showing,
    // at a normal size. That dot matters: Chromium slows pages that are fully out of sight to a crawl.
    p.view.setBounds(on ? { x: 0, y: 48, width: w, height: Math.max(100, h - 48) } : { x: w - 1, y: h - 1, width: Math.max(1000, Math.min(w, 1400)), height: Math.max(700, h) });
  }
  layout() { this.accounts.forEach((a) => Object.values(a.pages).forEach((p) => this.place(p))); }

  /* ---- reading the answers X sends to its own page ---- */
  listen(p) {
    const d = p.wc.debugger;
    try { d.attach('1.3'); } catch (e) { this.log('Could not listen to the X page: ' + e.message); return; }
    d.on('detach', (_e, why) => { if (!p.wc.isDestroyed()) this.log('Stopped listening to the X page: ' + why); });
    d.on('message', (_e, method, m) => {
      if (method === 'Network.requestWillBeSent') {
        const u = m.request.url;
        if (!/\/i\/api\//.test(u) || m.request.method === 'OPTIONS') return;
        p.req.set(m.requestId, { url: u, op: P.opOf(u), vars: P.varsOf(u, m.request.postData), gen: p.gen, status: 0 });
      } else if (method === 'Network.responseReceived') {
        const r = p.req.get(m.requestId); if (r) { r.status = m.response.status; r.reset = Object.entries(m.response.headers || {}).find(([k]) => k.toLowerCase() === 'x-rate-limit-reset'); }
      } else if (method === 'Network.loadingFailed') p.req.delete(m.requestId);
      else if (method === 'Network.loadingFinished') {
        const r = p.req.get(m.requestId); if (!r) return; p.req.delete(m.requestId);
        d.sendCommand('Network.getResponseBody', { requestId: m.requestId }).then((b) => {
          let j = null; try { j = JSON.parse(b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body); } catch {}
          this.answer(p, r, j);
        }).catch(() => this.answer(p, r, null));
      }
    });
    d.sendCommand('Network.enable', { maxTotalBufferSize: 60e6, maxResourceBufferSize: 20e6 }).catch(() => {});
  }
  answer(p, r, json) {
    const s = this.stats[r.op] || (this.stats[r.op] = { seen: 0, tweets: 0, unread: 0, status: {} });
    s.seen++; s.status[r.status] = (s.status[r.status] || 0) + 1;
    for (const w of [...this.waiters]) if (w.p === p && w.test(r)) { this.waiters.delete(w); w.done({ r, json }); }
    const u = json && /^UserByScreenName$/.test(r.op) ? P.findUser(json) : null;
    if (u && !u.followers_count && !u.statuses_count) this.shapes.UserByScreenName = P.shape(json);
    if (u && p.kind === 'feed' && r.gen === p.gen) this.send('x:user', { n: p.a.n, token: p.token, user: u });
    if (json && r.status < 400 && /^Home(Latest)?Timeline$/.test(r.op) && !r.vars.cursor) p.stash[r.op] = { r, json, at: Date.now() };
    const f = p.feed;
    if (!f || r.gen !== p.gen || !FEED_OPS[f.kind]) return;
    if (!FEED_OPS[f.kind].test(r.op)) { if (/Timeline|Tweets/.test(r.op)) (this.other[f.kind] = this.other[f.kind] || {})[r.op] = 1; return; }
    this.deliver(p, r, json);
  }
  deliver(p, r, json) {
    const f = p.feed, s = this.stats[r.op];
    if (f.kind === 'list' && r.vars.listId && String(r.vars.listId) !== String(f.id)) return;
    if (f.kind === 'thread' && r.vars.focalTweetId && String(r.vars.focalTweetId) !== String(f.id)) return;
    p.last = Date.now();
    if (r.status === 429) {
      const at = r.reset ? Number(r.reset[1]) * 1000 : 0; const till = p.a.limits[f.kind] = at || Date.now() + 15 * 60e3;
      this.log(`X says to slow down (${r.op})`); this.send('x:error', { n: p.a.n, token: p.token, limited: till, message: 'X has asked this account to slow down.' }); return;
    }
    if (r.status >= 400 || !json) { this.send('x:error', { n: p.a.n, token: p.token, message: `X answered with an error (${r.status || 'no answer'}).` }); return; }
    const t = P.parseTimeline(json); s.tweets += t.tweets.length; s.unread += t.unread;
    if (!t.found || (t.entries && !t.tweets.length && !t.lists.length && !t.users.length && !t.ads)) { this.shapes[r.op] = P.shape(json); this.log(`${r.op}: nothing readable in the answer (${t.entries} entries)`); }
    p.answers = (p.answers || 0) + 1; p.press = t.press; p.end = !t.press && (!t.bottom || (!!r.vars.cursor && !t.tweets.length && !t.lists.length));
    this.send('x:tweets', { n: p.a.n, token: p.token, tweets: t.tweets, lists: t.lists, end: !!p.end, press: !!t.press });
    if (p.kind === 'feed') this.warm(p.a);
  }
  waitAnswer(p, test, ms, tag) { return new Promise((res) => { const w = { p, test, tag, done: (v) => { clearTimeout(tm); res(v); } }; const tm = setTimeout(() => { this.waiters.delete(w); res(null); }, ms); this.waiters.add(w); }); }
  forget(p, tag) { for (const w of [...this.waiters]) if (w.p === p && w.tag === tag) { this.waiters.delete(w); w.done(null); } }
  // Runs straight away, even while the page is still loading.
  async js(p, code) {
    const v = await p.wc.debugger.sendCommand('Runtime.evaluate', { expression: `(${code})()`, returnByValue: true, awaitPromise: true, userGesture: true });
    if (v.exceptionDetails) throw new Error('page script'); return v.result.value;
  }
  async until(p, code, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await this.js(p, code); if (v) return v; } catch {} await wait(40); } return null; }

  /* ---- signing in ---- */
  async signIn(n) { const a = this.acct(n), p = this.page(a, 'feed'); p.gen++; p.feed = null; await this.show(n, 'feed'); p.loaded = 0; p.wc.loadURL(this.origin + '/i/flow/login').catch(() => {}); }
  async signOut(n) {
    const a = this.acct(n); this.hide(); Object.values(a.pages).forEach((p) => this.drop(p));
    await a.ses.clearStorageData(); a.user = null; a.signed = false; this.saveUsers(); this.send('x:state', await this.state());
  }
  async checkSignIn(a) {
    const was = a.signed; await a.refresh();
    if (a.signed && (!was || !a.user)) {
      const p = a.pages.feed; if (!p || a.finding) return; a.finding = true;
      const h = await this.until(p, `()=>{const e=document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');return e&&e.getAttribute('href').split('/').pop()}`, 20000);
      a.finding = false;
      if (h && HANDLE.test(h)) {
        const img = await this.js(p, `()=>{const e=document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"] img');return e?e.src:''}`).catch(() => '');
        a.user = { screen_name: h, img: String(img || '') }; this.saveUsers(); this.log(`Account ${a.n} is signed in`);
      }
      this.send('x:state', await this.state()); if (h) this.send('x:signed', { n: a.n });
    } else if (was !== a.signed) this.send('x:state', await this.state());
  }
  async show(n, kind = 'feed', url) {
    const a = this.acct(n), p = this.page(a, kind); this.showing = { n: a.n, kind }; p.wc.setAudioMuted(false); this.layout(); p.wc.focus(); if (!url && p.bare) { p.bare = false; p.visited = new Set(); p.stash = {}; p.wc.reload(); }
    if (url) { const u = new URL(url, this.origin); if (u.origin !== this.origin) throw new Error('That is not an X page.'); p.bare = false; p.loaded = 0; p.wc.loadURL(u.href).catch(() => {}); p.loaded = 1; }
    this.send('x:state', await this.state());
  }
  async hide() { const s = this.showing; this.showing = null; if (s) { const p = this.acct(s.n).pages[s.kind]; if (p) p.wc.setAudioMuted(true); } this.layout(); this.win.webContents.focus(); this.send('x:state', await this.state()); }

  /* ---- feeds ---- */
  urlOf(a, f) {
    const me = a.user && a.user.screen_name, h = String(f.id || '').replace(/^@/, '');
    const need = (ok, what) => { if (!ok) throw new Error(what); };
    switch (f.kind) {
      case 'foryou': case 'following': return '/home';
      case 'list': need(ID.test(f.id), 'That list address is not valid.'); return '/i/lists/' + f.id;
      case 'bookmarks': return '/i/bookmarks';
      case 'likes': need(me, 'Your handle is not known yet. Open Following first.'); return `/${me}/likes`;
      case 'lists': need(me, 'Your handle is not known yet. Open Following first.'); return `/${me}/lists`;
      case 'profile': need(HANDLE.test(h), 'That is not a valid handle.'); return '/' + h;
      case 'replies': need(HANDLE.test(h), 'That is not a valid handle.'); return `/${h}/with_replies`;
      case 'reposts': need(HANDLE.test(h), 'That is not a valid handle.'); return '/' + h;
      // X's own Media tab now lists videos only, so its search is used: pictures and videos together.
      case 'media': need(HANDLE.test(h), 'That is not a valid handle.'); return `/search?q=${enc(`from:${h} filter:media`)}&src=typed_query&f=live`;
      case 'search': return `/search?q=${enc(f.id)}&src=typed_query${f.top ? '' : '&f=live'}`;
      case 'thread': need(ID.test(f.id), 'That tweet address is not valid.'); return `/${HANDLE.test(f.h || '') ? f.h : 'i'}/status/${f.id}`;
    }
    throw new Error('Unknown page.');
  }
  async open(n, f, token, fresh) {
    const a = this.acct(n), t0 = Date.now(); if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    const p = this.page(a, f.kind === 'thread' ? 'thread' : 'feed'); const lim = () => a.limits[f.kind] || 0; if (lim() > Date.now()) throw new Error('X has asked this account to slow down here. Try again ' + new Date(lim()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.');
    const url = this.urlOf(a, f), key = f.kind + url; p.gen++; p.feed = f; p.token = token; p.end = false; p.press = ''; p.answers = 0; p.busy = false; const g = p.gen;
    const home = f.kind === 'foryou' || f.kind === 'following', op = f.kind === 'foryou' ? 'HomeTimeline' : 'HomeLatestTimeline';
    const old = home && !fresh && p.stash[op], seen = p.visited.has(key);
    let how = await this.go(p, url, fresh); p.visited.add(key);
    const tab = () => {
      if (home) return this.until(p, `()=>{const t=[...document.querySelectorAll('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]')];if(t.length<2)return 0;const e=t[${f.kind === 'foryou' ? 0 : 1}];if(e.getAttribute('aria-selected')!=='true')e.click();return 1}`);
      if (f.kind === 'reposts') return this.until(p, `()=>{const c=document.querySelector('[data-testid="primaryColumn"]'),t=c?[...c.querySelectorAll('[role="tablist"] [role="tab"]')]:[];if(t.length<3)return 0;const at=e=>(e.getAttribute('href')||(e.querySelector('a')||{getAttribute(){}}).getAttribute('href')||'');const e=t.find(x=>/repost|retweet/i.test(at(x)))||t[2];if(!location.pathname.toLowerCase().startsWith('/${String(f.id).toLowerCase()}'))return 0;e.click();return 1}`);
      return true;
    };
    const tabbed = tab(); // X remembers the last tab, so the one that was asked for is pressed
    // Answered already: X's page fetched it earlier and won't ask again, so carry on from there.
    if (how === 'soft' && old && Date.now() - old.at < 10 * 60e3 && !seen) { await tabbed; if (g === p.gen) this.deliver(p, { ...old.r, gen: g }, old.json); return { ok: true }; }
    if (how === 'soft' && seen) { await tabbed; return { ok: true, resumed: true }; }
    const answered = async (ms) => { const end = Date.now() + ms; while (g === p.gen && !p.answers && !(lim() > Date.now()) && Date.now() < end) await wait(25); return p.answers || g !== p.gen || lim() > Date.now(); };
    if (how === 'soft' && !(await answered(3500))) { this.log(`${f.kind}: moving inside X's page did nothing, loading it instead`); how = 'full'; await this.go(p, url, true); p.visited.add(key); tab(); }
    if (!(await answered(20000))) {
      this.log(`${f.kind}: no readable answer after 20 seconds. X sent: ${Object.keys(this.other[f.kind] || {}).join(', ') || 'nothing like a feed'}`);
      p.visited.delete(key); throw new Error(LOGIN.test(p.wc.getURL()) ? 'X is asking you to sign in again.' : "Nothing arrived from X. Press “Show X's page” to see what it says.");
    }
    if (g === p.gen) this.time(`${f.kind} ${how}`, Date.now() - t0);
    return { ok: true };
  }
  time(k, ms) { const s = (this.speed = this.speed || {})[k] || (this.speed[k] = { n: 0, avgMs: 0, maxMs: 0 }); s.avgMs = Math.round((s.avgMs * s.n + ms) / ++s.n); s.maxMs = Math.max(s.maxMs, ms); }
  // One more page of the feed, by scrolling X's page to the bottom as you would.
  async more(n, kind) {
    const p = this.acct(n).pages[kind === 'thread' ? 'thread' : 'feed']; if (!p || !p.feed) return { end: true }; if (p.end) return { end: true };
    const lt = p.a.limits[p.feed.kind] || 0; if (lt > Date.now()) return { limited: lt }; if (p.busy) return { busy: true };
    p.busy = true; const g = p.gen, before = p.answers, t0 = Date.now(), op = FEED_OPS[p.feed.kind], press = p.press;
    try {
      let done = false; const got = this.waitAnswer(p, (r) => r.gen === g && op.test(r.op), 12000, 'more'); got.then(() => { done = true; });
      for (let i = 0; i < 10 && !done && g === p.gen; i++) {
        // A small step back first, so X's page notices when it was already at the bottom. "Show more replies" has to be pressed.
        await this.js(p, `()=>{const h=document.documentElement.scrollHeight;if(${i ? 1 : 0})window.scrollTo(0,Math.max(0,h-innerHeight-600));window.scrollTo(0,h);if(${press ? 1 : 0}){const c=[...document.querySelectorAll('[data-testid="cellInnerDiv"]')].reverse().find(x=>!x.querySelector('article')&&x.querySelector('button,[role="button"]'));if(c)c.querySelector('button,[role="button"]').click()}return 1}`).catch(() => {});
        for (let k = 0; k < 40 && !done; k++) await wait(25);
      }
      if (!done) this.forget(p, 'more');
      await got; const none = g === p.gen && p.answers === before; if (none) this.log(`${p.feed.kind}: scrolling brought nothing more`); else this.time(p.feed.kind + ' more', Date.now() - t0);
      return { end: !!p.end, none };
    } finally { if (g === p.gen) p.busy = false; }
  }

  /* ---- one press here = one press of X's own button ---- */
  act(n, what, id, h) {
    const a = this.acct(n); this.pending++; const run = a.busy.then(() => this.doAct(a, what, String(id), h)); a.busy = run.catch(() => {}); a.busy.then(() => { this.pending--; }); return run;
  }
  async doAct(a, what, id, h) {
    const T = {
      like: ['like', /^FavoriteTweet$/], unlike: ['unlike', /^UnfavoriteTweet$/], bookmark: ['bookmark', /^CreateBookmark$/], unbookmark: ['removeBookmark', /^DeleteBookmark$/],
      follow: ['-follow', /friendships\/create$/], unfollow: ['-unfollow', /friendships\/destroy$/, 1], mute: ['mute', /mutes\/users\/create$/], unmute: ['mute', /mutes\/users\/destroy$/], block: ['block', /blocks\/create$/, 1], unblock: ['-unblock', /blocks\/destroy$/, 1],
    }[what];
    if (!T) throw new Error('Unknown action.');
    if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    const t0 = Date.now(), [btn, op, confirm] = T, tweet = /like|bookmark/.test(what);
    if (tweet ? !ID.test(id) : !HANDLE.test(id)) throw new Error('That address is not valid.');
    if (this.showing && this.showing.kind === 'act') await this.hide();
    // The tweet that was asked for, not a reply or the tweet it answers.
    const art = `[...document.querySelectorAll('article[data-testid="tweet"]')].find(x=>[...x.querySelectorAll('a[href*="/status/"]')].some(l=>l.querySelector('time')&&l.getAttribute('href').split('/status/')[1].split('/')[0]===${JSON.stringify(id)}))`;
    // On a profile: only once the page really shows that person.
    const col = `(c=>c&&[...c.querySelectorAll('[data-testid="UserName"]')].some(u=>(' '+u.innerText.replace(/\\s+/g,' ')+' ').toLowerCase().includes('@'+${JSON.stringify(id.toLowerCase())}+' '))?c:null)(document.querySelector('[data-testid="primaryColumn"]'))`;
    const click = (sel, scope) => `()=>{const root=${scope};if(!root)return 0;const e=root.querySelector(${JSON.stringify(sel)});if(!e)return 0;e.click();return 1}`;
    let p = null, heard = null, ok = null;
    const listen = (q) => { p = q; heard = this.waitAnswer(q, (r) => op.test(r.op), 20000, 'act'); };
    const quiet = () => { this.forget(p, 'act'); heard = null; };
    // Often the tweet is already on a page that's open: press it right there.
    if (tweet) for (const k of ['thread', 'feed', 'act']) {
      const q = a.pages[k]; if (!q || !q.loaded || q.wc.isDestroyed()) continue; listen(q);
      ok = await this.js(q, click(`[data-testid="${btn}"]`, art)).catch(() => 0); if (ok) break; quiet();
    }
    if (!ok) {
      const q = this.page(a, 'act'), url = tweet ? `/${HANDLE.test(h || '') ? h : 'i'}/status/${id}` : '/' + id;
      const press = async (how) => {
        await this.go(q, url, how); listen(q); const ms = how ? 15000 : 5000, by = (sel, scope) => this.until(q, click(sel, scope), ms); let r;
        if (tweet) r = await by(`[data-testid="${btn}"]`, art);
        else if (btn[0] === '-') r = await by(`[data-testid$="${btn}"]`, `(c=>c&&c.querySelector('[data-testid="placementTracking"]'))(${col})`);
        else { r = await by('[data-testid="userActions"]', col); if (r) r = await by(`[data-testid="${btn}"]`, `document.querySelector('[role="menu"]')`); }
        if (r && confirm) r = await by('[data-testid="confirmationSheetConfirm"]', 'document');
        return r;
      };
      ok = await press(false); if (!ok) { quiet(); ok = await press(true); }
    } else if (confirm) ok = await this.until(p, click('[data-testid="confirmationSheetConfirm"]', 'document'));
    if (!ok) { quiet(); this.log(`${what}: button not found on X's page`); throw new Error("Couldn't find that button on X's page, so nothing was changed."); }
    const x = await heard; if (!x) { this.log(`${what}: no answer`); throw new Error("X didn't confirm it. Check on X before trying again."); }
    const err = x.json && x.json.errors && x.json.errors[0];
    if (x.r.status >= 400 || err) { this.log(`${what}: refused (${x.r.status})`); throw new Error('X refused: ' + String((err && err.message) || 'error ' + x.r.status)); }
    this.time(what, Date.now() - t0); return { ok: true };
  }
  report() { return { stats: this.stats, shapes: this.shapes, unexpected: this.other, speed: this.speed, accounts: this.accounts.map((a) => ({ n: a.n, signed: a.signed, handleKnown: !!a.user })) }; }
}
module.exports = { XLive };
