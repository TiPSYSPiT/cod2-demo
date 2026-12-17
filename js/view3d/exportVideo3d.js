/* 3D view: export a part of the demo as MP4 or GIF.
 *
 * Offline, frame by frame: for every output frame the playback time advances by speed / fps, the
 * view draws that moment (players, animations, effects - all driven by the demo time), the camera
 * moves by one frame of video time, and the scene is rendered at the export size by the view's own
 * renderer (no second copy of the map on the GPU). The frame is copied onto a 2D canvas, the
 * overlays are drawn there (the DOM labels and panels of the page are not part of the WebGL
 * picture) and the canvas goes to the encoder. A slow computer gives the same video, only later.
 *   MP4: WebCodecs VideoEncoder (H.264) + js/c2/ui/map/mp4mux.js. Without WebCodecs / H.264:
 *        MediaRecorder (WebM), recorded in real time - said in the dialog.
 *   GIF: js/c2/ui/map/gifenc.js (own encoder in a worker built from a Blob; colours, dithering).
 *   Sound (MP4): the camera of every frame is kept; after the frames the sounds of the range are
 *        rendered offline for that camera path (sound.js render: OfflineAudioContext) and encoded with
 *        WebCodecs AudioEncoder (AAC, else Opus) into the MP4's audio track. The WebM fallback records
 *        in real time: the live sound (sound.js update per frame, the frame's camera) goes into the
 *        recording's audio track instead of the speakers. GIF has no sound.
 * Before the first frame every model, animation, effect and texture the range needs is loaded (a
 * quick pass over the range triggers the loads). Afterwards - or on cancel - time, play state,
 * camera, selection and display settings are restored. */
import * as THREE from 'three';
import '../c2/ui/killfeed.js';                     // C2.killfeed (a classic script, loaded here: see the file)
import { listenerOf } from './sound.js';
import { XRAY_MODES, declutter } from './xray.js';
import { textureCount } from './mapLoader.js';

const C2 = window.C2;
const { el, clear, fmtTime } = C2.ui;
const CFG = C2.mapConfig, X = CFG.EXPORT;
const KIT = C2.exportKit;                      // (js/c2/ui/map/exportVideo.js: shared by the two dialogs)

const SIZES = {
  mp4: [['1920x1080', '1920 × 1080'], ['1280x720', '1280 × 720'], ['854x480', '854 × 480'], ['view', 'Current viewport']],
  gif: [['854x480', '854 × 480'], ['640x360', '640 × 360'], ['480x270', '480 × 270'], ['view', 'Current viewport']]
};
const FPS = { mp4: [60, 30, 15], gif: [15, 10] };
// H.264 bits per pixel and frame (quality presets)
const MP4_QUALITY = [['high', 'High', 0.15], ['medium', 'Medium', 0.09], ['low', 'Low', 0.05]];
// GIF: palette size, dithering; bytes per pixel and frame for the size estimate (measured: a moving
// follow camera 0.34 at 256 colours; a still camera much less - the encoder stores only what changed)
const GIF_QUALITY = [['256d', '256 colours, dithered', 256, true, 0.42], ['256', '256 colours', 256, false, 0.36],
  ['128', '128 colours', 128, false, 0.3], ['64', '64 colours', 64, false, 0.24]];
const MP4_SIZE_FACTOR = 0.9;                  // the encoder's share of the target bit rate (3D scenes: nearly all)
const GIF_WARN_MB = 40;
const STALL_MS = 20000;
const WARM_STEP = 250;                        // ms of demo time between the frames of the loading pass

let D = null;                                 // the open dialog

const sleep = ms => new Promise(r => setTimeout(r, ms));
const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const fmtMB = b => (b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB');
const fmtDur = s => (s >= 60 ? Math.floor(s / 60) + ' min ' + String(Math.round(s % 60)).padStart(2, '0') + ' s' : Math.max(0, Math.round(s)) + ' s');
const part = (v, n) => C2.exportName.fileNamePart(String(v), n);

/** the H.264 configuration this browser can encode (null: none -> WebM) */
async function h264Config(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  for (const codec of ['avc1.640034', 'avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42E028', 'avc1.42E01F']) {
    const cfg = { codec, width, height, bitrate: Math.round(bitrate), framerate: fps, avc: { format: 'avc' } };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return cfg; } catch (err) { /* next */ }
  }
  return null;
}
const webmType = () => (typeof MediaRecorder === 'undefined' ? null
  : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || null);

/** the audio configuration this browser can encode for the MP4 (null: none - the video stays silent) */
async function audioConfig() {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined' || typeof OfflineAudioContext === 'undefined') return null;
  for (const [codec, kind] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
    try { const r = await AudioEncoder.isConfigSupported(cfg); if (r.supported) return Object.assign(cfg, { kind }); } catch (err) { /* next */ }
  }
  return null;
}

/** a readable message for an export error */
function errorText(err) {
  const m = String(err && err.message || err);
  if (err instanceof RangeError || /memory|allocation|Array buffer/i.test(m)) return 'Out of memory - try a lower resolution or frame rate, or a shorter range.';
  if (/context lost/i.test(m)) return 'The graphics context was lost (GPU reset or out of video memory) - reload the page and try a lower resolution.';
  return 'Export failed: ' + m;
}

