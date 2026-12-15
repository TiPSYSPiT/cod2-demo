/* App shell: file loading (worker), the app facade the shared UI modules expect, the 2D/3D
 * toggle, the docked layout of cod4-demo (the icon rail and the sidebar of option sections, the kill
 * feed column, the status line), the match-details overlay and keyboard shortcuts. One Replay (shared
 * state) per demo. */
import { Match } from './match.js';
import { Replay } from './replay.js';
import { View2D } from '../view2d/view2d.js';
import { InfoHint } from './infoHint.js';
import { primeAudio, soundWanted } from './audio.js';
import { linkParams, checkUrl, download, parseTime, shareUrl, cleanName, nameFromUrl, LinkError } from './urlDemo.js';
import { migrateSettings } from './settings.js';
import { ScoresOverlay } from './scoresOverlay.js';
import { LoadTrack } from './loadSteps.js';
import { FrameStepper } from './frameStep.js';
import { explainImportError, resolveSpecifier } from './moduleCheck.js';
import { DEFAULTS, PREFIX, FPS_KEY } from './defaults.js';
import '../c2/ui/killfeed.js';           // C2.killfeed: the kill feed of the 3D view and of both video exports

migrateSettings();                    // (before the first read of a remembered setting)

const C2 = window.C2;
const { el, clear, coloured, teamClass, icon } = C2.ui;
const $ = id => document.getElementById(id);
const VIEW_KEY = PREFIX + 'view2';        // '2d' / '3d' (default 3d): written only by the user's own switch
const DRAWER_KEY = PREFIX + 'drawer';      // the kill feed column: 'open' / 'closed'; '.teams': the Players section ('closed': folded)
const SIDEBAR_KEY = PREFIX + 'sidebar';    // the sidebar: 'open' / 'closed'

// source: the link the demo came from (openLink; null: dropped / picked); download: its download (an AbortController);
// pageLink: the page was opened with a demoUrl
const state = { data: null, fileInfo: null, worker: null, loadId: 0, replay: null, view: '3d', rendered: new Set(), detailsTab: 'scoreboard', source: null, download: null, pageLink: false };
try { const v = localStorage.getItem(VIEW_KEY); if (v === '2d' || v === '3d') state.view = v; } catch (err) { /* storage blocked */ }

const scores = new ScoresOverlay($('viewport'));   // the scoreboard while Tab is held
/* the FPS counter (Layers, Viewer, FPS counter: replay.js): off by default, remembered for the session; its module
 * (fps.js) is loaded only once it shows - not part of the page's start (PLAN.md step 112) */
const fps = {
  on: (() => { try { const v = sessionStorage.getItem(FPS_KEY); return v === 'on' ? true : v === 'off' ? false : DEFAULTS.viewer.fps; } catch (err) { return DEFAULTS.viewer.fps; } })(),
  shown: false, meter: null, loading: null,
  /** user: the user's switch (remembered for the session) */
  set(on, user = false) {
    this.on = !!on;
    if (user) try { sessionStorage.setItem(FPS_KEY, this.on ? 'on' : 'off'); } catch (err) { /* this visit only */ }
    this.sync();
  },
  /** a demo shown (or gone) */
  show(shown) { this.shown = !!shown; this.sync(); },
  sync() {
    if (this.meter) { this.meter.set(this.on && this.shown); return; }
    if (this.on && this.shown && !this.loading) {
      this.loading = import('./fps.js').then(m => {
        this.meter = new m.FpsMeter($('viewport'), () => (state.replay ? state.replay.readFrames() : { frames: 0, max: 0 }));
        this.sync();
      }, err => console.warn('The FPS counter could not be loaded:', err.message));
    }
  }
};

const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---- app facade (used by the UI modules: scoreboard, rounds, chat, events, popups) ---- */
const app = {
  get data() { return state.data; },
  playerNode(cl, opts = {}) {
    const d = state.data;
    if (cl == null) return C2.ui.na('unknown player');
    if (cl === 1022) return el('span', { class: 'player dim', title: 'the world (map, falling, trigger)' }, 'World');
    if (cl >= 64) return el('span', { class: 'player dim', title: 'a non-player entity (e.g. an exploding car)' }, 'Entity ' + cl);
    const p = d.players.find(x => x.client === cl);
    if (!p) return el('span', { class: 'player dim' }, 'Client ' + cl);
    const node = coloured(p.name, 'player ' + teamClass(opts.team || p.team));
    if (opts.plain) node.querySelectorAll('span').forEach(s => { s.className = ''; });
    return node;
  },
  playerLabel(cl) {
    if (cl === 1022) return 'World';
    const p = state.data.players.find(x => x.client === cl);
    return p ? p.cleanName : (cl >= 64 ? 'Entity ' + cl : 'Client ' + cl);
  },
  team(key) { return state.data.teams.find(t => t.key === key); },
  teamName(key) {
    if (key === 'spectator') return 'Spectators';
    const t = app.team(key);
    return t ? t.name : key;
  },
  /** where a team's name comes from (build.js nameSource / nameInfo, a rename): one line for a tooltip */
  teamNameNote(key) {
    const t = app.team(key);
    if (!t) return '';
    const i = t.nameInfo || {}, auto = t.detectedName || t.name, parts = [];
    if (t.renamed) parts.push('renamed by you (detected: ' + auto + ')');
    else if (t.nameSource === 'tag') parts.push('the clan tag of ' + i.tagPlayers + ' of ' + i.players + ' players' + (t.nameHeuristic ? '' : ', as the server names the team'));
    else if (t.nameSource === 'server') parts.push('the server\'s team name (zPAM match info)');
    else if (t.nameSource === 'file') parts.push('from the demo\'s file name');
    else parts.push('no team name in the demo or the players\' names');
    if (i.server && i.server !== t.name && (t.renamed || t.nameSource !== 'server')) parts.push('server: ' + i.server);
    if (i.tag && i.tag !== t.name && (t.renamed || t.nameSource !== 'tag')) parts.push('clan tag: ' + i.tag + ' (' + i.tagPlayers + ' of ' + i.players + ')');
    return parts.join(' · ');
  },
  /** a team's own name for this demo (the score pill): stored per demo; empty -> the detected name again */
  renameTeam(key, name) {
    const d = state.data, t = app.team(key);
    if (!d || !t) return;
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, TEAM_NAME_MAX);
    if (!t.detectedName) t.detectedName = t.name;
    const own = name && name !== t.detectedName ? name : '';
    if ((t.renamed ? t.name : '') === own) { C2.tabs.overview.render($('overview'), app, state.info); return; }
    t.name = own || t.detectedName;
    t.renamed = !!own;
    storeTeamNames(d);
    refreshTeamNames();
  },
  get fileBase() { return ((state.fileInfo && state.fileInfo.name) || 'demo').replace(/\.dm_1$/i, ''); },
  download(fileName, text, type = 'application/json') {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: fileName });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  },
  teamColor(key) {
    if (key !== 'A' && key !== 'B') return cssVar('--spec');
    return cssVar(key === state.blueTeam ? '--team-blue' : '--team-red');
  },
  get blueTeam() { return state.blueTeam; },
  /** the HUD (hud.js: the game's fonts, strings, team colours) the Tab scoreboard and the chat draw with - one for both */
  get hud() { return scores.hud; },
  fps,
  /** from the details tabs: close the overlay and jump to 2 s before t */
  gotoMap(t, roundIndex) {
    showDetails(false);
    if (state.replay) state.replay.gotoEvent(Math.max(0, t - 2000), roundIndex);
  }
};
C2.app = app;

