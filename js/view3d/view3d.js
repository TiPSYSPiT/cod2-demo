/* 3D view: the exported CoD2 map (world mesh from the BSP, textures, lightmaps, sky), the players as
 * capsules, kill lines, grenades, the bomb, and four camera modes, drawn from the shared Replay state -
 * so time, selection and filters carry over from 2D. From cod4-demo3d's view3d.js (without its game
 * lighting, characters, effects and sound - see PLAN.md). */
import * as THREE from 'three';
import '../c2/ui/killfeed.js';
import { loadWorld, groundPlane, resolveMap, takeLists, startTextures, textureArrivals, textureCount, texturesIn, cullWorldGroups, reloadTextures, releaseStandins, gameFog, setMaxAnisotropy, setCompressedSupport } from './mapLoader.js';
import { LightProbe } from './lightProbe.js';
import { Actors, EYE, stanceOf } from './actors.js';
import { Effects } from './effects.js';
import { FxPlayer } from './fx.js';
import { Cameras, FREE_FOV } from './cameras.js';
import { CAMERA_KEY as CAM_KEY, KEYS, HUD_KEY, DEFAULTS, displayValue, clearOptions } from '../app/defaults.js';
import { Props } from './props.js';
import { Sky } from './sky.js';
import { SoundSystem } from './sound.js';
import { Tracers } from './tracers.js';
import { PlayerSprites } from './sprites.js';
import { WorldItems } from './items.js';
import { MapMarks } from './mapMarks.js';
import { ModelBatches } from './modelBatch.js';
import { frameOf } from './actors.js';
import { CharacterLibrary } from './characters.js';
import { prefetch, dropAhead, STOPPED } from './data.js';
export { warmLists } from './mapLoader.js';
import { InfoHint, fadeHint, holdHint, dropHint } from '../app/infoHint.js';
import { CookieShadows, COOKIE_LAYER, WORLD_LAYER } from './shadows.js';
import { LightGrid } from './lightGrid.js';
import { gameObjectFilter, precachedRule, Exploders, ScriptedParts } from './gameObjects.js';
import { XRay, XRAY_MODES } from './xray.js';
import { ViewModel, FP_FOV, fovSettings } from './viewmodel.js';
import { Hud, HUD_PARTS } from './hud.js';
import { uiInsets } from '../app/scoresOverlay.js';
import { SOUND_KEY, soundWanted, soundVolume, audioAllowed } from '../app/audio.js';

/** the 3D view's pixel density: the screen's, at most 2 (more costs fill rate without a visible gain) */
const pixelRatio = () => Math.min(2, window.devicePixelRatio || 1);

const C2 = window.C2;
const { el, icon, switchRow, selectRow } = C2.ui;
const CFG = C2.mapConfig;
// the options' keys (the storage each is kept in and their defaults: defaults.js KEYS / DEFAULTS.display)
const PROPS_KEY = KEYS.props[1], KILLFEED_KEY = KEYS.killfeed[1], FX_KEY = KEYS.fx[1], PLAYERS_KEY = KEYS.players[1];
const SHADOWS_KEY = KEYS.shadows[1], VIEWMODEL_KEY = KEYS.viewmodel[1];                       // (localStorage)
const HEAD_ICONS_KEY = KEYS.headIcons[1], TRACERS_KEY = KEYS.tracers[1], ENEMY_NAMES_KEY = KEYS.enemyNames[1], ITEMS_KEY = KEYS.items[1];
const CASINGS_KEY = KEYS.casings[1], VIEW_LINES_KEY = KEYS.viewLines[1], RINGS_KEY = KEYS.rings[1], SHAKE_KEY = KEYS.shake[1];   // (sessionStorage)
// the first-person eye's way onto a mounted MG's tag_player and back: at most TURRET_BLEND_SPEED units per ms (about a
// sprint), TURRET_BLEND_MS .. TURRET_BLEND_MAX_MS long (the game snaps; the server moves the player onto the spot - and
// off it - in one snapshot, up to 60 units)
const TURRET_BLEND_MS = 150, TURRET_BLEND_MAX_MS = 400, TURRET_BLEND_SPEED = 0.25;
const GUN_SHAKE_FADE = 60;          // ms: a mounted MG's fire shake fades in / out (gunShakeAt)
const MODE_HELP = { free: 'Free camera · drag: look · W A S D: move · R / F: up / down · Shift: fast · wheel: speed · C: POV',
  follow: 'Follow · travels with the selected player · drag: turn around them · wheel: distance · C: Free',
  fp: 'POV · the eyes of the selected player (their real view angles), else the demo\'s own view · C: Follow' };
const stored = key => { try { return localStorage.getItem(key); } catch (err) { return null; } };
const store = (key, v) => { try { localStorage.setItem(key, v); } catch (err) { /* not stored */ } };
// X-Ray: remembered for the browser session only (the user's choice): 'off' / 'player' / 'names'
const XRAY_KEY = KEYS.xray[1];
const sessionGet = key => { try { return sessionStorage.getItem(key); } catch (err) { return null; } };
const sessionSet = (key, v) => { try { sessionStorage.setItem(key, v); } catch (err) { /* not stored */ } };
// the game's HUD in first person (hud.js): per part 'on' / 'off', remembered for the browser session (HUD_KEY + part)
const HUD_TITLES = {
  compass: "The game's compass: turning with the view, the teammates, the objectives (bomb sites), enemies only while they fire",
  score: 'The team score as the server shows it (stock game or zPAM), updated live',
  killfeed: "The game's kill messages above the compass (killer, weapon icon, victim in the team colours) and \"You killed\" / \"Killed by\" - also while the player is dead, as in the game. On, it switches the viewer's kill feed (Display) off",
  ammo: 'Clip and reserve ammo, red when low, and the weapon name after a switch (recording player only)',
  grenades: 'Frag and smoke grenades with their icons and counts (recording player only)',
  server: "The rest the server shows: zPAM's players left and info texts, timers, the game messages (recording player)",
  lowHealth: 'The red screen edges when the health is low, pulsing after a hit (recording player only)',
  health: "The health bar, for 2 s after a hit (the game's cg_drawHealth - off in the game; recording player only)",
  damage: 'Where the damage came from (arrows around the centre, 2 s) and the short red flash of a hit (recording player only)',
  hitmarker: "The hit marker in the centre when the player hits someone, as the server's script draws it - zPAM: yellowish for a hit, white and larger for a kill, red for a teammate, a second mark for two at once (recording player only)",
  stance: "The stance icon after a stance change and \"Prone Blocked\" (recording player only; zPAM's HUD has no stance icon)",
  hints: 'The use hints (plant / defuse the bomb, pick up a weapon) and the mantle hint, with the default keys (recording player only)',
  matchinfo: "zPAM's match info at the top (teams, round, match time) as the recording player had it"
};

/** the map's files fetched while the demo is still parsed (main.js, as soon as the parser read the map's name):
 *  the world, its objects, light grid, collision and sky, the characters - what the view's load() asks for first.
 *  Each loader takes its response over (data.js prefetch); the textures follow when the world is built. */
export async function prefetch3d(map) {
  dropAhead();
  takeLists();
  const name = await resolveMap(map).catch(() => null);
  if (!name) return;
  const dir = 'maps3d/' + name + '/', C = 'maps3d/_characters/';
  const json = url => prefetch(url, { json: true });
  json(dir + 'world.json').then(i => {
    if (!i) return;
    prefetch(dir + i.file);
    if (i.lightGrid) prefetch(dir + i.lightGrid.file);
    if (i.collision) prefetch(dir + i.collision.file);
  });
  prefetch(dir + 'entities.json');
  json(dir + 'props.json').then(i => { if (i && i.byteLength && i.file) prefetch(dir + i.file); });
  for (const k of ['models.json', 'anims.json']) json(C + k).then(i => { if (i && i.file) prefetch(C + i.file); });
}

const IDLE_MS = 8;             // (prepareIdle: the longest piece of work at a time)

