const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then((r) => { if (r && r.ok) return r.v; throw new Error((r && r.error) || 'Something went wrong.'); });
const EVENTS = ['x:state', 'x:signed', 'x:tweets', 'x:user', 'x:error', 'dl:progress', 'dl:had', 'dl:saved', 'dl:failed', 'win:full', 'up:state', 'x:peek'];
contextBridge.exposeInMainWorld('xlive', {
  state: () => call('x:state'), signIn: (n) => call('x:signIn', n), signOut: (n) => call('x:signOut', n),
  show: (n, url, why) => call('x:show', n, url, why), expand: (n, id) => call('x:expand', n, id), web: (url, behind) => call('web:open', url, behind), bar: (a, b, temp) => call('win:bar', a, b, !!temp), full: () => call('win:full'),
  dlList: () => call('dl:list'), dlOpen: (p) => call('dl:open', p), dlFolder: (p) => call('dl:folder', p), dlForget: (p) => call('dl:forget', p), hide: () => call('x:hide'),
  open: (n, f, token, fresh) => call('x:open', n, f, token, fresh), more: (n, kind) => call('x:more', n, kind), act: (n, what, id, h) => call('x:act', n, what, id, h), lists: (n, h, changes) => call('x:lists', n, h, changes), translate: (list) => call('tr:get', list), peek: (n, kind, on) => call('x:peek', n, kind, on), peekScroll: (dy) => call('x:peekScroll', dy),
  upInfo: () => call('up:info'), upCheck: () => call('up:check'), upDownload: () => call('up:download'), upCancel: () => call('up:cancel'), upInstall: (w) => call('up:install', w), upReport: () => call('up:report'),
  report: () => call('x:report'), openLog: () => call('log:open'),
  save: (items) => call('dl:save', items), stopSave: () => call('dl:stop'), saveText: (name, text) => call('dl:text', name, text),
  on: (ch, fn) => { if (EVENTS.includes(ch)) ipcRenderer.on(ch, (_e, d) => fn(d)); }
});
contextBridge.exposeInMainWorld('native', {
  cachePath: () => ipcRenderer.invoke('cache:path'),
  cacheRead: () => ipcRenderer.invoke('cache:read'),
  cacheWrite: (t) => ipcRenderer.invoke('cache:write', t),
  fxFetch: (u) => ipcRenderer.invoke('fx:fetch', u),
  getLast: () => ipcRenderer.invoke('last:get'),
  setLast: (p) => ipcRenderer.invoke('last:set', p),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  recentGet: () => ipcRenderer.invoke('recent:get'),
  recentAdd: (p) => ipcRenderer.invoke('recent:add', p),
  recentRemove: (p) => ipcRenderer.invoke('recent:remove', p),
  recentClear: () => ipcRenderer.invoke('recent:clear'),
  fsGet: () => ipcRenderer.invoke('win:fs:get'),
  fsSet: (on) => ipcRenderer.invoke('win:fs:set', on),
  pathOf: (f) => { try { return webUtils.getPathForFile(f) || ''; } catch { return ''; } }
});