/* ---------- dialog ---------- */
export function openExport(view) {
  if (D) { if (D.closeAfter) D.next = view; else D.box.querySelector('.ex-close').focus(); return; }      // (next: the one before still stops)
  view.closeExport = () => leave(view);
  const R = view.R, d = R.d;
  const box = el('div', { class: 'export-dlg export-3d', role: 'dialog', 'aria-label': 'Export 3D video' });
  D = { view, R, box, running: false, cancel: false };
  const sel = (opts, value) => el('select', null, opts.map(o => el('option', { value: String(o[0]), selected: String(o[0]) === String(value) ? 'selected' : null }, o[1])));
  const num = (value, title) => el('input', { type: 'text', size: '3', value: String(value), title });
  const check = (on, title) => el('input', { type: 'checkbox', class: 'tog', checked: on ? 'checked' : null, title });
  const sl = R.selection;
  const f = D.form = {
    range: sel([['selection', 'Timeline selection ([ ] markers)'], ['round', 'Current round'], ['kill', 'Around a kill']],
      sl.a != null && sl.b != null ? 'selection' : killNearby() ? 'kill' : 'round'),
    kill: el('select', { class: 'ex-kill' }),
    before: num(3, 'seconds before the kill'), after: num(2, 'seconds after the kill'),
    format: sel([['mp4', 'MP4'], ['gif', 'GIF']], 'mp4'),
    size: el('select'), fps: el('select'), quality: el('select'),
    speed: sel([[0.5, '0.5×'], [1, '1×'], [2, '2×']], 1),
    // X-Ray: the view's current mode by default, so the video looks like the view
    xray: sel(XRAY_MODES.map(([v, label]) => [v, label + (v === view.xrayMode ? ' (as in the view)' : '')]), view.xrayMode || 'off'),
    labels: check(true, 'player names (as the Names option) and bomb site letters'),
    // (the viewer's kill feed: checked as Display, Kill feed is; the game's HUD kill feed follows the first-person HUD)
    killfeed: check(view.killfeed.visible, 'the kills of the last seconds, top right (the viewer\'s kill feed; the game\'s kill messages come with the first-person HUD)'),
    sound: check(!!view.sound, 'the game\'s sounds at the camera (MP4; the WebM fallback records them in real time): shots, impacts, footsteps, explosions, the announcer'),
    markers: check(true, 'kill lines, death crosses and the bomb in the scene'),
    hud: check(true, 'round, round time and score, top left'),
    title: check(true, 'map, game type and round, bottom left')
  };
  fillKills();
  const fillFormat = () => {
    const fmt = f.format.value;
    clear(f.size); for (const [v, l] of SIZES[fmt]) f.size.append(el('option', { value: v }, l));
    clear(f.fps); for (const v of FPS[fmt]) f.fps.append(el('option', { value: String(v) }, v + ' fps'));
    clear(f.quality); for (const q of fmt === 'gif' ? GIF_QUALITY : MP4_QUALITY) f.quality.append(el('option', { value: q[0] }, q[1]));
    f.size.value = fmt === 'gif' ? '640x360' : '1280x720';
    f.fps.value = fmt === 'gif' ? '15' : '30';
    f.quality.value = fmt === 'gif' ? '256' : 'medium';
  };
  fillFormat();
  D.camera = el('span', { class: 'ex-cam' });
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
  const opt = (input, text) => el('label', { class: 'ex-check' }, input, el('span', null, text));
  D.killRow = el('div', { class: 'ex-row ex-sub' }, el('span', { class: 'ex-label' }, ''), f.kill, el('span', { class: 'ex-inline ex-small' }, f.before, ' s before, ', f.after, ' s after'));
  D.selRow = el('div', { class: 'ex-row ex-sub ex-small' }, el('span', { class: 'ex-label' }, ''), el('span', { class: 'ex-sel' }));
  box.append(
    el('div', { class: 'ex-head' }, el('b', null, 'Export 3D video'), el('button', { class: 'ib ex-close', title: 'close (Esc)', 'aria-label': 'Close', onclick: close }, C2.ui.icon('x'))),
    el('div', { class: 'ex-subtitle' }, '3D view · ' + (d.meta.mapDisplay || d.meta.map || 'map') + ' · ' + (d.meta.gametypeDisplay || d.meta.gametype || '')),
    el('div', { class: 'ex-form' },
      row('Range', f.range), D.killRow, D.selRow,
      row('Format', f.format), row('Resolution', f.size), row('Frame rate', f.fps), row('Speed', f.speed), row('Quality', f.quality),
      row('Camera', D.camera),
      row('X-Ray', f.xray),
      el('div', { class: 'ex-row' }, el('span', { class: 'ex-label' }, 'Sound'), opt(f.sound, view.sound ? 'Game sounds (not in GIF)' : 'Game sounds (no sound data for this map)')),
      el('div', { class: 'ex-row ex-opts' }, el('span', { class: 'ex-label' }, 'Overlays'),
        el('div', { class: 'ex-checks' }, opt(f.labels, 'Name labels'), opt(f.killfeed, 'Kill feed'), opt(f.markers, 'Bomb / kill markers'),
          opt(f.hud, 'Score and timer'), opt(f.title, 'Title (map, mode, round)'))),
      D.info, D.warn, D.note, D.progress, D.status),
    el('div', { class: 'ex-actions' }, D.cancelBtn, D.startBtn));
  D.remove = KIT.host(box);
  for (const k of Object.keys(f)) f[k].addEventListener(f[k].tagName === 'INPUT' && f[k].type === 'text' ? 'input' : 'change', () => { if (k === 'format') fillFormat(); update(); });
  document.addEventListener('keydown', onKey, true);
  D.off = R.on(what => { if (D && !D.running && (what === 'selection-range' || what === 'focus' || what === 'scope')) { if (what === 'scope') fillKills(); update(); } });
  D.timer = setInterval(() => { if (!D || D.running) return; if (D.form.range.value === 'round' && D.round !== roundNow()) update(); else updateCamera(); }, 500);
  update();

  /** the kill the user is looking at: the one nearest to the current time (a click in the feed jumps
   *  to 2 s before its kill), live kills first */
  function killNearby() {
    let best = null, bd = Infinity;
    for (const k of d.kills) {
      if (k.t < R.pb.range[0] || k.t > R.pb.range[1]) continue;
      const dist = Math.abs(k.t - R.pb.t) + (k.phase === 'live' ? 0 : 1e7);
      if (dist < bd) { bd = dist; best = k; }
    }
    return best;
  }
  function fillKills() {
    const near = killNearby();
    clear(f.kill);
    d.kills.forEach((k, i) => {
      if (k.t < R.pb.range[0] || k.t > R.pb.range[1]) return;
      const a = k.world || k.suicide || k.attacker >= 64 ? '' : R.match.name(k.attacker) + ' ';
      f.kill.append(el('option', { value: String(i), selected: k === near ? 'selected' : null }, fmtTime(k.t - R.base) + '  ' + a + '[' + (k.weaponLabel || '?') + (k.headshot ? ', HS' : '') + '] ' + R.match.name(k.victim)));
    });
    if (!f.kill.options.length) f.kill.append(el('option', { value: '' }, 'no kills in this range'));
  }
}

