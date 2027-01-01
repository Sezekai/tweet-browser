'use strict';
// Translation into English, the way X shows it: other languages appear in English, with "Show original".
// The text goes to Google Translate (as X's own "Translate post" did). Answers are kept on disk, so each text goes once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);
// Links, @names, #tags and $tags stay as they are, like on X.
const toHtml = (s) => esc(s).replace(/(https?:\/\/\S+|[@#$][\p{L}\p{N}_]+)/gu, '<span translate="no">$1</span>').replace(/\n/g, '<br>');
const fromHtml = (s) => String(s).replace(/<br\s*\/?>\s?/gi, '\n').replace(/<\/?span[^>]*>/gi, '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/(\S) ([,.!?;:])(?=\s|$)/g, '$1$2');

class Translator {
  constructor(dir, { fetch, log, url } = {}) {
    this.file = path.join(dir, 'translations.json'); this.fetch = fetch; this.log = log || (() => {});
    this.url = url || 'https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=en&format=html';
    this.items = {}; this.busy = Promise.resolve(); this.failedAt = 0;
    try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (d && d.v === 1 && d.items) this.items = d.items; } catch {}
  }
  key(s) { return crypto.createHash('sha1').update(s).digest('base64').slice(0, 18); }
  save() {
    clearTimeout(this.st); this.st = setTimeout(() => {
      const k = Object.keys(this.items); if (k.length > 30000) k.slice(0, k.length - 25000).forEach((x) => delete this.items[x]);
      try { fs.writeFileSync(this.file + '.tmp', JSON.stringify({ v: 1, items: this.items })); fs.renameSync(this.file + '.tmp', this.file); } catch (e) { this.log('Translations not saved: ' + e.message); }
    }, 2000);
  }
  // list: [{id, text}] → [{id, t (English, or '' when it was English already), src}] ; null for ones that failed
  get(list) {
    list = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.text === 'string' && x.text.trim()).slice(0, 200).map((x) => ({ id: String(x.id), text: x.text.slice(0, 5000) }));
    const run = this.busy.then(() => this.run(list)); this.busy = run.catch(() => {}); return run;
  }
  async run(list) {
    const out = [], miss = [];
    for (const x of list) { const c = this.items[this.key(x.text)]; if (c) out.push({ id: x.id, t: c.t, src: c.s }); else miss.push(x); }
    // After a failure, a minute's pause before asking again.
    if (!miss.length || Date.now() - this.failedAt < 60000) return out.concat(miss.map((x) => ({ id: x.id, t: null, src: '', failed: true })));
    const batches = []; let b = [], size = 0;
    for (const x of miss) { const h = toHtml(x.text), n = encodeURIComponent(h).length; if (b.length && (b.length >= 25 || size + n > 6000)) { batches.push(b); b = []; size = 0; } b.push({ ...x, h }); size += n; }
    if (b.length) batches.push(b);
    for (const bt of batches) {
      try {
        const r = await this.fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: bt.map((x) => 'q=' + encodeURIComponent(x.h)).join('&') });
        if (!r.ok) throw new Error('answer ' + r.status);
        let j = await r.json(); if (!Array.isArray(j)) j = [j]; if (bt.length === 1 && typeof j[0] === 'string') j = [j];
        bt.forEach((x, i) => {
          const e = j[i]; const tr = fromHtml(Array.isArray(e) ? e[0] : e || ''), src = (Array.isArray(e) && typeof e[1] === 'string' ? e[1] : '').toLowerCase();
          const same = /^en\b/.test(src) || tr.trim() === x.text.trim();
          this.items[this.key(x.text)] = { t: same ? '' : tr, s: src }; out.push({ id: x.id, t: same ? '' : tr, src });
        });
      } catch (e) {
        this.failedAt = Date.now(); this.log('Translation failed: ' + e.message);
        bt.forEach((x) => out.push({ id: x.id, t: null, src: '', failed: true }));
      }
    }
    this.save(); return out;
  }
}
module.exports = { Translator, toHtml, fromHtml };
