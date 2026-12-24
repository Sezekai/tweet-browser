'use strict';
// The live connection. Each account has its own separate sign-in (its own cookies), holding X's real website in a
// hidden page. That page loads and scrolls by itself; this file only reads the answers it receives, tells it which
// page to show, and presses the page's own Like / Bookmark / Follow buttons when the owner presses ours.
const { WebContentsView, session, shell } = require('electron');
const P = require('./xparse');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FEED_OPS = {
  foryou: /^HomeTimeline$/, following: /^HomeLatestTimeline$/, list: /^ListLatestTweetsTimeline$|^ListTimeline/, bookmarks: /^Bookmarks$|^BookmarkTimeline/,
  likes: /^Likes$/, profile: /^UserTweets$/, replies: /^UserTweetsAndReplies$/, media: /^UserMedia$/, search: /^SearchTimeline$/,
  thread: /^TweetDetail$/, lists: /^ListsManagementPageTimeline$|^CombinedLists$|^ListOwnerships$/,
};
const enc = encodeURIComponent, HANDLE = /^[A-Za-z0-9_]{1,20}$/, ID = /^\d{1,25}$/;

class Account {
  constructor(n, live) { this.n = n; this.live = live; this.partition = 'persist:x-account-' + n; this.user = null; this.signed = false; this.pages = {}; this.gen = 0; this.feed = null; this.busy = Promise.resolve(); }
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
    this.stats = {}; this.shapes = {}; this.showing = null; this.waiters = new Set();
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
    p = a.pages[kind] = { view, wc, a, kind, req: new Map(), gen: 0 };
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
  drop(p) { try { this.win.contentView.removeChildView(p.view); } catch {} try { p.wc.close(); } catch {} if (p.a.pages[p.kind] === p) delete p.a.pages[p.kind]; }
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
    if (u && p.kind === 'feed' && r.gen === p.gen) this.send('x:user', { n: p.a.n, token: p.token, user: u });
    const f = p.feed;
    if (p.kind !== 'feed' || !f || r.gen !== p.gen || !FEED_OPS[f.kind] || !FEED_OPS[f.kind].test(r.op)) return;
    if (f.kind === 'list' && r.vars.listId && String(r.vars.listId) !== String(f.id)) return;
    if (f.kind === 'thread' && r.vars.focalTweetId && String(r.vars.focalTweetId) !== String(f.id)) return;
    p.last = Date.now();
    if (r.status === 429) {
      const at = r.reset ? Number(r.reset[1]) * 1000 : 0; p.limited = at || Date.now() + 15 * 60e3;
      this.log(`X says to slow down (${r.op})`); this.send('x:error', { n: p.a.n, token: p.token, limited: p.limited, message: 'X has asked this account to slow down.' }); return;
    }
    if (r.status >= 400 || !json) { this.send('x:error', { n: p.a.n, token: p.token, message: `X answered with an error (${r.status || 'no answer'}).` }); return; }
    const t = P.parseTimeline(json); s.tweets += t.tweets.length; s.unread += t.unread;
    if (!t.found || (t.entries && !t.tweets.length && !t.lists.length && !t.users.length && !t.ads)) { this.shapes[r.op] = P.shape(json); this.log(`${r.op}: nothing readable in the answer (${t.entries} entries)`); }
    p.answers = (p.answers || 0) + 1; p.end = !t.bottom || (r.vars.cursor && !t.tweets.length && !t.lists.length);
    this.send('x:tweets', { n: p.a.n, token: p.token, tweets: t.tweets, lists: t.lists, end: !!p.end });
  }
  waitAnswer(p, test, ms) { return new Promise((res) => { const w = { p, test, done: (v) => { clearTimeout(tm); res(v); } }; const tm = setTimeout(() => { this.waiters.delete(w); res(null); }, ms); this.waiters.add(w); }); }
  js(p, code) { return p.wc.executeJavaScript(`(${code})()`, true); }
  async until(p, code, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await this.js(p, code); if (v) return v; } catch {} await wait(200); } return null; }

  /* ---- signing in ---- */
  async signIn(n) { const a = this.acct(n), p = this.page(a, 'feed'); p.gen++; p.feed = null; await this.show(n, 'feed'); p.wc.loadURL(this.origin + '/i/flow/login').catch(() => {}); }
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
    const a = this.acct(n), p = this.page(a, kind); this.showing = { n: a.n, kind }; p.wc.setAudioMuted(false); this.layout(); p.wc.focus();
    if (url) { const u = new URL(url, this.origin); if (u.origin !== this.origin) throw new Error('That is not an X page.'); p.wc.loadURL(u.href).catch(() => {}); }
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
      case 'media': need(HANDLE.test(h), 'That is not a valid handle.'); return `/${h}/media`;
      case 'search': return `/search?q=${enc(f.id)}&src=typed_query${f.top ? '' : '&f=live'}`;
      case 'thread': need(ID.test(f.id), 'That tweet address is not valid.'); return '/i/status/' + f.id;
    }
    throw new Error('Unknown page.');
  }
  async open(n, f, token) {
    const a = this.acct(n); if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    const p = this.page(a, 'feed'); if (p.limited > Date.now()) throw new Error('X has asked this account to slow down. Try again ' + new Date(p.limited).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.');
    const url = this.origin + this.urlOf(a, f); p.gen++; p.feed = f; p.token = token; p.end = false; p.answers = 0; p.busy = false; const g = p.gen;
    await p.wc.loadURL(url).catch(() => {});
    if (g !== p.gen) return { ok: true };
    if (f.kind === 'foryou' || f.kind === 'following') {
      const i = f.kind === 'foryou' ? 0 : 1; // X remembers the last tab, so press the one that was asked for
      const tab = await this.until(p, `()=>{const t=[...document.querySelectorAll('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]')];if(t.length<2)return 0;const e=t[${i}];if(e.getAttribute('aria-selected')!=='true')e.click();return 1}`);
      if (!tab && g === p.gen) this.log('The For you / Following tabs were not found on the page');
    }
    const end = Date.now() + 20000; while (g === p.gen && !p.answers && Date.now() < end) await wait(200);
    if (g === p.gen && !p.answers) {
      const out = /\/(login|i\/flow)/.test(p.wc.getURL()); this.log(`${f.kind}: no readable answer after 20 seconds`);
      throw new Error(out ? 'X is asking you to sign in again.' : "Nothing arrived from X. Press “Show X's page” to see what it says.");
    }
    return { ok: true };
  }
  // One more page of the feed, by scrolling X's page to the bottom as you would.
  async more(n) {
    const p = this.acct(n).pages.feed; if (!p || !p.feed) return { end: true }; if (p.end) return { end: true };
    if (p.limited > Date.now()) return { limited: p.limited }; if (p.busy) return { busy: true };
    p.busy = true; const g = p.gen, before = p.answers;
    try {
      const op = FEED_OPS[p.feed.kind], got = this.waitAnswer(p, (r) => r.gen === g && op.test(r.op), 15000);
      let done = false; got.then(() => { done = true; });
      for (let i = 0; i < 12 && !done && g === p.gen; i++) { await this.js(p, `()=>{window.scrollTo(0,document.documentElement.scrollHeight);return 1}`).catch(() => {}); for (let k = 0; k < 6 && !done; k++) await wait(200); }
      if (!done) { for (const w of [...this.waiters]) if (w.p === p) { this.waiters.delete(w); w.done(null); } }
      await got; const none = g === p.gen && p.answers === before; if (none) this.log(`${p.feed.kind}: scrolling brought nothing more`);
      return { end: !!p.end, none };
    } finally { if (g === p.gen) p.busy = false; }
  }

  /* ---- one press here = one press of X's own button ---- */
  act(n, what, id) {
    const a = this.acct(n), run = a.busy.then(() => this.doAct(a, what, id)); a.busy = run.catch(() => {}); return run;
  }
  async doAct(a, what, id) {
    const T = {
      like: ['like', /^FavoriteTweet$/], unlike: ['unlike', /^UnfavoriteTweet$/], bookmark: ['bookmark', /^CreateBookmark$/], unbookmark: ['removeBookmark', /^DeleteBookmark$/],
      follow: ['-follow', /friendships\/create$/], unfollow: ['-unfollow', /friendships\/destroy$/, 1], mute: ['mute', /mutes\/users\/create$/], unmute: ['mute', /mutes\/users\/destroy$/], block: ['block', /blocks\/create$/, 1], unblock: ['-unblock', /blocks\/destroy$/, 1],
    }[what];
    if (!T) throw new Error('Unknown action.');
    if (!(await a.refresh())) throw new Error('This account is not signed in yet.');
    const [btn, op, confirm] = T, tweet = /like|bookmark/.test(what), p = this.page(a, 'act');
    if (tweet ? !ID.test(id) : !HANDLE.test(id)) throw new Error('That address is not valid.');
    if (this.showing && this.showing.kind === 'act') await this.hide();
    p.gen++; await p.wc.loadURL(this.origin + (tweet ? '/i/status/' : '/') + id).catch(() => {});
    const press = (sel, scope) => this.until(p, `()=>{const root=${scope || 'document'};if(!root)return 0;const e=root.querySelector(${JSON.stringify(sel)});if(!e)return 0;e.click();return 1}`);
    // The tweet that was asked for, not a reply or the tweet it answers.
    const art = `[...document.querySelectorAll('article[data-testid="tweet"]')].find(x=>[...x.querySelectorAll('a[href*="/status/"]')].some(l=>l.querySelector('time')&&l.getAttribute('href').split('/status/')[1].split('/')[0]===${JSON.stringify(id)}))`;
    const col = `document.querySelector('[data-testid="primaryColumn"]')`;
    const heard = this.waitAnswer(p, (r) => op.test(r.op), 32000); let ok;
    if (tweet) ok = await press(`[data-testid="${btn}"]`, art);
    else if (btn[0] === '-') ok = await press(`[data-testid$="${btn}"]`, `(${col}&&${col}.querySelector('[data-testid="placementTracking"]'))`);
    else { ok = await press('[data-testid="userActions"]', col); if (ok) ok = await press(`[data-testid="${btn}"]`, `document.querySelector('[role="menu"]')`); }
    if (ok && confirm) ok = await press('[data-testid="confirmationSheetConfirm"]');
    if (!ok) { for (const w of [...this.waiters]) if (w.p === p) { this.waiters.delete(w); w.done(null); } this.log(`${what}: button not found on X's page`); throw new Error("Couldn't find that button on X's page, so nothing was changed."); }
    const h = await heard; if (!h) { this.log(`${what}: no answer`); throw new Error("X didn't confirm it. Check on X before trying again."); }
    const err = h.json && h.json.errors && h.json.errors[0];
    if (h.r.status >= 400 || err) { this.log(`${what}: refused (${h.r.status})`); throw new Error('X refused: ' + String((err && err.message) || 'error ' + h.r.status)); }
    this.log(`${what}: done`); return { ok: true };
  }
  report() { return { stats: this.stats, shapes: this.shapes, accounts: this.accounts.map((a) => ({ n: a.n, signed: a.signed, handleKnown: !!a.user })) }; }
}
module.exports = { XLive };