/* ---- the user's team names, per demo (localStorage: {"<file name>|<size>": {A, B, at}}, the newest TEAM_NAMES_KEEP) ---- */
const TEAM_NAMES_KEY = 'cod2demo.teamNames', TEAM_NAMES_KEEP = 200, TEAM_NAME_MAX = 40;
const demoId = d => (d.meta.fileName || '') + '|' + (d.meta.fileSize || 0);
function readTeamNames() {
  try { const o = JSON.parse(localStorage.getItem(TEAM_NAMES_KEY) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; }
  catch (err) { return {}; }
}
/** the stored names onto the demo's teams (show: before anything draws them) */
function applyTeamNames(d) {
  const own = readTeamNames()[demoId(d)] || {};
  for (const t of d.teams) {
    t.detectedName = t.name;
    const n = typeof own[t.key] === 'string' ? own[t.key].replace(/\s+/g, ' ').trim().slice(0, TEAM_NAME_MAX) : '';
    t.renamed = !!n && n !== t.name;
    if (t.renamed) t.name = n;
  }
}
function storeTeamNames(d) {
  const all = readTeamNames(), id = demoId(d), own = {};
  for (const t of d.teams) if (t.renamed) own[t.key] = t.name;
  if (Object.keys(own).length) all[id] = Object.assign(own, { at: Date.now() }); else delete all[id];
  const ids = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
  for (const k of ids.slice(TEAM_NAMES_KEEP)) delete all[k];
  try { localStorage.setItem(TEAM_NAMES_KEY, JSON.stringify(all)); } catch (err) { /* not stored: this visit only */ }
}
/** a rename: everything that shows the team names - the score pill, the team panel and the heatmap's team lists
 *  ([data-team-name]), the 3D player list (replay 'teams'), the match details (drawn again when shown) */
function refreshTeamNames() {
  C2.tabs.overview.render($('overview'), app, state.info);
  for (const n of document.querySelectorAll('[data-team-name]')) {
    const name = app.teamName(n.dataset.teamName);
    if (n.textContent !== name) n.textContent = name;
  }
  state.rendered.clear();
  for (const id of ['tab-scoreboard', 'tab-rounds', 'tab-chat', 'tab-events']) clear($(id));
  if (!$('details').hidden) showTab(state.detailsTab);
  if (state.replay) { state.replay.emit('teams'); state.replay.invalidate(); }
}

/** the POV's team is blue, the other red (spectator POV: the team shown first) */
function applyTeamColors(data) {
  const pov = data.players.find(p => p.isPov);
  const shown = data.teams.filter(t => data.players.some(p => p.team === t.key));
  const blue = pov && (pov.team === 'A' || pov.team === 'B') ? pov.team : ((shown[0] || data.teams[0] || {}).key || 'B');
  state.blueTeam = blue;
  const root = document.documentElement.style;
  for (const key of ['A', 'B']) {
    const c = key === blue ? 'blue' : 'red', k = key.toLowerCase();
    root.setProperty('--team-' + k, 'var(--team-' + c + ')');
  }
}

/* ---- loading ---- */
/** the previous demo (or download) goes, the progress shows */
function reset() {
  if (state.download) { state.download.abort(); state.download = null; }
  $('error').hidden = true;
  clear($('warnings'));
  $('viewer').hidden = true;
  for (const id of [...SHOWN_WITH_DEMO, 'share-btn', 'progress-cancel']) $(id).hidden = true;
  for (const n of document.querySelectorAll('.link-start')) n.remove();
  document.body.classList.remove('loaded');
  if (state.replay) { scores.setReplay(null); state.replay.destroy(); state.replay = null; }
  fps.show(false);
  $('dropzone').hidden = true;
  $('progress').hidden = false;
}

/* ---- a demo's load, step by step (loadSteps.js; PLAN.md step 112): the steps the demo's start will take - a link's
 * download, the file, the parse, the analysis, then the view it opens in (3D: its code, the map's geometry, shaders,
 * textures, props, lighting, the first frame; 2D: the map image). In the progress area until the viewer is up, then
 * over the view (show); the views report through replay.loadTrack ---- */
const STEPS_3D = [['code3d', '3D code', 'Loading the 3D code (three.js)', 8], ['world', 'Map geometry', 'Loading the map geometry', 20],
  ['shaders', 'Shaders', 'Compiling the shaders', 8], ['textures', 'Textures', 'Loading the textures', 20],
  ['props', 'Map models', 'Loading the map models', 8], ['light', 'Lighting', 'Loading the lighting', 3], ['frame', 'First frame', 'Drawing the first frame', 2]];
/** a new load's steps (the previous load's display goes); download: the link's download line, else none */
function newTrack(download = null) {
  if (state.track) state.track.dispose();
  const T = state.track = new LoadTrack();
  if (download) T.add('download', 'Download', download, 20);
  T.add('read', 'Reading the file', 'Reading the file', 2).add('parse', 'Parsing', 'Parsing the messages', 25).add('analyse', 'Match analysis', 'Analysing the match', 10);
  if (opens3d()) for (const [k, label, doing, w] of STEPS_3D) T.add(k, label, doing, w);
  else T.add('image', 'Map image', 'Loading the map image', 3);
  // (the map's files are watched from now: asked for while the demo is parsed - "cache" on the Map geometry step)
  if (opens3d()) T.watch('world', n => /\/maps3d\/[^/]+\/world\.(json|bin)/.test(n));
  T.attach({ now: $('progress-label'), total: $('progress-total'), fill: $('progress-fill'), steps: $('progress-steps') });
  T.onFinish = () => { refreshInfo(); if (state.data) fillStatus(state.data); };
  return T;
}
/** the current load's steps, when they still run (the views report through replay.loadTrack) */
const track = () => (state.track && !state.track.finished ? state.track : null);

/** source: the link the file came from (openLink), else null; T: the steps its download began (a link, ?demo=) */
async function load(file, source = null, T = null) {
  reset();
  state.source = source;
  if (!T || T.finished) T = newTrack();
  T.start('read');
  $('file-name').textContent = file.name;
  if (!/\.dm_1$/i.test(file.name)) console.warn('File does not end in .dm_1 - trying anyway.');
  state.fileInfo = { name: file.name, size: file.size, lastModified: file.lastModified };
  const loadId = ++state.loadId;
  let buffer;
  try { buffer = await file.arrayBuffer(); }
  catch (err) { return loadId === state.loadId ? fail('The file could not be read: ' + err.message) : undefined; }
  // (a viewer script the browser did not load: loaded again first - the worker is built from the loaded modules; cod4-demo's)
  try { await C2.scriptsReady(); }
  catch (err) { return loadId === state.loadId ? fail('The demo could not be analysed: ' + err.message + '.') : undefined; }
  // (another file was opened while this one was read: that load goes on - this one must not take its worker)
  if (loadId !== state.loadId) return;
  T.end('read');
  T.progress('parse', 0, (file.size / 1e6).toFixed(1) + ' MB');
  if (state.worker) { state.worker.terminate(); state.worker = null; }
  const worker = C2.createParserWorker();
  if (!worker) return parseMainThread(buffer, loadId);
  state.worker = worker;
  worker.onmessage = ev => {
    const m = ev.data;
    if (m.type === 'progress') parsed(T, m.value);
    else if (m.type === 'map') warm3d(m.map, loadId);
    else if (m.type === 'done') { worker.terminate(); state.worker = null; finish(m.data, loadId); }
    else if (m.type === 'error') { worker.terminate(); state.worker = null; failDemo(m.message, m.invalid, m.stack); }
  };
  worker.onerror = e => {
    e.preventDefault();
    worker.terminate();
    if (state.worker === worker) state.worker = null;
    if (loadId !== state.loadId) return;
    console.warn('Worker failed, parsing on the main thread instead.', e.message);
    // (the buffer went to the worker with the message: the file is read again)
    file.arrayBuffer().then(b => parseMainThread(b, loadId), err => { if (loadId === state.loadId) fail('The file could not be read: ' + err.message); });
  };
  worker.postMessage({ buffer, fileInfo: state.fileInfo, animStarts: opens3d() }, [buffer]);
}

/** the parse's progress (the messages read: 0..1); at 1 the analysis begins */
function parsed(T, f) {
  if (!T) return;
  if (f < 1) T.progress('parse', f, Math.round(f * 100) + ' %');
  else { T.end('parse'); T.start('analyse'); }
}

function parseMainThread(buffer, loadId) {
  if (loadId !== state.loadId) return;
  const T = track();
  if (T) T.progress('parse', 0, 'on the main thread - the page may freeze briefly');
  setTimeout(() => {
    if (loadId !== state.loadId) return;
    let data;
    try { data = C2.analyzeDemo(new Uint8Array(buffer), state.fileInfo, f => parsed(T, f), null, { animStarts: opens3d() }); }
    catch (err) { return failDemo(err.message, err instanceof C2.demo.DemoError, err.stack); }
    finish(data, loadId);
  }, 30);
}

function finish(data, loadId) {
  if (loadId !== state.loadId) return;
  const T = track();
  if (T) { T.end('parse'); T.end('analyse'); }
  if (!data.positions || !Object.keys(data.positions).length) {
    return fail('The demo was read, but it contains no player positions - nothing to replay. ' +
      'The demo may be damaged or recorded with an unsupported protocol (' + (data.meta.protocolLabel || 'unknown') + ').');
  }
  show(data);
}

/** the parser's error: invalid - not a (readable) CoD2 demo, a matter of the file (a warning in the
 *  console); otherwise a failure of the analysis (the stack as an error) */
function failDemo(message, invalid, stack) {
  if (invalid) console.warn('Not loaded: ' + message);
  fail(message, invalid ? null : stack, invalid ? 'Unsupported or invalid demo:' : 'The demo could not be analysed:');
}

/** a demo from a link gets "Try again" (retry: not for a link that can never work) and "Open demo manually" */
function fail(message, stack, title = 'Error:', retry = true) {
  if (stack) console.error(stack);
  if (state.track) { state.track.dispose(); state.track = null; }
  $('progress').hidden = true;
  $('progress-cancel').hidden = true;
  $('dropzone').hidden = false;
  const box = $('error');
  clear(box).append(el('strong', null, title + ' '), message);
  const src = state.source;
  if (src) {
    box.append(el('div', { class: 'banner-actions' },
      retry ? el('button', { class: 'tb small', type: 'button', onclick: () => openLink(src.params) }, 'Try again') : null,
      el('button', { class: 'tb small', type: 'button', onclick: () => $('file-input').click() }, 'Open demo manually')));
  }
  box.hidden = false;
  // (a link opened the page: its error, under the drop area, in sight)
  if (src) try { box.scrollIntoView({ block: 'nearest' }); } catch (err) { /* old browser */ }
}

/* ---- a demo from a link: ?demoUrl=<https URL>&name=&t=&round=&player=&view=&speed= (urlDemo.js, README) ---- */
async function openLink(params) {
  reset();
  const source = { params, raw: params.get('demoUrl'), href: null, name: cleanName(params.get('name') || '') };
  state.source = source;
  const loadId = ++state.loadId;
  let url;
  try { url = checkUrl(source.raw); } catch (err) { return fail(err.message, null, err.title, false); }
  source.href = url.href;
  const shown = source.name || nameFromUrl(url) || url.hostname;
  $('file-name').textContent = shown;
  const T = newTrack('Downloading ' + shown + ' from ' + url.hostname);
  T.watch('download', n => n === url.href);           // ("cache": the browser had the file)
  T.start('download');
  const ctrl = new AbortController();
  state.download = ctrl;
  $('progress-cancel').hidden = false;
  const mb = n => (n / 1048576).toFixed(1) + ' MB';
  let got;
  try {
    got = await download(url, { signal: ctrl.signal, onProgress: (n, total) => {
      if (loadId !== state.loadId) return;
      // (no length: a bar that slows down instead of none)
      T.progress('download', total ? Math.min(1, n / total) : 1 - Math.exp(-n / 8e6), mb(n) + (total ? ' of ' + mb(total) : ''));
    } });
  } catch (err) {
    if (loadId !== state.loadId) return;             // (another demo was opened: it cancelled this download)
    state.download = null;
    if (!(err instanceof LinkError)) err = new LinkError('network', 'Download failed:', String((err && err.message) || err));
    return fail(err.message, null, err.title, err.kind !== 'url');
  }
  if (loadId !== state.loadId) return;
  state.download = null;
  T.end('download');
  load(new File([got.bytes], source.name || got.name || 'demo.dm_1', { type: 'application/octet-stream', lastModified: Date.now() }), source, T);
}

/** the deep link's parameters: a demo from a link takes its link's; else (no demoUrl on the page) the page's query,
 *  for every demo opened - as before the links */
function deepParams() {
  if (state.source) return state.source.params;
  return state.pageLink ? new URLSearchParams() : new URLSearchParams(location.search);
}

/** a toast under the score pill (text only); ms: it goes by itself */
const MAP_CHANGE_MS = 5000;        // the map change note's time on screen, then a short fade (.toast-out, styles.css)
/** removes a toast after ms with a short fade (at once with reduced motion; a toast dismissed before is left alone) */
function fadeOut(t, ms) {
  setTimeout(() => {
    if (!t.isConnected) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { t.remove(); return; }
    t.addEventListener('transitionend', () => t.remove(), { once: true });
    setTimeout(() => t.remove(), 1000);                    // (no transitionend: hidden page, styles off)
    t.classList.add('toast-out');
  }, ms);
}

function toast(content, ms = 0, kind = 'banner-warn') {
  const t = el('div', { class: 'toast ' + kind }, typeof content === 'string' ? el('span', null, content) : content);
  t.append(el('button', { class: 'ib x-btn', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => t.remove() }, icon('x', 's')));
  $('warnings').append(t);
  if (ms) setTimeout(() => t.remove(), ms);
  return t;
}

/** the round a link names: its label as in the Range list (5; 5* interrupted; A after-match) -> its index or -1 */
function findRound(rounds, s) {
  s = String(s).trim().toUpperCase();
  const i = rounds.findIndex(r => String(r.label).toUpperCase() === s);
  return i >= 0 ? i : rounds.findIndex(r => r.kind === 'round' && String(r.label) === s.replace(/\*$/, ''));
}
/** a player by name (colour codes ignored): the exact name, else the first one containing it */
function findPlayer(players, s) {
  s = String(s).replace(/\^./g, '').trim().toLowerCase();
  if (!s) return null;
  return players.find(p => p.cleanName.toLowerCase() === s) || players.find(p => p.cleanName.toLowerCase().includes(s)) || null;
}

/** the deep link on a new replay: round (the range), t (the clock's time in it), player, speed -> the view to show.
 *  What a link from another site names wrongly is said in a toast (not for the page's own query, as before). */
function applyDeepLink(replay, data, q) {
  const bad = [], has = k => q.get(k) != null && q.get(k) !== '';
  if (has('round')) {
    const i = findRound(data.rounds, q.get('round'));
    if (i >= 0) replay.setScope(i); else bad.push('round "' + q.get('round') + '" is not in this demo');
  }
  if (has('t')) {
    const t = parseTime(q.get('t'));
    if (t != null) replay.seek(replay.base + t); else bad.push('t "' + q.get('t') + '" is not a time (seconds or mm:ss)');
  }
  const who = q.get('player') || q.get('focus');
  if (who) { const p = findPlayer(data.players, who); if (p) replay.setFocus(p.client); else bad.push('player "' + who + '" is not in this demo'); }
  if (has('speed')) {
    const s = Number(String(q.get('speed')).replace(/x$/i, ''));
    if (C2.mapConfig.SPEEDS.includes(s)) replay.setSpeed(s); else bad.push('speed "' + q.get('speed') + '" is not one of ' + C2.mapConfig.SPEEDS.join(', '));
  }
  const v = q.get('view');
  if (has('view') && v !== '2d' && v !== '3d') bad.push('view "' + v + '" is not 2d or 3d');
  if (bad.length && state.source) toast('Link: ' + bad.join('; ') + ' - ignored.');
  return v === '3d' || v === '2d' ? v : state.view;
}

/** a demo from a link: the browsers start sound only after a click - "Click to start" starts the sound and the replay */
function linkStart(replay) {
  const start = el('button', { class: 'link-start', type: 'button', 'aria-label': 'Start the replay' },
    el('span', { class: 'link-start-btn' }, icon('play'), 'Click to start'),
    el('small', null, state.fileInfo.name + (soundWanted() ? ' · with sound' : '')));
  // (started from the player bar instead - the narrow layout leaves it free: the overlay goes too)
  const watch = setInterval(() => { if (!start.isConnected || replay.pb.playing) { clearInterval(watch); start.remove(); } }, 250);
  start.addEventListener('click', () => {
    primeAudio();
    start.remove();
    clearInterval(watch);
    if (state.replay !== replay) return;
    // (from the keyboard there was no pointerdown for the 3D view's own sound start)
    const v = replay.views['3d'];
    if (v && v.soundWanted && v.sounds && v.visible && !v.sounds.enabled) v.setSound(true);
    if (!replay.pb.playing) replay.pb.toggle();
  });
  $('viewport').append(start);
  try { start.focus({ preventScroll: true }); } catch (err) { /* no focus */ }
}

/** "Copy link": the demo's link with the current time, range, player, view and speed */
async function copyLink() {
  const R = state.replay, src = state.source;
  if (!R || !src || !src.href) return;
  const focus = R.focus != null ? state.data.players.find(p => p.client === R.focus) : null;
  const link = shareUrl({ demoUrl: src.href, name: src.params.get('name') ? src.name : '', t: R.pb.t - R.base,
    round: R.scope >= 0 ? String(state.data.rounds[R.scope].label) : '', player: focus ? focus.cleanName : '', view: state.view, speed: R.pb.speed });
  for (const n of document.querySelectorAll('.toast.share')) n.remove();
  try {
    await navigator.clipboard.writeText(link);
    toast('Link copied to the clipboard.', 2500, 'banner-ok share');
  } catch (err) {
    // (no clipboard access: the link to copy by hand)
    const field = el('input', { class: 'share-field', type: 'text', readonly: true, value: link, 'aria-label': 'Link to this demo', spellcheck: 'false' });
    toast(el('span', { class: 'share-row' }, el('span', null, 'Copy this link:'), field), 0, 'banner-ok share');
    field.focus();
    field.select();
  }
}


/* ---- showing a demo ---- */
function show(data) {
  state.data = data;
  applyTeamNames(data);
  applyTeamColors(data);
  $('progress').hidden = true;
  $('dropzone').hidden = false;
  document.body.classList.add('loaded');
  fps.show(true);
  // the warnings as toasts under the score pill, each one dismissible; a map change in the recording (build.js: "Map
  // change at ...") is a note, not a problem: it fades out after MAP_CHANGE_MS (on the page's clock - not the replay's)
  const warn = $('warnings');
  const mapChange = w => !!(data.meta.mapChanges && data.meta.mapChanges.length) && w.startsWith('Map change at ');
  for (const w of data.warnings) {
    const toast = el('div', { class: 'toast banner-warn' }, el('span', null, w));
    toast.append(el('button', { class: 'ib x-btn', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => toast.remove() }, icon('x', 's')));
    warn.append(toast);
    if (mapChange(w)) fadeOut(toast, MAP_CHANGE_MS);
  }
  if (state.source) $('share-btn').hidden = false;
  state.info = el('div', { class: 'ov-info' });
  C2.tabs.overview.render($('overview'), app, state.info);
  fillStatus(data);
  $('viewer').hidden = false;
  for (const id of SHOWN_WITH_DEMO) $(id).hidden = false;
  state.rendered.clear();
  for (const id of ['tab-scoreboard', 'tab-rounds', 'tab-chat', 'tab-events']) clear($(id));
  showDetails(false);

  const match = new Match(data, app);
  const replay = new Replay(match, app, { viewport: $('viewport'), controls: $('controls'), teams: $('teams'), feed: $('feed'), head: $('drawer-head'), filters: $('feed-filters'), count: $('feed-count') });
  state.replay = replay;
  scores.setReplay(replay);
  const T = track();
  if (T) { replay.loadTrack = T; T.detach(); T.panelIn($('viewport')); }
  window.cod2 = { replay, match, data, scores };    // debugging handle
  replay.addView(new View2D(replay, $('viewport')));
  // deep link: ?view=2d|3d&round=<label>&t=<seconds or mm:ss on the clock>&player=<name> (focus=: the same)&speed=
  setView(applyDeepLink(replay, data, deepParams()));
  if (state.source) linkStart(replay);
}

/* ---- 2D / 3D toggle (the 3D module and three.js load on first use) ---- */
let view3dModule = null;
/** where the import map loads 'three' from (vendor/three, or a CDN if the page was changed to one) */
function threeSource() {
  try { return JSON.parse(document.querySelector('script[type=importmap]').textContent).imports.three; } catch (err) { return 'three'; }
}
/** the 3D view's start, in three steps that fail for different reasons: the libraries (three.js and
 *  its addon), the view's own modules, and creating the view. A failed import is explained by
 *  moduleCheck.js: the file of the chain that is missing / not served as JavaScript / unreachable, or
 *  (every file downloads) the browser's own message. The full error goes to the console. -> error text or null */
async function load3d(R) {
  if (!view3dModule) {
    try {
      await Promise.all([import('three'), import('three/addons/controls/OrbitControls.js')]);
    } catch (err) {
      console.error('three.js could not be loaded from ' + threeSource() + ':', err);
      const why = await explainImportError(resolveSpecifier('three/addons/controls/OrbitControls.js', document.baseURI) || threeSource(), err);
      return 'The 3D view needs three.js, which could not be loaded from ' + threeSource() + ': ' + why + ' ' +
        (/^https?:/.test(threeSource()) ? 'Check the network connection to the CDN.' : 'Check that the vendor/ folder is served with the page.');
    }
    try {
      if (track()) track().start('code3d');
      view3dModule = await import('../view3d/view3d.js');
    } catch (err) {
      console.error('3D view modules:', err);
      const why = await explainImportError(new URL('../view3d/view3d.js', import.meta.url).href, err);
      console.error('3D view modules - the reason: ' + why);
      return 'The 3D view failed to load its code: ' + why;
    }
  }
  if (state.replay !== R) return null;
  // (asked for a second time while the modules loaded - "3D" clicked or V pressed during the first demo's start:
  // one 3D view per demo. A second one replaced the first in the replay's views, and the first was never closed:
  // its map, its WebGL context and - through its window listener - the demo stayed in memory until the page went)
  if (R.views['3d']) return null;
  try {
    R.addView(new view3dModule.View3D(R, $('viewport')));
  } catch (err) {
    console.error('3D view:', err);
    for (const s of $('viewport').querySelectorAll('.view3d')) s.remove();   // what the failed start left
    return 'The 3D view failed to start: ' + err.message;
  }
  return null;
}
/** while the demo is still parsed (the worker read the map's name): three.js, the 3D view's code and the map's
 *  first files on their way - only when the demo will open in 3D, and not when the browser asks to save data.
 *  A failure here says nothing: load3d() reports it when the view starts. */
function warm3d(map, loadId) {
  if (!opens3d()) return;
  try { if (navigator.connection && navigator.connection.saveData) return; } catch (err) { /* no hint */ }
  const T = track();
  if (T) T.start('code3d');
  Promise.all([import('three'), import('three/addons/controls/OrbitControls.js')])
    .then(() => import('../view3d/view3d.js'))
    .then(m => { if (loadId === state.loadId) { if (T) T.end('code3d'); return m.prefetch3d(map); } })
    .catch(() => null);
}
/** whether the demo being opened starts in the 3D view (a deep link's view=, else the viewer's last view) */
function opens3d() {
  const q = deepParams().get('view');
  return (q === '2d' || q === '3d' ? q : state.view) === '3d';
}
let viewAsked = 0;            // counts the switches: one that waited for the 3D modules yields to a later one
/** user: the viewer's own switch (remembered); the start, a deep link and the fallback to 2D are not */
async function setView(key, user = false) {
  const R = state.replay;
  if (!R) return;
  const asked = ++viewAsked;
  $('view-error').hidden = true;
  if (key === '3d' && !R.views['3d']) {
    const error = await load3d(R);
    // (another demo, or another switch since - the viewer chose 2D while 3D loaded: that choice stands)
    if (state.replay !== R || asked !== viewAsked) return;
    if (error) {
      showViewError(error.replace(/([^.])$/, '$1.') + ' Details are in the browser console; the 2D view is shown instead.');
      key = '2d';
    }
  }
  state.view = key;
  // (the load expected 3D and the demo shows 2D - the viewer's choice, or 3D failed: its steps will not come)
  const T = track();
  if (T && key === '2d' && !R.views['3d']) T.skip(STEPS_3D.map(s => s[0]), 'not shown');
  if (user) try { localStorage.setItem(VIEW_KEY, key); } catch (err) { /* not stored */ }
  for (const b of $('view-toggle').querySelectorAll('button')) b.classList.toggle('active', b.dataset.view === key);
  document.body.dataset.view = key;
  R.setView(key);
  renderRail();
}

function showViewError(text) {
  const box = $('view-error');
  box.textContent = text;
  box.hidden = false;
}

/* ---- the rail and the sidebar: the view options as sections of the sidebar, the rail's icon buttons jump to them ----
 * panels: {key, title, hint, icon, node} - the Layers panel of the replay (both views; in 2D with the view's Map group:
 * layerExtras) and the active view's own (2D: the heatmap, whose panel heatPanel.js builds: custom, and Inspect; 3D: Camera,
 * Display); the info section (match facts, map details, shortcuts) at the end. The Players section (the team cards,
 * replay.js) is part of the page. A section's class pop-<key> names it (the tests). A section's folding is kept while the
 * page is open (the Players section's is remembered: DRAWER_KEY.teams). The layout of cod4-demo's main.js. */
const SHOWN_WITH_DEMO = ['export-btn', 'details-btn', 'view-toggle', 'sidebar-btn', 'drawer-open'];
const rail = { info: null, folded: new Map() };   // (an option section's folding for this visit; at the start only Layers is open)
function renderRail() {
  const R = state.replay, box = $('rail'), side = $('side-panels');
  clear(box);
  // (the sections of the view shown before go; their panels stay with their view - the 2D heatmap's is docked again when 2D shows)
  side.replaceChildren();
  rail.info = null;
  addRailItem({ key: 'teams', title: 'Players', icon: 'users' }, $('sec-teams'));
  const panels = [R.layersPanel, ...((R.view && R.view.panels) || [])];
  for (const p of panels) addRailItem(p, addSection(p, p.key === 'layers' && R.view ? R.view.layerExtras : null));
  const info = { key: 'info', title: 'Match info', hint: 'and shortcuts', icon: 'info', node: el('div', { class: 'pop-body' }), fill: fillInfo };
  rail.info = { p: info, sec: addSection(info) };
  box.append(el('hr'));
  addRailItem(info, rail.info.sec);
  box.append(el('span', { class: 'grow' }),
    el('button', { class: 'ib', title: 'Sidebar (S)', 'aria-label': 'Toggle the sidebar', onclick: () => setSidebar($('sidebar').hidden) }, icon('sidebar')));
  refreshInfo();
  R.exportBtn.hidden = !(R.view && R.view.exportVideo);
}

/** a panel as a section of the sidebar: a header that folds it, the panel's own controls below (extra: more of them) */
function addSection(p, extra = null) {
  let node = p.node;
  if (p.custom) {                                      // (the heatmap: heatPanel.js builds a popover - docked here instead)
    node = p.custom.panel;
    node.classList.remove('pop', 'glass');
    node.hidden = false;
  }
  const h = el('button', { class: 'sec-h', type: 'button', 'aria-expanded': 'true' }, p.title, p.hint ? el('small', null, p.hint) : null, el('span', { class: 'grow' }), icon('chev', 's'));
  const sec = el('div', { class: 'sec side-sec pop-' + p.key, role: 'region', 'aria-label': p.title }, h, el('div', { class: 'sec-body' }, node, extra));
  h.addEventListener('click', () => {
    const open = sec.classList.contains('closed');
    setSection(sec, open);
    if (open) sec.scrollIntoView({ block: 'start' });
  });
  if (rail.folded.has(p.key) ? rail.folded.get(p.key) : p.key !== 'layers') setSection(sec, false, false);
  $('side-panels').append(sec);
  return sec;
}

/** a rail button: opens the sidebar and the section, and brings it into view; on an open section (sidebar shown) a
 *  second click folds it. Its aria-expanded says whether its section is open and shown (syncRail) */
function addRailItem(p, sec) {
  if (!sec.id) sec.id = 'sec-' + p.key;
  const b = el('button', { class: 'ib', title: p.title, 'aria-label': p.title, 'aria-controls': sec.id, 'aria-expanded': 'false', onclick: () => {
    if (!$('sidebar').hidden && !sec.classList.contains('closed')) { setSection(sec, false); return; }
    if ($('sidebar').hidden) setSidebar(true);
    setSection(sec, true);
    if (p.fill) p.fill(p.node);
    sec.scrollIntoView({ block: 'start' });
  } }, icon(p.icon));
  b.railSec = sec;
  $('rail').append(b);
  syncRail();
}
/** the rail buttons' state: expanded while their section is open in a shown sidebar */
function syncRail() {
  const shown = !$('sidebar').hidden;
  for (const b of $('rail').querySelectorAll('button')) if (b.railSec) b.setAttribute('aria-expanded', String(shown && !b.railSec.classList.contains('closed')));
}

/** the info section follows the map details while it is open (loading progress, warnings) */
function refreshInfo() {
  const o = rail.info;
  if (o && !o.sec.classList.contains('closed')) fillInfo(o.p.node);
}
InfoHint.onChange = refreshInfo;

/** the info section: the match facts (overview.js), the active view's map details, the shortcuts */
function fillInfo(node) {
  const R = state.replay, v = R && R.view;
  const keys = [['Space', 'Play / pause'], ['← / →', '5 s back / forward'], [', / .', 'One snapshot back / forward (hold: repeat)'], ['Shift + , / .', '0.5 s back / forward'], ['Shift + ← / →', 'Previous / next round'], ['− / +', 'Slower / faster'], ['M', 'Mute (3D)'], ['C', 'Camera: POV / Follow / Free'], ['T', 'Chat: off / CoD2 original / custom'], ['G', 'Damage list (zPAM demos) on / off'], ['H', 'HUD on / off (the game HUD, the kill feed, the names)'], ['V', 'Switch 2D / 3D'], ['S / K', 'Sidebar / kill feed'], ['F', 'Fullscreen (not in the free-fly camera: down there)'], ['I / O', 'Export range start / end'], ['Tab', 'Hold for the scoreboard'], ['Esc', 'Close a dialog']];
  if (v && v.key === '2d') keys.push(['Q / E', 'Rotate the map'], ['Wheel / drag', 'Zoom / pan (the free camera), double-click: reset'], ['L', 'Inspect: the tilted map on / off']);
  if (v && v.key === '3d') keys.push(['X', 'X-Ray: off / player / player + name'], ['W A S D, R / F', 'Free camera: move, up / down (Shift: fast)']);
  const text = v && v.info ? v.info.text : '';
  const L = state.track && state.track.finished && state.track.total != null ? state.track : null;
  node.replaceChildren(state.info,
    L ? el('div', { class: 'grp' }, el('h4', null, 'Loaded in ' + (L.total < 1000 ? Math.round(L.total) + ' ms' : (L.total / 1000).toFixed(1) + ' s')), el('p', { class: 'info-text' }, L.summary())) : '',
    text ? el('div', { class: 'grp' }, el('h4', null, v.key === '2d' ? 'Map image' : 'Map data'), el('p', { class: 'info-text' + (v.info.warn ? ' warn' : '') }, text)) : '',
    el('div', { class: 'grp' }, el('h4', null, 'Shortcuts'),
      el('dl', { class: 'keys' }, keys.map(([k, what]) => [el('dt', null, el('kbd', null, k)), el('dd', null, what)]))));
}

/** the status line under the player bar: what the demo is, in numbers */
function fillStatus(d) {
  const m = d.meta, played = d.rounds.filter(r => r.kind === 'round').length, kills = d.kills.length;
  const hs = kills ? Math.round(100 * d.kills.filter(k => k.headshot).length / kills) + ' %' : '-';
  // (the players of the two teams; without teams - free-for-all - every player with positions)
  const inTeams = d.players.filter(p => p.team === 'A' || p.team === 'B').length;
  const players = inTeams || d.players.filter(p => d.positions && d.positions[p.client]).length;
  const L = state.track && state.track.finished && state.track.total != null ? state.track : null;
  const item = (v, label) => el('span', null, el('b', null, String(v)), ' ' + label);
  $('status').replaceChildren(
    el('span', { class: 'ok' }, '● parsed'),
    item(played, played === 1 ? 'round' : 'rounds'), item(kills, kills === 1 ? 'kill' : 'kills'), el('span', null, 'HS ', el('b', null, hs)), item(players, 'players'),
    el('span', { class: 'grow' }),
    el('span', null, (m.mapDisplay || m.map || '?') + ' · ' + (m.gametypeDisplay || m.gametype || '?')),
    m.protocolLabel ? el('span', null, m.protocolLabel) : '',
    L ? el('span', null, 'loaded in ' + (L.total < 1000 ? Math.round(L.total) + ' ms' : (L.total / 1000).toFixed(1) + ' s')) : '');
}

/* ---- the sidebar and the kill feed column: shown / hidden, remembered; the sections folded ---- */
const storeKey = (key, v) => { try { localStorage.setItem(key, v); } catch (err) { /* not stored */ } };
const storedKey = key => { try { return localStorage.getItem(key); } catch (err) { return null; } };
/* A narrow window (css: under 1100 px the sidebar and the kill feed open over the view, not beside it): both start closed
 * there, one at a time opens (its button, S / K, a rail button) and a tap on the view closes it. Their remembered states
 * are the wide window's - a narrow window neither reads nor changes them; back to a wide window they are as remembered. */
const NARROW = window.matchMedia ? window.matchMedia('(max-width: 1099px)') : null;
const narrow = () => !!(NARROW && NARROW.matches);
/** store: remember the choice (the default on a wide window) */
function setDrawer(open, store = !narrow()) {
  if (open && narrow() && !$('sidebar').hidden) setSidebar(false);
  $('viewer').classList.toggle('kf-off', !open);
  $('drawer').hidden = !open;
  $('drawer-open').classList.toggle('on', open);
  $('drawer-open').setAttribute('aria-pressed', String(open));
  if (store) storeKey(DRAWER_KEY, open ? 'open' : 'closed');
  // (the feed's weapon column is measured when the column first shows - it may have been closed since the demo opened)
  if (open && state.replay) state.replay.fitFeedColumns();
}
function setSidebar(open, store = !narrow()) {
  if (open && narrow() && !$('drawer').hidden) setDrawer(false);
  $('viewer').classList.toggle('sb-off', !open);
  $('sidebar').hidden = !open;
  $('sidebar-btn').classList.toggle('on', open);
  $('sidebar-btn').setAttribute('aria-pressed', String(open));
  syncRail();
  if (store) storeKey(SIDEBAR_KEY, open ? 'open' : 'closed');
}
/** the panels for the window's width now: closed on a narrow window, as remembered on a wide one */
function panelsForWidth() {
  if (narrow()) { setSidebar(false, false); setDrawer(false, false); }
  else { setSidebar(storedKey(SIDEBAR_KEY) !== 'closed', false); setDrawer(storedKey(DRAWER_KEY) !== 'closed', false); }
}
/** store: by the viewer (a click); the Players section's state is remembered, the others' for this visit. The option
 *  sections are an accordion: one open at a time (the Players section, the live team list, is not one of them) */
function setSection(sec, open, store = true) {
  if (open && sec.id !== 'sec-teams') for (const o of $('side-panels').children) if (o !== sec && !o.classList.contains('closed')) setSection(o, false, store);
  sec.classList.toggle('closed', !open);
  sec.querySelector('.sec-h').setAttribute('aria-expanded', String(open));
  syncRail();
  if (sec.id === 'sec-teams') { if (store) storeKey(DRAWER_KEY + '.teams', open ? 'open' : 'closed'); }
  else {
    const key = [...sec.classList].find(c => c.startsWith('pop-'));
    if (key && store) rail.folded.set(key.slice(4), !open);
    if (open && rail.info && sec === rail.info.sec) fillInfo(rail.info.p.node);
  }
}

/* ---- match details overlay (scoreboard, rounds, chat, events) ---- */
function showDetails(open) {
  $('details').hidden = !open;
  $('details-btn').classList.toggle('active', open);
  if (open) showTab(state.detailsTab);
}
function showTab(key) {
  state.detailsTab = key;
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.tab === key);
  for (const p of document.querySelectorAll('.details .tab-panel')) p.classList.toggle('active', p.id === 'tab-' + key);
  if (!state.data || state.rendered.has(key)) return;
  const panel = $('tab-' + key);
  clear(panel);
  try { C2.tabs[key].render(panel, app); }
  catch (err) { console.error(err); panel.append(el('div', { class: 'banner banner-error' }, 'This tab could not be rendered: ' + err.message)); }
  state.rendered.add(key);
}

