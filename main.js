const { app, BrowserWindow, ipcMain, shell, Menu, net, dialog, clipboard } = require('electron');
const { XLive } = require('./lib/xlive');
const { Saver, GifMaker } = require('./lib/save');
const { Translator } = require('./lib/translate');
let translator = null;
const { AppUpdater, newer } = require('./lib/app-updater');
const path = require('path');
const fs = require('fs');

// Cache and settings live in the per-user data folder (same place as the app's other saved settings), so a new
// version of the app finds them automatically. Files left next to the app by older versions are copied over once.
function dataDir() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  const old = process.env.PORTABLE_EXECUTABLE_DIR || (app.isPackaged ? path.dirname(process.execPath) : __dirname);
  for (const f of ['tweet-browser-cache.json', 'tweet-browser-settings.json']) {
    try { const dst = path.join(dir, f), src = path.join(old, f); if (!fs.existsSync(dst) && fs.existsSync(src)) fs.copyFileSync(src, dst); } catch {}
  }
  return dir;
}
// Tests use their own data folder, so they never touch the real one.
if (process.env.TB_DATA) app.setPath('userData', process.env.TB_DATA);
let DIR, WIN = null, live = null, saver = null;
const cacheFile = () => path.join(DIR, 'tweet-browser-cache.json');
const settingsFile = () => path.join(DIR, 'tweet-browser-settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const writeAtomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };

ipcMain.handle('cache:path', () => cacheFile());
ipcMain.handle('cache:read', () => { try { return fs.readFileSync(cacheFile(), 'utf8'); } catch { return ''; } });
ipcMain.handle('cache:write', (_e, text) => { writeAtomic(cacheFile(), String(text)); return true; });
// recently opened files (newest first, one entry per file)
const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function recentList() {
  const s = readSettings(); let l = Array.isArray(s.recent) ? s.recent : [];
  if (!l.length && s.last) l = [{ path: s.last, name: path.basename(s.last) }];
  return l.map(r => ({ ...r, gone: !fs.existsSync(r.path) }));
}
function saveRecent(l) { const s = readSettings(); s.recent = l.slice(0, 15).map(({ path, name, t }) => ({ path, name, t })); writeAtomic(settingsFile(), JSON.stringify(s)); return recentList(); }
ipcMain.handle('recent:get', () => recentList());
ipcMain.handle('recent:add', (_e, p) => saveRecent([{ path: p, name: path.basename(p), t: Date.now() }, ...recentList().filter(r => !sameFile(r.path, p))]));
ipcMain.handle('recent:remove', (_e, p) => saveRecent(recentList().filter(r => !sameFile(r.path, p))));
ipcMain.handle('recent:clear', () => saveRecent([]));
ipcMain.handle('win:fs:get', e => { const w = BrowserWindow.fromWebContents(e.sender); return !!w && w.isFullScreen(); });
ipcMain.handle('win:fs:set', (e, on) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.setFullScreen(!!on); return true; });
ipcMain.handle('last:get', () => readSettings().last || null);
ipcMain.handle('last:set', (_e, p) => { const s = readSettings(); s.last = p; writeAtomic(settingsFile(), JSON.stringify(s)); return true; });
ipcMain.handle('file:read', (_e, p) => {
  try { const st = fs.statSync(p); if (!st.isFile() || st.size > 1.8 * 1024 ** 3) return null; return fs.readFileSync(p); } catch { return null; }
});
// Lookups happen here, not in the page, so browser cross-origin rules don't apply.
ipcMain.handle('fx:fetch', async (_e, url) => {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== 'api.fxtwitter.com') throw new Error('blocked');
  const r = await net.fetch(u.href, { headers: { 'user-agent': 'TweetBrowser/1.0 (personal archive viewer)' } }); // Chromium network stack: honours system proxy settings
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.text() };
});

