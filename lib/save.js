'use strict';
// "Save as": one file asks where to put it; several ask for a folder. Never replaces a file without the old one
// going to the Recycle Bin (the Windows dialog asks first), and unfinished files are removed.
const fs = require('fs'), path = require('path');
const HOSTS = ['pbs.twimg.com', 'video.twimg.com'];

function cleanName(s) { return String(s || 'file').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 150) || 'file'; }
function freeName(dir, name, exists = fs.existsSync) {
  const e = path.extname(name), b = name.slice(0, name.length - e.length); let p = path.join(dir, name);
  for (let i = 2; exists(p); i++) p = path.join(dir, `${b} (${i})${e}`);
  return p;
}

class Saver {
  constructor(o) { Object.assign(this, o); this.queue = []; this.running = false; this.job = null; }
  allowed(url) { const u = new URL(url); return (u.protocol === 'https:' && HOSTS.includes(u.hostname)) || (!!this.testHosts && u.host === this.testHosts); }
  async save(items) {
    items = (items || []).map((i) => ({ url: String(i.url), name: cleanName(i.name) }));
    if (!items.length) throw new Error('There is nothing to save here.');
    items.forEach((i) => { if (!this.allowed(i.url)) throw new Error('Only pictures and videos from X can be saved.'); });
    if (items.length === 1) {
      const ext = path.extname(items[0].name).slice(1);
      const r = await this.dialog.showSaveDialog(this.win(), { title: 'Save as', defaultPath: path.join(this.folder(), items[0].name), filters: [{ name: ext.toUpperCase() + ' file', extensions: [ext] }, { name: 'All files', extensions: ['*'] }] });
      if (r.canceled || !r.filePath) return { cancelled: true };
      this.folder(path.dirname(r.filePath)); items[0].to = r.filePath; items[0].replace = fs.existsSync(r.filePath);
    } else {
      const r = await this.dialog.showOpenDialog(this.win(), { title: `Choose a folder for ${items.length} files`, defaultPath: this.folder(), properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Save here' });
      if (r.canceled || !r.filePaths[0]) return { cancelled: true };
      this.folder(r.filePaths[0]); const n = items.length;
      items = items.filter((i) => !fs.existsSync(path.join(r.filePaths[0], i.name))); items.forEach((i) => { i.dir = r.filePaths[0]; });
      if (items.length < n) this.send('dl:had', { had: n - items.length, left: items.length });
      if (!items.length) return { had: n };
    }
    this.queue.push(...items); if (!this.running) this.run(); return { queued: items.length };
  }
  async text(name, text) {
    const r = await this.dialog.showSaveDialog(this.win(), { title: 'Save as', defaultPath: path.join(this.folder(), cleanName(name)), filters: [{ name: 'JSON file', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return { cancelled: true };
    this.folder(path.dirname(r.filePath)); const part = r.filePath + '.part'; fs.writeFileSync(part, text);
    if (fs.existsSync(r.filePath)) await this.shell.trashItem(r.filePath); fs.renameSync(part, r.filePath); return { path: r.filePath };
  }
  stop() { this.queue.length = 0; if (this.job) this.job.abort(); }
  async run() {
    this.running = true; const started = Date.now(); let done = 0, failed = 0, stopped = false, bytes = 0, why = '', last = '';
    const tell = (x) => this.send('dl:progress', { done, failed, total: done + failed + this.queue.length + (this.job ? 1 : 0), elapsed: Date.now() - started, bytes, ...x });
    while (this.queue.length) {
      const it = this.queue.shift(); this.job = new AbortController(); let part = '', fd = null;
      try {
        const r = await this.net.fetch(it.url, { signal: this.job.signal }); if (!r.ok) throw new Error('X answered ' + r.status);
        const size = Number(r.headers.get('content-length')) || 0; let got = 0, t = 0; const rd = r.body.getReader();
        const to = it.to || freeName(it.dir, it.name); part = freeName(path.dirname(to), path.basename(to) + '.part'); fd = fs.openSync(part, 'wx');
        for (;;) { const c = await rd.read(); if (c.done) break; fs.writeSync(fd, c.value); got += c.value.length; bytes += c.value.length; if (Date.now() - t > 200) { t = Date.now(); tell({ name: it.name, got, size }); } }
        fs.closeSync(fd); fd = null; if (size && got !== size && !r.headers.get('content-encoding')) throw new Error('the file arrived incomplete');
        if (it.replace && fs.existsSync(to)) await this.shell.trashItem(to);
        last = it.to ? to : freeName(it.dir, it.name); if (fs.existsSync(last)) last = freeName(path.dirname(last), path.basename(last));
        fs.renameSync(part, last); done++;
      } catch (e) {
        if (fd !== null) try { fs.closeSync(fd); } catch {}
        if (part) try { fs.unlinkSync(part); } catch {}
        if (this.job.signal.aborted) { stopped = true; break; }
        failed++; why = String(e.message || e); this.log('A file could not be saved: ' + why);
      }
      this.job = null;
    }
    this.job = null; this.running = false; tell({ finished: true, stopped, why, path: last }); this.log(`Saved ${done} file(s), ${failed} failed`);
    if (this.queue.length) this.run();
  }
}
module.exports = { Saver, cleanName, freeName };