const onKey = e => { if (e.key === 'Escape' && D && !D.running) { e.stopPropagation(); close(); } };

function close() {
  if (!D) return;
  if (D.running) { D.cancel = D.closeAfter = true; return; }
  D.remove();
  document.removeEventListener('keydown', onKey, true);
  clearInterval(D.timer);
  D.off();
  if (!D.view.destroyed) D.R.timeline.setBand(null);
  D.view.closeExport = null;
  const next = D.next;
  D = null;
  if (next && !next.destroyed && next.visible) openExport(next);
}
/** the view goes (the 2D map chosen, another demo): its export stops, the dialog closes at once */
function leave(view) {
  if (!D || D.view !== view) return;
  if (D.running) { D.remove(); if (D.unlock) D.unlock(); }
  close();
}
const roundNow = () => (D.R.scope >= 0 ? D.R.d.rounds[D.R.scope] : D.R.match.roundAtOrBefore(D.R.pb.t));

/** the camera the export uses: the view's mode and player */
function cameraText() {
  const v = D.view, mode = v.cams.mode, M = v.M;
  const names = { free: 'Free', follow: 'Follow', fp: 'POV' };
  let s = names[mode] || mode;
  if (mode === 'follow' || mode === 'fp') {
    const cl = v.R.focus != null ? v.R.focus : M.followedAt(v.R.pb.t);
    s += cl != null ? ' · ' + M.name(cl) + (v.R.focus == null ? ' (the followed player of the POV)' : '') : ' · no player selected';
  } else s += ' (the current view)';
  return s + ' · players: ' + (v.actors.mode === 'models' ? 'Models' : 'Simple');
}
function updateCamera() { if (D) D.camera.textContent = cameraText(); }

/** the export plan: range, frame times, size, quality, file name */
function plan() {
  const R = D.R, d = R.d, M = R.match, f = D.form, view = D.view;
  const mw = d.meta.mapWindow || { start: 0, end: d.meta.durationMs };
  let a, b, r, kill = null, label = '';
  if (f.range.value === 'selection') {
    const s = R.selection;
    if (s.a == null || s.b == null) return { error: 'Set the start and the end of the range on the timeline: the [ and ] buttons (keys I and O) at the current time.' };
    a = s.a; b = s.b;
    if (b - a < 100) return { error: 'The selection is shorter than 0.1 s.' };
    r = M.roundAtOrBefore(a);
  } else if (f.range.value === 'round') {
    r = roundNow();
    if (!r) return { error: 'No round at the current position.' };
    a = r.start != null ? r.start : r.segStart;
    b = Math.min(r.segEnd, mw.end);
  } else {
    kill = d.kills[Number(f.kill.value)];
    if (!kill || f.kill.value === '') return { error: 'No kill in this range.' };
    const before = Number(f.before.value), after = Number(f.after.value);
    if (!(before >= 0) || !(after >= 0) || before + after <= 0 || before > 120 || after > 120) return { error: 'Seconds before / after: 0 - 120.' };
    r = M.roundAtOrBefore(kill.t);
    a = kill.t - before * 1000; b = kill.t + after * 1000;
    if (r) { a = Math.max(a, r.segStart); b = Math.min(b, r.segEnd); }
  }
  a = Math.max(a, mw.start); b = Math.min(b, mw.end);
  if (b <= a) return { error: 'The range is empty.' };
  const gif = f.format.value === 'gif', fps = Number(f.fps.value), speed = Number(f.speed.value);
  let W, H;
  if (f.size.value === 'view') { W = Math.round(view.w || 1280); H = Math.round(view.h || 720); }
  else [W, H] = f.size.value.split('x').map(Number);
  W = Math.max(16, Math.round(W / 2) * 2); H = Math.max(16, Math.round(H / 2) * 2);
  // frame times: demo time advances speed / fps per frame; countdowns are skipped as in the playback
  const times = [], step = speed * 1000 / fps;
  let t = a;
  while (t <= b && times.length < KIT.MAX_FRAMES) {
    const skip = R.pb.skips.find(s => t >= s[0] && t < s[1]);
    if (skip) { t = skip[1]; continue; }
    times.push(t);
    t += step;
  }
  if (!times.length) return { error: 'The range has no frames.' };
  const cut = t <= b && times.length === KIT.MAX_FRAMES;
  if (cut) b = times[times.length - 1];
  const seconds = times.length / fps;
  const q = (gif ? GIF_QUALITY : MP4_QUALITY).find(x => x[0] === f.quality.value) || (gif ? GIF_QUALITY[1] : MP4_QUALITY[1]);
  const bitrate = Math.min(40e6, W * H * fps * q[2]);
  const bytes = gif ? W * H * times.length * q[4] : bitrate * seconds / 8 * MP4_SIZE_FACTOR;
  // file name: map, game type, round, then the kill / range / followed player
  const mode = view.cams.mode, camCl = mode === 'follow' || mode === 'fp' ? (R.focus != null ? R.focus : M.followedAt(a)) : null;
  const roundPart = r ? (r.kind === 'round' ? 'round' + String(r.label != null ? r.label : r.number).padStart(2, '0') : r.kind) : 'match';
  const live = r ? (r.start != null ? r.start : r.segStart) : 0;
  if (kill) label = (kill.world || kill.suicide || kill.attacker >= 64 ? part(M.name(kill.victim), 24) + '-death' : part(M.name(kill.attacker), 24) + '-kill');
  else if (f.range.value === 'selection') label = mmss(a - live).replace(':', '') + '-' + mmss(b - live).replace(':', '');
  if (camCl != null && !kill) label += (label ? '_' : '') + part(M.name(camCl), 24) + (mode === 'fp' ? '-pov' : '');
  const safe = v => String(v).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const name = [safe(d.meta.map || 'map').slice(0, 32), part(String(d.meta.gametype || '').toLowerCase() || 'game', 12), roundPart, label].filter(Boolean).join('_') + '.' + (gif ? 'gif' : 'mp4');
  return { a, b, r, kill, cut, gif, fps, speed, W, H, times, seconds, bitrate, q, bytes, name };
}

