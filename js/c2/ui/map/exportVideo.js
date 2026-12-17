/* Map tab: export the current view as MP4 or GIF.
 *
 * Frame by frame from demo time (deterministic, independent of the computer and of the playback):
 * a second MapRenderer with the view's rotation, zoom, pan and image draws every frame at the
 * export resolution (fixed pixel ratio - everything scales alike); the map tab's frame() draws the
 * same content as on screen (players shown, mode, grenades, bomb), without the page controls or the
 * statistics popup. Optional overlay: round, round time, score and the kill feed.
 *   MP4: WebCodecs VideoEncoder (H.264) + mp4mux.js. Without WebCodecs / H.264: MediaRecorder,
 *        WebM (said in the dialog; recorded in real time).
 *   GIF: gifenc.js (own encoder in a worker).
 * Cancel at any time; the page stays usable (one frame per task). */
(function (C2) {
  'use strict';
  const { el, clear, fmtTime } = C2.ui;
  const CFG = C2.mapConfig, X = CFG.EXPORT;

  let D = null;              // the open dialog: {api, box, form, ...}
  const MAX_FRAMES = 100000;

  /* ---------- for both export dialogs (this one and js/view3d/exportVideo3d.js) ---------- */
  const tasks = [], channel = new MessageChannel();
  channel.port1.onmessage = () => tasks.shift()();
  C2.exportKit = {
    MAX_FRAMES,
    /** the dialog on the page - in fullscreen inside the fullscreen element, outside it nothing shows -> remove() */
    host(box) {
      const put = () => { const h = document.fullscreenElement || document.body; if (box.parentNode !== h) h.append(box); };
      put();
      document.addEventListener('fullscreenchange', put);
      return () => { document.removeEventListener('fullscreenchange', put); box.remove(); };
    },
    /** the viewer beside the dialog takes no clicks while the 3D view renders a video (camera, players, options: they
     *  would change it); its keys: main.js -> unlock() */
    lock(box) {
      const parts = [...document.getElementById('viewer').children, ...['view-toggle', 'overview', 'details-btn', 'sidebar-btn', 'drawer-open'].map(id => document.getElementById(id))]
        .filter(n => n && n !== box && !n.inert);
      for (const n of parts) n.inert = true;
      return () => { for (const n of parts) n.inert = false; };
    },
    /** let the page work between two frames (a timer waits 1 s and more in a hidden tab, this does not) */
    nextTask() { return new Promise(r => { tasks.push(r); channel.port2.postMessage(0); }); },
    /** until the encoder has at most max frames waiting */
    async room(enc, max) {
      while (enc.state === 'configured' && enc.encodeQueueSize > max) {
        if ('ondequeue' in enc) await Promise.race([new Promise(r => enc.addEventListener('dequeue', r, { once: true })), sleep(250)]);
        else await C2.exportKit.nextTask();
      }
    },
    /** a canvas' captured stream (captureStream(0)) takes the picture now: on its track, in Firefox on the stream */
    capture(stream, track) { const c = track.requestFrame ? track : stream; if (c.requestFrame) c.requestFrame(); },
    /** what plan().cut says */
    cutText: p => 'The range is too long for one video: only its first ' + mmss(p.b - p.a) + ' (' + p.times.length.toLocaleString('en') + ' frames) are exported. A lower frame rate or a higher speed takes more in.'
  };

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  const parseMmss = v => { const m = /^\s*(\d{1,3}):([0-5]?\d)\s*$/.exec(v || ''); return m ? (Number(m[1]) * 60 + Number(m[2])) * 1000 : null; };
  const fmtMB = b => (b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB');

  /** which H.264 configuration the browser can encode (null: none -> WebM fallback) */
  async function h264Config(width, height, fps, bitrate) {
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
    for (const codec of ['avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42E028', 'avc1.42E01F']) {
      const cfg = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } };
      try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return cfg; } catch (err) { /* next */ }
    }
    return null;
  }
  const webmType = () => (typeof MediaRecorder === 'undefined' ? null
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || null);

  /* ---------- dialog ---------- */
  function open(api) {
    if (D) { if (D.closeAfter) D.next = api; else D.box.querySelector('.ex-close').focus(); return; }      // (next: the one before still stops)
    const S = api.state, d = S.d;
    const box = el('div', { class: 'export-dlg', role: 'dialog', 'aria-label': 'Export video' });
    D = { api, box, running: false, cancel: false };
    const sl = S.selection, marked = sl.a != null && sl.b != null;
    const sel = (opts, value) => el('select', null, opts.map(o => el('option', { value: String(o[0]), selected: String(o[0]) === String(value) ? 'selected' : null }, o[1])));
    const f = D.form = {
      range: sel([['selection', 'Timeline selection ([ ] markers)'], ['round', 'Whole round'], ['custom', 'Custom range']], marked ? 'selection' : 'round'),
      start: el('input', { type: 'text', size: '6', placeholder: 'mm:ss', title: 'start (' + (S.scope >= 0 ? 'round time' : 'match time') + ')' }),
      end: el('input', { type: 'text', size: '6', placeholder: 'mm:ss', title: 'end (' + (S.scope >= 0 ? 'round time' : 'match time') + ')' }),
      format: sel([['mp4', 'MP4'], ['gif', 'GIF']], 'mp4'),
      height: el('select'), fps: el('select'),
      speed: sel(X.SPEEDS.map(s => [s, s + '×']), 1),
      overlay: el('input', { type: 'checkbox', class: 'tog', checked: 'checked' })
    };
    f.start.value = mmss(S.pb.t - S.base);
    f.end.value = mmss(Math.min(S.pb.range[1], S.pb.t + 15000) - S.base);
    const setFrom = which => el('button', { class: 'tb small', title: 'take the current position of the timeline', onclick: () => { f[which].value = mmss(S.pb.t - S.base); f.range.value = 'custom'; update(); } }, 'Set from slider');
    const fillFormat = () => {
      const gif = f.format.value === 'gif';
      const hs = gif ? X.GIF_HEIGHTS : X.MP4_HEIGHTS, fs = gif ? X.GIF_FPS : X.MP4_FPS;
      clear(f.height); for (const h of hs) f.height.append(el('option', { value: String(h) }, h + 'p'));
      clear(f.fps); for (const v of fs) f.fps.append(el('option', { value: String(v) }, v + ' fps'));
      f.height.value = String(hs[0]); f.fps.value = String(fs[gif ? 1 : 0]);
    };
    fillFormat();
    D.info = el('div', { class: 'ex-info' });
    D.warn = el('div', { class: 'ex-warn' });
    D.note = el('div', { class: 'ex-note' });
    D.bar = el('div', { class: 'ex-bar-fill' });
    D.pct = el('span', { class: 'ex-pct' });
    D.status = el('div', { class: 'ex-status' });
    D.progress = el('div', { class: 'ex-progress', hidden: true }, el('div', { class: 'ex-bar' }, D.bar), D.pct);
    D.startBtn = el('button', { class: 'tb pri', onclick: start }, 'Export');
    D.cancelBtn = el('button', { class: 'tb', hidden: true, onclick: () => { D.cancel = true; D.status.textContent = 'Cancelling …'; } }, 'Cancel');
    const row = (label, ...c) => el('div', { class: 'ex-row' }, el('span', { class: 'ex-label' }, label), ...c);
    box.append(
      el('div', { class: 'ex-head' }, el('b', null, 'Export video'), el('button', { class: 'ib ex-close', title: 'close (Esc)', 'aria-label': 'Close', onclick: close }, C2.ui.icon('x'))),
      el('div', { class: 'ex-subtitle' }, '2D map view · ' + (d.meta.mapDisplay || d.meta.map || 'map') + ' · ' + (d.meta.gametypeDisplay || d.meta.gametype || '')),
      el('div', { class: 'ex-form' },
        row('Range', f.range),
        el('div', { class: 'ex-row ex-custom' }, el('span', { class: 'ex-label' }, ''), el('span', { class: 'ex-inline' }, 'from ', f.start, setFrom('start')), el('span', { class: 'ex-inline' }, 'to ', f.end, setFrom('end'))),
        row('Format', f.format), row('Resolution', f.height), row('Frame rate', f.fps), row('Speed', f.speed),
        el('label', { class: 'ex-row', title: 'round number, round time, score and the kill feed in the video' }, el('span', { class: 'ex-label' }, 'Overlay'),
          el('span', { class: 'ex-check' }, f.overlay, el('span', null, 'Round, time, score, kill feed'))),
        D.info, D.warn, D.note, D.progress, D.status),
      el('div', { class: 'ex-actions' }, D.cancelBtn, D.startBtn));
    D.remove = C2.exportKit.host(box);
    for (const k of Object.keys(f)) f[k].addEventListener(f[k].tagName === 'INPUT' && f[k].type === 'text' ? 'input' : 'change', () => { if (k === 'format') fillFormat(); update(); });
    document.addEventListener('keydown', onKey, true);
    // the round now (a seek, another range) and the markers, as long as the dialog is open
    D.off = api.on(what => { if (D && !D.running && (what === 'selection-range' || what === 'scope')) update(); });
    D.timer = setInterval(() => { if (D && !D.running && D.form.range.value === 'round' && D.round !== roundNow()) update(); }, 500);
    update();
  }
  const roundNow = () => { const S = D.api.state; return S.scope >= 0 ? S.d.rounds[S.scope] : D.api.roundAtOrBefore(S.pb.t); };

  const onKey = e => { if (e.key === 'Escape' && D && !D.running) { e.stopPropagation(); close(); } };

  function close() {
    if (!D) return;
    if (D.running) { D.cancel = D.closeAfter = true; return; }   // closes once the export stopped
    D.remove();
    document.removeEventListener('keydown', onKey, true);
    clearInterval(D.timer);
    D.off();
    D.api.state.timeline.setBand(null);
    const next = D.next;
    D = null;
    if (next && next.view.visible) open(next);
  }
  /** the view goes (the 3D view chosen, another demo): an export of it stops, the dialog closes at once */
  function leave(view) {
    if (!D || D.api.view !== view) return;
    if (D.running) D.remove();
    close();
  }

  /** the export plan from the form: range, frame times, size, file name */
  function plan() {
    const S = D.api.state, d = S.d, f = D.form;
    const mw = d.meta.mapWindow || { start: 0, end: d.meta.durationMs };
    let a, b, r;
    if (f.range.value === 'round') {
      r = roundNow();
      if (!r) return { error: 'No round at the current position.' };
      a = r.start != null ? r.start : r.segStart;
      b = Math.min(r.segEnd, mw.end);
    } else if (f.range.value === 'selection') {
      const s = S.selection;
      if (s.a == null || s.b == null) return { error: 'Set the start and the end of the range on the timeline: the [ and ] buttons (keys I and O) at the current time.' };
      a = Math.max(s.a, mw.start); b = Math.min(s.b, mw.end);
      if (b - a < 100) return { error: 'The selection is shorter than 0.1 s.' };
      r = D.api.roundAtOrBefore(a);
    } else {
      const s = parseMmss(f.start.value), e = parseMmss(f.end.value);
      if (s == null || e == null) return { error: 'Start and end as mm:ss.' };
      a = S.base + s; b = S.base + e;
      if (b <= a) return { error: 'The end must be after the start.' };
      a = Math.max(a, S.pb.range[0]); b = Math.min(b, S.pb.range[1]);
      if (b <= a) return { error: 'The range is outside the replay range.' };
      r = D.api.roundAtOrBefore(a);
    }
    const gif = f.format.value === 'gif', fps = Number(f.fps.value), speed = Number(f.speed.value), H = Number(f.height.value);
    // frame times: demo time advances speed / fps per frame; countdowns are skipped as in the playback
    const times = [], step = speed * 1000 / fps;
    let t = a;
    while (t <= b && times.length < MAX_FRAMES) {
      const skip = S.pb.skips.find(s => t >= s[0] && t < s[1]);
      if (skip) { t = skip[1]; continue; }
      times.push(t);
      t += step;
    }
    const cut = t <= b && times.length === MAX_FRAMES;
    if (cut) b = times[times.length - 1];
    const R = S.renderer, dpr = H / R.h, W = Math.max(2, Math.round(R.w * dpr / 2) * 2);
    const seconds = times.length / fps;
    const bytes = gif ? W * H * times.length * X.GIF_BYTES_PER_PIXEL : X.MP4_BITRATE[H] * (fps >= 60 ? 1.5 : 1) * X.MP4_SIZE_FACTOR * seconds / 8;
    // file name: the export scheme + round + range (round time)
    const base = C2.exportName.buildExportFileName(d, { ext: 'x' }).replace(/\.x$/, '');
    const live = r ? (r.start != null ? r.start : r.segStart) : 0;
    const rl = r ? '_R' + C2.exportName.fileNamePart(String(r.label != null ? r.label : r.number), 8) : '';
    const range = f.range.value !== 'round' ? '_' + mmss(a - live).replace(':', '') + '-' + mmss(b - live).replace(':', '') : '';
    return { a, b, r, cut, gif, fps, speed, H, W, dpr, times, seconds, bytes, name: base + rl + range + '.' + (gif ? 'gif' : 'mp4') };
  }

  async function update() {
    if (!D || D.running) return;
    const tok = D.tok = (D.tok || 0) + 1;         // only the newest update sets the H.264 result
    const f = D.form, p = plan();
    D.box.querySelector('.ex-custom').hidden = f.range.value !== 'custom';
    if (p.error) { D.info.textContent = p.error; D.warn.textContent = ''; D.startBtn.disabled = true; D.api.state.timeline.setBand(null); return; }
    D.plan = p; D.round = roundNow();
    D.api.state.timeline.setBand([p.a, p.b]);
    D.startBtn.disabled = false;
    D.info.textContent = p.W + ' × ' + p.H + ', ' + p.times.length + ' frames, ' + p.seconds.toFixed(1) + ' s of video (' + mmss(p.b - p.a) + ' of demo time at ' + p.speed + '×), ≈ ' + fmtMB(p.bytes) + '  ·  ' + p.name;
    const w = [];
    if (p.cut) w.push(C2.exportKit.cutText(p));
    if (p.gif && p.seconds > X.GIF_WARN_SECONDS) w.push('A GIF longer than ' + X.GIF_WARN_SECONDS + ' s gets large and slow to play - MP4 is better for long scenes.');
    if (p.bytes > X.WARN_MB * 1e6) w.push('The file will probably be larger than ' + X.WARN_MB + ' MB.');
    D.warn.textContent = w.join(' ');
    D.note.textContent = '';
    if (!p.gif) {
      D.h264 = undefined;                          // unknown until checked (start() waits for it)
      const cfg = await h264Config(p.W, p.H, p.fps, X.MP4_BITRATE[p.H] * (p.fps >= 60 ? 1.5 : 1));
      if (!D || D.tok !== tok) return;
      D.h264 = cfg;
      if (!cfg) D.note.textContent = webmType() ? 'This browser cannot encode H.264 (WebCodecs): the video is recorded as WebM instead of MP4, in real time (' + p.seconds.toFixed(0) + ' s).' : 'This browser can encode neither MP4 nor WebM.';
    }
  }

  /* ---------- export ---------- */
  async function start() {
    if (!D || D.running || !D.plan) return;
    const p = plan(), api = D.api, S = api.state;                  // (as things are now: the view or the round may have changed)
    if (p.error) { update(); return; }
    D.running = true; D.cancel = false;
    D.box.classList.add('running');
    api.state.timeline.setBand([p.a, p.b]);
    if (!p.gif) D.h264 = await h264Config(p.W, p.H, p.fps, X.MP4_BITRATE[p.H] * (p.fps >= 60 ? 1.5 : 1));
    for (const x of Object.values(D.form)) x.disabled = true;
    D.startBtn.hidden = true; D.cancelBtn.hidden = false; D.progress.hidden = false;
    D.status.textContent = 'Rendering …';
    const view = S.renderer;
    // the export renderer: the view's size in css px, drawn at the export resolution
    const stage = { getBoundingClientRect: () => ({ width: view.w, height: view.h }), append() {} };
    const R = new C2.MapRenderer(stage, view.world, { dpr: p.dpr, noInput: true, readback: p.gif });
    R.rot = view.rot; R.zoom = view.zoom; R.pan = { x: view.pan.x, y: view.pan.y };
    R.image = view.image; R.imageRect = view.imageRect;
    R.cam = Object.assign({}, view.cam); R.layer = view.layer;     // (inspect: the tilted camera, the mesh layer)
    R.resize();
    R.canvas.width = p.W; R.canvas.height = p.H;
    const progress = (i, n) => { const v = Math.min(100, Math.floor(100 * i / n)); D.bar.style.width = v + '%'; D.pct.textContent = v + ' %'; };
    // the kill feed's weapon icons (js/c2/ui/killfeed.js) are drawn into the frame: loaded before the first
    const kfImgs = D.form.overlay.checked && C2.killfeed ? await C2.killfeed.images() : null;
    const drawAt = t => { api.drawFrame(R, t); if (D.form.overlay.checked) drawOverlay(R, S.d, t, kfImgs); };
    let result = null, kind = p.gif ? 'gif' : 'mp4';
    try {
      if (p.gif) result = await exportGif(p, R, drawAt, progress);
      else if (D.h264) result = await exportMp4(p, R, drawAt, progress, D.h264);
      else { result = await exportWebm(p, R, drawAt, progress); kind = 'webm'; }
    } catch (err) {
      if (!D.cancel) { console.error(err); D.status.textContent = 'Export failed: ' + err.message; }
      result = null;
    }
    api.done();
    if (!D) return;
    D.running = false;
    D.box.classList.remove('running');
    for (const x of Object.values(D.form)) x.disabled = false;
    D.startBtn.hidden = false; D.cancelBtn.hidden = true;
    if (D.cancel) {
      D.status.textContent = 'Export cancelled.'; D.progress.hidden = true; D.cancel = false;
      if (D.closeAfter) close();
      return;
    }
    if (!result) return;
    const name = kind === 'webm' ? p.name.replace(/\.mp4$/, '.webm') : p.name;
    if (!window.__exportNoDownload) {             // (tests: no download)
      const a = el('a', { href: URL.createObjectURL(result), download: name });
      document.body.append(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    }
    progress(1, 1);
    D.status.textContent = 'Saved ' + name + ' (' + fmtMB(result.size) + ')' + (kind === 'webm' ? ' - WebM instead of MP4 (no H.264 encoder in this browser)' : '') + '.';
  }

  async function exportMp4(p, R, drawAt, progress, cfg) {
    const samples = [];
    let avcC = null, failure = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const desc = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (desc && !avcC) avcC = desc instanceof ArrayBuffer ? new Uint8Array(desc.slice(0)) : new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength));
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        samples.push({ data, key: chunk.type === 'key' });
      },
      error: e => { failure = e; }
    });
    encoder.configure(cfg);
    const n = p.times.length, frameUs = 1e6 / p.fps;
    try {
      for (let i = 0; i < n; i++) {
        if (D.cancel) return null;
        if (failure) throw failure;
        drawAt(p.times[i]);
        const vf = new VideoFrame(R.canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
        encoder.encode(vf, { keyFrame: i % (p.fps * 2) === 0 });
        vf.close();
        await C2.exportKit.room(encoder, 6);
        progress(i + 1, n + 2);
        await C2.exportKit.nextTask();                     // (the page stays responsive)
      }
      D.status.textContent = 'Encoding …';
      await encoder.flush();
    } finally {
      try { if (encoder.state !== 'closed') encoder.close(); } catch (err) { /* closed */ }
    }
    if (failure) throw failure;
    if (!avcC) throw new Error('the encoder gave no decoder configuration');
    return C2.mp4Mux({ width: p.W, height: p.H, fps: p.fps, avcC, samples });
  }

  async function exportGif(p, R, drawAt, progress) {
    const gif = C2.gifEncoder.create(p.W, p.H, Math.round(100 / p.fps));
    const n = p.times.length;
    try {
      for (let i = 0; i < n; i++) {
        if (D.cancel) { gif.cancel(); return null; }
        drawAt(p.times[i]);
        // GIF delays are in 1/100 s: 15 fps alternates 7 / 7 / 6, so the speed stays exact
        const delay = Math.round((i + 1) * 100 / p.fps) - Math.round(i * 100 / p.fps);
        await gif.add(R.ctx.getImageData(0, 0, p.W, p.H), delay);
        progress(i + 1, n + 1);
        await C2.exportKit.nextTask();
      }
      D.status.textContent = 'Encoding …';
      return await gif.finish();
    } catch (err) {
      gif.cancel();
      if (D.cancel) return null;
      throw err;
    }
  }

  /** fallback without WebCodecs: MediaRecorder (WebM), one frame per frame period in real time */
  async function exportWebm(p, R, drawAt, progress) {
    const type = webmType();
    if (!type) throw new Error('no video encoder in this browser');
    const stream = R.canvas.captureStream(0), track = stream.getVideoTracks()[0];
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: X.MP4_BITRATE[p.H] * (p.fps >= 60 ? 1.5 : 1) });
    const parts = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) parts.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    rec.start(1000);
    const n = p.times.length, period = 1000 / p.fps, t0 = performance.now();
    for (let i = 0; i < n; i++) {
      if (D.cancel) break;
      drawAt(p.times[i]);
      C2.exportKit.capture(stream, track);
      progress(i + 1, n);
      const wait = t0 + (i + 1) * period - performance.now();
      await sleep(Math.max(0, wait));
    }
    rec.stop();
    track.stop();
    await stopped;
    return D.cancel ? null : new Blob(parts, { type: 'video/webm' });
  }

  /* ---------- overlay: round, round time, score, kill feed ---------- */
  function drawOverlay(R, d, t, kfImgs) {
    const g = R.ctx, app = C2.app;
    g.save();
    g.setTransform(R.dpr, 0, 0, R.dpr, 0, 0);
    const ri = C2.events.roundAt(d.rounds, t), r = ri >= 0 ? d.rounds[ri] : null;
    let score = d.initialScore || { A: 0, B: 0 };
    for (const x of d.rounds) if (x.kind === 'round' && x.end != null && x.end <= t && x.scoreAfter) score = x.scoreAfter;
    const shown = d.teams.filter(tm => d.players.some(p => p.team === tm.key));
    const font = (w, s) => w + ' ' + s + 'px Inter, "Segoe UI", system-ui, sans-serif';
    // top left: round / round time, score
    const line1 = r ? (r.kind === 'round' ? 'Round ' + r.label : '') + '  ·  ' + C2.ui.fmtRoundTime(d, ri, t) : fmtTime(t);
    const parts = [];
    shown.forEach((tm, i) => { if (i) parts.push([' : ', '#c8c8ce']); parts.push([tm.name + (C2.rounds.hasRounds(d) ? ' ' + (score[tm.key] != null ? score[tm.key] : 0) : ''), app.teamColor(tm.key)]); });
    g.font = font('700', 13);
    const w2 = parts.reduce((s, x) => s + g.measureText(x[0]).width, 0);
    g.font = font('600', 12);
    const w1 = g.measureText(line1).width;
    const bw = Math.max(w1, w2) + 16;
    g.fillStyle = 'rgba(16,16,18,0.78)'; g.fillRect(8, 8, bw, 42);
    g.textBaseline = 'middle';
    g.fillStyle = '#f3f3f4'; g.fillText(line1, 16, 20);
    g.font = font('700', 13);
    let x = 16;
    for (const [txt, col] of parts) { g.fillStyle = col; g.fillText(txt, x, 38); x += g.measureText(txt).width; }
    // top right: kill feed (kills and bomb events of the last seconds, with the weapon icons)
    if (C2.killfeed) C2.killfeed.draw(g, app, d, t, { right: R.w - 8, top: 18, imgs: kfImgs });
    g.restore();
  }

  C2.mapExport = { open, close, leave, get dialog() { return D; } };
})(window.C2);
