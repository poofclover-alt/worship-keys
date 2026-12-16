/* Worship Keys - pad loop player.
   One audio file per key. Files are kept compressed in IndexedDB and decoded one at a time
   (current key plus one more), so the phone does not run out of memory.
   The tail of each file is blended into its head once, so the loop has no gap and no click. */
(function () {
  'use strict';
  var NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  var PCMAP = { 'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11 };
  var XF = 4;            /* seconds blended at the loop point */
  var KEEP = 2;          /* decoded files kept in memory */
  var meta = {};         /* pc -> {name,size} */
  var cache = {};        /* pc -> {buf, end, t} */
  var inflight = {};     /* pc -> Promise */
  var LP = window.LP = { st: { busy: '', err: '' }, meta: meta, cache: cache };
  var target = 0;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function say(busy, err) { LP.st.busy = busy || ''; LP.st.err = err || ''; try { if (typeof S !== 'undefined' && S.tab === 'pad' && typeof ui === 'function') ui(); } catch (e) {} }

  /* ---------- storage ---------- */
  function idb() {
    return new Promise(function (res, rej) {
      try {
        var r = indexedDB.open('wk-loops', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('f'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      } catch (e) { rej(e); }
    });
  }
  function db(mode, fn) {
    return idb().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction('f', mode), rq = fn(tx.objectStore('f'));
        tx.oncomplete = function () { res(rq && rq.result); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  function loadMeta() {
    idb().then(function (d) {
      var tx = d.transaction('f', 'readonly'), s = tx.objectStore('f'), c = s.openCursor();
      c.onsuccess = function () {
        var cur = c.result;
        if (cur) { meta[cur.key] = { name: cur.value.name, size: cur.value.size }; cur.continue(); }
      };
      tx.oncomplete = function () { try { if (S.tab === 'pad') ui(); } catch (e) {} };
    }).catch(function () {});
  }

  /* ---------- file name -> key ---------- */
  function keyOf(name) {
    var base = String(name).replace(/\.[A-Za-z0-9]+$/, '');
    var parts = base.split(/[^A-Za-z0-9#]+/), hit = -1;
    parts.forEach(function (p) {
      var m = p.match(/^([A-G])(#|b)?$/);
      if (m && PCMAP[m[1] + (m[2] || '')] != null) hit = PCMAP[m[1] + (m[2] || '')];
    });
    return hit;
  }
  LP.keyOf = keyOf;
  function isAudio(f) { return /^audio\//.test(f.type || '') || /\.(wav|mp3|m4a|ogg|oga|flac|aac|opus|webm)$/i.test(f.name || ''); }

  /* M4A, OGG and FLAC cannot be cut without decoding. A big one is decoded once, here at import (at home, not on stage),
     cut to the first CAP seconds and stored as a small WAV, so playing it later is quick and light. */
  function toWav(buf, secs) {
    var sr = buf.sampleRate, ch = Math.min(2, buf.numberOfChannels), n = Math.min(buf.length, Math.floor(secs * sr));
    var out = new ArrayBuffer(44 + n * ch * 2), v = new DataView(out), o = 44, i, c, x, d = [];
    function str(at, t) { for (var k = 0; k < t.length; k++) v.setUint8(at + k, t.charCodeAt(k)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * ch * 2, true);
    for (c = 0; c < ch; c++) d.push(buf.getChannelData(c));
    for (i = 0; i < n; i++) for (c = 0; c < ch; c++) { x = Math.max(-1, Math.min(1, d[c][i])); v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true); o += 2; }
    return new Blob([out], { type: 'audio/wav' });
  }
  function shrink(f) {
    var plain = /\.(wav|mp3)$/i.test(f.name) || f.type === 'audio/wav' || f.type === 'audio/x-wav' || f.type === 'audio/mpeg';
    if (plain) return Promise.resolve({ blob: f, name: f.name, size: f.size });
    say('Checking ' + f.name + '...');
    return f.arrayBuffer().then(function (ab) {
      return new Promise(function (res, rej) { var p = ac().decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
    }).then(function (buf) {
      if (buf.duration <= CAP + 1) return { blob: f, name: f.name, size: f.size };
      var w = toWav(buf, CAP);
      return { blob: w, name: f.name + ' (first 2 min)', size: w.size };
    });
  }
  LP.toWav = toWav;
  function put(pc, f) {
    return shrink(f).then(function (r) {
      return db('readwrite', function (s) { return s.put({ name: r.name, size: r.size, blob: r.blob }, pc); }).then(function () { return r; });
    }).then(function (r) {
      f = r;
      meta[pc] = { name: f.name, size: f.size };
      delete cache[pc]; delete inflight[pc];
    });
  }
  LP.addFiles = function (files) {
    var list = Array.prototype.slice.call(files || []), done = 0, bad = [], used = {};
    var jobs = Promise.resolve();
    list.forEach(function (f) {
      jobs = jobs.then(function () {
        if (!isAudio(f)) { bad.push(f.name + ' (not audio)'); return; }
        var pc = keyOf(f.name);
        if (pc < 0) { bad.push(f.name + ' (no key in the name)'); return; }
        if (used[pc]) { bad.push(f.name + ' (two files for ' + NAMES[pc] + ')'); return; }
        used[pc] = 1;
        say('Saving ' + f.name + '...');
        return put(pc, f).then(function () { done++; }).catch(function () { delete used[pc]; bad.push(f.name + ' (could not read it, or the phone ran out of memory. Try a WAV or MP3)'); });
      });
    });
    return jobs.then(function () {
      say('', (done ? 'Saved ' + done + ' file' + (done > 1 ? 's' : '') + '. ' : '') + (bad.length ? 'Skipped: ' + bad.join(', ') + '. Tap Choose next to a key to set it by hand.' : ''));
    }).catch(function () { say('', 'Could not save the files. The phone may be out of space.'); });
  };
  LP.setKey = function (pc, f) {
    if (!f) return Promise.resolve();
    if (!isAudio(f)) { say('', f.name + ' is not an audio file.'); return Promise.resolve(); }
    say('Saving ' + f.name + '...');
    return put(pc, f).then(function () { say('', 'Saved ' + f.name + ' for ' + NAMES[pc] + '.'); }).catch(function () { say('', 'Could not use ' + f.name + '. Try a WAV or MP3 version.'); });
  };
  LP.remove = function (pc) {
    return db('readwrite', function (s) { return s.delete(pc); }).then(function () { delete meta[pc]; delete cache[pc]; delete inflight[pc]; say('', ''); }).catch(function () {});
  };
  LP.has = function (pc) { return !!meta[pc]; };
  LP.count = function () { return Object.keys(meta).length; };

  /* ---------- decode and make seamless ---------- */
  function seamless(buf) {
    var sr = buf.sampleRate, len = buf.length, xf = Math.min(XF, buf.duration * 0.25), n = Math.floor(xf * sr), L = len - n;
    if (n < 64 || L < n * 2) return { buf: buf, end: buf.duration };
    for (var c = 0; c < buf.numberOfChannels; c++) {
      var d = buf.getChannelData(c);
      for (var i = 0; i < n; i++) {
        var w = Math.PI / 2 * (i / n);
        d[i] = d[i] * Math.sin(w) + d[L + i] * Math.cos(w);
      }
    }
    return { buf: buf, end: L / sr };
  }
  LP.seamless = seamless;
  function trim() {
    var ks = Object.keys(cache);
    while (ks.length > KEEP) {
      var old = ks.sort(function (a, b) { return cache[a].t - cache[b].t; })[0];
      delete cache[old]; ks = Object.keys(cache);
    }
  }
  /* Real pad packs are 10-20 minutes long. Decoded, that is 200-400 MB per key, too much for a phone.
     A pad is a steady drone, so only the first CAP seconds are decoded and looped. */
  var CAP = 120;
  function ascii(v, o, n) { var r = ''; for (var i = 0; i < n; i++) r += String.fromCharCode(v.getUint8(o + i)); return r; }
  function prep(blob, name) {
    var isWav = /\.wav$/i.test(name) || blob.type === 'audio/wav' || blob.type === 'audio/x-wav';
    var isMp3 = /\.mp3$/i.test(name) || blob.type === 'audio/mpeg';
    if (isWav) {
      return blob.slice(0, 4096).arrayBuffer().then(function (hb) {
        var v = new DataView(hb), o = 12, fmt = null, dataAt = -1, dataLen = 0;
        if (hb.byteLength < 44 || ascii(v, 0, 4) !== 'RIFF') return blob.arrayBuffer();
        while (o + 8 <= hb.byteLength) {
          var id = ascii(v, o, 4), sz = v.getUint32(o + 4, true);
          if (id === 'fmt ') fmt = hb.slice(o, o + 8 + sz);
          if (id === 'data') { dataAt = o + 8; dataLen = sz; break; }
          o += 8 + sz + (sz & 1);
        }
        if (!fmt || dataAt < 0) return blob.arrayBuffer();
        var byteRate = new DataView(fmt).getUint32(8 + 8, true), align = new DataView(fmt).getUint16(8 + 12, true) || 1;
        var want = Math.floor(CAP * byteRate / align) * align;
        if (!byteRate || dataLen <= want) return blob.arrayBuffer();
        return blob.slice(dataAt, dataAt + want).arrayBuffer().then(function (body) {
          var out = new ArrayBuffer(12 + fmt.byteLength + 8 + body.byteLength), w = new DataView(out), u = new Uint8Array(out);
          u.set([82, 73, 70, 70], 0); w.setUint32(4, out.byteLength - 8, true); u.set([87, 65, 86, 69], 8);
          u.set(new Uint8Array(fmt), 12);
          var d = 12 + fmt.byteLength; u.set([100, 97, 116, 97], d); w.setUint32(d + 4, body.byteLength, true);
          u.set(new Uint8Array(body), d + 8);
          return out;
        });
      });
    }
    if (isMp3 && blob.size > 2621440) return blob.slice(0, 2621440).arrayBuffer();
    return blob.arrayBuffer();
  }
  LP.prep = prep;
  function get(pc) {
    if (cache[pc]) { cache[pc].t = Date.now(); return Promise.resolve(cache[pc]); }
    if (inflight[pc]) return inflight[pc];
    var a = ac();
    say('Loading ' + NAMES[pc] + '...');
    inflight[pc] = db('readonly', function (s) { return s.get(pc); }).then(function (rec) {
      if (!rec) throw new Error('missing');
      return prep(rec.blob, rec.name);
    }).then(function (ab) {
      return new Promise(function (res, rej) { var p = a.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
    }).then(function (buf) {
      var r = seamless(buf); r.t = Date.now(); cache[pc] = r; trim(); delete inflight[pc]; say('', ''); return r;
    }).catch(function () {
      delete inflight[pc]; say('', 'Could not play the file for ' + NAMES[pc] + ' (' + ((meta[pc] || {}).name || '') + '). Try WAV or MP3.');
      return null;
    });
    return inflight[pc];
  }
  LP.get = get;
  LP.warm = function (pc) {
    try { if (typeof S !== 'undefined' && S.ps === 'loop' && pc != null && meta[pc] && !cache[pc] && !inflight[pc]) get(pc); } catch (e) {}
  };

  /* ---------- the pad voice (same shape as the synth pad: {out, os}) ---------- */
  LP.mk = function (fd) {
    var a = AC, pc = S.pk, out = a.createGain(), p = { out: out, f: null, st: 'loop', loopKey: pc, dead: false, src: null, os: [] };
    out.gain.setValueAtTime(0, a.currentTime);
    out.connect(PB);
    p.os.push({ stop: function (t) { p.dead = true; if (p.src) { try { p.src.stop(t); } catch (e) {} } } });
    get(pc).then(function (r) {
      if (!r || p.dead) return;
      var t = a.currentTime, s = a.createBufferSource();
      s.buffer = r.buf; s.loop = true; s.loopStart = 0; s.loopEnd = r.end;
      s.connect(out); p.src = s;
      out.gain.cancelScheduledValues(t); out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(1, t + Math.max(.2, fd));
      s.start(t);
      /* get the next song's key ready while this one plays */
      try { var nx = SG[S.sg + 1]; if (nx) LP.warm(nx.k); } catch (e) {}
    });
    return p;
  };

  /* ---------- Pad tab card ---------- */
  LP.card = function () {
    var rows = NAMES.map(function (n, i) {
      var m = meta[i];
      return '<div class="lprow"><b>' + n + '</b><span class="mut">' + (m ? esc(m.name) + ' · ' + (m.size / 1048576).toFixed(1) + ' MB' : 'no file') + '</span>' +
        '<button data-a="lp_set' + i + '">' + (m ? 'Replace' : 'Choose') + '</button>' + (m ? '<button data-a="lp_rm' + i + '">✕</button>' : '') + '</div>';
    }).join('');
    var warn = (S.ps === 'loop' && !meta[S.pk]) ? '<p class="mut">No file for ' + NAMES[S.pk] + ', so the Warm synth pad plays there.</p>' : '';
    return '<div class="card"><b>My pad loops</b>' +
      '<p class="mut">Add one audio file per key (WAV, MP3, M4A or OGG). Put the key in the file name, like "Ocean Pads - Bb.wav". Then choose My loops under Sound.</p>' +
      '<div class="row"><button class="on" data-a="lp_add">Add files</button></div>' +
      (LP.st.busy ? '<p class="mut">' + esc(LP.st.busy) + '</p>' : '') + (LP.st.err ? '<p style="color:#f59e0b">' + esc(LP.st.err) + '</p>' : '') + warn +
      '<div class="lplist">' + rows + '</div>' +
      '<p class="mut">Files stay on this phone. Long files are fine: only the first 2 minutes of each are used. Only the current key and the next one are loaded at a time.</p></div>';
  };

  /* ---------- inputs ---------- */
  var fm = document.createElement('input'); fm.type = 'file'; fm.id = 'lpF'; fm.multiple = true; fm.hidden = true; fm.accept = 'audio/*,.wav,.mp3,.m4a,.ogg,.flac';
  var f1 = document.createElement('input'); f1.type = 'file'; f1.id = 'lpF1'; f1.hidden = true; f1.accept = 'audio/*,.wav,.mp3,.m4a,.ogg,.flac';
  document.body.appendChild(fm); document.body.appendChild(f1);
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-a^="lp_"]');
    if (!b) return;
    var a = b.dataset.a, m;
    if (a === 'lp_add') fm.click();
    else if ((m = a.match(/^lp_set(\d+)$/))) { target = +m[1]; f1.click(); }
    else if ((m = a.match(/^lp_rm(\d+)$/))) LP.remove(+m[1]);
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'lpF') { var fs = e.target.files; LP.addFiles(fs).then(function () { e.target.value = ''; }); }
    else if (e.target.id === 'lpF1') { var f = e.target.files && e.target.files[0]; LP.setKey(target, f).then(function () { e.target.value = ''; }); }
  });
  var st = document.createElement('style');
  st.textContent = '.lprow{display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--bd)}.lprow b{width:34px}.lprow span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.lprow button{padding:4px 10px;min-height:34px}';
  document.head.appendChild(st);
  loadMeta();
})();