async function update() {
  if (!D || D.running) return;
  const tok = D.tok = (D.tok || 0) + 1;
  const f = D.form, p = plan();
  D.killRow.hidden = f.range.value !== 'kill';
  D.selRow.hidden = f.range.value !== 'selection';
  const s = D.R.selection;
  D.selRow.querySelector('.ex-sel').textContent = 'start ' + (s.a != null ? fmtTime(s.a - D.R.base) : '–') + ', end ' + (s.b != null ? fmtTime(s.b - D.R.base) : '–') + ' (the [ ] buttons / keys I, O set them at the current time)';
  updateCamera();
  if (p.error) { D.info.textContent = p.error; D.warn.textContent = ''; D.note.textContent = ''; D.startBtn.disabled = true; D.R.timeline.setBand(null); return; }
  D.plan = p; D.round = roundNow();
  D.R.timeline.setBand([p.a, p.b]);
  D.startBtn.disabled = false;
  D.info.textContent = p.W + ' × ' + p.H + ', ' + p.fps + ' fps, ' + p.times.length + ' frames: ' + p.seconds.toFixed(1) + ' s of video (' + mmss(p.b - p.a) + ' of demo time at ' + p.speed + '×), ≈ ' + fmtMB(p.bytes) + '  ·  ' + p.name;
  const w = [];
  if (p.cut) w.push(KIT.cutText(p));
  if (p.gif && p.bytes > GIF_WARN_MB * 1e6) w.push('This GIF will be very large (≈ ' + fmtMB(p.bytes) + ') and slow to play - a smaller size, fewer colours, a lower frame rate or MP4 keeps it manageable.');
  else if (p.gif && p.seconds > X.GIF_WARN_SECONDS) w.push('A GIF longer than ' + X.GIF_WARN_SECONDS + ' s gets large - MP4 is better for long scenes.');
  if (!p.gif && p.bytes > X.WARN_MB * 1e6 * 4) w.push('The file will probably be larger than ' + fmtMB(X.WARN_MB * 4e6) + '.');
  D.warn.textContent = w.join(' ');
  D.note.textContent = '';
  if (!p.gif) {
    D.h264 = undefined;
    const cfg = await h264Config(p.W, p.H, p.fps, p.bitrate);
    if (!D || D.tok !== tok) return;
    D.h264 = cfg;
    if (!cfg) D.note.textContent = webmType() ? 'This browser cannot encode H.264 (WebCodecs) at this size: the video is recorded as WebM instead of MP4, in real time (' + fmtDur(p.seconds) + ').' : 'This browser can encode neither MP4 nor WebM - use GIF.';
  }
}