// ---- the log: what the app did, never tweets, handles or sign-ins ----
const logLines = [];
function log(m) {
  const line = new Date().toISOString().slice(0, 19).replace('T', ' ') + '  ' + String(m).slice(0, 500);
  logLines.push(line); if (logLines.length > 400) logLines.shift();
  try { fs.appendFileSync(path.join(DIR, 'logs', 'tweet-browser.log'), line + '\n'); } catch {}
}
function startLog() {
  const dir = path.join(DIR, 'logs'), f = path.join(dir, 'tweet-browser.log');
  try { fs.mkdirSync(dir, { recursive: true }); if (fs.existsSync(f)) fs.renameSync(f, path.join(dir, 'tweet-browser-previous.log')); } catch {}
  log(`Tweet Browser ${app.getVersion()} started (Electron ${process.versions.electron}, ${process.platform})`);
}
process.on('uncaughtException', (e) => log('Error: ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => log('Error: ' + (e && e.stack || e)));

const send = (ch, d) => { if (WIN && !WIN.isDestroyed()) WIN.webContents.send(ch, d); };
// Errors come back as plain sentences instead of Electron's "Error invoking remote method".
const on = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => { try { return { ok: true, v: await fn(...a) }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } });
function setUpLive(win) {
  const saved = (o) => { const s = readSettings(); if (o === undefined) return s.live; s.live = o; writeAtomic(settingsFile(), JSON.stringify(s)); };
  live = new XLive({ win, send, log, origin: app.isPackaged ? undefined : process.env.TB_X_ORIGIN, readSaved: () => saved(), writeSaved: saved });
  // Tests can't press buttons in a Windows dialog, so they name the folder instead.
  const testDir = app.isPackaged ? '' : process.env.TB_TEST_SAVE;
  const dlg = !testDir ? dialog : { showSaveDialog: async (_w, o) => ({ filePath: path.join(testDir, path.basename(o.defaultPath)) }), showOpenDialog: async () => ({ filePaths: [testDir] }) };
  translator = new Translator(DIR, { fetch: (u, o) => net.fetch(u, o), log, url: !app.isPackaged && process.env.TB_TR_URL ? process.env.TB_TR_URL : undefined });
  saver = new Saver({ gif: new GifMaker(BrowserWindow), histFile: path.join(DIR, 'downloads.json'), win: () => WIN, dialog: dlg, shell, net, send, log, testHosts: app.isPackaged ? '' : process.env.TB_MEDIA_HOST,
    folder: (d) => { const s = readSettings(); if (d === undefined) return s.saveFolder || app.getPath('downloads'); s.saveFolder = d; writeAtomic(settingsFile(), JSON.stringify(s)); } });
}
on('x:state', () => live.state());
on('x:signIn', (n) => live.signIn(n));
on('x:signOut', (n) => live.signOut(n));
on('x:show', (n, url, why) => live.show(n, url, why));
on('x:expand', (n, id) => live.expand(n, String(id)));
on('x:hide', () => live.hide());
on('x:open', (n, f, token, fresh) => live.open(n, f, token, fresh));
on('x:more', (n, kind) => live.more(n, kind));
on('x:act', (n, what, id, h) => live.act(n, what, id, h));
on('tr:get', (list) => (translator ? translator.get(list) : []));
on('x:lists', (n, h, changes) => live.memberships(n, String(h || ''), changes));
on('x:peek', (n, kind, on) => live.peek(n, kind, !!on));
on('x:peekScroll', (dy) => live.peekScroll(dy));
on('x:report', () => {
  const r = { app: app.getVersion(), electron: process.versions.electron, system: process.platform + ' ' + require('os').release(), ...live.report(), log: logLines.slice(-150) };
  clipboard.writeText('```json\n' + JSON.stringify(r, null, 1) + '\n```'); return true;
});
on('log:open', () => shell.openPath(path.join(DIR, 'logs')));
on('dl:save', (items) => saver.save(items));
on('dl:stop', () => saver.stop());
on('dl:list', () => saver.history());
on('dl:open', (p) => shell.openPath(saver.known(p)).then((e) => { if (e) throw new Error(e); }));
on('dl:folder', (p) => shell.showItemInFolder(saver.known(p)));
on('dl:forget', (p) => saver.forget(p));
// Opens a page in the normal browser. In the background: Windows brings the browser forward, so this window takes its place back.
on('web:open', (url, behind) => {
  const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error('That is not a web address.');
  if (behind && WIN) { const back = () => setTimeout(() => { if (WIN && !WIN.isDestroyed()) { WIN.setAlwaysOnTop(true); WIN.focus(); WIN.setAlwaysOnTop(false); } }, 120); WIN.once('blur', back); setTimeout(() => WIN && !WIN.isDestroyed() && WIN.removeListener('blur', back), 2500); }
  return shell.openExternal(u.href, { activate: !behind });
});
// The window's own top strip takes the theme's colours.
on('win:bar', (color, symbolColor, temp) => {
  if (!/^#[0-9a-f]{6}$/i.test(color) || !/^#[0-9a-f]{6}$/i.test(symbolColor)) return;
  try { WIN.setTitleBarOverlay({ color, symbolColor, height: 36 }); WIN.setBackgroundColor(color); } catch {}
  if (temp) return;
  const s = readSettings(); if (!s.bar || s.bar[0] !== color || s.bar[1] !== symbolColor) { s.bar = [color, symbolColor]; writeAtomic(settingsFile(), JSON.stringify(s)); }
});
on('win:full', () => !!WIN && WIN.isFullScreen());
on('dl:text', (name, text) => saver.text(name, text));

// ---- updates (app-standards updates kit 1.2) ----
const has = (a) => process.argv.includes(a);
const testHook = has('--selftest-update') ? 'update' : has('--selftest-update-done') ? 'done' : has('--selftest') ? 'start' : null;
let updater = null, upRel = null, upState = 'idle', onQuit = false;
const makeUpdater = (current, api) => new AppUpdater({ appName: 'Tweet Browser', repo: 'Sezekai/tweet-browser', current, api, log });
const upInfo = () => ({ state: upState, current: app.getVersion(), release: upRel, cantUpdate: updater.cantUpdate(), onQuit, ...updater.status() });
const upSend = () => send('up:state', upInfo());
async function upCheck() {
  if (upState !== 'idle') return upInfo();
  upState = 'checking'; upSend();
  try { upRel = await updater.check(); } catch (e) { throw new Error("Couldn't check for updates: " + e.message); } finally { upState = 'idle'; upSend(); }
  return upInfo();
}
on('up:info', () => upInfo());
on('up:check', () => upCheck());
on('up:download', async () => {
  if (!upRel || !upRel.newer) throw new Error('There is no newer version to download.');
  if (upState !== 'idle') return;
  upState = 'downloading'; upSend();
  try { await updater.download(upRel, upSend); upState = 'ready'; } catch (e) { upState = 'idle'; throw e; } finally { upSend(); }
});
on('up:cancel', () => updater.cancel());
on('up:install', (when) => {
  if (upState !== 'ready') throw new Error('Nothing has been downloaded yet.');
  if (when === 'quit') { onQuit = true; upSend(); return; }
  updater.install({ restart: true }); onQuit = false; setTimeout(() => app.quit(), 300); // quits only if the install started
});
on('up:report', () => {
  const s = readSettings(), now = app.getVersion(), out = {};
  if (s.lastVersion && newer(now, s.lastVersion)) out.updatedTo = now;
  if (s.lastVersion !== now) { s.lastVersion = now; writeAtomic(settingsFile(), JSON.stringify(s)); }
  try { const j = JSON.parse(fs.readFileSync(path.join(updater.work, 'result.json'), 'utf8').replace(/^\uFEFF/, '')); if (j.ok !== true) out.failed = String(j.message || 'The last update did not go in, so the old version was kept.'); } catch {}
  return out;
});
function startUpdates() {
  updater = makeUpdater(app.isPackaged ? app.getVersion() : 'dev');
  if (!app.isPackaged || testHook) return;
  const auto = () => upCheck().catch((e) => log(e.message));
  setTimeout(auto, 6000); setInterval(auto, 12 * 3600e3); setTimeout(() => updater.finishOnStart(), 60e3);
}
// Likes show at once and are sent a moment later: closing waits (up to 15 seconds) until they're all sent.
let leaving = false;
app.on('before-quit', (e) => {
  if (leaving || !live || !live.pending) return;
  e.preventDefault(); leaving = true; if (WIN && !WIN.isDestroyed()) WIN.hide(); const t = Date.now();
  const iv = setInterval(() => { if (!live.pending || Date.now() - t > 15000) { clearInterval(iv); app.quit(); } }, 100);
});
app.on('will-quit', () => { if (onQuit && upState === 'ready') try { updater.install({ restart: false }); } catch (e) { log('Update not installed: ' + e.message); } });

// ---- test hooks for the build (nothing here runs normally) ----
async function selfTestUpdate() {
  const u = makeUpdater(process.env.TB_PRETEND_VERSION || '0.0.1', process.env.TB_UPDATE_API); let r;
  try { r = await u.check(); if (!r.newer) return app.exit(2); } catch (e) { log(e.message); return app.exit(2); }
  try { await u.download(r, null); } catch (e) { log(e.message); return app.exit(3); }
  try { u.install({ restart: true, restartArgs: '--selftest-update-done' }); } catch (e) { log(e.message); return app.exit(4); }
  app.exit(0);
}
function selfTestStart() {
  const errs = []; WIN.webContents.on('console-message', (e) => { if (e.level === 'error') errs.push(e.message); });
  WIN.webContents.on('did-finish-load', async () => {
    await new Promise((r) => setTimeout(r, 3000));
    const ok = await WIN.webContents.executeJavaScript("!!(window.xlive&&window.LVT&&document.querySelectorAll('#rail button').length>8&&document.querySelector('#lvf').innerText.includes('Sign in'))").catch(() => false);
    try { fs.writeFileSync(path.join(DIR, 'logs', 'selftest.png'), (await WIN.webContents.capturePage()).toPNG()); } catch {}
    fs.writeFileSync(path.join(DIR, 'logs', 'selftest.txt'), JSON.stringify({ ok, errs })); app.exit(ok && !errs.length ? 0 : 1);
  });
}

function createWindow() {
  const bar = readSettings().bar || ['#0e1013', '#e8eaed'];
  const win = WIN = new BrowserWindow({
    titleBarStyle: 'hidden', titleBarOverlay: { color: bar[0], symbolColor: bar[1], height: 36 },
    icon: path.join(__dirname, 'icon.png'),
    width: 1360, height: 900, minWidth: 480, minHeight: 400, backgroundColor: bar[0], autoHideMenuBar: true, title: 'Tweet Browser',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  setUpLive(win);
  win.on('app-command', (_e, cmd) => { if (cmd === 'browser-backward' && live && live.showing) live.viewBack(); });
  win.on('close', (e) => { if (live && live.pending && !leaving) { e.preventDefault(); app.quit(); } });
  win.on('closed', () => { WIN = null; live.end(); saver.gif.end(); });
  ['enter-full-screen', 'leave-full-screen'].forEach((e) => win.on(e, () => { send('win:full', win.isFullScreen()); live.layout(); }));

  win.loadFile(path.join(__dirname, 'web', 'index.html'));
  // Links open in your normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
}

// One window only: opening the app again brings this one forward. "--quit" asks a running copy to close properly.
const first = testHook ? true : app.requestSingleInstanceLock();
if (!first || process.argv.includes('--quit')) app.exit(0);
app.on('second-instance', (_e, args) => {
  if (args.includes('--quit')) return app.quit();
  if (WIN) { if (WIN.isMinimized()) WIN.restore(); WIN.show(); WIN.focus(); }
});
app.whenReady().then(() => {
  DIR = dataDir(); startLog();
  if (testHook === 'update') return selfTestUpdate();
  if (testHook === 'done') { fs.writeFileSync(path.join(DIR, 'logs', 'update-selftest.txt'), `UPDATED ${app.getVersion()}\n`); return app.exit(0); }
  startUpdates();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null); // Ctrl +/- zoom still works via shortcuts below
  createWindow();
  if (testHook === 'start') selfTestStart();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('web-contents-created', (_e, wc) => {
  wc.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown' || !(i.control || i.meta)) return;
    if (i.key === '=' || i.key === '+') { wc.setZoomLevel(wc.getZoomLevel() + 0.5); e.preventDefault(); }
    else if (i.key === '-') { wc.setZoomLevel(wc.getZoomLevel() - 0.5); e.preventDefault(); }
    else if (i.key === '0') { wc.setZoomLevel(0); e.preventDefault(); }
  });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
