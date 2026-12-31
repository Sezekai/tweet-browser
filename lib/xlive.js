'use strict';
// The live connection. Each account has its own separate sign-in (its own cookies), holding X's real website in a
// hidden page. That page loads and scrolls by itself; this file only reads the answers it receives, tells it which
// page to show, and presses the page's own Like / Bookmark / Follow buttons when the owner presses ours.
const { BrowserWindow, WebContentsView, session, shell } = require('electron');
const P = require('./xparse');

const LOGIN = /\/(login|i\/flow)/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FEED_OPS = {
  foryou: /^HomeTimeline$/, following: /^HomeLatestTimeline$/, list: /^ListLatestTweetsTimeline$|^ListTimeline/, bookmarks: /^Bookmarks$|^BookmarkTimeline/,
  likes: /^Likes$/, search: /^SearchTimeline$/, media: /^(UserMedia\w*|SearchTimeline)$/,
  // X renamed these in late 2026; both names are accepted.
  profile: /^User(OriginalsTimeline|Tweets)$/, replies: /^User(RepliesTimeline|TweetsAndReplies)$/, reposts: /^User(Reposts|Retweets)Timeline$/,
  explore: /^(ExplorePage|GenericTimelineById|ExploreSidebar)$/,
  thread: /^TweetDetail$/, lists: /^ListsManagementPageTimeline$|^CombinedLists$|^ListOwnerships$/,
};
const TABS = ['for_you', 'trending', 'news', 'sports', 'entertainment'], BAR = 36, STRIP = 48;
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
  // Working pages live in windows that are never shown and draw to memory, so X runs them at full speed whatever the
  // screen scaling, zoom or window state. (They used to sit in the app's corner with one dot showing. At 125% scaling
  // that dot could round away, and Windows then slowed X to two frames a second.)
  // They're narrow, so X leaves out its sidebar, and tall, so more tweets arrive per scroll.
  page(a, kind) {
    let p = a.pages[kind];
    if (p && !p.wc.isDestroyed()) return p;
    const web = { partition: a.partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }, seen = kind === 'view';
    const box = seen ? new WebContentsView({ webPreferences: web }) : new BrowserWindow({ show: false, width: 800, height: 2000, skipTaskbar: true, webPreferences: { ...web, offscreen: true } });
    const wc = box.webContents;
    p = a.pages[kind] = { box, wc, a, kind, req: new Map(), gen: 0, visited: new Set(), stash: {}, loaded: 0, asked: 0, busyAt: 0 };
    this.lighten(a);
    wc.setAudioMuted(!seen);
    if (seen) { this.place(p); this.win.contentView.addChildView(box); } else this.wake(p);
    wc.setWindowOpenHandler(({ url }) => {
      // "Sign in with Google / Apple" needs its own small window with the same sign-in; other links go to the browser.
      if (/^https:\/\/(accounts\.google\.com|appleid\.apple\.com)\//.test(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, webPreferences: { partition: a.partition, contextIsolation: true, nodeIntegration: false, sandbox: true } } };
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    // On X's page shown in the app, the mouse's back button goes back inside it, and from its first page back to the app.
    if (seen) {
      wc.on('dom-ready', () => wc.executeJavaScript(`if(!window.__tbb){window.__tbb=1;addEventListener('mouseup',e=>{if(e.button===3||e.button===4){e.preventDefault();e.stopPropagation();console.log(e.button===3?'__tb_back__':'__tb_fwd__')}},true);addEventListener('mousedown',e=>{if(e.button===3||e.button===4)e.preventDefault()},true)}`).catch(() => {}));
      wc.on('console-message', (e) => { const m = e && e.message; if (m === '__tb_back__') this.viewBack(); else if (m === '__tb_fwd__' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); });
    }
    wc.on('did-navigate', () => this.checkSignIn(a));
    wc.on('did-navigate-in-page', () => this.checkSignIn(a));
    wc.on('did-fail-load', (_e, code, desc, _u, main) => { if (main && code !== -3) { this.log(`X page didn't load: ${desc}`); this.send('x:error', { n: a.n, message: `X's page didn't load (${desc}). Check your internet connection, then press Refresh.` }); } });
    wc.on('render-process-gone', (_e, d) => { this.log(`X page stopped: ${d.reason}`); this.drop(p); this.send('x:error', { n: a.n, message: "X's hidden page stopped. Press Refresh to start it again." }); });
    this.listen(p);
    if (this.peeking && this.peeking.n === a.n && this.peeking.kind === kind) this.attachPeek(p);
    return p;
  }
  // Hidden pages don't need pictures, videos or fonts: without them X's page starts and moves much faster.
  lighten(a) {
    if (a.light) return; a.light = true;
    a.ses.webRequest.onBeforeRequest({ urls: ['https://*.twimg.com/*', this.origin + '/media/*'] }, (d, cb) => {
      const p = Object.values(a.pages).find((x) => !x.wc.isDestroyed() && x.wc.id === d.webContentsId);
      cb(p && p.kind !== 'view' && /^(image|media|font|imageset)$/i.test(d.resourceType) ? { cancel: true } : {});
    });
  }
  // Full speed while something is being asked for; almost asleep otherwise, so idle pages cost next to nothing.
  wake(p) {
    if (p.kind === 'view' || p.wc.isDestroyed()) return;
    if (!p.awake) { p.awake = true; p.wc.setFrameRate(60); }
    clearTimeout(p.nap); p.nap = setTimeout(() => { if (p.wc.isDestroyed()) return; if (p.busy || [...this.waiters].some((w) => w.p === p)) return this.wake(p); p.awake = false; p.wc.setFrameRate(p.peekOff ? 10 : 1); }, 5000);
    if (p.kind === 'act') { clearTimeout(p.bye); p.bye = setTimeout(() => { if (!this.pending) this.drop(p); }, 4 * 60e3); }
  }
  // Goes to one of X's pages. Once X is open this works like clicking a link inside it, so nothing is loaded again.
  async go(p, url, full) {
    this.wake(p);
    const here = p.wc.getURL();
    if (!full && p.loaded && here.startsWith(this.origin) && !LOGIN.test(here)) {
      const ok = await this.js(p, `()=>{const u=${JSON.stringify(url)};if(location.pathname+location.search!==u){history.pushState({key:Math.random().toString(36).slice(2,8),state:{}},'',u);dispatchEvent(new PopStateEvent('popstate',{state:history.state}))}window.scrollTo(0,0);return 1}`).catch(() => 0);
      if (ok) return 'soft';
    }
    this.log(`Loading X's page (${p.kind}, account ${p.a.n})`);
    p.visited = new Set(); p.stash = {}; p.loaded = 0;
    p.wc.loadURL(this.origin + url).catch(() => {}); p.loaded = Date.now();
    return 'full';
  }
  // Opens the page used for replies in the background, so the first click on a tweet is quick too.
  warm(a) {
    if (a.warmed) return; a.warmed = true;
    setTimeout(() => { if (this.win.isDestroyed() || !a.signed) return; const p = this.page(a, 'thread'); if (!p.loaded) this.go(p, '/settings/about', true); }, 900);
  }
  drop(p) {
    if (p.peekOff) p.peekOff(); clearTimeout(p.nap); clearTimeout(p.bye); if (p.a.pages[p.kind] === p) delete p.a.pages[p.kind]; if (p.kind === 'thread') p.a.warmed = false;
    try { if (p.kind === 'view') { this.win.contentView.removeChildView(p.box); p.wc.close(); } else p.box.destroy(); } catch {}
  }
  /* ---- F3: a live picture of a hidden page, exactly as the app sees it ---- */
  peek(n, kind, on) {
    this.accounts.forEach((a) => Object.values(a.pages).forEach((p) => { if (p.peekOff) p.peekOff(); }));
    clearInterval(this.peekTimer); this.peeking = on ? { n: Number(n), kind: kind || 'feed' } : null;
    if (!on) return null;
    const p = this.acct(n).pages[this.peeking.kind]; if (p && p.kind !== 'view') this.attachPeek(p);
    this.peekTimer = setInterval(() => this.send('x:peek', this.peekInfo()), 1000);
    return this.peekInfo();
  }
  peekInfo() {
    const k = this.peeking; if (!k) return null; const p = this.acct(k.n).pages[k.kind];
    if (!p || p.wc.isDestroyed()) return { kind: k.kind, open: false };
    return { kind: k.kind, open: true, url: p.wc.getURL().replace(this.origin, ''), page: p.feed ? p.feed.kind : '', fetching: [...p.req.values()].some((r) => r.gen === p.gen && /graphql/.test(r.url)), end: !!p.end, answers: p.answers || 0, lastN: p.lastN, busy: !!p.busy };
  }
  attachPeek(p) {
    if (p.peekOff) p.peekOff();
    let last = 0, tm = null; const wc = p.wc;
    const shot = (img) => { last = Date.now(); const small = img.resize({ width: 400 }); this.send('x:peek', { ...this.peekInfo(), img: 'data:image/jpeg;base64,' + small.toJPEG(70).toString('base64') }); };
    const fn = (_e, _d, img) => { clearTimeout(tm); if (Date.now() - last > 250) shot(img); else tm = setTimeout(() => { if (!wc.isDestroyed()) wc.capturePage().then(shot).catch(() => {}); }, 260); };
    wc.on('paint', fn); wc.setFrameRate(10); wc.invalidate();
    p.peekOff = () => { clearTimeout(tm); if (!wc.isDestroyed()) { wc.off('paint', fn); if (!p.awake) wc.setFrameRate(1); } p.peekOff = null; };
  }
  async peekScroll(dy) { const k = this.peeking; const p = k && this.acct(k.n).pages[k.kind]; if (!p || p.kind === 'view') return; this.wake(p); await this.js(p, `()=>{scrollBy(0,${Math.max(-3000, Math.min(3000, Number(dy) || 0))});return 1}`).catch(() => 0); }
  end() { clearInterval(this.peekTimer); this.accounts.forEach((a) => Object.values(a.pages).forEach((p) => this.drop(p))); }
  place(p) { const [w, h] = this.win.getContentSize(), top = Math.round(STRIP * this.win.webContents.getZoomFactor()) + (this.win.isFullScreen() ? 0 : BAR); p.box.setBounds({ x: 0, y: top, width: w, height: Math.max(100, h - top) }); }
  layout() { this.accounts.forEach((a) => { if (a.pages.view) this.place(a.pages.view); }); }

  /* ---- reading the answers X sends to its own page ---- */
  listen(p) {
    const d = p.wc.debugger;
    try { d.attach('1.3'); } catch (e) { this.log('Could not listen to the X page: ' + e.message); return; }
    d.on('detach', (_e, why) => { if (!p.wc.isDestroyed()) this.log('Stopped listening to the X page: ' + why); });
    d.on('message', (_e, method, m) => {
      if (method === 'Network.requestWillBeSent') {
        const u = m.request.url;
        if (!/\/i\/api\//.test(u) || m.request.method === 'OPTIONS') return;
        const op = P.opOf(u); p.req.set(m.requestId, { url: u, op, vars: P.varsOf(u, m.request.postData), gen: p.gen, status: 0 });
        if (/graphql/.test(u)) p.busyAt = Date.now();
        if (p.feed && FEED_OPS[p.feed.kind] && FEED_OPS[p.feed.kind].test(op)) p.asked++;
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
    if (/graphql/.test(r.url)) p.busyAt = Date.now();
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
    if (!t.found || (t.entries && !t.tweets.length && !t.lists.length && !t.users.length && !t.trends.length && !t.ads)) { this.shapes[r.op] = P.shape(json); this.log(`${r.op}: nothing readable in the answer (${t.entries} entries)`); }
    // Searches often send a page with nothing in it and carry on after it (X looks through time a slice at a time),
    // so only a few empty pages in a row, or the same place twice, mean the end there. Elsewhere one empty page does.
    const empty = !t.tweets.length && !t.lists.length && !t.trends.length, search = /^SearchTimeline$/.test(r.op);
    p.emptyRun = empty && r.vars.cursor ? (p.emptyRun || 0) + 1 : 0; const again = !!t.bottom && t.bottom === p.lastBottom; p.lastBottom = t.bottom; p.lastN = t.tweets.length;
    p.answers = (p.answers || 0) + 1; p.press = t.press; p.end = !t.press && (!t.bottom || again || (!!r.vars.cursor && empty && (!search || p.emptyRun >= 4)));
    this.send('x:tweets', { n: p.a.n, token: p.token, tweets: t.tweets, lists: t.lists, trends: t.trends, end: !!p.end, press: !!t.press });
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
  async signIn(n) { await this.show(n, '/i/flow/login', 'sign'); }
  async signOut(n) {
    const a = this.acct(n); this.hide(); Object.values(a.pages).forEach((p) => this.drop(p));
    await a.ses.clearStorageData(); a.user = null; a.signed = false; this.saveUsers(); this.send('x:state', await this.state());
  }
  async checkSignIn(a) {
    const was = a.signed; await a.refresh();
    if (a.signed && (!was || !a.user)) {
      const p = a.pages.view || a.pages.feed; if (!p || a.finding) return; a.finding = true;
      const h = await this.until(p, `()=>{const e=document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');return e&&e.getAttribute('href').split('/').pop()}`, 20000);
      a.finding = false;
      if (h && HANDLE.test(h)) {
        const img = await this.js(p, `()=>{const e=document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"] img');return e?e.src:''}`).catch(() => '');
        a.user = { screen_name: h, img: String(img || '') }; this.saveUsers(); this.log(`Account ${a.n} is signed in`);
      }
      this.send('x:state', await this.state()); if (h) this.send('x:signed', { n: a.n });
    } else if (was !== a.signed) this.send('x:state', await this.state());
  }
  // X's own page, on screen: for signing in, adding to lists, or seeing what X says.
  async show(n, url, why = 'page') {
    const a = this.acct(n), f = a.pages.feed, at = f && !f.wc.isDestroyed() ? f.wc.getURL() : '';
    const u = new URL(url || (at.startsWith(this.origin) ? at : '/home'), this.origin); if (u.origin !== this.origin) throw new Error('That is not an X page.');
    if (this.showing) await this.hide();
    const p = this.page(a, 'view'); this.showing = { n: a.n, why }; p.wc.loadURL(u.href).catch(() => {}); p.wc.focus(); this.send('x:state', await this.state());
  }
  viewBack() {
    if (Date.now() - (this.backAt || 0) < 350) return; this.backAt = Date.now(); // the button can arrive twice: as a click and as Windows' "back"
    const s = this.showing, p = s && this.acct(s.n).pages.view; if (!p || p.wc.isDestroyed()) return;
    if (s.why !== 'sign' && p.wc.navigationHistory.canGoBack()) p.wc.navigationHistory.goBack(); else if (s.why !== 'sign') this.hide();
  }
  async hide() { const s = this.showing; this.showing = null; if (s) { const p = this.acct(s.n).pages.view; if (p) this.drop(p); this.win.webContents.focus(); } this.send('x:state', await this.state()); }

  /* ---- feeds ---- */
  urlOf(a, f) {
    const me = a.user && a.user.screen_name, h = String(f.id || '').replace(/^@/, '');
    const need = (ok, what) => { if (!ok) throw new Error(what); };
    switch (f.kind) {
      case 'foryou': case 'following': return '/home';
      case 'list': need(ID.test(f.id), 'That list address is not valid.'); return '/i/lists/' + f.id;
      case 'explore': return '/explore/tabs/' + (TABS.includes(f.id) ? f.id : TABS[0]);
      case 'bookmarks': return '/i/bookmarks';
      case 'likes': need(me, 'Your handle is not known yet. Open Following first.'); return `/${me}/likes`;
      case 'lists': need(me, 'Your handle is not known yet. Open Following first.'); return `/${me}/lists`;
      case 'profile': need(HANDLE.test(h), 'That is not a valid handle.'); return '/' + h;
      case 'replies': need(HANDLE.test(h), 'That is not a valid handle.'); return `/${h}/with_replies`;
      case 'reposts': need(HANDLE.test(h), 'That is not a valid handle.'); return '/' + h;
      // X's own Media tab shows pictures and videos separately (?filter=photo / video). "Both" uses X's search.
      case 'media': need(HANDLE.test(h), 'That is not a valid handle.'); return f.sub === 'all' ? `/search?q=${enc(`from:${h} filter:media`)}&src=typed_query&f=live` : `/${h}/media?filter=${f.sub === 'video' ? 'video' : 'photo'}`;
      case 'search': return `/search?q=${enc(f.id)}&src=typed_query${f.top ? '' : '&f=live'}`;
      case 'thread': need(ID.test(f.id), 'That tweet address is not valid.'); return `/${HANDLE.test(f.h || '') ? f.h : 'i'}/status/${f.id}`;
    }
    throw new Error('Unknown page.');
  }
  async open(n, f, token, fresh) {
    const a = this.acct(n), t0 = Date.now(); if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    const p = this.page(a, f.kind === 'thread' ? 'thread' : 'feed'); const lim = () => a.limits[f.kind] || 0; if (lim() > Date.now()) throw new Error('X has asked this account to slow down here. Try again ' + new Date(lim()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.');
    const url = this.urlOf(a, f), key = f.kind + url; p.gen++; p.feed = f; p.token = token; p.end = false; p.press = ''; p.answers = 0; p.busy = false; p.emptyRun = 0; p.lastBottom = null; p.lastN = -1; const g = p.gen;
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
    // Give up on moving inside the page only when X has gone quiet, not while it's still fetching.
    const quiet = async () => { const end = Date.now() + 12000; while (Date.now() < end) { if (await answered(300)) return false; if (Date.now() - t0 > 2500 && Date.now() - p.busyAt > 2500 && ![...p.req.values()].some((r) => r.gen === g && /graphql/.test(r.url))) return true; } return true; };
    if (how === 'soft' && (await quiet())) { this.log(`${f.kind}: moving inside X's page did nothing, loading it instead`); how = 'full'; await this.go(p, url, true); p.visited.add(key); tab(); }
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
    p.busy = true; this.wake(p); const g = p.gen, before = p.answers, t0 = Date.now(), op = FEED_OPS[p.feed.kind], press = p.press;
    try {
      let done = false; const got = this.waitAnswer(p, (r) => r.gen === g && op.test(r.op), 25000, 'more'); got.then(() => { done = true; });
      const flying = () => [...p.req.values()].some((r) => r.gen === g && op.test(r.op)); let st = null, last = null;
      for (let i = 0; i < 5 && !done && g === p.gen; i++) {
        // X only asks for more when its marker at the bottom comes into view. If it was in view already (a short page,
        // or after an empty answer), it has to leave and come back: the page is made short for a moment, then tall again.
        if (i || p.lastN === 0) await this.nudge(p);
        // "Show more replies" and "Retry" have to be pressed.
        st = await this.js(p, `()=>{const h=document.documentElement.scrollHeight,col=document.querySelector('[data-testid="primaryColumn"]')||document;window.scrollTo(0,h);const cells=[...col.querySelectorAll('[data-testid="cellInnerDiv"]')].reverse(),b=cells.slice(0,4).find(x=>!x.querySelector('article')&&!x.querySelector('[data-testid="UserCell"]')&&x.querySelector('button,[role="button"]')),spin=!!col.querySelector('[role="progressbar"]');if(b&&(${press ? 1 : 0}||${i}>=1))b.querySelector('button,[role="button"]').click();return{spin,button:!!b,cells:cells.length,h,y:Math.round(scrollY)}}`).catch(() => null);
        // About a second for X to start asking; longer while it shows its spinner, since it's on its way.
        const ms = st && st.spin ? 5000 : 1100; for (let k = 0; k < ms / 25 && !done && !flying(); k++) await wait(25);
        while (!done && flying() && g === p.gen) await wait(25);
        // Tried again with the marker moved, still no spinner, same height, nothing asked for: X has nothing more to give.
        if (!done && !press && i >= 2 && st && !st.spin && !st.button && last && last.h === st.h && p.lastN === 0) break;
        last = st;
      }
      if (!done) this.forget(p, 'more');
      await got; const none = g === p.gen && p.answers === before;
      // Nothing was asked for, no spinner, and X's last answer was empty: the end. Otherwise it's left open to try again.
      if (none) { if (st && !st.spin && !press && p.lastN === 0) p.end = true; this.log(`${p.feed.kind}: scrolling brought nothing more ${JSON.stringify({ ...st, last: p.lastN })}`); } else this.time(p.feed.kind + ' more', Date.now() - t0);
      return { end: !!p.end, none: none && !p.end };
    } finally { if (g === p.gen) p.busy = false; }
  }
  async nudge(p) {
    if (p.kind === 'view' || p.box.isDestroyed()) return;
    try { p.box.setSize(800, 500); await wait(120); await this.js(p, `()=>{window.scrollTo(0,document.documentElement.scrollHeight);return 1}`).catch(() => 0); await wait(80); p.box.setSize(800, 2000); await wait(120); } catch {}
  }
  // "Show more replies" in the middle of a conversation: finds that spot on X's page and presses its button there.
  async expand(n, id) {
    const p = this.acct(n).pages.thread; if (!p || !p.feed || !ID.test(id)) return { ok: false }; if (p.busy) return { busy: true };
    p.busy = true; this.wake(p); const g = p.gen;
    try {
      const got = this.waitAnswer(p, (r) => r.gen === g && /^(TweetDetail|ModeratedTimeline)$/.test(r.op), 20000, 'more');
      const ok = await this.js(p, `async()=>{const id=${JSON.stringify(id)},nap=()=>new Promise(r=>setTimeout(r,60)),col=document.querySelector('[data-testid="primaryColumn"]')||document;const look=()=>{const c=[...col.querySelectorAll('[data-testid="cellInnerDiv"]')],i=c.findIndex(x=>x.querySelector('a[href*="/status/'+id+'"] time'));if(i<0)return null;for(const x of c.slice(i+1,i+3)){if(x.querySelector('article'))break;const b=x.querySelector('button,[role="button"]');if(b)return b}return 0};let b=look();if(!b){window.scrollTo(0,0);await nap();for(let i=0;i<120;i++){b=look();if(b)break;if(b===0){scrollBy(0,300);await nap();b=look();break}const y=scrollY;scrollBy(0,innerHeight*.6);await nap();if(scrollY===y)break}}if(!b)return 0;b.click();return 1}`).catch(() => 0);
      if (!ok) { this.forget(p, 'more'); this.log('Show more replies: button not found on X\'s page'); return { ok: false }; }
      const a = await got; return { ok: !!a && a.r.status < 400 };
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
    // The tweet that was asked for, not a reply or the tweet it answers.
    const art = `[...document.querySelectorAll('article[data-testid="tweet"]')].find(x=>[...x.querySelectorAll('a[href*="/status/"]')].some(l=>l.querySelector('time')&&(l.getAttribute('href').match(/\\/status\\/(\\d+)/)||[])[1]===${JSON.stringify(id)}))`;
    // On a profile: only once the page really shows that person.
    const col = `(c=>c&&[...c.querySelectorAll('[data-testid="UserName"]')].some(u=>(' '+u.innerText.replace(/\\s+/g,' ')+' ').toLowerCase().includes('@'+${JSON.stringify(id.toLowerCase())}+' '))?c:null)(document.querySelector('[data-testid="primaryColumn"]'))`;
    const click = (sel, scope) => `()=>{const root=${scope};if(!root)return 0;const e=root.querySelector(${JSON.stringify(sel)});if(!e)return 0;e.click();return 1}`;
    // Already so on X (done earlier, or on another device): nothing to press, and that's fine.
    const other = { like: 'unlike', unlike: 'like', bookmark: 'removeBookmark', unbookmark: 'bookmark', follow: '-unfollow', unfollow: '-follow', unblock: '-follow' }[what];
    const already = async (q) => !!other && !!(await this.js(q, `()=>{const root=${tweet ? art : col};return root&&root.querySelector('[data-testid${other[0] === '-' ? '$' : ''}="${other}"]')?1:0}`).catch(() => 0));
    let p = null, heard = null, ok = null, same = false;
    const listen = (q) => { p = q; heard = this.waitAnswer(q, (r) => op.test(r.op), 20000, 'act'); };
    const quiet = () => { this.forget(p, 'act'); heard = null; };
    // Often the tweet is already on a page that's open: press it right there.
    if (tweet) for (const k of ['thread', 'feed', 'act']) {
      const q = a.pages[k]; if (!q || !q.loaded || q.wc.isDestroyed()) continue; listen(q);
      this.wake(q); ok = await this.js(q, click(`[data-testid="${btn}"]`, art)).catch(() => 0); if (ok) break; quiet(); if (k !== 'feed' && await already(q)) { same = true; break; }
    }
    if (!ok && !same) {
      const q = this.page(a, 'act'), url = tweet ? `/${HANDLE.test(h || '') ? h : 'i'}/status/${id}` : '/' + id;
      const press = async (how) => {
        await this.go(q, url, how); listen(q); const ms = how ? 15000 : 6000, by = async (sel, scope) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await this.js(q, click(sel, scope)).catch(() => 0); if (v) return v; if (await already(q)) { same = true; return 0; } await wait(40); } return 0; }; let r;
        if (tweet) r = await by(`[data-testid="${btn}"]`, art);
        else if (btn[0] === '-') r = await by(`[data-testid$="${btn}"]`, `(c=>c&&c.querySelector('[data-testid="placementTracking"]'))(${col})`);
        else { r = await by('[data-testid="userActions"]', col); if (r) r = await by(`[data-testid="${btn}"]`, `document.querySelector('[role="menu"]')`); }
        if (r && confirm) r = await by('[data-testid="confirmationSheetConfirm"]', 'document');
        return r;
      };
      ok = await press(false); if (!ok && !same) { quiet(); ok = await press(true); }
    } else if (ok && confirm) ok = await this.until(p, click('[data-testid="confirmationSheetConfirm"]', 'document'));
    if (same) { quiet(); this.log(`${what}: it was already so on X`); return { ok: true, already: true }; }
    if (!ok) {
      quiet(); const q = a.pages.act;
      const w = q ? await this.js(q, `()=>{const c=document.querySelector('[data-testid="primaryColumn"]')||document.body;return{gone:!!document.querySelector('[data-testid="error-detail"],[data-testid="emptyState"]'),tweets:c.querySelectorAll('article').length,spin:!!c.querySelector('[role="progressbar"]'),there:!!${tweet ? art : col}}}`).catch(() => null) : null;
      this.log(`${what}: button not found on X's page ${JSON.stringify(w)}`);
      throw new Error(!w ? "X's page didn't open." : LOGIN.test(q.wc.getURL()) ? 'X is asking you to sign in again.' : w.gone ? (tweet ? "X says this tweet isn't available: it may have been deleted, or its account made private." : "X says this account isn't available.") : w.there ? 'The tweet opened on X, but this button was missing there. X may not allow it for this one.' : w.spin ? 'X was still loading after 20 seconds.' : (tweet ? "The tweet didn't appear on X's page." : "The profile didn't appear on X's page."));
    }
    const x = await heard; if (!x) { this.log(`${what}: no answer`); throw new Error("X didn't confirm it, so it may or may not have gone through."); }
    const err = x.json && x.json.errors && x.json.errors[0];
    if (x.r.status >= 400 || err) { this.log(`${what}: refused (${x.r.status})`); throw new Error('X refused: ' + String((err && err.message) || 'error ' + x.r.status)); }
    this.time(what, Date.now() - t0); return { ok: true };
  }
  /* ---- lists someone is on: X's own "Add/remove from Lists" window, read and pressed on the hidden page ---- */
  memberships(n, h, changes) {
    const a = this.acct(n); this.pending++; const run = a.busy.then(() => (changes ? this.doSetLists(a, h, changes) : this.doGetLists(a, h))); a.busy = run.catch(() => {}); a.busy.then(() => { this.pending--; }); return run;
  }
  // X's window lists your lists with a tick by each one this person is on.
  rowsJs() { return `()=>{const d=[...document.querySelectorAll('[role="dialog"]')].pop();if(!d)return null;const rows=[...d.querySelectorAll('[role="checkbox"],[aria-checked],[data-testid="listCell"]')].filter((x,i,a)=>!a.some(y=>y!==x&&y.contains(x)));const out=rows.map(x=>{const c=x.matches('[aria-checked]')?x:x.querySelector('[aria-checked]');const t=(x.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);return{name:t[0]||'',info:t.slice(1).join(' · '),on:c?c.getAttribute('aria-checked')==='true':!!x.querySelector('svg[data-testid*="check" i],[data-testid*="check" i]')}}).filter(x=>x.name);return out.length?out:(d.querySelector('[role="progressbar"]')?0:null)}`; }
  async openListsWindow(a, h) {
    if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    if (!HANDLE.test(h)) throw new Error('That is not a valid handle.');
    const q = this.page(a, 'act'); this.wake(q); await this.go(q, '/' + h);
    const col = `(c=>c&&[...c.querySelectorAll('[data-testid="UserName"]')].some(u=>(' '+u.innerText.replace(/\\s+/g,' ')+' ').toLowerCase().includes('@'+${JSON.stringify(h.toLowerCase())}+' '))?c:null)(document.querySelector('[data-testid="primaryColumn"]'))`;
    const opened = await this.until(q, `()=>{const c=${col};if(!c)return 0;const m=document.querySelector('[role="menu"]');if(!m){const b=c.querySelector('[data-testid="userActions"]');if(b)b.click();return 0}const it=m.querySelector('[data-testid="addToList"],[data-testid="addOrRemoveFromList"]')||[...m.querySelectorAll('[role="menuitem"]')].find(x=>/\\blists?\\b/i.test(x.innerText));if(!it)return 'nomenu';it.click();return 1}`, 15000);
    if (opened !== 1) { this.log(`lists: ${opened === 'nomenu' ? 'no Lists item in the menu' : 'profile or menu did not appear'}`); return { q, rows: null, why: opened === 'nomenu' ? "X's ⋯ menu for this person had no Lists item." : "The profile didn't open on X's page." }; }
    const rows = await this.until(q, this.rowsJs(), 12000);
    if (!rows) this.log("lists: X's window opened but its lists couldn't be read");
    return { q, rows: rows || null, why: rows ? '' : "X's Lists window opened, but its contents couldn't be read." };
  }
  async doGetLists(a, h) {
    const { rows, why } = await this.openListsWindow(a, h);
    return { rows, why };
  }
  async doSetLists(a, h, changes) {
    changes = (changes || []).filter((c) => c && typeof c.name === 'string').slice(0, 50); if (!changes.length) return { ok: true };
    let { q, rows, why } = await this.openListsWindow(a, h); if (!rows) throw new Error(why);
    const want = changes.filter((c) => { const r = rows.find((x) => x.name === c.name); return r && r.on !== !!c.on; });
    const missing = changes.filter((c) => !rows.some((x) => x.name === c.name)).map((c) => c.name);
    if (!want.length) return { ok: true, already: true, missing };
    const heard = []; let left = want.length; const all = new Promise((res) => { const step = () => { if (--left <= 0) res(); }; want.forEach(() => this.waitAnswer(q, (r) => /^List(Add|Remove)Member$|lists\/members\/(create|destroy)/.test(r.op || r.url), 20000, 'lists').then((x) => { heard.push(x); step(); })); });
    const names = JSON.stringify(want.map((c) => c.name));
    const pressed = await this.js(q, `()=>{const d=[...document.querySelectorAll('[role="dialog"]')].pop();if(!d)return -1;const rows=[...d.querySelectorAll('[role="checkbox"],[aria-checked],[data-testid="listCell"]')].filter((x,i,a)=>!a.some(y=>y!==x&&y.contains(x)));let n=0;for(const name of ${names}){const r=rows.find(x=>((x.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean)[0]||'')===name);if(r){r.click();n++}}const s=[...d.querySelectorAll('button,[role="button"]')].find(b=>/^(save|done)$/i.test((b.innerText||'').trim())||/save/i.test(b.getAttribute('data-testid')||''));if(s)s.click();return n}`).catch(() => -1);
    if (pressed < want.length) { this.forget(q, 'lists'); throw new Error(pressed < 0 ? "X's Lists window closed before saving." : 'Some of those lists were not in X\'s window.'); }
    await Promise.race([all, wait(20000)]); this.forget(q, 'lists');
    const bad = heard.filter((x) => x && (x.r.status >= 400 || (x.json && x.json.errors)));
    if (!heard.filter(Boolean).length) { this.log('lists: no answer'); throw new Error("X didn't confirm it, so it may or may not have gone through."); }
    if (bad.length) { this.log(`lists: refused (${bad[0].r.status})`); throw new Error('X refused: ' + String((bad[0].json && bad[0].json.errors && bad[0].json.errors[0].message) || 'error ' + bad[0].r.status)); }
    return { ok: true, changed: want.length, missing };
  }
  report() { return { stats: this.stats, shapes: this.shapes, unexpected: this.other, speed: this.speed, accounts: this.accounts.map((a) => ({ n: a.n, signed: a.signed, handleKnown: !!a.user })) }; }
}
module.exports = { XLive };