/* ---------- export ---------- */
async function start() {
  if (!D || D.running || !D.plan) return;
  const p = plan(), view = D.view, f = D.form;                // (as things are now: the view, the round, the player may have changed)
  if (p.error) { update(); return; }
  D.running = true; D.cancel = false;                         // (before the first wait: a second click starts nothing)
  if (!p.gif) D.h264 = await h264Config(p.W, p.H, p.fps, p.bitrate);
  if (!p.gif && !D.h264 && !webmType() && !D.cancel) { D.running = false; D.status.textContent = 'This browser has no video encoder (neither WebCodecs H.264 nor MediaRecorder) - use GIF.'; return; }
  if (D.cancel) { D.running = false; close(); return; }
  D.box.classList.add('running');                             // (main.js: no keys)
  D.unlock = KIT.lock(D.box);
  D.R.timeline.setBand([p.a, p.b]);
  for (const x of Object.values(f)) x.disabled = true;
  D.startBtn.hidden = true; D.cancelBtn.hidden = false; D.progress.hidden = false;
  const progress = (i, n) => { const v = Math.min(100, Math.floor(100 * i / n)); D.bar.style.width = v + '%'; D.pct.textContent = v + ' %'; };
  progress(0, 1);
  const saved = saveState(view);
  const opts = { labels: f.labels.checked, killfeed: f.killfeed.checked, markers: f.markers.checked, hud: f.hud.checked, title: f.title.checked, xray: f.xray.value,
    sound: f.sound.checked && !!view.sound && !p.gif };
  let result = null, kind = p.gif ? 'gif' : D.h264 ? 'mp4' : 'webm';
  const t0 = performance.now();
  try {
    enterExport(view, p, opts);
    D.status.textContent = 'Loading what the range needs (models, animations, effects, textures) …';
    await prepare(view, p, progress);
    if (D.cancel) throw new Error('cancelled');
    const C = document.createElement('canvas');
    C.width = p.W; C.height = p.H;
    const g = C.getContext('2d', { willReadFrequently: p.gif });
    // the kill feed's icons are drawn into the frame (js/c2/ui/killfeed.js): all loaded before the first
    const kfImgs = opts.killfeed ? await C2.killfeed.images() : null;
    const ctx = { view, p, opts, C, g, kfImgs, t0: performance.now(), path: [], fp: [] };
    D.status.textContent = 'Rendering …';
    if (p.gif) result = await exportGif(ctx, progress);
    else if (D.h264) { result = await exportMp4(ctx, progress, D.h264); D.lastAudio = ctx.audio || null; }
    else { result = await exportWebm(ctx, progress); D.lastWebmSound = !!ctx.webmSound; }
  } catch (err) {
    if (!D.cancel) { console.error(err); D.status.textContent = errorText(err); }
    result = null;
  } finally {
    leaveExport(view, saved);
  }
  if (!D) return;
  D.running = false;
  D.unlock(); D.unlock = null;
  D.box.classList.remove('running');
  for (const x of Object.values(f)) x.disabled = false;
  D.startBtn.hidden = false; D.cancelBtn.hidden = true;
  if (D.cancel) {
    D.status.textContent = 'Export cancelled - the replay is back where it was.'; D.progress.hidden = true; D.cancel = false;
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
  D.status.textContent = 'Saved ' + name + ' (' + fmtMB(result.size) + ', ' + p.times.length + ' frames' +
    (kind === 'mp4' && D.lastAudio ? ', sound ' + D.lastAudio.codec.toUpperCase() : '') + (kind === 'webm' && D.lastWebmSound ? ', sound' : '') + ' in ' + fmtDur((performance.now() - t0) / 1000) + ')' +
    (kind === 'webm' ? ' - WebM instead of MP4: this browser has no H.264 encoder (WebCodecs).' : '.');
}

/* ---------- the view during the export ---------- */
function saveState(view) {
  const R = view.R, cams = view.cams, cam = view.camera;
  return {
    t: R.pb.t, playing: R.pb.playing, active: R.pb.active, hover: R.hover,
    mode: cams.mode, pos: cam.position.clone(), quat: cam.quaternion.clone(), target: cams.orbit.target.clone(),
    yaw: cams.yaw, pitch: cams.pitch, followLast: cams.followLast ? cams.followLast.clone() : null, fov: cam.fov,
    pixelRatio: view.renderer.getPixelRatio(), markers: view.effects.markers, xray: view.xrayMode,
    simPerFrame: view.fx ? view.fx.simPerFrame : null
  };
}

function enterExport(view, p, opts) {
  const R = view.R;
  R.pb.playing = false;
  R.pb.active = false;                       // the page's playback clock stops; the export sets the time
  R.hover = null;
  view.exporting = true;
  if (view.sounds && view.sounds.enabled) { view.sounds.stopAll(); view.sounds.lastT = null; }    // (a looped sound - the bomb, an MG - would ring on)
  view.labels.style.visibility = 'hidden';   // the labels go into the frames instead
  view.effects.markers = opts.markers;
  view.setXray(opts.xray);                   // (not remembered: the view's own mode comes back afterwards)
  if (view.fx) view.fx.simPerFrame = Infinity;   // every colliding element complete in every frame
  // the renderer at the export size; the page shows the frames scaled into the view as a preview
  view.renderer.setPixelRatio(1);
  view.renderer.setSize(p.W, p.H, false);
  view.renderer.domElement.style.objectFit = 'contain';
  view.camera.aspect = p.W / p.H;
  view.camera.updateProjectionMatrix();
}

function leaveExport(view, s) {
  if (view.destroyed) return;                  // (another demo was opened meanwhile)
  const R = view.R, cams = view.cams, cam = view.camera;
  view.exporting = false;
  view.labels.style.visibility = '';
  view.effects.markers = s.markers;
  view.setXray(s.xray);
  if (view.fx && s.simPerFrame != null) view.fx.simPerFrame = s.simPerFrame;
  view.renderer.domElement.style.objectFit = '';
  view.renderer.setPixelRatio(s.pixelRatio);
  cam.position.copy(s.pos); cam.quaternion.copy(s.quat); cam.fov = s.fov;
  cams.orbit.target.copy(s.target);
  cams.yaw = s.yaw; cams.pitch = s.pitch; cams.followLast = s.followLast;
  view.resize();
  R.hover = s.hover;
  R.pb.active = s.active;
  R.pb.seek(s.t);
  R.pb.playing = s.playing && view.visible;
  R.pb.last = null;
  view.needsRender = true;
  R.invalidate();
}

/** one pass over the range (every WARM_STEP ms) draws each moment once, so that the models,
 *  animations and effect models it needs start loading; then wait for them and for the textures */
async function prepare(view, p, progress) {
  const R = view.R;
  const waitFor = async (cond, ms = 30000) => { const end = performance.now() + ms; while (!cond() && performance.now() < end && D && !D.cancel) await sleep(100); };
  const until = (what, ms) => { let done = false; const p = Promise.resolve(what).catch(() => null).then(() => { done = true; }); return Promise.race([p, waitFor(() => done, ms)]); };
  // the map with its objects, light and sky (a slow line: as long as the view itself loads them) and the effects
  await until(view.loaded, 300000);
  await until(Promise.all(view.parts), 120000);
  const fxOff = new URLSearchParams(location.search).get('fx') === 'off';
  if (view.world && !fxOff) await waitFor(() => view.fx, 15000);
  // the effects (fx.js: effects.json) and the player models (characters.js: models + animations)
  if (view.fx && view.fx.ready) await until(view.fx.ready, 60000);
  const A = view.actors;
  if (A.mode === 'models' && view.characters && view.characters.ready) await until(view.characters.ready, 120000);
  // the first-person weapons (viewmodel.js: view models + view animations), built during the warm-up
  const fp = view.cams.mode === 'fp';
  if (fp) { view.viewmodel.request(); await until(view.viewmodel.library.load(), 60000); await sleep(0); }
  // the game's HUD (hud.js: fonts, images, strings), when a part of it is on
  if (fp && view.hudShown && HUD_PARTS_ON(view)) await until(view.hud.load(), 60000);
  // the chat (the Chat button on: the game's own look in the video - chatOverlay.js), its fonts and lines
  // (its module still loading - replay.js ensureChat: a moment after the demo opened)
  if (view.R.chatLoading) await until(view.R.chatLoading, 20000);
  if (view.R.chat && view.R.chatOn && !view.R.chat.empty) await until(view.R.chat.loadLines(), 20000);
  const warm = [];
  for (let t = p.a; t <= p.b; t += WARM_STEP) warm.push(t);
  warm.push(p.b);
  for (let i = 0; i < warm.length; i++) {
    if (D.cancel) return;
    R.pb.t = warm[i];
    R.frame(warm[i]);
    if (view.fx) view.fx.update(warm[i], view.camera);
    if (fp && i % 8 === 0) view.renderFrame(0, 0, true);     // (the weapons of the range and their textures)
    if (i % 8 === 0) { progress(i, warm.length * 4); await KIT.nextTask(); }
  }
  // the first frame once more: the characters built during the warm-up, their textures requested
  await sleep(50);
  R.frame(p.a);
  if (view.fx) view.fx.update(p.a, view.camera);
  // the textures on their way (the view's own count: a material shows a stand-in until its texture is there) - as long as
  // some still arrive, at most STALL_MS without any
  const pending = () => textureCount.asked - textureCount.arrived;
  let left = pending(), since = performance.now();
  while (left > 0 && !D.cancel && performance.now() - since < STALL_MS) {
    D.status.textContent = 'Loading the textures … ' + left + ' left';
    await sleep(100);
    if (pending() !== left) { left = pending(); since = performance.now(); }
  }
  if (left > 0) D.note.textContent = left + ' texture(s) did not finish loading - they may appear late in the video.';
  progress(1, 4);
}

const HUD_PARTS_ON = view => Object.values(view.hud.parts).some(Boolean);

/** draw output frame i: demo time t, one frame of camera motion, render, copy, the game's HUD, overlays */
function drawFrame(ctx, i) {
  const { view, p, g, C } = ctx, R = view.R, t = p.times[i];
  if (view.renderer.getContext().isContextLost()) throw new Error('WebGL context lost');
  R.pb.t = t;
  R.frame(t);                                 // panels, timeline (progress) and view.draw(t)
  const r = view.renderFrame(1 / p.fps, p.speed / p.fps, true);
  ctx.path[i] = listenerOf(view.camera);       // the sound's listener in this frame
  ctx.fp[i] = r && r.hideClient != null ? r.hideClient : null;
  g.drawImage(view.renderer.domElement, 0, 0, C.width, C.height);
  // the game's HUD in first person (hud.js), clear of this video's own score box (top left) and title (bottom left)
  // (the player not visible - dead, not sent: only the message windows, as in the view: view3d.js hudTarget)
  ctx.hudDrawn = false;
  const on = r && view.hud.data ? view.hudTarget(r.fpSample) : null;
  if (on) {
    const s = p.H / 720, o = ctx.opts, fs = r.fpSample;
    view.hud.draw(g, C.width, C.height, t, on.cl, on.messagesOnly ? null : { x: fs.x, y: fs.y, yaw: fs.yaw, pitch: fs.pitch,
      ads: view.viewmodel.zoomFrac() > 0.01 || view.viewmodel.overlayFrac() > 0 },
      { l: 0, t: o.hud ? Math.round(58 * s) : 0, r: 0, b: o.title ? Math.round(38 * s) : 0 }, on.messagesOnly);
    ctx.hudDrawn = true;
  }
  // the chat as the game draws it, when the Chat button is on (either look: the video has the game's)
  if (R.chat && R.chatOn) { const s = p.H / 720, o = ctx.opts; R.chat.drawInto(g, C.width, C.height, t, { l: 0, t: o.hud ? Math.round(58 * s) : 0, r: 0, b: o.title ? Math.round(38 * s) : 0 }); }
  drawOverlays(ctx, t, r ? r.hideClient : null);
}

/* ---------- encoders ---------- */
function eta(ctx, i, n) {
  const secs = (performance.now() - ctx.t0) / 1000, rate = i / Math.max(0.001, secs);
  return 'Rendering frame ' + i + ' / ' + n + ' · ' + rate.toFixed(1) + ' frames/s · about ' + fmtDur((n - i) / Math.max(0.01, rate)) + ' left';
}

async function exportMp4(ctx, progress, cfg) {
  const { p, C } = ctx;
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
      drawFrame(ctx, i);
      const vf = new VideoFrame(C, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      encoder.encode(vf, { keyFrame: i % (p.fps * 2) === 0 });
      vf.close();
      await KIT.room(encoder, 4);
      progress(i + 1, n + 2);
      if (i % 4 === 0) D.status.textContent = eta(ctx, i + 1, n);
      await KIT.nextTask();                    // the page stays responsive (Cancel)
    }
    D.status.textContent = 'Encoding …';
    await encoder.flush();
  } finally {
    try { if (encoder.state !== 'closed') encoder.close(); } catch (err) { /* closed */ }
  }
  if (failure) throw failure;
  if (!avcC) throw new Error('the encoder gave no decoder configuration');
  let audio = null;
  if (ctx.opts.sound && !D.cancel) {
    try { audio = await encodeSound(ctx); } catch (err) { console.warn('sound not exported:', err); D.note.textContent = 'The sound could not be exported (' + (err.message || err) + ') - the video is silent.'; }
    if (D.cancel) return null;
  }
  ctx.audio = audio;
  return C2.mp4Mux({ width: p.W, height: p.H, fps: p.fps, avcC, samples, audio });
}

