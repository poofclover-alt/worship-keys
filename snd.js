/* Worship Keys: Sounds (SoundFont patches). Loaded after the main page script. */
(function () {
  'use strict';
  var NNm = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function nname(m) { return NNm[m % 12] + (Math.floor(m / 12) - 1); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pad3(n) { return ('00' + n).slice(-3); }
  var BASE = (document.currentScript && document.currentScript.src) || location.href;
  var URL_ENGINE = new URL('lib/sf-engine.js', BASE).href;
  var URL_PROC = new URL('lib/sf-processor.js', BASE).href;

  var SN = {
    status: 'idle', msg: '', name: '', size: 0, presets: [], meta: null, saveFail: false,
    synth: null, bus: null, pan: null, mod: null, held: new Map(), learn: false,
    cfg: { init: false, on: true, mode: 'single', a: null, b: null, c: null, d: null, va: 0.9, vb: 0.7, vc: 0.6, vd: 0.6, vm: 0.9, split: 60, mu: [0, 0, 0, 0], so: [0, 0, 0, 0], pn: [0, 0, 0, 0], oc: [0, 0, 0, 0] }
  };
  SN.map = {}; SN.mlearn = null; SN.hs = {};
  window.SNdbg = SN;
  /* Home (P-525) and Church (Roland) each keep their own learned buttons and pedals */
  SN.place = 'home'; SN.ck = { home: {}, church: {} };
  try { if (localStorage.getItem('wk_place') === 'church') SN.place = 'church'; } catch (e) {}
  try { if (localStorage.getItem('wk_map_home') == null && localStorage.getItem('wk_map') != null) localStorage.setItem('wk_map_home', localStorage.getItem('wk_map')); } catch (e) {}
  function mload() { SN.map = {}; try { var mm = JSON.parse(localStorage.getItem('wk_map_' + SN.place) || 'null'); if (mm) SN.map = mm; } catch (e) {} }
  mload();
  function msave() { try { localStorage.setItem('wk_map_' + SN.place, JSON.stringify(SN.map)); } catch (e) {} }
  function setPlace(p) {
    if (p !== 'home' && p !== 'church') return;
    SN.place = p; SN.mlearn = null; mload();
    try { localStorage.setItem('wk_place', p); } catch (e) {}
  }
  try { var sc = JSON.parse(localStorage.getItem('wk_snd') || 'null'); if (sc) Object.assign(SN.cfg, sc); } catch (e) {}
  function csave() { try { localStorage.setItem('wk_snd', JSON.stringify(SN.cfg)); } catch (e) {} }

  /* ---------- saved SoundFont (IndexedDB) ---------- */
  function idb() {
    return new Promise(function (res, rej) {
      try {
        var r = indexedDB.open('wk-sounds', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      } catch (e) { rej(e); }
    });
  }
  function kv(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction('kv', mode), rq = fn(tx.objectStore('kv'));
        tx.oncomplete = function () { res(rq && rq.result); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  function kvGet(k) { return kv('readonly', function (s) { return s.get(k); }); }
  function kvSet(k, v) { return kv('readwrite', function (s) { return s.put(v, k); }); }
  function kvDel(k) { return kv('readwrite', function (s) { return s['delete'](k); }); }

  /* ---------- patches ---------- */
  function ref(p) { return p ? { n: p.n, b: p.b, l: p.l, p: p.p } : null; }
  function find(r) {
    if (!r) return null;
    var P = SN.presets, i;
    for (i = 0; i < P.length; i++) if (P[i].n === r.n && P[i].b === r.b && P[i].l === r.l && P[i].p === r.p) return P[i];
    for (i = 0; i < P.length; i++) if (P[i].b === r.b && P[i].l === r.l && P[i].p === r.p) return P[i];
    for (i = 0; i < P.length; i++) if (P[i].n === r.n) return P[i];
    return null;
  }
  function refresh() {
    try {
      var st = document.getElementById('stage');
      if (st && !st.hidden && typeof draw === 'function') draw();
      if (typeof S !== 'undefined' && (S.tab === 'snd' || S.tab === 'setup') && typeof ui === 'function') ui();
      perfDraw();
    } catch (e) {}
  }
  function setStatus(s, m) { SN.status = s; SN.msg = m || ''; refresh(); }

  function selCh(ch, r) {
    var p = find(r);
    if (!p) return;
    SN.synth.controllerChange(ch, 0, p.b);
    SN.synth.controllerChange(ch, 32, p.l);
    SN.synth.programChange(ch, p.p);
  }
  function releaseHeld() {
    if (!SN.synth) { SN.held.clear(); SN.hs = {}; return; }
    SN.held.forEach(function (chs, n) { chs.forEach(function (ch) { off(ch, n); }); });
    SN.held.clear(); SN.hs = {};
  }
  function apply() {
    if (!SN.synth || SN.status !== 'ready') return;
    var c = SN.cfg;
    releaseHeld();
    sendAll();
  }
  /* four slots: A and B follow the mode (switch, layer, split); C and D always layer on top */
  var SLOT = ['a', 'b', 'c', 'd'];
  function sendAll() {
    var c = SN.cfg;
    SLOT.forEach(function (k, i) { selCh(i, c[k]); });
    levels();
  }
  function levels() {
    if (!SN.synth) return;
    var c = SN.cfg;
    SLOT.forEach(function (k, i) {
      SN.synth.controllerChange(i, 7, Math.round((c['v' + k] == null ? 0.6 : c['v' + k]) * 127));
      SN.synth.controllerChange(i, 10, Math.max(0, Math.min(127, Math.round(64 + ((c.pn && c.pn[i]) || 0) * 63))));
    });
  }
  function allowed(ch) {
    var c = SN.cfg, so = c.so || [], mu = c.mu || [];
    return so.some(Boolean) ? !!so[ch] : !mu[ch];
  }
  function pruneHeld() {
    if (!SN.synth) return;
    SN.held.forEach(function (chs, n) {
      var keep = [];
      chs.forEach(function (ch) { if (allowed(ch)) keep.push(ch); else off(ch, n); });
      if (keep.length) SN.held.set(n, keep); else SN.held['delete'](n);
    });
  }
  function route(n) {
    var c = SN.cfg, o = [];
    if (!c.on) return o;
    if (c.mode === 'single') { if (c.a) o.push(0); }
    else if (c.mode === 'layer') { if (c.a) o.push(0); if (c.b) o.push(1); }
    else if (n < c.split) { if (c.a) o.push(0); }
    else if (c.b) o.push(1);
    if (c.c) o.push(2);
    if (c.d) o.push(3);
    return o.filter(allowed);
  }
  function playNote(n, v) {
    var chs = route(n);
    if (!chs.length) return;
    var h = SN.held.get(n) || [];
    chs.forEach(function (ch) {
      var nn = Math.max(0, Math.min(127, n + 12 * ((SN.cfg.oc && SN.cfg.oc[ch]) || 0)));
      SN.hs[ch + ':' + n] = nn; SN.synth.noteOn(ch, nn, v); if (h.indexOf(ch) < 0) h.push(ch);
    });
    SN.held.set(n, h);
  }
  /* release the note that was really started on this channel (it may have been shifted by octaves) */
  function off(ch, n) {
    var k = ch + ':' + n, nn = SN.hs[k];
    delete SN.hs[k];
    SN.synth.noteOff(ch, nn == null ? n : nn);
  }
  function stopNote(n) {
    var h = SN.held.get(n);
    if (!h) return;
    h.forEach(function (ch) { off(ch, n); });
    SN.held['delete'](n);
  }

  /* ---------- loading ---------- */
  function ensureEngine() {
    var a = ac();
    if (SN.mod) return Promise.resolve(SN.mod);
    return import(URL_ENGINE).then(function (m) {
      return a.audioWorklet.addModule(URL_PROC).then(function () { SN.mod = m; return m; });
    });
  }
  async function mount(buf, name, size) {
    setStatus('loading', 'Loading ' + name + '. Big files can take a minute.');
    try {
      var a = ac();
      var m = await ensureEngine();
      if (SN.synth) {
        try { SN.synth.stopAll(true); } catch (e) {}
        try { SN.synth.disconnect(SN.bus); } catch (e) {}
        SN.synth = null; SN.held.clear();
      }
      if (!SN.bus) {
        SN.bus = a.createGain(); SN.pan = a.createStereoPanner();
        SN.bus.connect(SN.pan); SN.pan.connect(MG);
      }
      SN.bus.gain.value = SN.cfg.on ? SN.cfg.vm : 0;
      window.sndPan();
      var syn = new m.WorkletSynthesizer(a, { decodedSampleBudget: 256 * 1024 * 1024 });
      syn.connect(SN.bus);
      await syn.isReady;
      await syn.soundBankManager.addSoundBank(buf, 'main');
      var t0 = performance.now();
      while (!syn.presetList.length && performance.now() - t0 < 12000) await new Promise(function (r) { setTimeout(r, 100); });
      var P = syn.presetList.filter(function (p) { return !p.isDrum; }).map(function (p) {
        return { n: String(p.name || '').trim() || ('Preset ' + (p.program + 1)), b: p.bankMSB | 0, l: p.bankLSB | 0, p: p.program | 0 };
      });
      P.sort(function (x, y) { return (x.b - y.b) || (x.l - y.l) || (x.p - y.p); });
      if (!P.length) throw new Error('No instruments found in this file.');
      SN.synth = syn; SN.presets = P; SN.name = name; SN.size = size;
      ['a', 'b'].forEach(function (k) { SN.cfg[k] = ref(find(SN.cfg[k])); });
      if (!SN.cfg.init) { SN.cfg.a = ref(P[0]); SN.cfg.init = true; }
      csave();
      SN.status = 'ready'; SN.msg = '';
      apply();
      refresh();
    } catch (e) {
      console.error(e);
      SN.synth = null;
      setStatus('error', (e && e.message) ? 'Could not load this file: ' + e.message : 'Could not load this file.');
    }
  }
  async function loadFile(f) {
    if (!/\.(sf2|sf3|sfogg|dls)$/i.test(f.name)) { setStatus('error', 'That is not a SoundFont. Pick a file that ends in .sf2 or .sf3.'); return; }
    setStatus('loading', 'Reading ' + f.name + '.');
    var buf;
    try { buf = await f.arrayBuffer(); } catch (e) { setStatus('error', 'Could not read that file.'); return; }
    try {
      await kvSet('sf', buf);
      await kvSet('meta', { name: f.name, size: f.size });
      SN.meta = { name: f.name, size: f.size }; SN.saveFail = false;
    } catch (e) { SN.meta = null; SN.saveFail = true; }
    await mount(buf, f.name, f.size);
  }
  function loadSaved() {
    if (!SN.meta) return;
    setStatus('loading', 'Loading ' + SN.meta.name + '.');
    kvGet('sf').then(function (buf) {
      if (!buf) { SN.meta = null; setStatus('idle'); return; }
      return mount(buf, SN.meta.name, SN.meta.size);
    }).catch(function () { setStatus('error', 'Could not open the saved file. Choose it again.'); });
  }
  function forget() {
    kvDel('sf').then(function () { return kvDel('meta'); }).catch(function () {});
    if (SN.synth) { try { SN.synth.stopAll(true); SN.synth.disconnect(SN.bus); } catch (e) {} }
    SN.synth = null; SN.meta = null; SN.presets = []; SN.name = ''; SN.held.clear();
    setStatus('idle');
  }

  /* ---------- playing ---------- */
  var MACT = [['ptn', 'Next (scene, then song)'], ['ptp', 'Previous (scene, then song)'], ['scn', 'Next scene'], ['scp', 'Previous scene'], ['chn', 'Next chord'], ['chp', 'Previous chord'], ['pad', 'Pad on/off'], ['pan', 'Panic'], ['mut', 'Mute phone']];
  var lastCC = {};
  function mname(m) { return m ? (m.t === 'cc' ? 'Pedal/button CC ' + m.n : 'Program ' + (m.n + 1)) : 'not set'; }
  function monitor(d) {
    var el = document.getElementById('snLast');
    if (!el) return;
    var st = d[0] & 240, ch = (d[0] & 15) + 1, t;
    if (st === 144) t = d[2] ? 'Note ' + d[1] + ' on' : 'Note ' + d[1] + ' off';
    else if (st === 128) t = 'Note ' + d[1] + ' off';
    else if (st === 176) t = 'CC ' + d[1] + ' = ' + d[2];
    else if (st === 192) t = 'Program change ' + (d[1] + 1);
    else if (st === 224) t = 'Pitch bend';
    else return;
    el.textContent = 'Last message: ' + t + ' (channel ' + ch + ')';
  }
  function runAct(k) {
    var g = songNow(), stg = document.getElementById('stage'), live = stg && !stg.hidden;
    if (k === 'ptn') { patStep(1); }
    else if (k === 'ptp') { patStep(-1); }
    else if (k === 'scn' || k === 'scp') {
      if (g && g.sc && g.sc.length) {
        var cur = (SN.scFor === g) ? SN.scn : -1, i = k === 'scn' ? cur + 1 : cur - 1;
        if (i >= 0 && i < g.sc.length) goScene(g, i, true);
      }
      refresh();
    } else if (k === 'chn' || k === 'chp') {
      if (SN.perf) { chordStep(k === 'chn' ? 1 : -1); }
      else if (live) { if (k === 'chn') nx(); else pv2(); }
    }
    else if (k === 'pad') { if (S.pad) padOff(); else padOn(); refresh(); }
    else if (k === 'pan') panic();
    else if (k === 'mut') { phoneOff(); refresh(); }
  }
  function mapMidi(d) {
    var st = d[0] & 240, n = d[1], v = d[2];
    if (st !== 176 && st !== 192) return false;
    var press = st === 192 || (v >= 64 && !(lastCC[n] >= 64));
    if (st === 176) lastCC[n] = v;
    if (!press) return false;
    var t = st === 176 ? 'cc' : 'pc';
    if (SN.mlearn) { SN.map[SN.mlearn] = { t: t, n: n }; SN.mlearn = null; msave(); refresh(); return true; }
    for (var k in SN.map) {
      var m = SN.map[k];
      if (m && m.t === t && m.n === n) { runAct(k); return t === 'pc'; }
    }
    return false;
  }
  window.sndMidi = function (d) {
    monitor(d);
    if (mapMidi(d)) return;
    if (SN.status !== 'ready' || !SN.synth) return;
    var st = d[0] & 240, n = d[1], v = d[2];
    if (st === 144 && v > 0) {
      if (SN.learn) { SN.learn = false; SN.cfg.split = n; csave(); refresh(); return; }
      playNote(n, v);
    } else if (st === 128 || (st === 144 && v === 0)) stopNote(n);
    else if (st === 176) {
      if (n === 64 || n === 66 || n === 67 || n === 1) { SN.synth.controllerChange(0, n, v); SN.synth.controllerChange(1, n, v); }
    } else if (st === 192) {
      var gp = songNow();
      var gc = SG[S.sg];
      if (SN.perf && gc && gc.sc && gc.sc[n]) { goScene(gc, n, true); refresh(); }
      else if (SN.perf && !(gc && gc.sc && gc.sc.length) && SN.pat[n]) goPatch(n);
      else if (gp && gp.sc && gp.sc[n]) { goScene(gp, n, true); refresh(); }
    } else if (st === 224) {
      var val = (d[2] << 7) | d[1]; SN.synth.pitchWheel(0, val); SN.synth.pitchWheel(1, val);
    }
  };
  window.sndPan = function () {
    if (SN.pan && typeof AC !== 'undefined' && AC) SN.pan.pan.setTargetAtTime(S.lr ? 1 : 0, AC.currentTime, 0.05);
  };
  function setOn(v) {
    SN.cfg.on = v; csave();
    if (!v) releaseHeld();
    if (SN.bus && typeof AC !== 'undefined' && AC) {
      var t = AC.currentTime;
      SN.bus.gain.cancelScheduledValues(t);
      SN.bus.gain.setTargetAtTime(v ? SN.cfg.vm : 0, t, 0.04);
    }
  }
  function testSound() {
    if (SN.status !== 'ready') return;
    ac();
    var notes = [48, 55, 64, 67, 72];
    notes.forEach(function (n) { playNote(n, 100); });
    setTimeout(function () { notes.forEach(stopNote); }, 1400);
  }

  /* ---------- safety ---------- */
  var PO = false;
  function panic() {
    try {
      releaseHeld();
      if (SN.synth) {
        SN.synth.stopAll(true);
        for (var c = 0; c < 2; c++) { SN.synth.controllerChange(c, 64, 0); SN.synth.controllerChange(c, 123, 0); }
      }
    } catch (e) {}
    try { S.pressed.clear(); if (typeof kbUpdate === 'function') kbUpdate(); } catch (e) {}
  }
  window.sndPanic = panic;
  function phoneOff() {
    if (typeof MG === 'undefined' || !MG) return;
    PO = !PO;
    if (PO) panic();
    var t = AC.currentTime;
    MG.gain.cancelScheduledValues(t);
    MG.gain.setTargetAtTime(PO ? 0 : 0.8, t, 0.03);
  }
  function soundcheck() {
    ac();
    tone(48, 3.2, 0.2, true);
    [60, 64, 67].forEach(function (n) { tone(n, 3.2, 0.14); });
  }
  function health() {
    var a = typeof AC !== 'undefined' && AC && AC.state === 'running';
    var k = typeof S !== 'undefined' && S.mm && S.mm.indexOf('🟢') === 0;
    return { audio: a, keys: !!k, muted: PO };
  }
  function healthTxt() {
    var h = health();
    return (SN.place === 'church' ? 'Church' : 'Home') + ' · ' + (h.audio ? 'Audio on' : 'Audio off: tap the screen') + ' · ' + (h.keys ? 'Keyboard connected' : 'Keyboard not connected') + (h.muted ? ' · Phone muted' : '');
  }
  function isFs() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
  function toggleFs() {
    var d = document, el = d.documentElement;
    try {
      if (isFs()) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); return; }
      var r = (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
      if (r && r.catch) r.catch(fsFail);
    } catch (e) { fsFail(); }
  }
  function fsFail() {
    SN.fsMsg = 'Full screen is blocked here. Open the link directly in Chrome, or use the Chrome menu and Add to Home screen.';
    refresh();
    setTimeout(function () { SN.fsMsg = ''; refresh(); }, 8000);
  }
  document.addEventListener('fullscreenchange', function () { refresh(); });
  var lastH = '';
  setInterval(function () { var k = healthTxt(); if (k !== lastH) { lastH = k; refresh(); } }, 1500);

  /* ---------- scenes ---------- */
  var SCN = ['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Tag', 'Ending'];
  function songNow() {
    try { var st = document.getElementById('stage'); return (st && !st.hidden) ? SG[S.sg] : SG[S.si]; } catch (e) { return null; }
  }
  function snap2() { var o = snap(); o.pad = !!(typeof S !== 'undefined' && S.pad); return o; }
  function loadSnap(s) {
    var c = SN.cfg, ok = SN.status === 'ready';
    c.mode = s.mode; c.va = s.va; c.vb = s.vb; c.split = s.split;
    c.vc = s.vc == null ? 0.6 : s.vc; c.vd = s.vd == null ? 0.6 : s.vd;
    SLOT.forEach(function (k) { c[k] = ok ? ref(find(s[k])) : (s[k] || null); });
    c.oc = (s.oc || [0, 0, 0, 0]).slice(0, 4); c.mu = (s.mu || [0, 0, 0, 0]).slice(0, 4); c.so = (s.so || [0, 0, 0, 0]).slice(0, 4); c.pn = (s.pn || [0, 0, 0, 0]).slice(0, 4);
  }
  function useSnap(s, keep) {
    loadSnap(s);
    csave();
    if (keep) applyKeep(); else apply();
  }
  /* switching a scene keeps notes that are still ringing: only new notes use the new sound */
  function applyKeep() {
    if (!SN.synth || SN.status !== 'ready') return;
    sendAll();
  }
  function goScene(g, i, keep, nopad) {
    var sc = g && g.sc && g.sc[i];
    if (!sc) return;
    SN.scFor = g; SN.scn = i;
    useSnap(sc.s, keep);
    if (!nopad && typeof sc.s.pad === 'boolean' && sc.s.pad !== !!S.pad) {
      try { if (sc.s.pad) padOn(); else padOff(); } catch (e) {}
    }
  }
  window.snScenes = function (g) {
    var sc = g.sc || [], act = (SN.scFor === g) ? SN.scn : -1;
    var h = '<div class="sn-slot"><div class="t"><span>Scenes</span><span class="mut">sound changes inside this song</span></div>';
    if (sc.length) {
      h += '<div class="row" style="flex-wrap:wrap">' + sc.map(function (x, i) {
        return '<button class="' + (i === act ? 'on' : '') + '" data-a="sn_sc" data-v="' + i + '">' + esc(x.n) + '</button>';
      }).join('') + '</div>';
      if (act >= 0 && sc[act]) h += '<p class="mut">' + esc(sc[act].n) + ': ' + esc(window.snName(sc[act].s)) + (sc[act].s.pad ? ' + pad' : '') + '</p>';
    } else h += '<p class="mut">No scenes yet. Set a sound on the Sounds tab, then add it here as Verse, Chorus and so on.</p>';
    var dflt = SCN[Math.min(sc.length, SCN.length - 1)];
    h += '<div class="row"><select id="snNm" aria-label="Scene name">' + SCN.map(function (n) { return '<option' + (n === dflt ? ' selected' : '') + '>' + n + '</option>'; }).join('') +
      '</select><button data-a="sn_addsc">Add scene from current sound</button></div>';
    if (act >= 0) h += '<div class="row"><button data-a="sn_updsc">Update this scene</button><button data-a="sn_delsc">Delete this scene</button></div>';
    return h + '</div>';
  };

  /* ---------- patch list + Perform screen ---------- */
  SN.pat = []; SN.pcur = -1; SN.perf = false;
  try { var pj = JSON.parse(localStorage.getItem('wk_patches') || 'null'); if (pj) { SN.pat = pj.list || []; SN.pcur = typeof pj.cur === 'number' ? pj.cur : -1; } } catch (e) {}
  function psave() { try { localStorage.setItem('wk_patches', JSON.stringify({ list: SN.pat, cur: SN.pcur })); } catch (e) {} }
  function patDesc(p) { return window.snName(p.s) + (p.s.pad ? ' + pad' : ''); }
  function goPatch(i) {
    var p = SN.pat[i];
    if (!p) return;
    SN.pcur = i; psave();
    useSnap(p.s, true);
    if (typeof p.s.pad === 'boolean' && p.s.pad !== !!S.pad) { try { if (p.s.pad) padOn(); else padOff(); } catch (e) {} }
    refresh();
  }
  function songGo(i, last) {
    if (i < 0 || i >= SG.length) return false;
    S.sg = i; S.ci = 0;
    SN.keep = true;
    try { useSong(SG[i]); } finally { SN.keep = false; }
    var g = SG[i];
    if (g.sc && g.sc.length) goScene(g, last ? g.sc.length - 1 : 0, true);
    return true;
  }
  /* Next/Prev: step through this song's scenes, then move on to the next/previous song */
  function perfStep(d) {
    var g = SG[S.sg];
    if (!g) return;
    var n = g.sc ? g.sc.length : 0, cur = (SN.scFor === g) ? SN.scn : -1;
    if (n) {
      if (d > 0 && cur + 1 < n) { goScene(g, cur + 1, true); refresh(); return; }
      if (d < 0 && cur > 0) { goScene(g, cur - 1, true); refresh(); return; }
    }
    songGo(S.sg + d, d < 0);
    refresh();
  }
  function patStep(d) { perfStep(d); }
  function upNext() {
    var g = SG[S.sg], n = g && g.sc ? g.sc.length : 0, cur = (SN.scFor === g) ? SN.scn : -1;
    if (n && cur + 1 < n) return 'Next: ' + g.sc[cur + 1].n;
    var nx2 = SG[S.sg + 1];
    return nx2 ? 'Next song: ' + nx2.t : 'End of the setlist';
  }
  var pfEl = null;
  function perfEl() {
    if (!pfEl) {
      pfEl = document.createElement('div'); pfEl.id = 'perf'; pfEl.hidden = true; document.body.appendChild(pfEl);
      pfEl.addEventListener('change', function (e) { if (e.target.id === 'pfSong') { songGo(+e.target.value); refresh(); } });
      pfEl.addEventListener('input', function (e) {
        if (e.target.id !== 'pfVol') return;
        var v = +e.target.value; SN.cfg.vm = v; csave();
        try { if (SN.bus) SN.bus.gain.setTargetAtTime(SN.cfg.on ? v : 0, AC.currentTime, 0.04); } catch (x) {}
      });
    }
    return pfEl;
  }
  /* small mixer on the Perform screen: one row per sound in use */
  function pfMix() {
    if (SN.status !== 'ready') return '';
    var c = SN.cfg, rows = '';
    SLOT.forEach(function (k, i) {
      if (!c[k]) return;
      if (i === 1 && c.mode === 'single') return;
      var v = c['v' + k] == null ? 0.6 : c['v' + k];
      rows += '<div class="pf-mx"><button class="' + (c.mu[i] ? 'on' : '') + '" data-a="sn_mu" data-v="' + i + '" aria-label="Mute ' + esc(c[k].n) + '">M</button>' +
        '<span>' + esc(c[k].n) + '</span><input type="range" id="pfMx_' + k + '" min="0" max="1" step=".01" value="' + v + '" aria-label="' + esc(c[k].n) + ' volume"></div>';
    });
    return rows ? '<div class="pf-mix">' + rows + '</div>' : '';
  }
  /* the song's chords, as she will play them (transposed to the singer's key) */
  function songChords(g) { try { return CH(g.ch).map(function (c) { return tp(c, shf(g), g.k); }); } catch (e) { return []; } }
  function chordStep(d) {
    var n = songChords(SG[S.sg] || {}).length; if (!n) return;
    S.ci = Math.max(0, Math.min(n - 1, (S.ci || 0) + d)); perfDraw();
  }
  window.snPerfSong = function (i) { songGo(i); SN.perf = true; perfDraw(); try { wl(); } catch (e) {} };
  function perfDraw() {
    var el = perfEl();
    el.hidden = !SN.perf;
    if (!SN.perf) return;
    var g = SG[S.sg] || SG[0], sc = g.sc || [], act = (SN.scFor === g) ? SN.scn : -1, cur = sc[act], h;
    h = '<div class="pf-h"><button data-a="sn_pfx">\u2715 Exit</button><button data-a="sn_fs">' + (isFs() ? 'Exit full screen' : 'Full screen') + '</button>' +
      '<button data-a="sn_pad" class="' + (S.pad ? 'on' : '') + '">' + (S.pad ? 'Pad on' : 'Pad off') + '</button>' +
      '<button data-a="sn_panic">Panic</button><button data-a="sn_phoneoff" class="' + (PO ? 'on' : '') + '">' + (PO ? 'Phone muted' : 'Mute phone') + '</button></div>';
    h += '<div class="pf-st pf-hs">' + esc(SN.fsMsg || healthTxt()) + '</div>';
    h += '<div class="pf-body"><div class="pf-left"><div class="pf-sg"><button data-a="sn_sp" aria-label="Previous song">\u25C0</button><select id="pfSong" aria-label="Song">' +
      SG.map(function (x, i) { return '<option value="' + i + '"' + (i === S.sg ? ' selected' : '') + '>' + (i + 1) + '. ' + esc(x.t || 'Untitled') + '</option>'; }).join('') +
      '</select><button data-a="sn_sn" aria-label="Next song">\u25B6</button></div>';
    h += '<div class="pf-st">' + esc(N[g.k] || '') + ' \u00B7 ' + esc(String(g.bpm || '')) + ' BPM \u00B7 ' + esc(upNext()) + '</div>';
    h += '<div class="pf-now"><div class="pf-n">' + esc(cur ? cur.n : (g.t || 'Song')) + '</div><div class="pf-d">' +
      esc(cur ? window.snName(cur.s) + (cur.s.pad ? ' + pad' : '') : 'No scenes for this song. Add them in the Setlist tab.') + '</div></div>';
    var cs = songChords(g);
    if (cs.length) h += '<div class="pf-ch" aria-label="Chords">' + cs.map(function (c, i) {
      return '<button class="' + (i === (S.ci || 0) ? 'on' : '') + '" data-a="sn_ci" data-v="' + i + '">' + esc(c) + '</button>';
    }).join('') + '</div>';
    h += pfMix();
    h += '<div class="pf-vol"><label for="pfVol">Phone volume</label><input type="range" id="pfVol" min="0" max="1" step=".01" value="' + SN.cfg.vm + '"></div></div>';
    if (sc.length) {
      h += '<div class="pf-list">' + sc.map(function (x, i) {
        return '<button class="pf-b ' + (i === act ? 'on' : '') + '" data-a="sn_sg" data-v="' + i + '"><span>' + (i + 1) + '. ' + esc(x.n) + '</span><small>' + esc(window.snName(x.s)) + (x.s.pad ? ' + pad' : '') + '</small></button>';
      }).join('') + '</div>';
    } else if (SN.pat.length) {
      h += '<div class="pf-list">' + SN.pat.map(function (p, i) {
        return '<button class="pf-b ' + (i === SN.pcur ? 'on' : '') + '" data-a="sn_pg" data-v="' + i + '"><span>' + (i + 1) + '. ' + esc(p.n) + '</span><small>' + esc(patDesc(p)) + '</small></button>';
      }).join('') + '</div>';
    } else h += '<div class="pf-list"></div>';
    h += '</div>';
    h += '<div class="pf-f"><button data-a="sn_pp">\u25C0 Prev</button><button class="on" data-a="sn_pn">Next \u25B6</button></div>';
    el.innerHTML = h;
    var a = el.querySelector('.pf-b.on');
    if (a && a.scrollIntoView) a.scrollIntoView({ block: 'nearest' });
  }
  (function () {
    var st = document.createElement('style');
    st.textContent = '#perf{position:fixed;inset:0;z-index:60;background:var(--bg);color:var(--fg);display:flex;flex-direction:column;padding:env(safe-area-inset-top,0px) 12px env(safe-area-inset-bottom,0px);box-sizing:border-box;max-width:900px;margin:auto}' +
      '#perf[hidden]{display:none}.pf-h{display:flex;flex-wrap:wrap;gap:8px;padding:10px 0}.pf-st{font-size:12px;color:var(--mut)}' +
      '.pf-now{text-align:center;padding:12px 0}.pf-n{font-size:min(9vw,56px);font-weight:800;line-height:1.05}.pf-d{color:var(--mut);margin-top:6px}' +
      '.pf-list{flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;padding-bottom:8px}' +
      '.pf-b{min-height:64px;text-align:left;font-size:20px;display:flex;flex-direction:column;justify-content:center;gap:2px;padding:6px 14px;flex:none}.pf-b small{font-size:13px;opacity:.85}' +
      '.pf-sg{display:flex;gap:8px;align-items:center}.pf-sg select{flex:1;min-width:0}.pf-vol{padding:6px 0}.pf-vol label{font-size:13px;color:var(--mut)}.pf-f{display:flex;gap:10px;padding:10px 0 16px}.pf-f button{flex:1;min-height:72px;font-size:22px}' +
      '.pf-ch{display:flex;flex-wrap:wrap;gap:6px;padding:4px 0 8px}.pf-ch button{min-height:46px;min-width:56px;padding:0 12px;font-size:22px;font-weight:800}' +
      '.pf-body{flex:1;min-height:0;display:flex;flex-direction:column}.pf-left{flex:none}' +
      '.pf-mix{display:flex;flex-direction:column;gap:2px;padding:4px 0}.pf-mx{display:flex;align-items:center;gap:8px}.pf-mx button{min-height:36px;width:40px;padding:0}.pf-mx span{flex:0 0 32%;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pf-mx input{flex:1;min-height:30px}' +
      '@media (orientation:landscape) and (max-height:540px){' +
      '#perf{max-width:none;padding:env(safe-area-inset-top,0px) calc(10px + env(safe-area-inset-right,0px)) env(safe-area-inset-bottom,0px) calc(10px + env(safe-area-inset-left,0px))}' +
      '.pf-h{padding:6px 0;gap:6px;align-items:center}.pf-h button{min-height:36px;padding:0 10px;font-size:14px}.pf-hs{position:absolute;right:12px;top:14px;max-width:40%;text-align:right}' +
      '.pf-body{flex-direction:row;gap:12px}.pf-left{flex:0 0 46%;display:flex;flex-direction:column;min-height:0;overflow:auto}' +
      '.pf-now{padding:4px 0;text-align:left}.pf-n{font-size:min(7vh,34px)}.pf-d{margin-top:2px;font-size:13px}.pf-sg select,.pf-sg button{min-height:38px}' +
      '.pf-list{padding-bottom:0}.pf-b{min-height:52px;font-size:18px}.pf-vol{padding:2px 0}' +
      '.pf-f{padding:6px 0 8px}.pf-f button{min-height:56px;font-size:20px}}';
    document.head.appendChild(st);
  })();
  document.addEventListener('keydown', function (e) {
    if (!SN.perf || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (['ArrowRight', 'PageDown', ' '].indexOf(e.key) >= 0) { e.preventDefault(); patStep(1); }
    else if (['ArrowLeft', 'PageUp'].indexOf(e.key) >= 0) { e.preventDefault(); patStep(-1); }
  });

  /* ---------- songs ---------- */
  function snap() { var c = SN.cfg; return JSON.parse(JSON.stringify({ mode: c.mode, a: c.a, b: c.b, c: c.c, d: c.d, va: c.va, vb: c.vb, vc: c.vc, vd: c.vd, split: c.split, mu: c.mu, so: c.so, pn: c.pn, oc: c.oc })); }
  window.snUse = function (g) {
    if (g && g.sc && g.sc.length) { goScene(g, 0, !!SN.keep, true); refresh(); return; }
    if (!g || !g.sn) return;
    loadSnap(g.sn);
    csave(); apply(); refresh();
  };
  window.snName = function (s) {
    if (!s) return '';
    var m = { single: '', layer: ' layered with ', split: ' | ' };
    var x = (s.a ? s.a.n : 'piano only') + (s.mode !== 'single' ? m[s.mode] + (s.b ? s.b.n : 'piano only') : '');
    if (s.c) x += ' + ' + s.c.n;
    if (s.d) x += ' + ' + s.d.n;
    return x;
  };
  window.snBtn = function () {
    var h = '';
    if (SN.status === 'ready') h += '<button data-a="sn_mute" class="' + (SN.cfg.on ? 'on' : '') + '" title="Turn the phone patches on or off">' + (SN.cfg.on ? 'Patches on' : 'Patches off') + '</button>';
    var g = (typeof SG !== 'undefined' && typeof S !== 'undefined') ? SG[S.sg] : null;
    if (g && g.sc && g.sc.length) {
      var act = (SN.scFor === g) ? SN.scn : -1;
      h += '<div class="row" style="flex-basis:100%;flex-wrap:wrap">' + g.sc.map(function (x, i) {
        return '<button class="' + (i === act ? 'on' : '') + '" data-a="sn_sc" data-v="' + i + '">' + esc(x.n) + '</button>';
      }).join('') + '</div>';
    }
    h += '<button data-a="sn_fs">' + (isFs() ? 'Exit full screen' : 'Full screen') + '</button>';
    h += '<button data-a="sn_panic" title="Stops any stuck notes">Panic</button>';
    h += '<button data-a="sn_phoneoff" class="' + (PO ? 'on' : '') + '" title="Silences everything the phone plays. The keyboard keeps playing.">' + (PO ? 'Phone muted' : 'Mute phone') + '</button>';
    h += '<div class="mut" style="flex-basis:100%;font-size:12px">' + esc(SN.fsMsg || healthTxt()) + '</div>';
    return h;
  };
  window.snLabel = function () { return SN.status === 'ready' ? SN.name : ''; };

  /* ---------- screen ---------- */
  function latency() {
    if (typeof AC === 'undefined' || !AC) return null;
    var b = AC.baseLatency || 0, o = AC.outputLatency;
    return { ms: Math.round((b + (o || 0)) * 1000), full: o != null };
  }
  function optsFor(key) {
    var cur = find(SN.cfg[key]), multi = SN.presets.some(function (p) { return p.b !== SN.presets[0].b; });
    return '<option value="">' + (key === 'c' || key === 'd' ? 'None' : 'None (the piano plays this part)') + '</option>' + SN.presets.map(function (p, i) {
      return '<option value="' + i + '"' + (cur === p ? ' selected' : '') + '>' + esc((multi ? p.b + ' / ' : '') + pad3(p.p + 1) + '  ' + p.n) + '</option>';
    }).join('');
  }
  function slot(title, hint, key) {
    return '<div class="sn-slot"><div class="t"><span>' + esc(title) + '</span><span class="mut">' + esc(hint) + '</span></div>' +
      '<select id="snS_' + key + '" aria-label="' + esc(title) + ' patch">' + optsFor(key) + '</select>' +
      '<label class="mut" for="snV_' + key + '">Volume</label>' +
      '<input type="range" id="snV_' + key + '" min="0" max="1" step=".01" value="' + SN.cfg['v' + key] + '"></div>';
  }
  function slotName(i) {
    var c = SN.cfg;
    if (i === 0) return c.mode === 'split' ? 'Left hand' : c.mode === 'layer' ? 'Patch 1' : 'Patch';
    if (i === 1) return c.mode === 'split' ? 'Right hand' : 'Patch 2';
    return i === 2 ? 'Extra layer C' : 'Extra layer D';
  }
  function mixer() {
    var c = SN.cfg, h = '<div class="card"><b>Mixer and extra layers</b><p class="mut">Layers C and D play on top of whatever you picked above, in every mode. M mutes a sound. S plays only that sound. Pan moves it left or right.</p>';
    SLOT.forEach(function (k, i) {
      var used = i < 2 ? (i === 0 ? true : c.mode !== 'single') : true;
      if (!used) return;
      h += '<div class="sn-slot"><div class="t"><span>' + slotName(i) + '</span>' +
        '<span class="row" style="gap:6px"><button class="' + (c.mu[i] ? 'on' : '') + '" data-a="sn_mu" data-v="' + i + '" aria-label="Mute">M</button>' +
        '<button class="' + (c.so[i] ? 'on' : '') + '" data-a="sn_so" data-v="' + i + '" aria-label="Solo">S</button></span></div>';
      if (i >= 2) {
        h += '<select id="snS_' + k + '" aria-label="' + slotName(i) + ' patch">' + optsFor(k) + '</select>' +
          '<label class="mut" for="snV_' + k + '">Volume</label><input type="range" id="snV_' + k + '" min="0" max="1" step=".01" value="' + (c['v' + k] == null ? 0.6 : c['v' + k]) + '">';
      }
      h += '<div class="row" style="justify-content:space-between;margin-top:6px"><span class="mut">Octave</span><span class="row" style="gap:6px"><button data-a="sn_oc" data-v="' + i + ',-1" aria-label="Octave down">\u2212</button><b style="min-width:34px;text-align:center">' + ((c.oc[i] || 0) > 0 ? '+' : '') + (c.oc[i] || 0) + '</b><button data-a="sn_oc" data-v="' + i + ',1" aria-label="Octave up">+</button></span></div>' +
        '<label class="mut" for="snP_' + k + '">Pan: ' + (c.pn[i] < -0.05 ? 'left' : c.pn[i] > 0.05 ? 'right' : 'center') + '</label>' +
        '<input type="range" id="snP_' + k + '" min="-1" max="1" step=".05" value="' + (c.pn[i] || 0) + '"></div>';
    });
    return h + '</div>';
  }
  window.pSetup = function () { return window.pSnd('setup'); };
  window.pSnd = function (mode) {
    var c = SN.cfg, h = '', chip;
    if (SN.status === 'ready') chip = '<span class="sn-chip ok"><i></i>' + esc(SN.name) + ' · ' + SN.presets.length + ' patches · ' + (SN.size / 1048576).toFixed(1) + ' MB</span>';
    else if (SN.status === 'loading') chip = '<span class="sn-chip busy"><i></i>' + esc(SN.msg || 'Loading') + '</span>';
    else if (SN.status === 'error') chip = '<span class="sn-chip bad"><i></i>' + esc(SN.msg) + '</span>';
    else chip = '<span class="sn-chip"><i></i>No SoundFont loaded</span>';
    var su = placeCard();
    su += '<div class="card"><div class="row" style="justify-content:space-between"><b>Connect and check</b></div>' +
      '<p class="mut">' + esc(SN.fsMsg || healthTxt()) + '</p>' +
      '<div class="row"><button data-a="midi">\uD83C\uDFB9 Connect keyboard</button><button data-a="sn_check">Soundcheck tone</button><button data-a="sn_panic">Panic: stop stuck notes</button>' +
      '<button class="' + (PO ? 'on' : '') + '" data-a="sn_phoneoff">' + (PO ? 'Phone muted. Tap to unmute' : 'Mute phone') + '</button></div>' +
      '<p class="mut">Mute phone silences everything the phone plays. The keyboard keeps playing its own sound. A volume limiter protects the speakers from loud peaks.</p></div>';
    var smooth = false; try { smooth = localStorage.getItem('wk_smooth') === '1'; } catch (e) {}
    var lat = (typeof AC !== 'undefined' && AC) ? Math.round(((AC.baseLatency || 0) + (AC.outputLatency || 0)) * 1000) : 0;
    su += '<div class="card"><div class="row" style="justify-content:space-between"><b>If the sound crackles</b><button class="' + (smooth ? 'on' : '') + '" data-a="sn_smooth">Smooth audio: ' + (smooth ? 'On' : 'Off') + '</button></div>' +
      '<p class="mut">Crackles or static usually mean the phone is too busy. Smooth audio gives the phone more time, so sound is cleaner but starts a little later. The page reloads when you switch it.' + (lat ? ' Phone audio delay now: about ' + lat + ' ms.' : '') + '</p></div>';
    su += '<div class="card"><b>Buttons and pedals · ' + (SN.place === 'church' ? 'Church (Roland)' : 'Home (P-525)') + '</b><p class="mut">Pick a job, tap Learn, then press a button or pedal on the keyboard. Foot switches and keyboard buttons that send a CC or a program change work. Piano keys do not.</p>' +
      MACT.map(function (x) {
        var m = SN.map[x[0]], on = SN.mlearn === x[0];
        return '<div class="row" style="justify-content:space-between"><span>' + x[1] + '<br><small class="mut">' + esc(mname(m)) + '</small></span><span class="row"><button class="' + (on ? 'on' : '') + '" data-a="sn_ml" data-v="' + x[0] + '">' + (on ? 'Press it now' : 'Learn') + '</button>' + (m ? '<button data-a="sn_mc" data-v="' + x[0] + '" aria-label="Clear ' + esc(x[1]) + '">Clear</button>' : '') + '</span></div>';
      }).join('') +
      '<p class="mut" id="snLast">Last message: none yet. Press something on the keyboard to see what it sends.</p></div>';
    h += '<div class="card"><div class="row" style="justify-content:space-between"><b>Patches</b>' + chip + '</div>';
    if (SN.status === 'ready') {
      h += '<div class="row"><button data-a="sn_pick">Change file</button><button data-a="sn_forget">Remove</button></div>';
      if (SN.saveFail) h += '<p class="mut">This phone would not keep the file. You will need to choose it again next time.</p>';
      else h += '<p class="mut">Saved on this phone. It loads by itself when the app opens.</p>';
    } else if (SN.status === 'loading') {
      h += '<p class="mut">Everything loads before you play, so switching later is instant.</p>';
    } else {
      if (SN.meta) h += '<div class="row"><button class="on" data-a="sn_load">Load ' + esc(SN.meta.name) + '</button><button data-a="sn_pick">Choose another</button><button data-a="sn_forget">Remove</button></div>';
      else h += '<button class="sn-big" data-a="sn_pick">Choose a SoundFont file (.sf2 or .sf3)</button>';
      h += '<p class="mut">Free SoundFonts work. The file stays on this phone and is never uploaded. Check each file\'s license before you use it in church.</p>';
    }
    h += '</div>';
    if (SN.status === 'ready') {
      h += '<div class="card"><div class="row" style="justify-content:space-between"><b>How it plays</b><button class="' + (c.on ? 'on' : '') + '" data-a="sn_mute">' + (c.on ? 'Patches on' : 'Patches off') + '</button></div>' +
        '<div class="sn-seg" role="group" aria-label="Mode">' +
        [['single', 'Switch', 'one patch'], ['layer', 'Layer', 'two at once'], ['split', 'Split', 'left and right']].map(function (m) {
          return '<button class="' + (c.mode === m[0] ? 'on' : '') + '" data-a="sn_mode" data-v="' + m[0] + '">' + m[1] + '<small>' + m[2] + '</small></button>';
        }).join('') + '</div>';
      if (c.mode === 'single') h += slot('Patch', 'plays on every key', 'a');
      else if (c.mode === 'layer') h += slot('Patch 1', 'every key', 'a') + slot('Patch 2', 'layered on top', 'b');
      else {
        h += '<div class="sn-slot"><div class="t"><span>Split point</span><span class="mut">left of it, then right</span></div>' +
          '<div class="row" style="justify-content:center"><button data-a="sn_sp" data-v="-1" aria-label="Split one key lower">−</button><span class="sn-key">' + nname(c.split) + '</span><button data-a="sn_sp" data-v="1" aria-label="Split one key higher">+</button></div>' +
          '<button class="' + (SN.learn ? 'on' : '') + '" data-a="sn_learn">' + (SN.learn ? 'Press the key on your piano now' : 'Set it by pressing a key') + '</button></div>';
        h += slot('Left hand', 'below ' + nname(c.split), 'a') + slot('Right hand', nname(c.split) + ' and up', 'b');
      }
      h += '<p class="mut">Pick <b>None</b> for a part you want the P-525 to play by itself, such as the piano.</p>' +
        '<div class="mut" style="margin-top:6px">Phone volume</div><input type="range" id="snV_m" min="0" max="1" step=".01" value="' + c.vm + '"></div>';
      h += mixer();
      var L = latency(), msg, col, w;
      if (!L) { msg = 'Play something first to measure.'; col = 'var(--mut)'; w = 0; }
      else {
        w = Math.min(100, Math.round(L.ms / 1.5));
        if (L.ms < 40) { msg = 'Low. Fine for pads, strings and piano.'; col = 'var(--ok)'; }
        else if (L.ms < 90) { msg = 'Medium. Fine for pads and strings. Piano may feel a little late.'; col = '#fbbf24'; }
        else { msg = 'High. Keep the phone to slow pads and strings.'; col = 'var(--bad)'; }
      }
      h += '<div class="card"><div class="row" style="justify-content:space-between"><b>Delay</b><b>' + (L ? '~' + L.ms + ' ms' : 'not measured') + '</b></div>' +
        '<div class="sn-meter" aria-hidden="true"><i style="width:' + w + '%;background:' + col + '"></i></div>' +
        '<p class="mut">' + msg + ' This is the phone\'s estimate. It leaves out the USB cable, and Bluetooth speakers or earbuds add more.</p>' +
        '<div class="row"><button data-a="sn_test">Play a test chord</button><button data-a="sn_lat">Measure again</button></div></div>';
    }
    h += '<div class="card"><div class="row" style="justify-content:space-between"><b>My patches</b></div>' +
      '<p class="mut">Set a sound above, name it, and save it here. <b>Perform</b> shows your patches as big buttons with Next and Prev, like MainStage.</p>';
    SN.pat.forEach(function (p, i) {
      h += '<div class="row" style="justify-content:space-between"><span>' + (i === SN.pcur ? '\u25B6 ' : '') + '<b>' + esc(p.n) + '</b><br><small class="mut">' + esc(patDesc(p)) + '</small></span>' +
        '<span class="row"><button data-a="sn_pg" data-v="' + i + '">Use</button><button data-a="sn_patup" data-v="' + i + '" aria-label="Move up">\u2191</button><button data-a="sn_patdn" data-v="' + i + '" aria-label="Move down">\u2193</button>' +
        '<button data-a="sn_patupd" data-v="' + i + '">Update</button><button data-a="sn_patdel" data-v="' + i + '">Delete</button></span></div>';
    });
    h += '<div class="row"><input type="text" id="snPn" placeholder="Patch name, e.g. Soft pad" maxlength="30"><button data-a="sn_patsave">Save current sound</button></div></div>';
    if (mode === 'setup') return su + backupCard();
    return h;
  };
  window.snAct = function (a, b) {
    if (a === 'sn_pick') { document.getElementById('snF').click(); return; }
    if (a === 'sn_panic') { panic(); return; }
    if (a === 'sn_fs') { toggleFs(); return; }
    if (a === 'sn_perf') {
      SN.perf = true;
      var g0 = SG[S.sg];
      if (g0 && SN.scFor !== g0) { useSong(g0); if (g0.sc && g0.sc.length) goScene(g0, 0, false); }
      perfDraw(); try { wl(); } catch (e) {} return;
    }
    if (a === 'sn_sp') { songGo(S.sg - 1); refresh(); return; }
    if (a === 'sn_sn') { songGo(S.sg + 1); refresh(); return; }
    if (a === 'sn_sg') { goScene(SG[S.sg], +b, true); refresh(); return; }
    if (a === 'sn_ci') { S.ci = +b; perfDraw(); return; }
    if (a === 'sn_pfx') { SN.perf = false; perfDraw(); return; }
    if (a === 'sn_pn') { patStep(1); return; }
    if (a === 'sn_pp') { patStep(-1); return; }
    if (a === 'sn_pg') { goPatch(+b); return; }
    if (a === 'sn_pad') { try { if (S.pad) padOff(); else padOn(); } catch (e) {} perfDraw(); return; }
    if (a === 'sn_check') { soundcheck(); return; }
    if (a === 'sn_phoneoff') { phoneOff(); refresh(); return; }
    if (a === 'sn_load') { loadSaved(); return; }
    if (a === 'sn_forget') { forget(); return; }
    if (a === 'sn_mode') { SN.cfg.mode = b; csave(); apply(); }
    else if (a === 'sn_mu') { SN.cfg.mu[+b] = SN.cfg.mu[+b] ? 0 : 1; csave(); pruneHeld(); }
    else if (a === 'sn_so') { SN.cfg.so[+b] = SN.cfg.so[+b] ? 0 : 1; csave(); pruneHeld(); }
    else if (a === 'sn_smooth') { try { localStorage.setItem('wk_smooth', localStorage.getItem('wk_smooth') === '1' ? '0' : '1'); } catch (e) {} location.reload(); return; }
    else if (a === 'sn_place') { setPlace(b); }
    else if (a === 'sn_ck') { var ckp = SN.ck[SN.place]; ckp[+b] = !ckp[+b]; }
    else if (a === 'sn_ckr') { SN.ck[SN.place] = {}; }
    else if (a === 'sn_oc') { var q = String(b).split(','), ix = +q[0]; SN.cfg.oc[ix] = Math.max(-2, Math.min(2, (SN.cfg.oc[ix] || 0) + (+q[1]))); csave(); releaseHeld(); }
    else if (a === 'sn_bks') { bkSave(); return; }
    else if (a === 'sn_bkh') { bkShare(); return; }
    else if (a === 'sn_bkr') { bkf.click(); return; }
    else if (a === 'sn_bky') { bkRestore(); return; }
    else if (a === 'sn_bkn') { BK.pending = null; }
    else if (a === 'sn_mute') { setOn(!SN.cfg.on); }
    else if (a === 'sn_sp') { SN.cfg.split = Math.max(36, Math.min(96, SN.cfg.split + (+b))); csave(); releaseHeld(); }
    else if (a === 'sn_learn') { SN.learn = !SN.learn; }
    else if (a === 'sn_ml') { SN.mlearn = SN.mlearn === b ? null : b; }
    else if (a === 'sn_mc') { delete SN.map[b]; msave(); }
    else if (a === 'sn_patsave') {
      if (SN.pat.length < 24) {
        var inp = document.getElementById('snPn'), nm = (inp && inp.value.trim()) || ('Patch ' + (SN.pat.length + 1));
        SN.pat.push({ n: nm.slice(0, 30), s: snap2() }); SN.pcur = SN.pat.length - 1; psave();
      }
    }
    else if (a === 'sn_patupd') { if (SN.pat[+b]) { SN.pat[+b].s = snap2(); psave(); } }
    else if (a === 'sn_patdel') { if (SN.pat[+b]) { SN.pat.splice(+b, 1); if (SN.pcur >= SN.pat.length) SN.pcur = SN.pat.length - 1; psave(); } }
    else if (a === 'sn_patup' || a === 'sn_patdn') {
      var i0 = +b, i1 = a === 'sn_patup' ? i0 - 1 : i0 + 1;
      if (SN.pat[i0] && SN.pat[i1]) { var t0 = SN.pat[i0]; SN.pat[i0] = SN.pat[i1]; SN.pat[i1] = t0; if (SN.pcur === i0) SN.pcur = i1; else if (SN.pcur === i1) SN.pcur = i0; psave(); }
    }
    else if (a === 'sn_sc') { goScene(songNow(), +b, true); }
    else if (a === 'sn_addsc') {
      var gg = songNow();
      if (gg) {
        gg.sc = gg.sc || [];
        if (gg.sc.length < 8) { gg.sc.push({ n: (document.getElementById('snNm') || {}).value || 'Scene', s: snap2() }); SN.scFor = gg; SN.scn = gg.sc.length - 1; sv(); }
      }
    }
    else if (a === 'sn_updsc') { var g2 = songNow(); if (g2 && SN.scFor === g2 && g2.sc && g2.sc[SN.scn]) { g2.sc[SN.scn].s = snap2(); sv(); } }
    else if (a === 'sn_delsc') { var g3 = songNow(); if (g3 && SN.scFor === g3 && g3.sc && g3.sc[SN.scn]) { g3.sc.splice(SN.scn, 1); SN.scn = 0; sv(); } }
    else if (a === 'sn_test') { testSound(); return; }
    else if (a === 'sn_savesong') { var g = SG[S.si]; if (g) { g.sn = snap(); sv(); } }
    refresh();
    if (typeof S !== 'undefined' && S.tab !== 'snd' && S.tab !== 'setup' && typeof ui === 'function') ui();
  };

  /* ---------- inputs ---------- */
  var fi = document.createElement('input');
  fi.type = 'file'; fi.id = 'snF'; fi.hidden = true;
  document.body.appendChild(fi);
  document.addEventListener('change', function (e) {
    var id = e.target.id;
    if (id === 'snF') { var f = e.target.files && e.target.files[0]; if (f) { loadFile(f); } e.target.value = ''; }
    else if (/^snS_[abcd]$/.test(id)) {
      var k = id.slice(-1), v = e.target.value;
      SN.cfg[k] = v === '' ? null : ref(SN.presets[+v]);
      csave(); apply();
    }
  });
  document.addEventListener('input', function (e) {
    var id = e.target.id, v = +e.target.value;
    if (/^snV_[abcd]$/.test(id)) {
      var k = id.slice(-1); SN.cfg['v' + k] = v; csave();
      if (SN.synth) SN.synth.controllerChange(SLOT.indexOf(k), 7, Math.round(v * 127));
    } else if (/^pfMx_[abcd]$/.test(id)) {
      var k3 = id.slice(-1); SN.cfg['v' + k3] = v; csave();
      if (SN.synth) SN.synth.controllerChange(SLOT.indexOf(k3), 7, Math.round(v * 127));
    } else if (/^snP_[abcd]$/.test(id)) {
      var i2 = SLOT.indexOf(id.slice(-1)); SN.cfg.pn[i2] = v; csave(); levels();
      var lb = e.target.previousElementSibling; if (lb) lb.textContent = 'Pan: ' + (v < -0.05 ? 'left' : v > 0.05 ? 'right' : 'center');
    } else if (id === 'snV_m') {
      SN.cfg.vm = v; csave();
      if (SN.bus && SN.cfg.on) SN.bus.gain.setTargetAtTime(v, AC.currentTime, 0.05);
    }
  });


  /* ---------- backup and restore (settings only; the big sound files stay on the phone) ---------- */
  var BK_KEYS = ['wk_smooth', 'wk_songs', 'wk_snd', 'wk_map', 'wk_map_home', 'wk_map_church', 'wk_place', 'wk_patches', 'wk_pad', 'wk_midi'];
  var BK = { pending: null, msg: '', err: '' };
  function bkBuild() {
    var d = {};
    BK_KEYS.forEach(function (k) { try { var v = localStorage.getItem(k); if (v != null) d[k] = v; } catch (e) {} });
    return { app: 'worship-keys', v: 1, date: new Date().toISOString(), data: d };
  }
  function bkName() { return 'worship-keys-backup-' + new Date().toISOString().slice(0, 10) + '.json'; }
  function bkSummary(o) {
    var n = 0, sc = 0, pt = 0;
    try { var sg = JSON.parse(o.data.wk_songs || '[]'); n = sg.length; sg.forEach(function (g) { sc += (g.sc || []).length; }); } catch (e) {}
    try { pt = (JSON.parse(o.data.wk_patches || '{}').list || []).length; } catch (e) {}
    return n + ' song' + (n === 1 ? '' : 's') + ', ' + sc + ' scene' + (sc === 1 ? '' : 's') + ', ' + pt + ' saved patch' + (pt === 1 ? '' : 'es');
  }
  function bkCheck(o) {
    if (!o || o.app !== 'worship-keys' || !o.data || typeof o.data !== 'object') return false;
    return Object.keys(o.data).every(function (k) { return BK_KEYS.indexOf(k) >= 0 && typeof o.data[k] === 'string'; });
  }
  function bkSave() {
    var o = bkBuild(), txt = JSON.stringify(o), blob = new Blob([txt], { type: 'application/json' }), name = bkName();
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    BK.err = ''; BK.msg = 'Saved ' + name + ' (' + bkSummary(o) + '). Look in your Downloads folder.'; refresh();
  }
  function bkShare() {
    var o = bkBuild(), f = new File([JSON.stringify(o)], bkName(), { type: 'application/json' });
    if (!(navigator.canShare && navigator.canShare({ files: [f] }))) { bkSave(); return; }
    navigator.share({ files: [f], title: 'Worship Keys backup' }).then(function () { BK.err = ''; BK.msg = 'Shared.'; refresh(); }).catch(function () {});
  }
  function bkRead(file) {
    BK.pending = null; BK.msg = ''; BK.err = '';
    var r = new FileReader();
    r.onload = function () {
      try {
        var o = JSON.parse(r.result);
        if (!bkCheck(o)) throw new Error('bad');
        BK.pending = o;
      } catch (e) { BK.err = 'That is not a Worship Keys backup file.'; }
      refresh();
    };
    r.onerror = function () { BK.err = 'Could not read that file.'; refresh(); };
    r.readAsText(file);
  }
  function bkRestore() {
    var o = BK.pending; if (!o) return;
    try {
      BK_KEYS.forEach(function (k) { if (k in o.data) localStorage.setItem(k, o.data[k]); else localStorage.removeItem(k); });
      location.reload();
    } catch (e) { BK.err = 'Could not restore. The phone may be out of space.'; BK.pending = null; refresh(); }
  }
  function backupCard() {
    var h = '<div class="card"><b>Backup</b><p class="mut">Saves your songs, scenes, saved patches, pad settings and button setup in one small file. Keep a copy in Google Drive or send it to yourself. If the phone is cleared, restore it here.</p>' +
      '<div class="row"><button class="on" data-a="sn_bks">Save backup</button>' + (navigator.canShare ? '<button data-a="sn_bkh">Share it</button>' : '') + '<button data-a="sn_bkr">Restore from file</button></div>';
    if (BK.msg) h += '<p class="ok">' + esc(BK.msg) + '</p>';
    if (BK.err) h += '<p style="color:#f59e0b">' + esc(BK.err) + '</p>';
    if (BK.pending) h += '<div class="sn-slot"><div class="t"><span>Restore this backup?</span></div><p class="mut">' + esc(bkSummary(BK.pending)) + ', saved ' + esc(String(BK.pending.date || '').slice(0, 10)) + '. This replaces what is on the phone now.</p>' +
      '<div class="row"><button class="on" data-a="sn_bky">Restore</button><button data-a="sn_bkn">Cancel</button></div></div>';
    return h + '<p class="mut">Not included: your SoundFont and pad audio files. They are big and stay on the phone. Keep the originals.</p></div>';
  }
  var bkf = document.createElement('input'); bkf.type = 'file'; bkf.id = 'snBk'; bkf.hidden = true; bkf.accept = '.json,application/json';
  document.body.appendChild(bkf);
  document.addEventListener('change', function (e) {
    if (e.target.id === 'snBk') { var f = e.target.files && e.target.files[0]; if (f) bkRead(f); e.target.value = ''; }
  });



  /* ---------- Home / Church setup ---------- */
  var CK = {
    home: [
      'USB cable from the phone to <b>USB TO HOST</b> on the back of the P-525',
      ['Connect the keyboard. The status says Keyboard connected', 'midi', 'Connect'],
      'P-525 on its piano sound',
      ['Play the test sound. You should hear a chord', 'sn_check', '\u25B6 Play']
    ],
    church: [
      'USB-C hub into the phone, charger into the hub',
      'Roland USB cable (square plug) into the hub',
      'Audio cable from the hub\'s headphone jack to the amp\'s second input',
      'Roland on its piano sound',
      ['Connect the keyboard. The status says Keyboard connected. If it will not connect: on the Roland press MENU, then SYSTEM, MIDI tab, set USB Driver to GENERIC, and restart the Roland', 'midi', 'Connect'],
      '<b>Ready check</b> on the Setlist tab is green',
      ['Play the test sound. Set the amp level with the sound person', 'sn_check', '\u25B6 Play'],
      ['Open Perform and tap Full screen', 'sn_perf', 'Open']
    ]
  };
  function placeCard() {
    var p = SN.place, list = CK[p], ck = SN.ck[p], done = list.filter(function (x, i) { return ck[i]; }).length;
    var h = '<div class="card"><div class="row" style="justify-content:space-between"><b>Where are you playing?</b><span class="mut">' + done + ' of ' + list.length + ' done</span></div>' +
      '<div class="sn-seg" role="group" aria-label="Place" style="grid-template-columns:1fr 1fr">' +
      [['home', 'Home', 'P-525'], ['church', 'Church', 'Roland']].map(function (x) {
        return '<button class="' + (p === x[0] ? 'on' : '') + '" data-a="sn_place" data-v="' + x[0] + '">' + x[1] + '<small>' + x[2] + '</small></button>';
      }).join('') + '</div>';
    list.forEach(function (it, i) {
      var t = typeof it === 'string' ? it : it[0];
      h += '<div class="ckr"><button class="ck' + (ck[i] ? ' on' : '') + '" data-a="sn_ck" data-v="' + i + '" aria-label="Mark done"><span>' + (ck[i] ? '\u2713' : '') + '</span><span>' + t + '</span></button>' +
        (typeof it === 'string' ? '' : '<button class="on cka" data-a="' + it[1] + '">' + it[2] + '</button>') + '</div>';
    });
    return h + '<div class="row" style="justify-content:space-between"><span class="mut">Songs, scenes and sounds are the same in both places. Only buttons and pedals are learned separately.</span><button data-a="sn_ckr">Clear ticks</button></div></div>';
  }
  var ckst = document.createElement('style');
  ckst.textContent = 'div.ckr{display:flex;align-items:center;gap:6px}div.ckr .cka{flex:none;min-height:40px;padding:0 12px}button.ck{flex:1;display:flex;align-items:flex-start;gap:10px;width:100%;text-align:left;margin:4px 0;padding:8px 10px;line-height:1.35}button.ck span:first-child{flex:0 0 22px;height:22px;border:2px solid var(--bd);border-radius:6px;display:flex;align-items:center;justify-content:center;font-weight:800}button.ck.on{opacity:.65}button.ck.on span:first-child{background:var(--ok);border-color:var(--ok);color:#fff}button.ck.on span:last-child{text-decoration:line-through}';
  document.head.appendChild(ckst);

  /* ---------- ready check (Setlist tab) ---------- */
  var PCN = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  window.snReady = function () {
    var bad = [], note = [], uses = false, i, j;
    var songs = (typeof SG !== 'undefined' && SG) || [];
    songs.forEach(function (g) {
      var t = g.t || 'Song', list = (g.sc && g.sc.length) ? g.sc : (g.sn ? [{ n: '', s: g.sn }] : []);
      list.forEach(function (sc) {
        var s = sc.s || {}, where = t + (sc.n ? ' · ' + sc.n : '');
        ['a', 'b', 'c', 'd'].forEach(function (k) {
          if (!s[k]) return;
          if (s.mode === 'single' && k === 'b') return;
          uses = true;
          if (SN.status === 'ready' && !find(s[k])) bad.push(where + ': sound "' + s[k].n + '" is not in the loaded SoundFont');
        });
      });
    });
    if (uses && SN.status !== 'ready') bad.unshift('Your songs use phone sounds, but no SoundFont is loaded (Sounds tab).');
    if (typeof S !== 'undefined' && S.ps === 'loop') {
      var miss = {};
      songs.forEach(function (g) {
        var k = g.k; if (k == null || (window.LP && LP.has(k))) return;
        (miss[k] = miss[k] || []).push(g.t || 'Song');
      });
      Object.keys(miss).forEach(function (k) { bad.push('Pad loop missing for key ' + PCN[+k] + ' (' + miss[k].join(', ') + '). The Warm synth pad plays instead.'); });
    }
    if (!healthKb()) note.push('Keyboard is not connected right now.');
    var ok = !bad.length;
    return '<div class="card"><div class="row" style="justify-content:space-between"><b>Ready check</b><span class="sn-chip ' + (ok ? 'ok' : 'bad') + '"><i></i>' + (ok ? 'All sounds ready' : bad.length + ' to fix') + '</span></div>' +
      (ok ? '<p class="mut">Every sound your songs use is loaded.</p>' : bad.map(function (x) { return '<p style="color:#f59e0b;margin:6px 0">' + esc(x) + '</p>'; }).join('')) +
      note.map(function (x) { return '<p class="mut">' + esc(x) + '</p>'; }).join('') + '</div>';
  };
  function healthKb() { try { return !!health().keys; } catch (e) { return false; } }

  /* ---------- start ---------- */
  kvGet('meta').then(function (m) {
    if (!m) return;
    SN.meta = m;
    setTimeout(loadSaved, 400);
  }).catch(function () {});
})();