/* ---- export ---- */
function exportJson() {
  const d = state.data;
  if (!d) return;
  // (the positions and the snapshot times - a typed array would be written as an object of every index - left out)
  const out = Object.assign({}, d, { positions: '(omitted)', snapTimes: '(omitted)' });
  app.download(app.fileBase + '.json', JSON.stringify(out, null, 1));
}

/* ---- wiring ---- */
function init() {
  // the icons of the static markup
  $('details-btn').append(icon('chart'));
  $('export-btn').append(icon('json'));
  $('open-icon').replaceWith(icon('folder', 's'));
  $('drop-icon').append(icon('upload'));
  $('details-close').append(icon('x'));
  $('drawer-open').append(icon('panel'));
  $('sidebar-btn').append(icon('sidebar'));
  setupFullscreen();
  $('drawer-open').addEventListener('click', () => setDrawer($('drawer').hidden));
  $('sidebar-btn').addEventListener('click', () => setSidebar($('sidebar').hidden));
  // the kill feed column's own close button
  document.querySelector('#drawer .feed-head').append(el('button', { class: 'ib', type: 'button', title: 'Hide the kill feed (K)', 'aria-label': 'Hide the kill feed', onclick: () => setDrawer(false) }, icon('x', 's')));
  panelsForWidth();
  if (NARROW) NARROW.addEventListener('change', panelsForWidth);
  // (a narrow window: a tap on the view closes the panel open over it)
  $('viewport').addEventListener('pointerdown', () => { if (narrow()) { if (!$('sidebar').hidden) setSidebar(false); if (!$('drawer').hidden) setDrawer(false); } });
  const teams = $('sec-teams');
  teams.querySelector('.sec-h').append(icon('chev', 's'));
  teams.querySelector('.sec-h').addEventListener('click', () => setSection(teams, teams.classList.contains('closed')));
  if (storedKey(DRAWER_KEY + '.teams') === 'closed') setSection(teams, false, false);
  // (the interaction that loads a demo starts the audio: the sounds then play without another click)
  const onFiles = files => { if (files && files[0]) { primeAudio(); load(files[0]); } };
  for (const id of ['file-input', 'file-input-2']) {
    $(id).addEventListener('click', primeAudio);
    $(id).addEventListener('change', e => { onFiles(e.target.files); e.target.value = ''; });
  }
  $('export-btn').addEventListener('click', exportJson);
  $('details-btn').addEventListener('click', () => showDetails($('details').hidden));
  $('details-close').addEventListener('click', () => showDetails(false));
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  for (const b of $('view-toggle').querySelectorAll('button')) b.addEventListener('click', () => setView(b.dataset.view, true));
  let depth = 0;
  const isFile = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', e => { if (!isFile(e)) return; e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', e => { if (isFile(e)) e.preventDefault(); });
  window.addEventListener('dragleave', e => { if (!isFile(e)) return; depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', e => {
    if (!isFile(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    onFiles(e.dataTransfer.files);
  });
  // the scoreboard while Tab is held (scoresOverlay.js) - only while the viewer has the focus: in a form field, a
  // popover, a dialog or the match details Tab moves the focus as usual; released, or the window loses the focus: gone
  window.addEventListener('keydown', e => {
    if (e.code !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || !viewerHasFocus()) return;
    e.preventDefault();
    scores.show();
  });
  // the frame stepping held down (frameStep.js): it ends with its key, the window's focus, the page hidden
  const stepper = new FrameStepper(() => state.replay, () => fsFlash());
  window.addEventListener('keyup', e => { if (e.code === 'Tab' && scores.shown) { e.preventDefault(); scores.hide(); } stepper.stop(e.code); });
  window.addEventListener('blur', () => { scores.hide(); stepper.stop(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { scores.hide(); stepper.stop(); } });
  window.addEventListener('keydown', e => {
    const R = state.replay;
    if (!R) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' && document.activeElement.type !== 'checkbox' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    // (a link's "Click to start" takes Space / Enter while it shows)
    const ls = document.querySelector('.link-start');
    if (ls && (e.code === 'Space' || e.code === 'Enter') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); ls.click(); return; }
    if (e.code === 'Escape' && !$('details').hidden) { showDetails(false); return; }
    if (!$('details').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    if (R.view && R.view.capturesKeys && R.view.capturesKeys(e)) return;
    // Space on a focused button / link / row presses that control, it does not also play
    const ae = document.activeElement;
    if (e.code === 'Space' && ae && (tag === 'BUTTON' || tag === 'A' || ae.getAttribute('role') === 'button')) return;
    if (e.code === 'Space') { e.preventDefault(); R.pb.toggle(); }
    else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && e.shiftKey) { e.preventDefault(); R.stepRound(e.code === 'ArrowLeft' ? -1 : 1); fsFlash(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); R.pb.seek(R.pb.t - C2.mapConfig.SEEK_STEP_MS, -1); fsFlash(); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); R.pb.seek(R.pb.t + C2.mapConfig.SEEK_STEP_MS, 1); fsFlash(); }
    else if (e.code === 'KeyV') { e.preventDefault(); setView(state.view === '2d' ? '3d' : '2d', true); }
    // (S in the free camera flies back: the view takes it above)
    else if (e.code === 'KeyS' && !e.shiftKey) { e.preventDefault(); setSidebar($('sidebar').hidden); }
    else if (e.code === 'KeyK' && !e.shiftKey) { e.preventDefault(); setDrawer($('drawer').hidden); }
    else if (e.code === 'KeyM' && !e.shiftKey) { e.preventDefault(); R.toggleMute(); }
    else if (e.code === 'KeyH' && !e.shiftKey) { e.preventDefault(); R.setHudHidden(!R.hudHidden); fsFlash(); }
    else if (e.code === 'KeyC' && !e.shiftKey) { e.preventDefault(); R.cycleCam(); fsFlash(); }
    else if (e.code === 'KeyT' && !e.shiftKey) { e.preventDefault(); R.cycleChat(); fsFlash(); }
    else if (e.code === 'KeyG' && !e.shiftKey) { e.preventDefault(); R.setDamage(!R.damageOn); fsFlash(); }
    // , / . : a snapshot back / forward, with Shift STEP_BIG_MS (by the key's place: , and . sit there on the usual layouts, and
    // Shift changes their character); held: repeated by the stepper, not by the browser's key repeat
    else if (e.code === 'Comma' || e.code === 'Period') { e.preventDefault(); if (!e.repeat) stepper.start(e.code, e.code === 'Comma' ? -1 : 1, e.shiftKey); }
    // (− / +: by the character, the keyboard layouts put + on different keys)
    else if (e.key === '-' || e.key === '+' || e.key === '=') { e.preventDefault(); R.stepSpeed(e.key === '-' ? -1 : 1); fsFlash(); }
    else if (e.code === 'KeyI') { e.preventDefault(); R.setMark('a'); }
    else if (e.code === 'KeyO') { e.preventDefault(); R.setMark('b'); }
    // (in the free-fly camera F is "down": the view takes it above)
    else if (e.code === 'KeyF' && !e.shiftKey) { e.preventDefault(); toggleFullscreen(); }
  });
  // a demo from another site: ?demoUrl=<https URL> (or #demoUrl=..., or cod4-demo's ?d=) - openLink, urlDemo.js
  $('share-btn').append(icon('link'));
  $('share-btn').addEventListener('click', copyLink);
  $('progress-cancel').addEventListener('click', () => { if (state.download) state.download.abort(); });
  state.pageLink = linkParams().has('demoUrl');
  window.addEventListener('hashchange', () => {
    const p = linkParams();
    if (p.has('demoUrl') && !(state.source && p.get('demoUrl') === state.source.raw)) { state.pageLink = true; openLink(p); }
  });
  // optional: index.html?demo=<path of a .dm_1 file on this site> (served over http): only the site's own files
  // (another site's: demoUrl, above)
  const demoUrl = new URLSearchParams(location.search).get('demo');
  // a demo picked or dropped while the page was still loading (index.html: the boot script kept it) - the user's
  // newest wish: it goes before a link in the address
  const boot = window.C2boot, pending = boot && boot.pending;
  if (pending) onFiles([pending]);
  else if (state.pageLink) openLink(linkParams());
  else if (demoUrl) {
    let url = null;
    try { url = new URL(demoUrl, location.href); } catch (err) { /* not a URL */ }
    if (!url || url.origin !== location.origin) fail('?demo= opens only a demo file on this site (a path such as demos/my.dm_1).');
    else {
      const fileName = decodeURIComponent(url.pathname.split('/').pop()) || 'demo.dm_1';
      reset();
      const T = newTrack('Loading ' + fileName);
      T.start('download');
      fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
        .then(b => { T.end('download'); load(new File([b], fileName, { lastModified: Date.now() }), null, T); })
        .catch(err => fail('Could not load ' + demoUrl + ': ' + err.message));
    }
  }
  // the app is up: the loading indicator records the time and fades out (index.html)
  if (boot) boot.done();
}
/* Fullscreen: the viewer (the view with its HUD, the player bar, the kill feed) as the browser's fullscreen element - the
 * rail, the sidebar and the status line hidden (css .viewer.fs), the view fills the screen. The player bar is over the view
 * when it shows (the view and the HUD do not move): it slides in while the mouse is at the bottom of the screen, on a touch
 * and on a seek by the keys, and out FS_HIDE_MS after that - not while the mouse is at the bottom or on it, the playhead is
 * dragged or a dropdown is open. The kill feed (if shown) stays over the view's right side while the mouse moves; it, the
 * cursor and the exit button go after FS_IDLE_MS without a move, unless the mouse is on the bar or the feed. The browser's
 * own exit (Esc) restores the layout through fullscreenchange, like the button and F. */