/** the sounds of the range for the frames' camera path (sound.js render), encoded -> the muxer's audio
 *  track or null (no encoder) */
async function encodeSound(ctx) {
  const { view, p } = ctx;
  const cfg = await audioConfig();
  if (!cfg) { D.note.textContent = 'This browser cannot encode audio (WebCodecs AudioEncoder) - the video is silent.'; return null; }
  D.status.textContent = 'Rendering the sound …';
  const buf = await view.sound.render({ times: p.times, fps: p.fps, speed: p.speed, path: ctx.path, fp: ctx.fp,
    onProgress: f => { D.status.textContent = 'Loading the sounds … ' + Math.round(f * 100) + ' %'; } });
  if (!buf || D.cancel) return null;
  D.status.textContent = 'Encoding the sound …';
  const samples = [];
  let config = null, failure = null, frameUs = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const desc = meta && meta.decoderConfig && meta.decoderConfig.description;
      if (desc && !config) config = desc instanceof ArrayBuffer ? new Uint8Array(desc.slice(0)) : new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength));
      if (frameUs == null && chunk.duration) frameUs = chunk.duration;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data });
    },
    error: e => { failure = e; }
  });
  enc.configure({ codec: cfg.codec, sampleRate: cfg.sampleRate, numberOfChannels: cfg.numberOfChannels, bitrate: cfg.bitrate });
  const L = buf.getChannelData(0), Rc = buf.getChannelData(1), STEP = 4800;
  try {
    for (let i = 0; i < buf.length; i += STEP) {
      if (failure) throw failure;
      const n = Math.min(STEP, buf.length - i), data = new Float32Array(2 * n);
      data.set(L.subarray(i, i + n), 0); data.set(Rc.subarray(i, i + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: buf.sampleRate, numberOfFrames: n, numberOfChannels: 2,
        timestamp: Math.round(i / buf.sampleRate * 1e6), data });
      enc.encode(ad);
      ad.close();
      await KIT.room(enc, 16);
    }
    await enc.flush();
  } finally {
    try { if (enc.state !== 'closed') enc.close(); } catch (err) { /* closed */ }
  }
  if (failure) throw failure;
  if (!samples.length) return null;
  const frame = frameUs ? Math.round(frameUs * buf.sampleRate / 1e6) : (cfg.kind === 'aac' ? 1024 : 960);
  if (cfg.kind === 'aac' && !config) {
    // no description: the AudioSpecificConfig of AAC-LC, 48 kHz, stereo
    config = new Uint8Array([0x11, 0x90]);
  }
  return { codec: cfg.kind, sampleRate: buf.sampleRate, channels: 2, config, frame, samples };
}