export class View3D {
  constructor(replay, container) {
    this.key = '3d';
    this.R = replay;
    this.M = replay.match;
    this.visible = false;
    this.t = replay.pb.t;
    this.stage = el('div', { class: 'view-stage view3d' });
    this.stage.hidden = true;
    container.append(this.stage);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: true });   // (stencil: X-Ray)
    // (three.js reads every new shader program's info logs to report errors; the read waits for the program's link
    // - 1.2 s (Chrome) / 1.5 s (Firefox) of a map's load on the main thread, PLAN.md step 96. Only with ?debug or
    // ?shadercheck - the browser suites run with it)
    const q = new URLSearchParams(location.search);
    this.renderer.debug.checkShaderErrors = q.has('debug') || q.has('shadercheck');
    // (the game's DXT textures go to the GPU as they are where it takes them - mapLoader.js loadDds)
    setCompressedSupport(!!this.renderer.extensions.get('WEBGL_compressed_texture_s3tc'));
    this.renderer.setPixelRatio(pixelRatio());
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;    // gamma-space colours, as the game
    this.stage.append(this.renderer.domElement);
    this.labels = el('div', { class: 'label-layer' });
    this.stage.append(this.labels);
    this.info = new InfoHint(this.stage, 'Map and data details');
    this.hint = this.info.box;
    // the load's steps (main.js, loadSteps.js): this view reports its own - the hint on the view only without them
    this.step = k => { const T = this.R.loadTrack; return T && T.has(k) ? T : null; };
    if (this.step('code3d')) this.step('code3d').end('code3d');
    this.info.set('Loading the 3D map …', { open: !this.step('world') });
    // the map's downloads, stopped when another demo opens (destroy); the parts that did not load (notLoaded)
    this.downloads = new AbortController();
    startTextures(this.downloads.signal);
    this.missing = new Map();
    this.camHint = el('div', { class: 'cam-hint', hidden: true });
    this.stage.append(this.camHint);
    // sound wanted but the browser holds it back (no interaction yet, e.g. ?demo=): a click anywhere starts it
    this.soundHint = el('button', { class: 'sound-hint', hidden: true, title: 'The browser starts sound only after a click' }, icon('sound', 's'), 'Click to enable sound');
    this.stage.append(this.soundHint);

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0b0c);
    this.camera = new THREE.PerspectiveCamera(FREE_FOV, 1, 4, 80000);
    // the world is lit by its lightmaps; these lights only shade the players, props and lightmap-less parts
    this.hemi = new THREE.HemisphereLight(0xdde6f0, 0x3a3328, 1.7);
    this.hemi.position.set(0, 0, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.3);
    this.sun.position.set(-0.4, -0.5, 1);
    scene.add(this.hemi, this.sun);
    // (the lights on the shadow passes' layers too: three.js gathers the lights a camera sees - without them the
    // passes' light setup would differ from the frame's, and every lit material would rebuild its program
    // parameters twice a frame)
    for (const l of [this.hemi, this.sun]) { l.layers.enable(COOKIE_LAYER); l.layers.enable(WORLD_LAYER); }
    this.characters = new CharacterLibrary();
    this.actors = new Actors(scene, this.labels, this.M, this.characters);
    this.actors.turretMuzzle = cl => { const tu = this.turretOf(cl, this.t || 0, this.M.sampleAt(cl, this.t || 0)); return tu && tu.on ? this.turretMuzzle(tu) : null; };
    // (the gunner's pose: the gun's aim relative to its stand - while the use fades out too: the demo's legs still
    // hold the gunner blend for a sample or two after leaving, and without the gun's aim it fell to the stance pose)
    this.actors.turretAim = (cl, t, s) => this.turretOf(cl, t, s);
    this.actors.onLoaded = () => { this.R.invalidate(); this.needsRender = true; this.compileAhead(); if (this.actors.failed) this.playersFailed(); this.prepareIdle(); };
    this.effects = new Effects(scene, this.labels, this.M);
    // the game's particle effects (fx.js): explosions, smoke, impacts, muzzle flashes
    this.fx = new FxPlayer(scene, this.M);
    // the bullet tracers (tracers.js), with the game effects
    this.tracers = new Tracers(scene, this.M);
    // the effects' model particles (shell casings, the burnt smoke grenade, debris) and the grenades in flight /
    // dropped weapons (items.js): the game's models, from the character library
    this.fx.modelBatches = new ModelBatches(scene, this.characters);
    this.items = new WorldItems(scene, this.M, this.characters);
    this.fx.brassOf = (cl, ts, t) => {
      // just fired: the gun as drawn now (the first-person view model, else the world model); later (a seek) as held then
      if (t - ts <= 120) {
        const m = cl === this.fpClient && this.viewmodel.shown ? this.viewmodel.brass(this.camera) : null;
        if (m) return frameOf(m);
        const b = this.actors.brass(cl);
        if (b) return b;
      }
      return this.actors.brassAt(cl, ts);
    };
    // the players' head icons and talk balloons (sprites.js)
    this.sprites = new PlayerSprites(scene, this.M);
    // the first-person weapon (viewmodel.js), its crosshair and scope
    this.viewmodel = new ViewModel();
    this.viewmodel.setMatch(this.M, k => (this.characters.animsInfo ? this.characters.animsInfo.table[k] || '' : null));
    this.viewmodel.onLoaded = () => { this.needsRender = true; };
    this.viewmodel.onCompile = () => this.compileAhead();
    this.viewmodel.crosshair = true;              // (always in first person)
    // the game's HUD (hud.js): a canvas over the view, drawn after each first-person frame
    this.hud = new Hud();
    this.hud.after = () => texturesIn();                     // (its 400 images after the map's textures)
    this.hud.setMatch(this.M);
    this.hudCanvas = el('canvas', { class: 'hud-layer' });
    this.stage.append(this.hudCanvas);
    this.hudInsets = null; this.hudInsetsAt = 0;
    this.fx.muzzleOf = (cl, ts, t, turret) => {
      // a mounted MG's shot (DemoData.turretShots): the turret weapon's flash at the gun's tag_flash
      if (turret) {
        const tu = this.turretOf(cl, ts, this.M.sampleAt(cl, ts));
        const mz = tu && tu.on ? this.turretMuzzle(tu) : null;
        return mz ? Object.assign(mz, { weapon: tu.weapon }) : null;
      }
      // the first-person player's shot: the view flash at the view model's muzzle
      if (cl === this.fpClient && this.viewmodel.shown) {
        const mz = this.viewmodel.muzzle(this.camera), st = this.viewmodel.state;
        return mz ? Object.assign(mz, { weapon: st.weapon, flash: st.entry.strings.viewFlashEffect || null, view: true }) : null;
      }
      const s = this.M.sampleAt(cl, t);
      const mz = s && s.age <= CFG.STALE_MS ? this.actors.muzzle(cl) : null;
      return mz ? Object.assign(mz, { weapon: this.M.weaponName(s.weapon, t) }) : null;
    };
    this.killfeed = new C2.killfeed.Overlay(this.stage, replay.app, this.M.d);
    // the players' and corpses' shadows (shadows.js, CoD2's shadow cookies); ?shadows=off
    this.shadows = new CookieShadows();
    this.needsRender = true;
    // a texture arrived: the frame anew, and once the burst is over the players drawn anew (paused too: they change
    // to the grid lighting once all their textures are there)
    this.onArrive = textureArrivals.onArrive = () => {
      this.needsRender = true;
      if (this.texBase) this.texProgress();
      if (!this.redrawTimer) this.redrawTimer = setTimeout(() => { this.redrawTimer = null; if (this.visible) this.R.invalidate(); }, 100);
    };
    // (a decoded texture on the GPU as it arrives - its ImageBitmap closed then: mapLoader.js loadTexture)
    this.onTextureFail = textureArrivals.onFail = again => {
      const list = (this.missing.get('textures') || { list: [] }).list;
      list.push(again);
      this.notLoaded('textures', list.length === 1 ? 'a texture' : list.length + ' textures', () => { for (const f of list) f(); }, { list });
    };
    this.uploadTexture = textureArrivals.upload = t => { try { this.renderer.initTexture(t); } catch (err) { /* uploaded at its first draw */ } };
    // a lost WebGL context: no frames until it is back and the released textures are decoded again (mapLoader.js)
    const cv = this.renderer.domElement;
    this.onContextLost = () => { this.contextHold = true; };
    this.onContextRestored = () => {
      this.xray.reset();
      reloadTextures().finally(() => { this.contextHold = false; this.shadows.invalidate(); this.R.invalidate(); this.needsRender = true; });
    };
    cv.addEventListener('webglcontextlost', this.onContextLost);
    cv.addEventListener('webglcontextrestored', this.onContextRestored);
    this.cams = new Cameras(this.camera, this.renderer.domElement, () => { this.needsRender = true; });
    this.buildToolbar();
    this.setKillfeed(false);                      // (decided with the HUD parts below: the two kill feeds are exclusive)
    // the camera of both views (replay.js camMode: the remembered choice, else POV - first person without a selected player is the
    // demo's own view, the recorder's eyes or whom he spectated; a demo without a POV starts free)
    this.setMode(this.R.camMode);
    this.xray = new XRay(this.renderer);
    // the Display and Camera sections' options: the remembered choices, else the defaults (defaults.js)
    this.applyOptions();

    // click a player to select them (not after a drag)
    let down = null;
    this.renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
    this.renderer.domElement.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const r = this.renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      const cl = this.actors.pick(ray);
      if (cl != null) this.R.setFocus(cl);
    });
    // ?debug: the surface picker (debugPick.js, loaded only then)
    if (new URLSearchParams(location.search).has('debug')) import('./debugPick.js').then(m => m.attachDebugPick(this));
    this.offFocus = replay.on(what => { if (what === 'focus') this.syncPlayerSelect(); else if (what === 'teams') this.fillPlayerSelect(); });
    this.resizeObs = new ResizeObserver(() => this.resize());      // (disconnected by destroy)
    this.resizeObs.observe(this.stage);
    this.loop = this.loop.bind(this);
    this.last = null;
    this.parts = [];                        // (what loads beside the map: the light, the sky - the video export waits for it)
    this.loaded = this.load();
  }

  /* ---------- map ---------- */
  async load(again = false) {
    const M = this.M, map = M.d.meta.map;
    if (this.step('world')) this.step('world').start('world');
    this.texBase = { ...textureCount };                      // (the Textures step: the map's own, asked from here on)
    let name = null, noList = null;
    takeLists();
    try { name = await resolveMap(map); } catch (err) { noList = err; }
    // (closed meanwhile - another demo was opened while this one's map loaded: nothing more is fetched or built for it)
    if (this.destroyed) return;
    setMaxAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
    if (name) {
      try {
        const w = await loadWorld(name, { signal: this.downloads.signal, onProgress: f => {
          const T = this.step('world');
          this.info.set('Loading the 3D map ' + name + ' … ' + Math.round(f * 100) + ' %', { open: !T });
          if (T) T.progress('world', f, Math.round(f * 100) + ' %');
        } });
        if (this.destroyed) return;
        this.world = w;
        if (this.step('world')) this.step('world').end('world');
        // (the steps after the geometry run side by side: each from here)
        for (const k of ['textures', 'props', 'light', 'frame']) if (this.step(k)) this.step(k).start(k);
        this.texProgress();
        this.drawnWorld = null;                               // (its first frame waits only for the world's own compile: renderFrame)
        // the entities the game type deletes, the bomb sites' exploders (gameObjects.js)
        const keep = gameObjectFilter(M.d.meta.gametype), ran = precachedRule(M.d.meta);
        this.exploders = new Exploders();
        this.scripted = new ScriptedParts(M.d.meta);            // (the map script's parts: the aim trainer, posters)
        for (const m of w.mesh.material) {
          const g = m.userData.group;
          if (!g) continue;
          if (!keep(g.gameobject)) m.visible = false;
          else if (g.scripted) this.scripted.add(g.scripted, v => { m.visible = v; });
          // (an exploder only a level script links - ifModel - on a server that did not run it: the destroyed
          // version stays hidden, the intact one as it is)
          else if (g.exploder && !ran(g.exploder.ifModel)) { if (g.exploder.show) m.visible = false; }
          else if (g.exploder) this.exploders.add(g.exploder.site, g.exploder.show, v => { m.visible = v; });
        }
        this.scripted.set(C2.rounds.phaseAt(M.d.phases, this.t || 0));
        this.scene.add(w.group);
        if (new URLSearchParams(location.search).get('cull') !== 'off') cullWorldGroups(this.scene, w.mesh);   // (?cull=off: the whole world drawn)
        this.shadows.invalidate();
        this.scene.background = new THREE.Color(0x8ea2b4);
        this.loadSky(w, name);
        // the fog of the map's script (setExpFog / setCullFog, world.json; none on the competitive versions);
        // data exported before it: a light haze far out as before
        const b = w.info.bounds;
        const span = b ? Math.max(b.maxs[0] - b.mins[0], b.maxs[1] - b.mins[1]) : 8000;
        this.scene.fog = 'fog' in w.info ? gameFog(w.info.fog) : new THREE.Fog(0x8ea2b4, span * 1.2, span * 4);
        // the sun of the map (worldspawn "sundirection": pitch yaw roll towards the sun)
        const sun = w.info.sun || {};
        if (sun.direction) {
          const [p, y] = sun.direction.map(a => a * Math.PI / 180);
          this.sun.position.set(Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p));   // towards the sun
        }
        if (sun.color) this.sun.color.setRGB(...sun.color);
        this.effects.setSites(w.sites || []);
        const first = this.compileAhead();
        this.worldCompile = first ? { world: w, done: false } : null;
        if (this.step('shaders')) this.step('shaders').start('shaders');
        if (first) { const wc = this.worldCompile; first.finally(() => { wc.done = true; this.needsRender = true; if (this.step('shaders')) this.step('shaders').end('shaders'); }); }
        // (without parallel compiling - Firefox here - the programs are built at their first draw: the First frame step)
        else if (this.step('shaders')) this.step('shaders').end('shaders', 'at first draw');
        // the intermission camera and hurt triggers (Layers panel)
        if (this.mapMarks) this.mapMarks.dispose();
        this.mapMarks = new MapMarks(this.scene, w.entities);
        try { this.fx.probe = this.actors.probe = new LightProbe(w, w.lightScale); } catch (err) { console.warn('light probe:', err); }
        // the models' light: the map's light grid (lightGrid.js), when exported
        this.loadLight(w, name);
        // the map's static models (misc_model): props.js, when exported
        await this.loadProps(w, name);
        if (this.destroyed) return;
        // (the map's and the props' textures asked for: the step ends when none is on its way any more)
        texturesIn(60000).then(() => { if (this.step('textures')) { this.texProgress(); this.step('textures').end('textures'); } });
        this.mapName = name;
        this.updateHint();
        // the game's sounds (sound.js; ?sound=off: none) - the property is `sounds`; the 3D video export
        // reads it as `view.sound` and renders the range's sound offline (sound.js render)
        if (new URLSearchParams(location.search).get('sound') !== 'off') {
          SoundSystem.load(name).then(snd => {
            if (!snd || this.world !== w || this.destroyed) return;
            this.sounds = snd;
            snd.preloadAfter = () => texturesIn();
            snd.setDemo(this.M);
            snd.setVolume(this.soundVolume);
            this.soundRows.hidden = false;
            if (this.soundWanted && this.visible) this.setSound(true);
          }).catch(err => console.warn('sounds not loaded:', err));
        }
      } catch (err) {
        if (this.destroyed) return;
        console.error(err);
        this.fallback('The 3D map data for ' + name + ' could not be loaded (' + err.message + ').');
        if (err.status !== 404) this.notLoaded('map', 'the 3D map', () => this.loadAgain());
      }
    } else if (noList) {
      this.fallback('The list of the 3D maps could not be loaded (' + noList.message + ').');
      this.notLoaded('map', 'the 3D map', () => this.loadAgain());
    } else {
      // (for visitors; the developer's hint goes to the console)
      this.fallback('This site has no 3D data for ' + (map || 'this map') + '.');
      console.info('No maps3d/ data for "' + map + '": export it with cod2-assets: scripts/export_viewer.py --only maps (README).');
    }
    this.needsRender = true;
    this.R.invalidate();
    if (again) return;                                       // (the camera stays where it is)
    // start the camera over the area the players used
    const b = M.bbox;
    if (b) this.cams.frame({ mins: [b.minX, b.minY, M.zRange[0]], maxs: [b.maxX, b.maxY, M.zRange[1]] });
    // deep link ?cam=x,y,z,yaw,pitch: a free camera there (yaw / pitch in degrees)
    const cam = (new URLSearchParams(location.search).get('cam') || '').split(',').map(Number);
    if (cam.length === 5 && cam.every(Number.isFinite)) {
      this.cams.place(...cam);
      if (this.R.camMode !== 'free') { this.R.camMode = 'free'; this.R.syncToggles(); }
      this.camHint.textContent = MODE_HELP.free;
      fadeHint(this.camHint);
    }
    this.needsRender = true;
  }
  /** "Try again" for the map: the stand-in ground goes, the load runs anew */
  loadAgain() {
    if (this.ground) { this.scene.remove(this.ground); this.ground.traverse(o => { if (o.geometry) { o.geometry.dispose(); o.material.dispose(); } }); this.ground = null; }
    this.fellBack = false;
    this.loaded = this.load(true);
  }
  loadSky(w, name) {
    if (w.info.sky) this.parts[0] = Sky.load('maps3d/' + name + '/', w.info.sky, this.downloads.signal).then(sky => {
      if (!sky) return;
      if (this.world !== w || this.destroyed) { sky.dispose(); return; }
      this.sky = sky; this.scene.add(sky.mesh); this.needsRender = true;
    }).catch(err => { if (this.destroyed) return; console.warn('sky not loaded:', err); this.notLoaded('sky', 'the sky', () => this.loadSky(w, name)); });
  }
  /** the light grid (lightGrid.js), when exported */
  loadLight(w, name) {
    this.parts[1] = LightGrid.load('maps3d/' + name + '/', w.info, this.downloads.signal).then(g => {
      if (this.step('light')) this.step('light').end('light', g ? '' : 'none');
      if (!g || this.world !== w || this.destroyed) return;
      g.apply();
      this.actors.grid = g;
      this.viewmodel.setGrid(g);
      this.fx.modelBatches.setGrid(g);
      this.items.setGrid(g);
      if (this.props) this.props.applyGrid(g);
      this.compileAhead();
      this.R.invalidate(); this.needsRender = true;
    }).catch(err => {
      if (this.destroyed) return;
      console.warn('light grid not loaded:', err);
      if (this.step('light')) this.step('light').end('light', 'not loaded');
      this.notLoaded('light', 'the light on players and objects', () => this.loadLight(w, name));
    });
  }
  /** the map's static models (props.js), when exported */
  async loadProps(w, name) {
    const M = this.M;
    try {
      const props = await Props.load('maps3d/' + name + '/', { gametype: M.d.meta.gametype, meta: M.d.meta, signal: this.downloads.signal });
      if (this.destroyed) return;
      this.props = props;
      if (props && this.world === w) {
        for (const p of props.exploderParts) this.exploders.add(p.site, p.show, p.apply);
        // the mounted MGs' aim from the demo (DemoData.turrets), matched to the placements by their origin
        this.turretAims = [];
        for (const r of M.d.turrets || []) {
          const p = props.turrets.find(q => Math.hypot(q.origin[0] - r.x, q.origin[1] - r.y, q.origin[2] - r.z) < 4);
          if (p) this.turretAims.push({ track: r, prop: p, pitch: null, yaw: null });
        }
        this.turretByTrack = new Map(this.turretAims.map(a => [a.track, a]));
        if (this.t != null) this.aimTurrets(this.t);
        this.scene.add(props.group);
        this.shadows.invalidate();
        if (this.actors.grid) props.applyGrid(this.actors.grid);
        this.propsSel.value = props.setMode(displayValue('props'));
        this.propsRow.hidden = false;
        this.compileAhead();
        this.needsRender = true;
        if (this.mapName) this.updateHint();               // (loaded at a second try)
      }
      if (this.step('props')) this.step('props').end('props', props ? '' : 'none');
    } catch (err) {
      if (this.destroyed) return;
      console.warn('props not loaded:', err);
      if (this.step('props')) this.step('props').end('props', 'not loaded');
      this.notLoaded('props', "the map's objects", () => this.loadProps(w, name));
    }
  }
  /** the players' poses for the seeks to come (controllers.js: checkpoints), a few ms at a time while the browser is idle */
  prepareIdle() {
    if (this.idle || this.posesReady || !this.visible || !this.actors.libReady || !window.requestIdleCallback) return;
    this.idle = requestIdleCallback(dl => {
      this.idle = 0;
      if (this.destroyed || !this.visible) return;             // (show() goes on)
      const t0 = performance.now();
      this.posesReady = this.actors.controllers.prepare(() => dl.timeRemaining() > 2 && performance.now() - t0 < IDLE_MS);
      this.prepareIdle();
    });
  }
  /** the player models did not load: the capsules stay */
  playersFailed() {
    const err = this.characters.error, none = err && err.status === 404;
    this.playersSel.parentNode.title = none ? 'The player models are not exported (cod2-assets: scripts/export_viewer.py --only characters)' : 'The player models could not be loaded';
    if (!none) this.notLoaded('players', 'the player models', () => { this.characters.ready = null; this.playersSel.parentNode.title = ''; this.actors.setMode('models'); });
  }

  /* ---------- what did not load ---------- */
  /** a part that did not load after its retries: one message over the view names them all, "Try again" asks for each again */
  notLoaded(key, label, again, more = {}) {
    if (this.destroyed) return;
    this.missing.set(key, { label, again, ...more });
    if (!this.missingTimer) this.missingTimer = setTimeout(() => { this.missingTimer = 0; this.showMissing(); }, 500);
  }
  showMissing() {
    if (this.missingToast) this.missingToast.remove();
    this.missingToast = null;
    if (this.destroyed || !this.missing.size) return;
    const names = [...this.missing.values()].map(m => m.label), last = names.pop();
    const again = () => {
      const list = [...this.missing.values()];
      this.missing.clear();
      this.showMissing();
      for (const m of list) m.again();
    };
    this.missingToast = this.R.app.toast(el('span', null, 'Not loaded, the download was interrupted: ' + (names.length ? names.join(', ') + ' and ' : '') + last + '. ',
      el('button', { class: 'link-btn', type: 'button', onclick: again }, 'Try again')), 0, 'banner-warn not-loaded');
  }

  /** the Textures step: arrived of asked since the world came */
  texProgress() {
    const T = this.step('textures'), b = this.texBase;
    if (!T || !b || !this.world) return;
    const asked = textureCount.asked - b.asked, got = textureCount.arrived - b.arrived;
    T.progress('textures', asked ? got / asked : 0, asked ? got + ' of ' + asked : '');
  }

  fallback(text) {
    this.fellBack = true;
    const T = this.R.loadTrack;
    if (T) T.skip(['world', 'shaders', 'textures', 'props', 'light'], 'no 3D data');
    const g = groundPlane(this.M);
    this.ground = g.group;
    this.scene.add(g.group);
    this.scene.background = new THREE.Color(0x4a4d55);       // (a dull sky: the players and the grid stand out)
    this.info.set(text + ' Showing a grid as the ground.', { warn: true });
  }

  /* ---------- options: the Camera and Display sections of the sidebar (main.js: panels) ---------- */
  buildToolbar() {
    const playerSel = el('select', { onchange: e => { const v = e.target.value; if (v === '') { if (this.R.focus != null) this.R.setFocus(this.R.focus); } else if (Number(v) !== this.R.focus) this.R.setFocus(Number(v)); } });
    this.playerSel = playerSel;
    this.fillPlayerSelect();
    this.propsSel = el('select', { onchange: e => this.setPropsMode(e.target.value, true) },
      el('option', { value: 'high' }, 'Models'), el('option', { value: 'boxes' }, 'Boxes'), el('option', { value: 'off' }, 'Off'));
    this.propsRow = selectRow('Props', this.propsSel, 'Static models (misc_model props): the real models, see-through boxes of their bounds, or none');
    this.propsRow.hidden = true;
    this.playersSel = el('select', { onchange: e => this.setPlayersMode(e.target.value, true) },
      el('option', { value: 'simple' }, 'Simple'), el('option', { value: 'models' }, 'Models'));
    this.xraySel = el('select', { onchange: e => this.setXray(e.target.value, true) }, ...XRAY_MODES.map(([v, label]) => el('option', { value: v }, label)));
    this.fxSel = el('select', { onchange: e => this.setFxMode(e.target.value, true) },
      el('option', { value: 'game' }, 'Game'), el('option', { value: 'simple' }, 'Simple'));
    // sound: on at 20 % unless the user changed it (audio.js: remembered; started by the loading click)
    this.soundWanted = soundWanted();
    this.soundVolume = soundVolume();
    this.soundBtn = el('input', { type: 'checkbox', onchange: e => this.setSound(e.target.checked, true) });
    this.soundBtn.checked = this.soundWanted;
    this.soundNote = el('span');
    this.soundVol = el('input', { type: 'range', class: 'range', min: '0', max: '1', step: '0.05', value: String(this.soundVolume), title: 'Volume',
      oninput: e => { this.soundVolume = Number(e.target.value); if (this.sounds) this.sounds.setVolume(this.soundVolume); store(SOUND_KEY + '.volume', String(this.soundVolume)); } });
    this.soundRows = el('div', { class: 'grp', hidden: true }, el('h4', null, 'Sound'),
      switchRow('Game sounds', this.soundBtn, { title: 'The game\'s sounds with the replay: shots, footsteps, impacts, explosions, the announcer (heard at the camera)', small: this.soundNote }),
      el('label', { class: 'sw' }, el('span', { class: 'sw-l' }, 'Volume'), this.soundVol));
    // the browser holds the sound back until the page is used: a click, a key or a touch starts it (a touch counts from its
    // end: pointerup / touchend) - cod4-demo's
    const arm = () => { const S = this.sounds; if (this.soundWanted && S && this.visible && !(S.enabled && S.ctx && S.ctx.state === 'running')) this.setSound(true); };
    const ARM_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'touchend'];
    for (const ev of ARM_EVENTS) window.addEventListener(ev, arm, { capture: true });
    this.soundHint.addEventListener('click', arm);
    this.offArm = () => { for (const ev of ARM_EVENTS) window.removeEventListener(ev, arm, { capture: true }); };
    this.killfeedBox = el('input', { type: 'checkbox', onchange: e => this.setKillfeed(e.target.checked, true) });
    this.headIconsBox = el('input', { type: 'checkbox', onchange: e => this.setHeadIcons(e.target.checked, true) });
    this.tracersBox = el('input', { type: 'checkbox', onchange: e => this.setTracers(e.target.checked, true) });
    this.enemyNamesBox = el('input', { type: 'checkbox', onchange: e => this.setEnemyNames(e.target.checked, true) });
    this.itemsBox = el('input', { type: 'checkbox', onchange: e => this.setItems(e.target.checked, true) });
    this.casingsBox = el('input', { type: 'checkbox', onchange: e => this.setCasings(e.target.checked, true) });
    this.viewLinesBox = el('input', { type: 'checkbox', onchange: e => this.setViewLines(e.target.checked, true) });
    this.ringsBox = el('input', { type: 'checkbox', onchange: e => this.setRings(e.target.checked, true) });
    this.shakeBox = el('input', { type: 'checkbox', onchange: e => this.setShake(e.target.checked, true) });
    this.shadowsBox = el('input', { type: 'checkbox', onchange: e => this.setShadows(e.target.checked, true) });
    this.viewmodelBox = el('input', { type: 'checkbox', onchange: e => this.setViewModel(e.target.checked, true) });
    this.hudBoxes = {};
    for (const [k] of HUD_PARTS) this.hudBoxes[k] = el('input', { type: 'checkbox', onchange: e => this.setHudPart(k, e.target.checked, true) });
    this.panels = [
      { key: 'camera', title: 'Camera', hint: 'Cam button / C', icon: 'camera', node: el('div', { class: 'pop-body' },
        el('div', { class: 'grp' },
          selectRow('Player', playerSel, 'Selected player (POV / Follow); also click a player in the view or the team panel'),
          el('button', { class: 'tb wide', title: 'The free camera back over the players\' area', onclick: () => this.resetView() }, icon('reset', 's'), 'Reset free camera')),
        el('div', { class: 'grp' }, el('h4', null, 'First person'),
          switchRow('Camera shake', this.shakeBox, { title: "The game's camera shake: near an earthquake of the scripts (the bomb's explosion) and on a mounted MG42 while it fires" }),
          switchRow('Weapon', this.viewmodelBox, { title: "The weapon in the player's hands, with the game's own view animations; aiming down the sights zooms as in the game (exact for the recording player, approximated for the others). The game's crosshair is always shown" })),
        el('div', { class: 'grp' }, el('h4', null, 'First person HUD'),
          ...HUD_PARTS.map(([k, label]) => switchRow(label, this.hudBoxes[k], { title: HUD_TITLES[k] })))) },
      { key: 'display', title: 'Display', hint: '3D only', icon: 'sliders', node: el('div', { class: 'pop-body' },
        el('div', { class: 'grp' },
          selectRow('Players', this.playersSel, 'Player display: capsules, or the real character models (body, head and helmet from the demo, animated with the game\'s animations the demo sends)'),
          selectRow('X-Ray', this.xraySel, 'Living players behind walls and props as a silhouette in the team colour (key X); "Players + names" also shows every name, with a badge when the player is out of sight'),
          this.propsRow,
          switchRow('View lines', this.viewLinesBox, { title: "A thin line in the team colour from each player's eyes along their view direction (with the real pitch)" }),
          switchRow('Player rings', this.ringsBox, { title: 'A ring in the team colour on the ground under each player model (the selected player keeps their own orange ring)' }),
          switchRow('Enemy names', this.enemyNamesBox, { title: "The names over the enemies of the player you watch (first person) or select - the game never shows them (only a teammate's name under the crosshair); teammates' names follow Layers, Names. X-Ray Players + names shows every name" }),
          switchRow('Kill feed', this.killfeedBox, { title: 'The kills and bomb plants / defuses of the last ' + CFG.EXPORT.KILLFEED_MS / 1000 + ' s over the view, with the weapon icons, in every camera. On, it switches the game\'s kill feed (Camera, First person HUD) off' }),
          switchRow('Grenades and dropped weapons', this.itemsBox, { title: "The grenades in flight (their own model, spinning as the demo has it) and the weapons on the ground (a dying player drops his gun and a grenade), where the demo's entities have them" }),
          switchRow('Shell casings', this.casingsBox, { title: "The cases each shot ejects (bolt-action rifles and the shotgun: when the bolt is worked), the game's shell eject effect at the gun's ejection port; as in the game only near the camera (rifles 100 units, pistols 250)" }),
          switchRow('Bullet tracers', this.tracersBox, { title: "The game's bullet tracers as the server set them (cg_tracer*: zPAM gives every bullet one, 1000 units long at 20000 units/s; else 40 %, 160 units at 4500 units/s): a short streak flying from the muzzle, gone at the impact" }),
          selectRow('Effects', this.fxSel, 'Explosions, smoke grenades, bullet impacts and muzzle flashes: the game\'s own particle effects, or simple markers'),
          switchRow('Head icons', this.headIconsBox, { title: "The game's icons over the players' heads: the team icon the server gives them, the talk balloon while a teammate talks (voice chat), the connection-problem icon. In first person as that player sees them (teammates only), in the other cameras all" }),
          switchRow('Shadows', this.shadowsBox, { title: 'Soft shadows of the players and corpses on the ground, along the sun (as the game\'s character shadows; the world\'s own shadows are in its lightmaps)' })),
        this.soundRows,
        el('button', { class: 'tb wide', title: 'Every Display and Camera choice, the sound, the FPS counter and the camera back to the defaults', onclick: () => this.resetDefaults() }, icon('reset', 's'), 'Reset to defaults')) }
    ];
  }
  fillPlayerSelect() {
    const d = this.M.d, sel = this.playerSel;
    sel.textContent = '';
    sel.append(el('option', { value: '' }, '— POV / followed —'));
    for (const t of d.teams) {
      const ps = d.players.filter(p => p.team === t.key && d.positions[p.client]);
      if (!ps.length) continue;
      const g = el('optgroup', { label: this.R.app.teamName(t.key) });
      for (const p of ps) g.append(el('option', { value: String(p.client) }, p.cleanName));
      sel.append(g);
    }
    this.syncPlayerSelect();
  }
  syncPlayerSelect() { this.playerSel.value = this.R.focus != null ? String(this.R.focus) : ''; this.needsRender = true; }

  /** the camera: 'fp' (POV) / 'follow' / 'free' - the one camera state of both views is the Replay's (replay.js setCamMode,
   *  the Cam button and C), which this follows; user: the viewer's own choice (remembered) */
  setMode(mode, user = false) {
    this.cams.setMode(mode);
    if (this.R.camMode !== mode) { this.R.camMode = mode; this.R.syncToggles(); }
    this.R.invalidate();
    if (user) store(CAM_KEY, mode);
    this.camHint.textContent = MODE_HELP[mode];
    this.camHint.hidden = false;
    fadeHint(this.camHint);
    this.needsRender = true;
  }
  /** the Display and Camera sections' options from their remembered choices, else the defaults (defaults.js) - at the start
   *  and after "Reset to defaults". The kill feed: the game's (the HUD part, remembered for the session) or the viewer's
   *  overlay (Display, remembered) - never both. The overlay remembered on: the game's defaults to off (it was switched off
   *  with it, in an earlier session); both remembered on: the game's wins (the overlay stored off) */
  applyOptions() {
    this.setHeadIcons(displayValue('headIcons'));
    this.setTracers(displayValue('tracers'));
    this.setEnemyNames(displayValue('enemyNames'));
    this.setItems(displayValue('items'));
    this.setCasings(displayValue('casings'));
    this.setViewLines(displayValue('viewLines'));
    this.setRings(displayValue('rings'));
    this.setShake(displayValue('shake'));
    this.setPlayersMode(displayValue('players') === 'simple' ? 'simple' : 'models');
    this.setFxMode(displayValue('fx') === 'simple' ? 'simple' : 'game');
    this.setShadows(new URLSearchParams(location.search).get('shadows') !== 'off' && displayValue('shadows'));
    this.setViewModel(displayValue('viewmodel'));
    const overlay = displayValue('killfeed');
    for (const [k, , def] of HUD_PARTS) { const v = sessionGet(HUD_KEY + k); this.setHudPart(k, v == null ? (k === 'killfeed' ? def && !overlay : def) : v === 'on'); }
    if (overlay) { if (this.hud.parts.killfeed) store(KILLFEED_KEY, 'off'); else this.setKillfeed(true); }
    else if (this.killfeed.visible) this.setKillfeed(false);
    this.setXray(displayValue('xray'));
    if (this.props && this.propsSel) this.propsSel.value = this.props.setMode(displayValue('props'));
  }
  /** "Reset to defaults" (the Display section, cod4-demo's): every saved Display, Camera / HUD, sound and viewer choice and the
   *  camera forgotten (defaults.js clearOptions), the view back to the defaults */
  resetDefaults() {
    clearOptions();
    this.applyOptions();
    this.soundVolume = DEFAULTS.sound.volume;
    this.soundVol.value = String(this.soundVolume);
    if (this.sounds) this.sounds.setVolume(this.soundVolume);
    this.soundWanted = DEFAULTS.sound.on;
    this.setSound(this.soundWanted);
    const R = this.R;
    if (R.app.fps) R.app.fps.set(DEFAULTS.viewer.fps);
    if (R.fpsBox) R.fpsBox.checked = !!DEFAULTS.viewer.fps;
    R.setCamMode(R.startCam());
    R.togKey = null; R.syncToggles(); R.syncSound();
    this.needsRender = true;
    R.invalidate();
  }
  /** the viewer's kill feed overlay (Display, Kill feed) - on, it switches the game's (HUD part) off: never both */
  setKillfeed(on, user = false) {
    this.killfeed.visible = on;
    this.killfeedBox.checked = on;
    if (user) store(KILLFEED_KEY, on ? 'on' : 'off');
    if (on && this.hud.parts.killfeed) this.setHudPart('killfeed', false, user);
    this.killfeed.update(this.t || 0);
  }
  setViewModel(on, user = false) {
    this.viewmodel.enabled = on;
    this.viewmodelBox.checked = on;
    if (user) store(VIEWMODEL_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  setHudPart(k, on, user = false) {
    this.hud.parts[k] = on;
    this.hudBoxes[k].checked = on;
    if (user) sessionSet(HUD_KEY + k, on ? 'on' : 'off');
    // the game's kill feed on: the viewer's overlay off (setKillfeed: the other way round)
    if (k === 'killfeed' && on && this.killfeed.visible) this.setKillfeed(false, user);
    this.needsRender = true;
  }
  setShadows(on, user = false) {
    this.shadows.setEnabled(on);
    this.shadowsBox.checked = on;
    if (user) store(SHADOWS_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  setHeadIcons(on, user = false) {
    this.sprites.enabled = on;
    this.headIconsBox.checked = on;
    if (user) sessionSet(HEAD_ICONS_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  setItems(on, user = false) {
    this.items.setEnabled(on);
    this.itemsBox.checked = on;
    if (on) this.characters.load().then(() => this.R.invalidate());
    if (user) { sessionSet(ITEMS_KEY, on ? 'on' : 'off'); this.R.invalidate(); }
  }
  setShake(on, user = false) {
    this.shakeOn = on;
    this.shakeBox.checked = on;
    if (user) sessionSet(SHAKE_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  setCasings(on, user = false) {
    this.fx.setCasings(on);
    this.casingsBox.checked = on;
    if (on) this.characters.load().then(() => { this.needsRender = true; });
    if (user) sessionSet(CASINGS_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  setViewLines(on, user = false) {
    this.actors.setViewLines(on);
    this.viewLinesBox.checked = on;
    if (user) { sessionSet(VIEW_LINES_KEY, on ? 'on' : 'off'); this.R.invalidate(); }
    this.needsRender = true;
  }
  setRings(on, user = false) {
    this.actors.setRings(on);
    this.ringsBox.checked = on;
    if (user) { sessionSet(RINGS_KEY, on ? 'on' : 'off'); this.R.invalidate(); }
    this.needsRender = true;
  }
  setEnemyNames(on, user = false) {
    this.enemyNames = on;
    this.enemyNamesBox.checked = on;
    if (user) { sessionSet(ENEMY_NAMES_KEY, on ? 'on' : 'off'); this.R.invalidate(); }
  }
  setTracers(on, user = false) {
    this.tracers.enabled = on;
    this.tracersBox.checked = on;
    if (user) sessionSet(TRACERS_KEY, on ? 'on' : 'off');
    this.needsRender = true;
  }
  /** sound on / off (user: from the button - remembered) */
  setSound(on, user = false) {
    if (user) { this.soundWanted = on; store(SOUND_KEY, on ? 'on' : 'off'); }
    if (!this.sounds) { this.soundBtn.checked = this.soundWanted; return; }
    // (no interaction yet: no context - the browser would refuse it; the hint asks for the click)
    if (on && !this.sounds.ctx && !audioAllowed()) { this.soundBtn.checked = this.soundWanted; this.syncSoundHint(); return; }
    const ok = this.sounds.enable(on && this.visible);
    this.soundBtn.checked = ok || (this.soundWanted && !this.visible);
    // (the page's shared context: this view's handler, taken off again by destroy - it would keep the view alive)
    const c = this.sounds.ctx;
    if (c && c.onstatechange !== this.onCtxState) {
      this.onCtxState = this.onCtxState || (() => this.syncSoundHint());
      c.onstatechange = this.onCtxState;
      this.watchedCtx = c;
    }
    this.syncSoundHint();
  }
  /** the hint while the sound is on but its context not running (the browser waits for a click) */
  syncSoundHint() {
    const S = this.sounds, held = !!(S && this.soundWanted && this.visible && !(S.enabled && S.ctx && S.ctx.state === 'running'));
    this.soundHint.hidden = !held;
    this.soundNote.textContent = held ? 'click to start' : '';
  }
  setPlayersMode(mode, user = false) {
    mode = mode === 'models' ? 'models' : 'simple';
    this.playersSel.value = mode;
    this.actors.setMode(mode);
    if (user) store(PLAYERS_KEY, mode);
    this.R.invalidate();
    this.needsRender = true;
  }
  /** X-Ray: 'off' | 'player' | 'names' (xray.js) */
  setXray(mode, user = false) {
    mode = XRAY_MODES.some(m => m[0] === mode) ? mode : 'off';
    this.xrayMode = mode;
    if (this.xraySel) this.xraySel.value = mode;
    if (user) sessionSet(XRAY_KEY, mode);
    this.R.invalidate();
    this.needsRender = true;
  }
  setFxMode(mode, user = false) {
    mode = mode === 'simple' ? 'simple' : 'game';
    this.fxSel.value = mode;
    if (user) store(FX_KEY, mode);
    const apply = ok => {
      const on = mode === 'game' && ok;
      this.fx.setEnabled(on);
      this.effects.realFx = on;              // no marker spheres for explosions / smoke
      this.actors.realFlash = on;            // no muzzle flash sphere
      if (!ok) this.fxSel.parentNode.title = 'The effects are not exported (cod2-assets: scripts/export_viewer.py --only fx)';
      this.R.invalidate(); this.needsRender = true;
    };
    if (mode === 'game') this.fx.load().then(apply); else apply(true);
  }
  setPropsMode(mode, user = false) {
    if (!this.props) return;
    this.propsSel.value = this.props.setMode(mode);
    if (user) store(PROPS_KEY, mode);
    this.shadows.invalidate();                 // the props occlude (shadows.js)
    this.updateHint();
    this.needsRender = true;
  }
  updateHint() {
    const w = this.world;
    if (!w) return;
    const k = n => (n / 1000).toFixed(0) + 'k';
    const p = this.props;
    const propsText = !p ? (this.missing.has('props') ? 'props not loaded' : 'no props exported') : p.mode === 'off' ? 'props off' : p.instanceCount + ' props (' + p.modelCount + ' models' +
      (p.fallbackModels.length ? ', ' + p.fallbackModels.length + ' as boxes' : '') + ')';
    this.info.set('Map: ' + this.mapName + ' (' + k(w.info.triangleCount) + ' world triangles, ' + propsText + '; loaded in ' +
      (w.worldMs / 1000).toFixed(1) + ' s). Extracted from the game files (' + (w.info.archive || 'iwd') + ').' +
      (this.mapName !== this.M.d.meta.map ? ' Using ' + this.mapName + ' for ' + this.M.d.meta.map + '.' : ''));
  }
  resetView() {
    const M = this.M, b = M.bbox;
    if (this.cams.mode !== 'free') this.setMode('free', true);
    if (b) this.cams.frame({ mins: [b.minX, b.minY, M.zRange[0]], maxs: [b.maxX, b.maxY, M.zRange[1]] });
  }
  capturesKeys(e) {
    if (!this.visible) return false;
    if (e.code === 'KeyX' && !e.shiftKey) { if (e.repeat) return true; const i = XRAY_MODES.findIndex(m => m[0] === this.xrayMode); this.setXray(XRAY_MODES[(i + 1) % XRAY_MODES.length][0], true); return true; }
    return this.cams.captureKey(e);
  }

  /* ---------- show / hide / size ---------- */
  show() {
    this.visible = true; this.stage.hidden = false; this.resize(false); this.needsRender = true; this.last = null;
    // (one loop, also when the view was hidden and is shown again within the same frame)
    cancelAnimationFrame(this.frameReq);
    this.frameReq = requestAnimationFrame(this.loop);
    if (this.sounds && this.soundWanted) this.setSound(true);
    this.prepareIdle();
  }
  hide() { if (this.closeExport) this.closeExport(); this.visible = false; this.stage.hidden = true; if (this.sounds && this.sounds.enabled) this.sounds.enable(false); this.soundHint.hidden = true; }
  /** the view's size changed (now: drawn at once - the browser shows the page right after its size observer ran). The canvas
   *  takes its size only with the next picture (fitCanvas): a canvas with a new size is empty */
  resize(now = true) {
    if (this.exporting) return;
    const r = this.stage.getBoundingClientRect(), cv = this.renderer.domElement, k = pixelRatio();
    if (!r.width || !r.height) return;
    if (this.w === r.width && this.h === r.height && this.renderer.getPixelRatio() === k && cv.width === Math.floor(r.width * k) && cv.height === Math.floor(r.height * k)) return;
    this.w = r.width; this.h = r.height;
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
    this.needsRender = this.newSize = true;
    if (now && this.visible) this.renderFrame(0, 0);
  }
  fitCanvas() {
    if (!this.newSize || this.exporting) return;         // (an export has its own size)
    this.newSize = false;
    if (this.renderer.getPixelRatio() !== pixelRatio()) this.renderer.setPixelRatio(pixelRatio());   // (zoom, monitor)
    this.renderer.setSize(this.w, this.h, false);
  }

  /* ---------- per playback frame ---------- */
  draw(t) {
    this.t = t;
    const R = this.R;
    // the enemies (no names unless Enemy names): of the player in first person, else of the selected one, else of the
    // player the demo's view follows; X-Ray's "Players + names" names everyone
    const ref = this.cams.mode === 'fp' && this.fpClient != null ? this.fpClient : R.focus != null ? R.focus : this.M.followedAt(t);
    this.actors.update(t, { shown: R.shownPlayers(), focus: R.focus, hover: R.hover, labels: (R.opts.labels && !R.hudHidden) || this.xrayMode === 'names', lastKnown: R.opts.lastKnown,
      enemyOf: this.enemyNames || this.xrayMode === 'names' ? null : ref });
    this.effects.modelGrenades = this.items.update(t);
    this.effects.modelBomb = this.items.bombDrawn;
    this.effects.update(t, R);
    // the destroyed bomb-site target after its bomb exploded, until the next round
    // the map script's parts by the phase (ready-up or not: gameObjects.js)
    if (this.scripted && this.scripted.set(C2.rounds.phaseAt(this.M.d.phases, t))) this.shadows.invalidate();
    if (this.exploders) {
      const b = this.M.bombAt(t);
      if (this.exploders.set(b && b.state === 'exploded' ? b.site : null)) this.shadows.invalidate();
    }
    this.aimTurrets(t);
    if (this.mapMarks) this.mapMarks.set(R.opts.mapCams, R.opts.hurt);
    // (the player bar's HUD button: the viewer's kill feed hidden with the HUD - its Display switch keeps its value)
    if (this.hudOff !== !!R.hudHidden) { this.hudOff = !!R.hudHidden; this.stage.classList.toggle('hud-off', this.hudOff); }
    this.killfeed.update(t);
    this.needsRender = true;
  }

  /** the mounted MGs' guns as the demo has them aimed at t (the last sample, interpolated to the next one when
   *  it is close; before the first sample: the first) */
  aimTurrets(t) {
    for (const a of this.turretAims || []) {
      const T = a.track;
      let lo = 0, hi = T.t.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (T.t[m] <= t) lo = m + 1; else hi = m; }
      const i = Math.max(0, lo - 1);
      let pitch = T.pitch[i], yaw = T.aimYaw[i];
      if (lo > 0 && i + 1 < T.t.length && T.t[i + 1] - T.t[i] <= 200) {
        const f = (t - T.t[i]) / (T.t[i + 1] - T.t[i]);
        pitch += (T.pitch[i + 1] - pitch) * f;
        yaw += ((((T.aimYaw[i + 1] - yaw) % 360) + 540) % 360 - 180) * f;
      }
      const shake = this.gunShakeAt(a, t);
      if (pitch !== a.pitch || yaw !== a.yaw || shake || a.shake) { a.pitch = pitch; a.yaw = yaw; a.shake = shake; a.prop.aim(pitch, yaw, shake); }
    }
  }

  /** a mounted MG's shake while its user fires (the turret weapon's own fire animation: CharacterLibrary.gunShake), faded
   *  in and out over GUN_SHAKE_FADE ms by the user's firing flag -> [roll, pitch, yaw] degrees or null */
  gunShakeAt(a, t) {
    const L = this.characters;
    if (!L || !L.animsInfo || !L.animsInfo.turretGuns) return null;
    for (const p of this.M.d.players) {
      const use = this.M.turretUse(p.client, t);
      if (!use || !use.on || use.turret !== a.track) continue;
      const w = this.fireWeight(p.client, t);
      const k = w > 0 ? L.gunShake(this.M.weaponName(a.track.weapon, t), t) : null;
      return k ? [k[0] * w, k[1] * w, k[2] * w] : null;
    }
    return null;
  }

  /** 0 .. 1: how far a client's firing (the samples' PF.FIRING) has faded in at t - in over GUN_SHAKE_FADE ms from the
   *  first firing sample of the run, out over as long from the first one after it */
  fireWeight(cl, t) {
    const P = this.M.d.positions[cl], F = C2.collect.PF.FIRING;
    if (!P) return 0;
    let lo = 0, hi = P.t.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (P.t[m] <= t) lo = m + 1; else hi = m; }
    const i = lo - 1;
    if (i < 0) return 0;
    const k = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
    let j = i;
    if (P.flags[i] & F) {
      while (j > 0 && (P.flags[j - 1] & F) && P.t[j] - P.t[j - 1] < 200 && t - P.t[j] < GUN_SHAKE_FADE) j--;
      return k((t - P.t[j]) / GUN_SHAKE_FADE);
    }
    while (j > 0 && !(P.flags[j - 1] & F)) { if (t - P.t[j - 1] > GUN_SHAKE_FADE + 200) return 0; j--; }
    return j > 0 ? 1 - k((t - P.t[j]) / GUN_SHAKE_FADE) : 0;
  }

  /** client cl on a mounted MG at t (Match.turretUse), with the placement it uses -> {a: the turretAims entry, use, on,
   *  f: the first-person eye's share of the turret's tag_player (0 -> 1 after mounting, back after leaving: turretBlend),
   *  pitch / yaw: the gun's aim relative to its stand - the player's view angles (the 1.3
   *  client turns the local player's turret by his view: sub_4CC3D0), after the use the last ones -, weapon: the
   *  turret weapon's name} or null */
  turretOf(cl, t, s) {
    if (!this.turretByTrack || cl == null) return null;
    const use = this.M.turretUse(cl, t, TURRET_BLEND_MAX_MS);
    const a = use && this.turretByTrack.get(use.turret);
    const d = a && this.turretBlend(cl, use, a);
    if (!d || (!use.on && t - use.t1 >= d.out)) return null;
    const v = use.on ? s : this.M.sampleAt(cl, use.t1);
    if (!v) return null;
    const k = x => x * x * (3 - 2 * x);
    const f = use.on ? k(Math.min(1, (t - use.tIn) / d.in)) : 1 - k(Math.min(1, (t - use.t1) / d.out));
    return { a, use, d, on: use.on, f, pitch: v.pitch, yaw: ((v.yaw - a.track.yaw + 540) % 360) - 180, weapon: this.M.weaponName(a.track.weapon, t) };
  }
  /** how long the eye takes onto a use's turret and back (ms): the way from the eye before (at tIn) to tag_player as
   *  the use starts, and from tag_player as it ends to the eye 120 ms after, at TURRET_BLEND_SPEED (once per use) */
  turretBlend(cl, use, a) {
    const C = this.turretBlends || (this.turretBlends = new Map()), key = cl + ':' + use.t0;
    if (C.has(key)) return C.get(key);
    const eyeAt = t => { const s = this.M.sampleAt(cl, t); return s ? new THREE.Vector3(s.x, s.y, s.z + EYE[stanceOf(s)]) : null; };
    const tagAt = t => {
      const s = this.M.sampleAt(cl, t);
      return s && a.prop.tag ? a.prop.tag('tag_player', s.pitch, ((s.yaw - a.track.yaw + 540) % 360) - 180, new THREE.Vector3()) : null;
    };
    const dur = (p, q) => (p && q ? Math.min(TURRET_BLEND_MAX_MS, Math.max(TURRET_BLEND_MS, p.distanceTo(q) / TURRET_BLEND_SPEED)) : TURRET_BLEND_MS);
    const d = { in: dur(eyeAt(use.tIn), tagAt(use.t0)), out: dur(tagAt(use.t1), eyeAt(use.t1 + 120)) };
    C.set(key, d);
    return d;
  }
  /** a mounted MG's muzzle (tag_flash) and barrel direction as the gun is aimed now (turretOf) */
  turretMuzzle(tu) {
    const p = tu.a.prop, a = tu.a;
    const pitch = a.pitch != null ? a.pitch : tu.pitch, yaw = a.yaw != null ? a.yaw : tu.yaw;
    const pos = p.tag && p.tag('tag_flash', pitch, yaw, new THREE.Vector3());
    if (!pos) return null;
    const d = p.forward(pitch, yaw, new THREE.Vector3());
    return { pos: [pos.x, pos.y, pos.z], dir: [d.x, d.y, d.z] };
  }

  /** the player the follow / first-person camera uses: the selection, else the POV's followed player */
  cameraTarget() {
    const M = this.M, t = this.t;
    const cl = this.R.focus != null ? this.R.focus : M.followedAt(t);
    const s = cl != null ? M.sampleAt(cl, t) : null;
    if (!s || s.age > CFG.STALE_MS) {
      // (gone - dead or no longer sent: the camera stays at his last place seen alive in this round, his eye and view there -
      // the same place after a step or a seek back as when played there; cod4-demo's, as the 2D map's centre)
      const h = cl != null ? M.lastSeen(cl, t) : null, at = h ? M.d.positions[cl].t[h.i] : 0, A = this.viewmodel.anim;
      const hold = h ? { pos: new THREE.Vector3(h.x, h.y, h.z), eye: new THREE.Vector3(h.x, h.y, h.z + (A ? this.eyeHeight(A, cl, at, h) : EYE[stanceOf(h)])),
        yaw: h.yaw, pitch: h.pitch, roll: 0 } : null;
      return { cl, target: null, hold };
    }
    const pos = new THREE.Vector3(s.x, s.y, s.z), eye = new THREE.Vector3(s.x, s.y, s.z + EYE[stanceOf(s)]);
    // first person as CG_CalcViewValues: the recording player's view height (viewHeightCurrent: the engine moves
    // it over a stance change; the others: their stance's), the view bob (up, and sideways along the view's
    // right), the lean (AddLeanToPosition: along the right vector of (0, yaw, 16 f), 20 f units, f =
    // GetLeanFraction), and the eye at least 8 units over the feet
    const va = this.cams.mode === 'fp' && this.viewmodel.anim;
    if (va) {
      // on a mounted MG (CG_CalcViewValues): the eye is the turret's tag_player, the gun turned by the player's view;
      // no bob, eye height, lean, landing, sway or kick - the view angles as they are, the camera shake on top.
      // Mounting and leaving: the eye moves between the two over TURRET_BLEND_MS
      const tu = this.fpTurret = this.turretOf(cl, t, s);
      if (tu && tu.on) { tu.a.pitch = tu.pitch; tu.a.yaw = tu.yaw; tu.a.prop.aim(tu.pitch, tu.yaw, tu.a.shake); }
      const te = tu && tu.a.prop.tag ? tu.a.prop.tag('tag_player', tu.pitch, tu.yaw, new THREE.Vector3()) : null;
      // (mounting: from the eye before it - the server moves the player onto the turret's spot in one snapshot; leaving:
      // to the eye where the blend ends - on the way off the server can put the player back where he came from for a
      // snapshot, 50 units, and correct him in the next)
      const tOther = te && tu.f < 1 ? (tu.on ? tu.use.tIn : tu.use.t1 + tu.d.out) : null;
      const other = tOther != null ? this.M.sampleAt(cl, tOther) : null;
      if (te && (tu.f >= 1 || other)) {
        const from = other ? new THREE.Vector3(other.x, other.y, other.z + this.eyeHeight(va, cl, tOther, other)) : null;
        const out = { pos, eye: from ? from.lerp(te, tu.f) : te, yaw: s.yaw, pitch: s.pitch, roll: 0 };
        const sh = this.shakeOn ? this.shakeAt(t, te) : null;
        if (sh) { out.pitch += sh[0]; out.yaw += sh[1]; out.roll += sh[2]; }
        return { cl, target: out };
      }
      eye.z = s.z + this.eyeHeight(va, cl, t, s);
      const b = va.viewBob(cl, t, s), y = s.yaw * Math.PI / 180;
      eye.x += Math.sin(y) * b.right; eye.y -= Math.cos(y) * b.right; eye.z += b.up;
      const f = (s.lean || 0) * (2 - Math.abs(s.lean || 0));
      if (f) {
        const r = 16 * f * Math.PI / 180, d = 20 * f;
        eye.x += Math.cos(r) * Math.sin(y) * d; eye.y -= Math.cos(r) * Math.cos(y) * d; eye.z -= Math.sin(r) * d;
      }
      // the recording player's landing dip and stair steps
      const dip = va.landDip(cl, t);
      if (dip != null) eye.z += dip;
      eye.z += this.stepSmoothing(va, cl, t);
      eye.z = Math.max(eye.z, s.z + 8);
      if (te && tu.f > 0) eye.lerp(te, tu.f);
      // the view's own motion (the refdef angles): the recorder's scope sway, the camera shake
      const out = { pos, eye, yaw: s.yaw, pitch: s.pitch, roll: 0 };
      const sw = va.viewSway(cl, t, n => this.viewmodel.entry(n));
      if (sw) { out.pitch += sw[0]; out.yaw += sw[1]; }
      const dk = va.damageKick(cl, t, n => this.viewmodel.entry(n));
      if (dk) { out.pitch += dk[0]; out.roll += dk[1]; }
      const sh = this.shakeOn ? this.shakeAt(t, eye) : null;
      if (sh) { out.pitch += sh[0]; out.yaw += sh[1]; out.roll += sh[2]; }
      return { cl, target: out };
    }
    this.fpTurret = null;
    return { cl, target: { pos, eye, yaw: s.yaw, pitch: s.pitch } };
  }

  loop(now) {
    if (!this.visible) return;
    this.frameReq = requestAnimationFrame(this.loop);
    if (this.exporting) { this.last = null; return; }
    // (the pixel density changes without a new size on a monitor with another scaling; a browser zoom also resizes)
    if (this.renderer.getPixelRatio() !== pixelRatio()) this.resize();
    const dt = this.last == null ? 0 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.ticks = (this.ticks || 0) + 1;
    if (this.xrayMode === 'names' && this.xray.poll()) this.needsRender = true;     // (a name badge changed)
    if (this.renderFrame(dt, dt)) {
      this.R.countFrame(now, this.ticks, this);      // (the FPS counter: frames drawn, not animation frames)
      if ((this.world || this.fellBack) && this.step('frame')) this.step('frame').end('frame');   // (the load's last step)
    }
    if (this.sounds && this.sounds.enabled) this.sounds.update(this.t || 0, this.camera, this.R.pb, this.fpClient);
  }

  /** move the camera by dt (s), then render if anything changed (force: always); shadowDt is unused
   *  here (cod4-demo3d's shadow fades - the same signature for exportVideo3d.js) */
  /** the shader programs of what was just added or changed (the world, the props, the light grid's materials, the
   *  players' and the view model's), compiled in parallel - renderer.compileAsync, KHR_parallel_shader_compile -
   *  before anything draws them: drawn at once, three.js waits for the driver on the main thread at the first use
   *  (up to 125 ms a program, 2.5 s over a map's load). Meanwhile the view keeps its last frame (renderFrame); the
   *  video export, which forces its frames, does not wait (PLAN.md step 87) */
  compileAhead() {
    // (without the extension - Firefox here - checking would block like a first draw: the programs are built at their
    // first draw then - except those drawn only later in the playback: linkLate)
    if (!this.renderer.extensions.has('KHR_parallel_shader_compile')) { this.linkLate(); return; }
    // (the shadow passes' depth programs too: CookieShadows.compileAhead)
    const occluders = () => [this.world && this.world.group, this.props && this.props.mode !== 'off' && this.props.group].filter(Boolean);
    // (and then every program the renderer has: three.js's compileAsync waits only for each material's last program -
    // a material drawn on skinned and plain, instanced and single meshes has more; their links blocked the first frames,
    // ~0.7 s, PLAN.md step 96)
    const allReady = () => new Promise(resolve => {
      const t0 = performance.now();
      const tick = () => {
        const ps = this.renderer.info.programs || [];
        if (ps.every(p => p.isReady()) || performance.now() - t0 > 10000) resolve(); else setTimeout(tick, 10);
      };
      tick();
    });
    // (the players' lit variants and held weapons: Actors.warmup - drawn first in the middle of the playback)
    const warm = () => { const g = this.actors.warmup(); return g ? this.renderer.compileAsync(g, this.camera, this.scene) : null; };
    const run = () => Promise.all([this.renderer.compileAsync(this.scene, this.camera), this.viewmodel.compileAhead(this.renderer), warm(),
      this.shadows.compileAhead(this.renderer, this.scene, [this.actors.root], occluders())]).then(allReady);
    // (none running: the walk at once - when it left no program still linking, as a new view model of materials already
    // compiled at a weapon switch, the frame is not held: it kept its last image for nothing, 2 frames a switch with
    // prepareLit; PLAN.md step 103)
    if (!this.compileHold) {
      let first;
      try { first = run(); } catch (err) { first = Promise.reject(err); }
      const p = first.catch(err => console.warn('shader compile:', err));
      if ((this.renderer.info.programs || []).every(pr => pr.isReady())) return p;
      const hold = this.compileHold = p.finally(() => { if (this.compileHold === hold) { this.compileHold = null; this.needsRender = true; } });
      return p;
    }
    const p = this.compileHold.then(run).catch(err => console.warn('shader compile:', err));
    const hold = this.compileHold = p.finally(() => { if (this.compileHold === hold) { this.compileHold = null; this.needsRender = true; } });
    return p;
  }

  /** without parallel compiling (Firefox): the programs of what is drawn only later in the playback - the players'
   *  lit variants and held weapons (Actors.warmup), the first-person overlay (the scope's) - built now and linked one
   *  by one in the browser's idle time, not at their first draw during the playback (19 - 43 ms each; all at once they
   *  blocked ~0.2 s of the load; PLAN.md step 103) */
  linkLate() {
    const r = this.renderer, warm = this.actors.warmup();
    let added = false;
    try {
      if (warm && !warm.userData.linked) { r.compile(warm, this.camera, this.scene); warm.userData.linked = added = true; }
      if (!this.viewmodel.hudLinked) { this.viewmodel.buildScope(); r.compile(this.viewmodel.hud, this.viewmodel.hudCam); this.viewmodel.hudLinked = added = true; }
    } catch (err) { console.warn('shader compile:', err); }
    if (!added) return;
    // (the link waits at the first uniforms' query: getUniforms - instant for a program already used)
    this.linkQueue = (r.info.programs || []).slice();
    if (this.linkIdle) return;
    const idle = window.requestIdleCallback ? f => window.requestIdleCallback(f, { timeout: 2000 }) : f => setTimeout(() => f(null), 50);
    const step = deadline => {
      this.linkIdle = null;
      if (this.destroyed || !this.linkQueue) return;
      // (one program that had to link per idle period: ~10 ms each, between the frames)
      while (this.linkQueue.length && (!deadline || deadline.timeRemaining() > 4)) {
        const p = this.linkQueue.shift(), a = performance.now();
        if (!(r.info.programs || []).includes(p)) continue;           // (released meanwhile: its GL program is gone)
        p.getUniforms();
        if (performance.now() - a > 2) break;
      }
      if (this.linkQueue.length) this.linkIdle = idle(step); else this.linkQueue = null;
    };
    this.linkIdle = idle(step);
  }

  /** whether the frame waits for compiles: once the map has a first image, while any runs; its first image only for the
   *  world's own (load) - not for the grid's, the props' and the players' that follow it (they are linked at that draw) */
  compileWait(hold) {
    if (!hold) return false;
    if (this.drawnWorld === this.world) return !!this.compileHold;
    const wc = this.worldCompile;
    return !!(wc && wc.world === this.world && !wc.done);
  }

  renderFrame(dt, shadowDt, force = false) {
    if (this.contextHold) return false;
    // (held while programs compile: compileWait - before the map's first image only for the world's own compile; waiting
    // for all, the view would show nothing for seconds while the grid's, the props' and the players' follow each other;
    // waiting for none, its draw would block up to ~1.1 s linking them all)
    const hold = !force;
    if (this.compileWait(hold)) return false;
    const mode = this.cams.mode;
    let hideClient = null;
    if (mode === 'follow' || mode === 'fp') {
      const { cl, target, hold: held } = this.cameraTarget();
      if (this.cams.tick(dt, target || held)) this.needsRender = true;
      const name = cl != null ? this.M.name(cl) : null;
      const msg = !target ? (name ? name + ' is not visible at this time (dead or not sent by the server)' : 'Select a player to follow') : null;
      const text = msg || (mode === 'fp' ? 'First person: ' + name : 'Following ' + name + ' · drag to turn around them');
      if (this.camHint.textContent !== text) {
        this.camHint.textContent = text;
        if (msg) holdHint(this.camHint); else fadeHint(this.camHint);
      }
      if (mode === 'fp' && target) { hideClient = cl; this.actors.hide(cl); }
      this.fpClient = mode === 'fp' && target ? cl : null;
      this.hudClient = mode === 'fp' ? cl : null;     // (also while not visible: the HUD's messages stay - hudTarget)
    } else { this.fpClient = this.hudClient = null; if (this.cams.tick(dt, null)) this.needsRender = true; }
    if (!this.needsRender && !force) return false;
    this.needsRender = false;
    // the first-person weapon at this time (before the effects: its muzzle flash) and the sights' zoom
    const fpSample = this.fpClient != null ? this.M.sampleAt(this.fpClient, this.t || 0) : null;
    // (on a mounted MG: the turret weapon, whose crosshair the view draws)
    this.viewmodel.turretWeapon = this.fpClient != null && this.fpTurret && this.fpTurret.on ? this.fpTurret.weapon : null;
    this.viewmodel.update(this.fpClient != null ? this.fpClient : -1, this.t || 0, fpSample);
    // (a view model just built: drawn once its programs are ready; the same for a rig's lit materials - viewmodel.js)
    if (this.compileWait(hold)) { this.needsRender = true; return false; }
    if (this.fpClient != null && this.viewmodel.prepareLit(this.renderer, !hold || this.drawnWorld !== this.world)) { this.needsRender = true; return false; }
    if (mode === 'fp') {
      if (!this.fovAt) this.fovAt = fovSettings(this.M.d);        // (the FOV dvars the server set, else the defaults)
      const fov = fpSample ? this.viewmodel.fov(this.fovAt(this.t || 0)) : FP_FOV;
      if (Math.abs(this.camera.fov - fov) > 1e-4) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
      // a player without a player state: is a teammate under the crosshair (the recorder's comes from the demo)
      const st = this.viewmodel.state;
      if (st && st.entry && !st.recorder) st.friend = this.teammateInSight(this.fpClient, st.entry.params.enemyCrosshairRange || 0);
    }
    this.fitCanvas();
    this.camera.updateMatrixWorld();
    if (this.props) this.props.update(this.camera);         // (the props' LODs for this eye and fov)
    this.actors.updateLods(this.camera);                     // (the players' LODs)
    this.fx.update(this.t || 0, this.camera);
    this.tracers.update(this.t || 0, this.camera, cl => this.actors.muzzle(cl), this.fpClient);
    this.sprites.update(this.t || 0, this.camera, this.actors, this.fpClient);
    // the scene graph's matrices once for the frame's passes (the shadows' 1 - 2 and the view's: three.js would walk
    // all 2,400 objects again for each - 0.5 ms a time)
    this.scene.updateMatrixWorld();
    this.scene.matrixWorldAutoUpdate = false;
    try {
      if (this.shadows.enabled) {
        const occluders = [this.world && this.world.group, this.props && this.props.mode !== 'off' && this.props.group].filter(Boolean);
        this.shadows.update(this.renderer, this.scene, [this.actors.root], occluders, this.shadowCenter(), this.sun.position);
      }
      this.renderer.render(this.scene, this.camera);
    } finally { this.scene.matrixWorldAutoUpdate = true; }
    if (this.xrayMode !== 'off') this.xray.render(this.scene, this.camera, this.actors.xrayTargets(hideClient));
    this.actors.setXrayHidden(this.xrayMode === 'names' ? this.xray.hidden() : null);
    if (this.fpClient != null) this.viewmodel.render(this.renderer, this.camera, [this.hemi, this.sun], this.fx.viewRoot);
    this.opaqueCanvas();
    if (!this.exporting) {
      this.actors.projectLabels(this.camera, this.w, this.h, hideClient);
      this.effects.projectLabels(this.camera, this.w, this.h);
      this.drawHud(fpSample);
    }
    if (this.world) this.drawnWorld = this.world;
    return { hideClient, fpSample };
  }

  /** the finished frame's alpha set to 1 everywhere: three.js' canvas always has an alpha channel, and the cut-outs
   *  with alpha to coverage, the blended layers and the decals leave it below 1 - on the page the canvas lies over the
   *  dark stage and looks the same, but read as an image (the video export, a screenshot) the colour comes out
   *  un-premultiplied, burnt towards white. A clear of the alpha channel alone, then three.js' state cache reset (it
   *  did not see these GL calls) */
  opaqueCanvas() {
    const r = this.renderer;
    if (r.getRenderTarget() !== null) return;
    const gl = r.getContext();
    gl.colorMask(false, false, false, true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.colorMask(true, true, true, true);
    r.resetState();
  }

  /** the camera shake at t for a view at eye (CG_StartShakeCamera / CG_ShakeCamera): the scripts' earthquakes (the
   *  bomb: scale 0.2, 2 s, radius 1200) and every shot of a mounted MG42 (0.05, 100 ms, radius 100 around the gun).
   *  Each fades as (1 - age / duration) x scale, its strength 1 - distance / radius (outside the radius negative); the
   *  strongest one turns pitch / yaw / roll by sin(T x 8 pi / 15 pi / 12 pi + phase) x 18 / 16 / 10 x its fade x
   *  min(1, strength), T = time / 600 ms; the game draws the phase anew while nothing shakes (here: from the start of
   *  the shaking, so a seek gives the same) -> [pitch, yaw, roll] (degrees) or null */
  shakeAt(t, eye) {
    let S = this.shakes;
    if (!S) {
      const d = this.M.d;
      S = (d.earthquakes || []).map(r => ({ t0: r[0], scale: r[1], dur: r[2], radius: r[3], pos: [r[4], r[5], r[6]] }))
        .concat((d.mgFire || []).map(r => ({ t0: r[0], scale: 0.05, dur: 100, radius: 100, pos: [r[1], r[2], r[3]] })));
      S.sort((a, b) => a.t0 - b.t0);
      S.maxDur = S.reduce((m, s) => Math.max(m, s.dur), 0);
      this.shakes = S;
    }
    if (!S.length) return null;
    let lo = 0, hi = S.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t0 < t - S.maxDur) lo = m + 1; else hi = m; }
    let best = 0, fade = 0, first = -1;
    for (let i = lo; i < S.length && S[i].t0 <= t; i++) {
      const s = S[i], age = t - s.t0;
      if (age >= s.dur) continue;
      if (first < 0) first = i;
      const f = (1 - age / s.dur) * s.scale;
      if (f <= 0) continue;
      const v3 = 1 - Math.hypot(s.pos[0] - eye.x, s.pos[1] - eye.y, s.pos[2] - eye.z) / s.radius, v4 = v3 < 0 ? v3 / f : v3 * f;
      if (v4 > best) { best = v4; fade = f; }
    }
    if (best <= 0) return null;
    // the start of the shaking: back over the shakes that still ran when the next one began
    let start = S[first].t0;
    for (let j = first - 1, n = 0; j >= 0 && n < 500; j--, n++) { if (S[j].t0 + S[j].dur >= start) start = Math.min(start, S[j].t0); else break; }
    const ph = (((Math.imul(start | 0, 0x9E3779B1) >>> 0) / 4294967296) * 2 - 1) * Math.PI;
    const T = t / 600, k = fade * Math.min(1, best);
    return [Math.sin(8 * Math.PI * T + ph) * 18 * k, Math.sin(15 * Math.PI * T + ph) * 16 * k, Math.sin(12 * Math.PI * T + ph) * 10 * k];
  }

  /** the eye's height over the feet: the recording player's viewHeightCurrent at t (between two snapshots
   *  interpolated); the others' moves to the new stance's height as the game moves it (PM_GetViewHeightLerpTime:
   *  200 ms to standing and down to crouched, 400 ms to prone and up from prone; linear) */
  eyeHeight(va, cl, t, s) {
    const ri = va.recorderRow(cl, t), W = this.M.d.psWeapon;
    if (ri >= 0 && W && W.vh) { const vh = this.M.psLerp(ri, 'vh', t); if (vh > 0) return vh; }
    const P = this.M.d.positions[cl], i = s.i, PF = C2.collect.PF;
    const h = k => (P.flags[k] & PF.PRONE ? EYE.prone : P.flags[k] & PF.CROUCH ? EYE.crouch : EYE.stand);
    // the last stance change within 400 ms
    for (let k = i; k > 0 && t - P.t[k] < 400; k--) {
      const a = h(k - 1), b = h(k);
      if (a === b) continue;
      const dur = b === EYE.prone || a === EYE.prone ? 400 : 200;
      return a + (b - a) * Math.min(1, Math.max(0, (t - P.t[k]) / dur));
    }
    return h(i);
  }
  /** the recording player's stair steps spread over 100 ms (CG_EntityEvent EV_STEP_VIEW + CG_CalcViewValues: the eye
   *  keeps its height and follows the step within 100 ms - as the game does when played live; its demo playback
   *  does not). Between the two snapshots of a step the interpolated position already rises: that rise is held back
   *  too -> units added to the eye height */
  stepSmoothing(va, cl, t) {
    const S = va.viewEventsOf(cl).step;
    if (!S.t.length) return 0;
    let off = 0, lo = 0, hi = S.t.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S.t[m] <= t) lo = m + 1; else hi = m; }
    const k = lo - 1;
    if (k >= 0 && t - S.t[k] < 100) off -= S.change[k] * (100 - (t - S.t[k])) / 100;
    if (lo < S.t.length) {
      const W = this.M.d.psWeapon, r = this.M.psRow(cl, S.t[lo]);
      const tp = r > 0 && W.client[r - 1] === cl ? W.t[r - 1] : S.t[lo] - 50;
      if (t > tp && S.t[lo] > tp) off -= S.raw[lo] * (t - tp) / (S.t[lo] - tp);
    }
    return off;
  }

  /** whether the game's HUD is drawn: first person, a part switched on */
  hudShown() { return this.fpClient != null && HUD_PARTS.some(([k]) => this.hud.parts[k]); }
  /** what of the game's HUD is drawn in this frame: {cl, messagesOnly} or null - first person with a part switched on;
   *  while the player is not visible (dead, not sent) only the message windows (kill feed, server messages), as the
   *  game draws them in every player state (also the video export: exportVideo3d.js) */
  hudTarget(fpSample) {
    if (this.hudShown() && fpSample) return { cl: this.fpClient, messagesOnly: false };
    const P = this.hud.parts;
    if (this.fpClient == null && this.hudClient != null && (P.killfeed || P.server)) return { cl: this.hudClient, messagesOnly: true };
    return null;
  }
  /** the game's HUD over the first-person view (hud.js), clear of the viewer's own controls (the viewer's kill feed
   *  overlay is never on with the game's: setKillfeed / setHudPart) */
  drawHud(fpSample) {
    // (the player bar's HUD button hides it - the Display section's HUD parts keep their values)
    const cv = this.hudCanvas, on = this.R.hudHidden ? null : this.hudTarget(fpSample);
    if (on && !this.hud.data) this.hud.load().then(ok => { if (ok) this.needsRender = true; });
    if (!on || !this.hud.data) { if (cv.width) { cv.width = 0; cv.height = 0; } return; }
    const dpr = this.renderer.getPixelRatio(), w = Math.round(this.w * dpr), h = Math.round(this.h * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; this.hudInsets = null; }
    const now = performance.now();
    if (!this.hudInsets || now - this.hudInsetsAt > 500) { this.hudInsets = this.uiInsets(dpr); this.hudInsetsAt = now; }
    const g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    this.hud.draw(g, w, h, this.t || 0, on.cl, on.messagesOnly ? null : { x: fpSample.x, y: fpSample.y, yaw: fpSample.yaw, pitch: fpSample.pitch,
      ads: this.viewmodel.zoomFrac() > 0.01 || this.viewmodel.overlayFrac() > 0 }, this.hudInsets, on.messagesOnly);
  }
  /** the viewer's controls over the 3D canvas (a panel opened over the view on a narrow window) as the HUD's safe
   *  area: per control the canvas edge it hugs, inset past it (device pixels; scoresOverlay.js) */
  uiInsets(dpr) { return uiInsets(this.renderer.domElement, dpr); }

  /** a living teammate of client cl on the first-person camera's view axis within `range` units, not behind the
   *  world (the light grid's collision) - the approximation of the server's flag for the other players; each
   *  player an upright capsule of his stance's height */
  teammateInSight(cl, range) {
    const me = this.M.player(cl);
    if (!range || !me || (me.team !== 'A' && me.team !== 'B')) return false;
    const e = this.camera.position, d = this.camera.getWorldDirection(new THREE.Vector3());
    let best = null;
    for (const it of this.actors.items.values()) {
      if (it.cl === cl || !it.visible || !it.sample || it.sample.age > CFG.STALE_MS) continue;
      const p = this.M.player(it.cl);
      if (!p || p.team !== me.team) continue;
      const h = it.sample.prone ? 20 : it.sample.crouch ? 50 : 70;
      // the closest approach of the view ray to the capsule's axis (a vertical segment), sampled along its height
      for (let z = 6; z <= h; z += 8) {
        const vx = it.pos.x - e.x, vy = it.pos.y - e.y, vz = it.pos.z + z - e.z, along = vx * d.x + vy * d.y + vz * d.z;
        if (along <= 0 || along > range || (best && along >= best.along)) continue;
        if (Math.hypot(vx - d.x * along, vy - d.y * along, vz - d.z * along) < 14) { best = { along, x: e.x + d.x * along, y: e.y + d.y * along, z: e.z + d.z * along }; break; }
      }
    }
    const col = this.actors.grid && this.actors.grid.collision;
    return !!best && !(col && col.blocked(e.x, e.y, e.z, best.x, best.y, best.z));
  }

  /** the point the shadow map is centred on: what the follow camera looks at, else 600 units ahead */
  shadowCenter() {
    const m = this.cams.mode;
    if (m === 'follow') return this.cams.orbit.target;
    return this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(600).add(this.camera.position);
  }

  /** the sound system under the name the video export uses (exportVideo3d.js: view.sound) */
  get sound() { return this.sounds; }

  /* ---------- video export (exportVideo3d.js, loaded on first use) ---------- */
  exportVideo() {
    import('./exportVideo3d.js').then(m => m.openExport(this)).catch(err => { console.error(err); alert('The video export could not be loaded: ' + err.message); });
  }

  /** next: the map of the demo that opens now - on the same map the downloads go on, it needs the same files */
  destroy(next = null) {
    dropHint(this.camHint);
    this.destroyed = true;                  // (load() and its callbacks stop here)
    if (this.closeExport) this.closeExport();
    if (next !== this.M.d.meta.map) this.downloads.abort(STOPPED);
    clearTimeout(this.missingTimer);
    if (this.idle) cancelIdleCallback(this.idle);
    if (this.missingToast) this.missingToast.remove();
    this.visible = false;
    this.offFocus();
    this.actors.dispose();
    this.viewmodel.dispose();
    this.effects.dispose();
    this.fx.dispose();
    this.tracers.dispose();
    this.sprites.dispose();
    this.items.dispose();
    if (this.mapMarks) this.mapMarks.dispose();
    this.fx.modelBatches.dispose();
    this.shadows.dispose();
    this.xray.dispose();
    this.killfeed.dispose();
    this.cams.dispose();
    if (this.sky) { this.sky.dispose(); this.sky = null; }
    if (this.watchedCtx && this.watchedCtx.onstatechange === this.onCtxState) this.watchedCtx.onstatechange = null;
    this.watchedCtx = null;
    if (this.sounds) { this.sounds.dispose(); this.sounds = null; }
    if (this.offArm) this.offArm();
    if (this.resizeObs) this.resizeObs.disconnect();
    // (the module-level hook and shared textures would keep this view and its demo in memory)
    if (textureArrivals.onArrive === this.onArrive) textureArrivals.onArrive = null;
    if (textureArrivals.upload === this.uploadTexture) textureArrivals.upload = null;
    if (textureArrivals.onFail === this.onTextureFail) textureArrivals.onFail = null;
    clearTimeout(this.redrawTimer);
    releaseStandins();
    this.scene.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    this.renderer.dispose();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.forceContextLoss();
    this.stage.remove();
  }
}