const FS_HIDE_MS = 2000, FS_IDLE_MS = 2000;
const FS_ZONE_PX = 24;                // the bottom area: the bar's place and this much above it
let fsFlash = () => {};               // shows the player bar for FS_HIDE_MS (setupFullscreen)
/** whether the keyboard is the viewer's: a demo shown, no match details or dialog open, the focus on the page, the
 *  view or a button - not in a form field (input, dropdown, text), a popover or a dialog */
function viewerHasFocus() {
  if (!state.replay || $('viewer').hidden || !$('details').hidden || document.querySelector('.export-dlg')) return false;
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return true;
  return !a.closest('input, select, textarea, [contenteditable], [role=dialog], dialog');
}
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
function toggleFullscreen() {
  const vw = $('viewer');
  if (!vw || vw.hidden) return;
  const fn = fsElement() ? (document.exitFullscreen || document.webkitExitFullscreen) : (vw.requestFullscreen || vw.webkitRequestFullscreen);
  if (!fn) return;
  const p = fn.call(fsElement() ? document : vw);
  if (p && p.catch) p.catch(err => console.warn('fullscreen refused:', err.message));
}
function setupFullscreen() {
  const btn = $('fs-btn'), vw = $('viewer'), bar = $('controls'), feed = $('drawer');
  const supported = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  btn.hidden = !supported;
  if (!supported) return;
  btn.append(icon('expand'));
  btn.addEventListener('click', () => { toggleFullscreen(); btn.blur(); });
  // (the bar's own height for the kill feed and the hints over the view in fullscreen: it wraps on a narrow screen)
  if (window.ResizeObserver) new ResizeObserver(() => vw.style.setProperty('--bar-real', bar.offsetHeight + 'px')).observe(bar);
  let hideTimer = 0, idleTimer = 0, inZone = false, overBar = false, overFeed = false, pressed = false, listOpen = false, lastX = -1, lastY = -1;
  const isFs = () => vw.classList.contains('fs');
  // (a menu of the bar open - the speed menu, aria-expanded on its button - holds it too: it closes with the bar)
  const menuOpen = () => !!bar.querySelector('[aria-expanded="true"]');
  const held = () => inZone || overBar || pressed || listOpen || menuOpen();
  // (the bar's controls keep the keyboard no longer than the bar shows: a dropdown with the focus takes the shortcuts)
  const hide = () => {
    hideTimer = 0;
    vw.classList.remove('fs-ui');
    if (bar.contains(document.activeElement)) document.activeElement.blur();
  };
  const update = () => {
    if (!isFs()) return;
    if (held()) { vw.classList.add('fs-ui'); clearTimeout(hideTimer); hideTimer = 0; }
    else if (vw.classList.contains('fs-ui') && !hideTimer) hideTimer = setTimeout(hide, FS_HIDE_MS);
  };
  const awake = () => {
    vw.classList.remove('fs-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!overBar && !overFeed && !pressed && !listOpen && !menuOpen()) vw.classList.add('fs-idle'); }, FS_IDLE_MS);
  };
  fsFlash = () => {
    if (!isFs()) return;
    vw.classList.add('fs-ui');
    clearTimeout(hideTimer); hideTimer = 0;
    update();
  };
  // (the bar's and the feed's places from their layout boxes: the bar slides in under a resting mouse, a drag captures the
  // pointer - by the place, not the event's target)
  const inside = (e, n) => !n.hidden && e.clientY >= n.offsetTop && e.clientY < n.offsetTop + n.offsetHeight && e.clientX >= n.offsetLeft && e.clientX < n.offsetLeft + n.offsetWidth;
  vw.addEventListener('pointermove', e => {
    // (not a move: a browser's event after the layout changed under the resting mouse)
    if (!isFs() || (e.clientX === lastX && e.clientY === lastY)) return;
    lastX = e.clientX; lastY = e.clientY;
    awake();
    if (e.pointerType === 'touch') return;
    overBar = inside(e, bar);
    overFeed = inside(e, feed);
    inZone = e.clientY >= bar.offsetTop - FS_ZONE_PX;
    // (a page event: the dropdown's list, which takes the mouse while open, is closed)
    if (listOpen && !e.target.closest('select')) listOpen = false;
    update();
  });
  vw.addEventListener('pointerleave', () => { inZone = overBar = overFeed = false; update(); });
  vw.addEventListener('pointerdown', e => {
    if (!isFs()) return;
    awake();
    if (e.target.closest('#controls')) {
      pressed = true;
      if (e.target.closest('select')) listOpen = !listOpen;
      update();
    }
    if (e.pointerType === 'touch') fsFlash();
  });
  const released = () => { pressed = false; update(); };
  window.addEventListener('pointerup', released);
  window.addEventListener('pointercancel', released);
  window.addEventListener('blur', released);
  bar.addEventListener('change', e => { if (isFs() && e.target.tagName === 'SELECT') { listOpen = false; e.target.blur(); update(); } });
  bar.addEventListener('focusout', () => { listOpen = false; update(); });
  // (a menu closed - chosen, Esc or a click elsewhere: the bar's usual time from then)
  new MutationObserver(update).observe(bar, { subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
  const sync = () => {
    const on = fsElement() === vw;
    vw.classList.toggle('fs', on);
    vw.classList.remove('fs-ui', 'fs-idle');
    clearTimeout(hideTimer); clearTimeout(idleTimer); hideTimer = 0;
    inZone = overBar = overFeed = pressed = listOpen = false; lastX = lastY = -1;
    if (on) { awake(); showDetails(false); }
    btn.replaceChildren(icon(on ? 'shrink' : 'expand'));
    btn.title = on ? 'Exit fullscreen (F / Esc)' : 'Fullscreen (F)';
    btn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Fullscreen');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);
}
init();