async function exportGif(ctx, progress) {
  const { p, g } = ctx;
  const gif = C2.gifEncoder.create(p.W, p.H, Math.round(100 / p.fps), { colors: p.q[2], dither: p.q[3] });
  const n = p.times.length;
  try {
    for (let i = 0; i < n; i++) {
      if (D.cancel) { gif.cancel(); return null; }
      drawFrame(ctx, i);
      // GIF delays are in 1/100 s: 15 fps alternates 7 / 7 / 6, so the speed stays exact
      const delay = Math.round((i + 1) * 100 / p.fps) - Math.round(i * 100 / p.fps);
      await gif.add(g.getImageData(0, 0, p.W, p.H), delay);
      progress(i + 1, n + 1);
      if (i % 2 === 0) D.status.textContent = eta(ctx, i + 1, n) + ' (encoding in a worker)';
      await KIT.nextTask();
    }
    D.status.textContent = 'Encoding the last frames …';
    return await gif.finish();
  } catch (err) {
    gif.cancel();
    if (D.cancel) return null;
    throw err;
  }
}

/** fallback without WebCodecs H.264: MediaRecorder (WebM), one frame per frame period in real time */
async function exportWebm(ctx, progress) {
  const { p, C, view } = ctx;
  let type = webmType();
  const stream = C.captureStream(0), track = stream.getVideoTracks()[0];
  // the sound: the live engine, played frame by frame at the export's speed, into the recording
  let snd = ctx.opts.sound && view.sound && view.sound.enable(true) ? view.sound : null;
  if (snd) {
    // a recorder with a stopped audio context writes nothing: only with a running one (the click on
    // Export lets the page start audio)
    await Promise.race([snd.ctx.resume().catch(() => null), sleep(500)]);
    if (snd.ctx.state !== 'running') {
      D.note.textContent = 'The browser did not start the audio - the WebM is silent.';
      if (!view.soundWanted) snd.enable(false);
      snd = null;
    }
  }
  const cap = snd ? snd.capture() : null;
  const parts = [];
  try {
    if (cap && cap.track) {
      stream.addTrack(cap.track);
      const withAudio = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
      if (withAudio) type = withAudio;
      snd.stopAll(); snd.lastT = null;
    }
    ctx.webmSound = !!(cap && cap.track);
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: Math.round(p.bitrate) });
    rec.ondataavailable = e => { if (e.data && e.data.size) parts.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    rec.start(1000);
    const n = p.times.length, period = 1000 / p.fps, t0 = performance.now();
    for (let i = 0; i < n; i++) {
      if (D.cancel) break;
      drawFrame(ctx, i);
      if (snd) snd.update(p.times[i], view.camera, { playing: true, active: true, speed: p.speed }, ctx.fp[i]);
      KIT.capture(stream, track);
      progress(i + 1, n);
      if (i % 4 === 0) D.status.textContent = 'Recording WebM in real time: frame ' + (i + 1) + ' / ' + n;
      await sleep(Math.max(0, t0 + (i + 1) * period - performance.now()));
    }
    rec.stop();
    track.stop();
    await stopped;
  } finally {
    // (also after an error: the live sound back to the speakers; not for a closed view - its sound system is gone)
    if (snd && !snd.closed) { snd.stopAll(); snd.lastT = null; if (cap) cap.release(); if (!view.soundWanted) snd.enable(false); }
  }
  return D.cancel ? null : new Blob(parts, { type: 'video/webm' });
}

/* ---------- overlays (the page's DOM labels and panels, drawn into the frame) ---------- */
function drawOverlays(ctx, t, hideClient) {
  const { view, p, g, opts } = ctx, R = view.R, d = R.d, app = R.app;
  const s = p.H / 720;                        // the page's sizes at 720 lines
  const font = (w, px) => w + ' ' + (px * s).toFixed(1) + 'px Inter, "Segoe UI", system-ui, sans-serif';
  g.save();
  g.textBaseline = 'middle';
  // name labels (actors.js projectLabels) and bomb site letters (effects.js)
  if (opts.labels) {
    const v = new THREE.Vector3(), cam = view.camera;
    const text2d = (px, py, text, f, color, badge) => {
      g.font = f; g.textAlign = 'center'; g.textBaseline = 'bottom';
      if (badge) {
        // X-Ray "Players + names": a player out of sight - white on a badge in the team colour with the team's shape
        // (styles.css .xray-hidden)
        const w = g.measureText(text).width + 12 * s, h = 17 * s;
        g.globalAlpha = 0.75; g.fillStyle = badge;
        g.beginPath(); g.roundRect(px - w / 2, py - 4 * s - h + 2 * s, w, h, 5 * s); g.fill();
        g.globalAlpha = 1; color = '#ffffff';
      }
      // a dark outline and a soft shadow, as the page's labels (styles.css .p3-label)
      g.shadowColor = '#000'; g.shadowBlur = 3 * s;
      g.lineJoin = 'round'; g.lineWidth = 2 * s; g.strokeStyle = '#000';
      g.strokeText(text, px, py - 4 * s);
      g.shadowBlur = 0;
      g.fillStyle = color;
      g.fillText(text, px, py - 4 * s);
    };
    const label = (x, y, z, text, f, color) => {
      v.set(x, y, z).project(cam);
      if (!(v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1)) return;
      text2d((v.x + 1) / 2 * p.W, (1 - v.y) / 2 * p.H, text, f, color, null);
    };
    // the names: the view's own list (actors.js labelSpots) - with X-Ray "Players + names" the badges of the players out of
    // sight and the overlapping names moved apart, as in the view
    const spots = view.actors.labelSpots(cam, p.W, p.H, hideClient);
    for (const sp of spots) {
      const it = sp.it, focus = it.label.classList.contains('focus'), stale = it.label.classList.contains('stale');
      const badge = it.xrayHidden && !stale;
      sp.text = badge && it.label.dataset.mark ? it.label.dataset.mark + ' ' + it.labelText : it.labelText;
      sp.font = font(focus ? '700' : '600', 11.5);
      // the name in the team colour (actors.js), the selected player orange, a last known position grey
      sp.color = stale ? '#a3a3ab' : focus ? '#ff8a1f' : '#' + it.color.getHexString();
      sp.badge = badge ? '#' + it.color.getHexString() : null;
      g.font = sp.font;
      Object.assign(sp, { w: g.measureText(sp.text).width + (badge ? 12 * s : 4 * s), h: (badge ? 17 : 15) * s + 4 * s, rank: (focus ? -2 : 0) + sp.depth });
    }
    if (view.actors.declutter && spots.length > 1) declutter(spots);
    for (const sp of spots) text2d(sp.x, sp.y, sp.text, sp.font, sp.color, sp.badge);
    if (opts.markers) for (const st of view.effects.siteLabels) label(st.pos.x, st.pos.y, st.pos.z, st.el.textContent, font('700', 22), '#ffc27a');
    g.textAlign = 'left'; g.textBaseline = 'middle';
  }
  const ri = C2.events.roundAt(d.rounds, t), r = ri >= 0 ? d.rounds[ri] : null;
  const box = (x, y, w, h) => { g.fillStyle = 'rgba(16,16,18,0.78)'; g.fillRect(x, y, w, h); };
  // score and timer, top left
  if (opts.hud) {
    let score = d.initialScore || { A: 0, B: 0 };
    for (const x of d.rounds) if (x.kind === 'round' && x.end != null && x.end <= t && x.scoreAfter) score = x.scoreAfter;
    const shown = d.teams.filter(tm => d.players.some(pl => pl.team === tm.key));
    const line1 = r ? (r.kind === 'round' ? 'Round ' + r.label : '') + '  ·  ' + C2.ui.fmtRoundTime(d, ri, t) : fmtTime(t);
    const parts = [];
    shown.forEach((tm, i) => { if (i) parts.push([' : ', '#c8c8ce']); parts.push([tm.name + (C2.rounds.hasRounds(d) ? ' ' + (score[tm.key] != null ? score[tm.key] : 0) : ''), app.teamColor(tm.key)]); });
    g.font = font('700', 13);
    const w2 = parts.reduce((a, x) => a + g.measureText(x[0]).width, 0);
    g.font = font('600', 12);
    const w1 = g.measureText(line1).width;
    box(8 * s, 8 * s, Math.max(w1, w2) + 16 * s, 42 * s);
    g.fillStyle = '#f3f3f4'; g.fillText(line1, 16 * s, 20 * s);
    g.font = font('700', 13);
    let x = 16 * s;
    for (const [txt, col] of parts) { g.fillStyle = col; g.fillText(txt, x, 38 * s); x += g.measureText(txt).width; }
  }
  // kill feed, top right: the kills and bomb events of the last seconds of this round, with the icons
  if (opts.killfeed && !(ctx.hudDrawn && view.hud.parts.killfeed)) C2.killfeed.draw(g, app, d, t, { right: p.W - 8 * s, top: 18 * s, scale: s, imgs: ctx.kfImgs });
  // title, bottom left: map, game type, round
  if (opts.title) {
    const m = d.meta;
    const text = [m.mapDisplay || m.map, m.gametypeDisplay || m.gametype, r ? (r.kind === 'round' ? 'Round ' + r.label : '') : ''].filter(Boolean).join('  ·  ');
    g.font = font('600', 12);
    const w = g.measureText(text).width;
    g.globalAlpha = 0.85;
    box(8 * s, p.H - 30 * s, w + 16 * s, 22 * s);
    g.fillStyle = '#f3f3f4'; g.fillText(text, 16 * s, p.H - 19 * s);
    g.globalAlpha = 1;
  }
  g.restore();
}
