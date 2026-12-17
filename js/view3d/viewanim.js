/* The first-person weapon's motion at a demo time (viewmodel.js draws it): which of the weapon's view
 * animations play and how far, aiming down the sights, the gun's kick, bob and sway, and the crosshair's
 * spread. Ported from cod4-demo3d (viewanim.js), with CoD2's animation numbers, weapon states and events.
 *
 * Everything is a function of the demo time - nothing is carried from frame to frame - so pausing,
 * seeking and the playback speed need nothing special: the animations run in demo time (faster at 2x /
 * 4x; every shot restarts the fire animation as in the game), and the state after a jump in the timeline
 * is the one the demo gives there.
 *
 * Two sources:
 *   the recorder - the player whose player state the demo holds (the POV, or whom the POV spectates): the
 *     game's own view model state per snapshot (collect.js psWeapon): weapAnim (the animation the client
 *     plays), weaponstate, the offhand grenade, fWeaponPosFrac (ADS), aimSpreadScale (the crosshair),
 *     the view height, the bob cycle, the velocity and the ground entity;
 *   the other players - their weapon events (shots, reloads, rechamber, raise / put away, melee, the
 *     offhand throw; collect.js weapEvents), the legs animation (aiming down the sights: the *_ads ones),
 *     the stance and the positions (speed, jumps) - an approximation. */

// the weapon animation numbers (playerState weapAnim & 0x1ff), matched against the demos: in the weapon
// states they belong to (raising 1 -> 10, dropping 2 -> 9, firing 3 -> 2 / 3 / 5 / 6, rechambering 4 -> 4 / 7,
// reloading 5 -> 11 / 12, reload start 7 -> 13, reload end 9 -> 14, melee 10 / 11 -> 8, offhand 12 / 16 ->
// 17 / 18 (the primary weapon goes down and up again), offhand prepare / hold 13 / 14 -> 19 (the pin))
export const WEAP_ANIMS = ['idle', 'emptyIdle', 'fire', 'lastShot', 'rechamber', 'adsFire', 'adsLastShot', 'adsRechamber',
  'melee', 'drop', 'raise', 'reload', 'reloadEmpty', 'reloadStart', 'reloadEnd', 'altDrop', 'altRaise', 'quickDrop', 'quickRaise',
  'holdFire'];
const LOOPED = new Set(['idle', 'emptyIdle', 'holdFire']);
const ADS_VARIANT = { fire: 'adsFire', lastShot: 'adsLastShot', rechamber: 'adsRechamber' };
const ADS_ANIMS = new Set(['adsFire', 'adsLastShot', 'adsRechamber']);
const FIRE_ANIMS = new Set(['fire', 'lastShot', 'adsFire', 'adsLastShot']);
// the animations that end at a held pose (the gun lowered until the next raise)
const HOLD_END = new Set(['drop', 'quickDrop', 'altDrop']);
// the animations the game plays stretched to the weapon file's time (CG_RegisterWeapon: rate = the animation's
// length / the time; fire, last shot and rechamber play at their own pace). The reload end takes reloadTime there
const STRETCH = { holdFire: 'holdFireTime', melee: 'meleeTime', reload: 'reloadTime', reloadEmpty: 'reloadEmptyTime',
  reloadStart: 'reloadStartTime', reloadEnd: 'reloadTime', raise: 'raiseTime', drop: 'dropTime', altRaise: 'altRaiseTime',
  altDrop: 'altDropTime', quickRaise: 'quickRaiseTime', quickDrop: 'quickDropTime' };
// the weapon states of the offhand throw (WEAPON_OFFHAND_INIT .. WEAPON_OFFHAND_END): the grenade is drawn
// while its pin is pulled and it is thrown (not during the primary weapon's quick drop / raise)
const OFFHAND_STATES = [12, 17];
// demo events (EVENT_NAMES index) of the other players -> animation
const EV = { RELOAD: 150, RELOAD_EMPTY: 151, RELOAD_START: 152, RELOAD_END: 153, RAISE: 154, PUTAWAY: 155, PULLBACK: 157, FIRE: 158,
  FIREB: 159, LASTSHOT: 160, RECHAMBER: 161, MELEE: 163, FIRE_MELEE: 164, PREP_OFFHAND: 165, USE_OFFHAND: 166 };
const EVENT_ANIMS = { [EV.RELOAD]: 'reload', [EV.RELOAD_EMPTY]: 'reloadEmpty', [EV.RELOAD_START]: 'reloadStart', [EV.RELOAD_END]: 'reloadEnd',
  [EV.RAISE]: 'raise', [EV.PUTAWAY]: 'drop', [EV.FIRE]: 'fire', [EV.FIREB]: 'fire', [EV.LASTSHOT]: 'lastShot', [EV.RECHAMBER]: 'rechamber',
  [EV.MELEE]: 'melee', [EV.PREP_OFFHAND]: 'quickDrop', [EV.USE_OFFHAND]: 'quickRaise' };
const SHOT_EVENTS = new Set([EV.FIRE, EV.FIREB, EV.LASTSHOT]);
// no crosshair while the weapon is raised / dropped, reloaded or swung (CG_DrawCrosshair: weapon states 1, 2, 5,
// 10, 11); the other players: the same actions
const NO_RETICLE_STATES = new Set([1, 2, 5, 10, 11]);
const NO_RETICLE_ACTIONS = new Set(['raise', 'drop', 'quickRaise', 'quickDrop', 'altRaise', 'altDrop', 'reload', 'reloadEmpty', 'melee']);
const BLEND = 0.12, FIRE_BLEND = 0.04;        // s: cross-fade between animations (a shot restarts at once)
const ENTITYNUM_NONE = 1023;
const RUN_SPEED = 190;                         // units / s: full movement offsets
const BOB_AMP = [0.007, 0.0075, 0.03], BOB_MAX = 8;   // bg_bobAmplitudeStanding / Ducked / Prone, bg_bobMax

const lower = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m + 1; else hi = m; } return lo - 1; };
const CHUNK = 64;                      // (integral)
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
// a deterministic random number in [0, 1) per shot (the gun kick: the same after every seek)
const hash01 = n => { let x = (n | 0) ^ 0x9e3779b9; x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };

/** the time of step n of the gun's fixed 1/60 s grid: exact on every 50 ms mark - a server frame's time, where the sum of the steps fell
 *  now before, now after it (the gun's inputs of one step then differed from frame to frame) */
const stepTime = n => n * 50 / 3;

export class ViewAnimator {
  /** M: the match; legsName(index) -> the legs animation's name (CharacterLibrary) or null */
  constructor(M, legsName) {
    this.M = M; this.legsName = legsName;
    this.events = new Map();             // client -> {t: Int32Array, ev, w}
    this.dist = new Map();               // client -> cumulative ground distance per position sample
    this.adsLegs = new Map();            // legs anim index -> aiming down the sights
    this.integrals = new WeakMap();      // weapon params -> key -> running integral (integral)
    this.adsFlags = new Map();           // client -> per position sample: its legs animation aims (adsOther)
    this.cursor = [];                    // client -> the position sample adsOther found last (indexAt)
    this.buildRecorder();
  }

  /** the running integral of f (ms x f) from the demo's start to t, on a fixed 50 ms grid built once per owner
   *  (weapon params) and key: what the game accumulates frame by frame since the map started - the idle sway's phase
   *  advances by its speed, which follows the ADS fraction and the held breath. Continuous between frames, the same
   *  for the same t (also after a seek); between grid points f holds its value at the point before. Kept in pieces of CHUNK
   *  points: the integral at the first, f's values - one number where they are all the same (mostly: not aiming); there is a
   *  table per weapon and player (one number per point each: 27 MB in a 31 min demo) */
  integral(owner, key, f, t, fill = null) {
    let byKey = this.integrals.get(owner);
    if (!byKey) this.integrals.set(owner, byKey = new Map());
    let T = byKey.get(key);
    if (!T) {
      const STEP = 50, n = Math.ceil(((this.M.d.meta.durationMs || 0) + 1000) / STEP) + 1;
      byKey.set(key, T = { STEP, n, f, fill, k: 0, next: 0, cum: new Float64Array(Math.ceil(n / CHUNK)), val: [] });
    }
    const i = Math.max(0, Math.min(T.n - 1, Math.floor(t / T.STEP)));
    const STEP = T.STEP, c = Math.floor(i / CHUNK);
    // (the grid built from the start as far as t's piece - the rest as the playback gets there: a player's first first-person
    // frame built the whole demo's, 13 - 17 ms; the same values, PLAN.md step 103)
    if (i >= T.k) {
      const end = Math.min(T.n, (c + 1) * CHUNK) - 1, val = this.grid && this.grid.length >= T.n ? this.grid : (this.grid = new Float32Array(T.n));
      // (fill: f's values for a run of grid points in one pass)
      if (T.fill) T.fill(val, T.k, end, STEP); else for (let j = T.k; j <= end; j++) val[j] = T.f(j * STEP);
      for (let a = T.k; a <= end; a += CHUNK) {
        const b = Math.min(T.n, a + CHUNK);
        let sum = T.next, same = true;
        T.cum[a / CHUNK] = sum;
        for (let j = a; j < b; j++) { sum += val[j] * STEP; if (val[j] !== val[a]) same = false; }
        T.next = sum;
        T.val.push(same ? val[a] : val.slice(a, b));
      }
      T.k = end + 1;
    }
    const V = T.val[c], one = typeof V === 'number';
    let sum = T.cum[c];
    if (V !== 0) for (let j = c * CHUNK; j < i; j++) sum += (one ? V : V[j - c * CHUNK]) * STEP;
    return sum + (one ? V : V[i - c * CHUNK]) * (t - i * STEP);
  }

  /** a client's ADS fraction at tm as gunInputs has it (the recorder's player state, the others' estimate) */
  adsAt(cl, tm, W, P) {
    const r = W ? this.M.psRow(cl, tm) : -1;
    return r >= 0 ? this.M.psLerp(r, 'ads', tm) : this.adsOther(cl, tm, P)[0];
  }

  /** the idle sway's phase at t: the idle speed (hip / ADS by the ADS fraction; 1 without an idle) integrated since
   *  the map's start - the game advances it by speed x frame time. breath: x the recorder's holdBreathScale (the scope
   *  sway on the camera, viewSway) */
  idlePhase(cl, t, W, P, breath = false) {
    const v = k => P[k] || 0;
    const rowOf = tm => (W ? this.M.psRow(cl, tm) : -1);
    const br = tm => { const r = rowOf(tm); return breath && r >= 0 ? this.M.psLerp(r, 'breath', tm) : 1; };
    const tag = cl + (W ? 'w' : 'o') + (breath ? 'b' : '');
    if (P.aimDownSight) {
      const hip = v('hipIdleSpeed'), ads = v('adsIdleSpeed');
      const time = breath ? this.integral(P, 'b' + tag, br, t) : t;
      // (the others' - no player state: adsOther, br 1 - filled in one pass)
      const fill = W ? null : (val, a, b, STEP) => this.adsFill(cl, P, val, a, b, STEP);
      return hip * time + (ads - hip) * this.integral(P, 'a' + tag, tm => this.adsAt(cl, tm, W, P) * br(tm), t, fill);
    }
    const sp = v('hipIdleAmount') ? v('hipIdleSpeed') : 1;
    return sp * (breath ? this.integral(P, 'b' + tag, br, t) : t);
  }

  /* ---------- per demo ---------- */
  /** the recorder's rows: the start of each weapAnim run (the toggle bit marks a restart) */
  buildRecorder() {
    const W = this.M.d.psWeapon;
    this.rec = null;
    if (!W || !W.t.length) return;
    const n = W.t.length, start = new Float64Array(n), first = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const same = i > 0 && W.client[i] === W.client[i - 1] && W.anim[i] === W.anim[i - 1] && W.weapon[i] === W.weapon[i - 1] && W.t[i] - W.t[i - 1] < 500;
      if (same) { start[i] = start[i - 1]; first[i] = first[i - 1]; }
      // a new run started between the snapshots: the middle (the game changed it within that time)
      else { start[i] = i > 0 && W.t[i] - W.t[i - 1] < 500 ? (W.t[i - 1] + W.t[i]) / 2 : W.t[i]; first[i] = i; }
    }
    this.rec = { W, start, first };
  }

  /** a client's weapon events -> {t, ev, w (weapon name)} sorted */
  eventsOf(cl) {
    let E = this.events.get(cl);
    if (E) return E;
    const list = [];
    for (const r of this.M.d.weapEvents || []) if (r[1] === cl && EVENT_ANIMS[r[2]]) list.push([r[0], r[2], this.M.weaponName(r[3], r[0])]);
    list.sort((a, b) => a[0] - b[0]);
    E = { t: Int32Array.from(list, e => e[0]), ev: list.map(e => e[1]), w: list.map(e => e[2]) };
    this.events.set(cl, E);
    return E;
  }

  /** does a legs animation aim down the sights (pb_stand_ads, pb_crouch_ads, pb_rifle_idlea_ads ...) */
  legsAds(index) {
    const k = index & 0x1ff;
    let v = this.adsLegs.get(k);
    if (v === undefined) {
      const name = this.legsName ? this.legsName(k) : null;
      if (name == null) return false;                          // (the animations not loaded yet: asked again)
      v = /_ads/.test(name);
      this.adsLegs.set(k, v);
    }
    return v;
  }

  /** cumulative ground distance of a client's samples (the bob phase of the other players) */
  distOf(cl) {
    let D = this.dist.get(cl);
    if (D) return D;
    const P = this.M.d.positions[cl];
    D = new Float64Array(P ? P.t.length : 0);
    for (let i = 1; i < D.length; i++) {
      const d = Math.hypot(P.x[i] - P.x[i - 1], P.y[i] - P.y[i - 1]);
      D[i] = D[i - 1] + (d < 64 && P.t[i] - P.t[i - 1] < 300 ? d : 0);
    }
    this.dist.set(cl, D);
    return D;
  }

  /* ---------- per frame ---------- */
  /** the recorder's row at t when it is client cl's (and recent) -> index or -1 */
  recorderRow(cl, t) { return this.rec ? this.M.psRow(cl, t) : -1; }

  /** the hands model the server set for the recorder (playerState viewmodelIndex) or null */
  handsOf(cl, t) {
    const ri = this.recorderRow(cl, t);
    return ri >= 0 ? (this.M.d.viewHands || {})[this.rec.W.viewmodel[ri]] || null : null;
  }

  /** the state of client cl's first-person weapon at t.
   *  s: the client's sample (M.sampleAt); entryOf(name) -> the view model entry (viewmodel.js) or null;
   *  clipInfo(name) -> {duration, loop} or null.
   *  -> {weapon, entry, layers [{clip, time, weight, override}], offset {pos [f, l, u], rot [p, y, r] deg},
   *      ads (0..1), adsIn (aiming in), spread (deg), spread255 (aimSpreadScale), fuse (ms), recorder, action} */
  state(cl, t, s, entryOf, clipInfo) {
    const M = this.M;
    const ri = this.recorderRow(cl, t);
    const W = ri >= 0 ? this.rec.W : null;
    // the weapon: the recorder's (the offhand grenade while he throws it), else the sample's
    let wIdx = W ? W.weapon[ri] : s.weapon;
    const animIdx = W ? W.anim[ri] & 0x1ff : -1;
    if (W && W.state[ri] >= OFFHAND_STATES[0] && W.state[ri] <= OFFHAND_STATES[1] && W.offhand[ri] && animIdx !== 17 && animIdx !== 18) wIdx = W.offhand[ri];
    const weapon = M.weaponName(wIdx, t);
    const entry = weapon ? entryOf(weapon) : null;
    // (intermission: the recorder at pm_type 5, PM_INTERMISSION - the view's fov 90, viewmodel.js fov)
    const out = { weapon, entry, layers: [], ads: 0, adsIn: true, spread: 0, spread255: 0, fuse: 0, recorder: !!W, intermission: !!(W && W.pmType[ri] === 5),
      offset: { pos: [0, 0, 0], rot: [0, 0, 0] }, action: null };
    if (!entry) return out;
    const A = entry.anims || {}, P = entry.params || {};
    // the playback rate of an animation and its duration at that rate (s)
    const rate = key => { const c = A[key] && clipInfo(A[key]), tm = STRETCH[key] && P[STRETCH[key]]; return c && tm > 0 && c.duration > 0 ? c.duration / tm : 1; };
    const dur = key => { const c = A[key] && clipInfo(A[key]); return c ? c.duration / rate(key) : null; };
    const has = key => !!(A[key] && clipInfo(A[key]));
    const idleKey = has('idle') ? 'idle' : null;

    // ---- the action: key, time (s) into it, the previous key and its time ----
    let key = null, time = 0, prevKey = null, prevTime = 0, sinceStart = 0;
    if (W) {
      key = WEAP_ANIMS[animIdx] || 'idle';
      const start = this.rec.start[ri];
      time = sinceStart = (t - start) / 1000;
      const f = this.rec.first[ri];
      if (f > 0 && W.client[f - 1] === cl && W.weapon[f - 1] === W.weapon[ri]) {
        prevKey = WEAP_ANIMS[W.anim[f - 1] & 0x1ff] || 'idle';
        prevTime = (t - this.rec.start[f - 1]) / 1000;
      }
      out.fuse = W.fuse[ri];
      out.friend = !!(W.friend && W.friend[ri]);       // the crosshair on a teammate (pm_flags 0x100000)
    } else {
      const E = this.eventsOf(cl);
      let k = lower(E.t, t);
      // events of another weapon (the one put away) do not drive this one
      while (k >= 0 && E.w[k] && E.w[k] !== weapon && E.ev[k] !== EV.PUTAWAY && E.ev[k] !== EV.PREP_OFFHAND) k--;
      if (k >= 0 && t - E.t[k] < 6000) {
        key = this.eventKey(E, k);
        time = sinceStart = (t - E.t[k]) / 1000;
        // the segmented reload (shotgun, bolt-action snipers): the rounds go in (the reload animation, looped) until reload_end
        if (key === 'reloadStart' && dur('reloadStart') != null && time > dur('reloadStart') && has('reload')) {
          const d0 = dur('reloadStart'), d1 = Math.max(0.1, dur('reload'));
          prevKey = 'reloadStart'; prevTime = time;
          time = (time - d0) % d1; key = 'reload'; sinceStart = time;
        } else if (k > 0 && E.t[k] - E.t[k - 1] < 3000 && (!E.w[k - 1] || E.w[k - 1] === weapon)) {
          prevKey = this.eventKey(E, k - 1);
          prevTime = (t - E.t[k - 1]) / 1000;
        }
      }
    }
    // ---- aiming down the sights ----
    let ads = 0, adsIn = true;
    if (W) {
      ads = W.ads[ri];
      if (ri + 1 < W.t.length && W.client[ri + 1] === cl && W.t[ri + 1] > W.t[ri]) ads += (W.ads[ri + 1] - ads) * clamp01((t - W.t[ri]) / (W.t[ri + 1] - W.t[ri]));
      // in or out - which of the weapon's zoom / overlay / crosshair fractions applies: the game's latch
      // (cg.bPositionToADS), "in" from the moment the sights were fully down (0), "out" from fully up (1) - not the
      // direction of the movement (aiming in half-way and back out: still the "in" fractions)
      for (let k = ri, n = 0; k >= 0 && W.client[k] === cl && n < 4096; k--, n++) {
        if (W.ads[k] <= 0) { adsIn = true; break; }
        if (W.ads[k] >= 1) { adsIn = false; break; }
      }
    } else [ads, adsIn] = this.adsOther(cl, t, P);
    // the ADS variant of a shot / rechamber (the recorder's number already says it)
    if (!W && key && ADS_VARIANT[key] && ads > 0.5 && has(ADS_VARIANT[key])) key = ADS_VARIANT[key];
    if (!W && prevKey && ADS_VARIANT[prevKey] && ads > 0.5 && has(ADS_VARIANT[prevKey])) prevKey = ADS_VARIANT[prevKey];
    const actionOn = key && !LOOPED.has(key) && (dur(key) == null || time <= dur(key) || HOLD_END.has(key));
    // no sights during the other actions (the game leaves ADS for a reload, a switch, a melee)
    if (!W && actionOn && !FIRE_ANIMS.has(key) && !ADS_ANIMS.has(key) && key !== 'rechamber') ads = 0;
    out.ads = ads; out.adsIn = adsIn;

    // ---- the layers: the hip set (cross-faded) under the ADS layer ----
    const hip = [];
    const push = (list, k, tm, w) => {
      if (w <= 0.001) return;
      const name = A[k];
      const c = name && clipInfo(name);
      if (!c) { if (k !== 'idle' && idleKey) push(list, 'idle', t / 1000, w); return; }
      const ct = tm * rate(k);
      const x = c.loop || LOOPED.has(k) ? (c.duration > 0 ? ct % c.duration : 0) : Math.min(Math.max(0, ct), c.duration);
      list.push({ clip: name, time: x, weight: w, key: k });
    };
    const blendTime = FIRE_ANIMS.has(key) ? FIRE_BLEND : BLEND;
    if (key && key !== 'idle') {
      const d = dur(key);
      const ended = d != null && !LOOPED.has(key) && time > d && !HOLD_END.has(key);
      if (ended) {
        // back to the idle after the action's end
        const w = clamp01((time - d) / BLEND);
        push(hip, key, d, 1 - w); push(hip, idleKey || key, t / 1000, w);
      } else {
        const w = clamp01(sinceStart / blendTime);
        if (prevKey && w < 1) push(hip, prevKey, prevTime, 1 - w);
        else if (!prevKey && w < 1 && idleKey) push(hip, 'idle', t / 1000, 1 - w);
        push(hip, key, time, prevKey || idleKey ? w : 1);
      }
    } else push(hip, 'idle', t / 1000, 1);
    for (const l of hip) out.layers.push(l);
    // ADS: the weapon's adsUp animation moves only tag_torso - its first frame is the hip position of the hands
    // and the gun (the other animations leave tag_torso at the eye), its last the sights; it plays at the sights'
    // fraction (always: 0 = hip) over the other animations, which keep moving the rest
    if (has('adsUp')) {
      const ov = [];
      push(ov, 'adsUp', (dur('adsUp') || 0) * clamp01(ads), 1);
      for (const l of ov) out.layers.push(Object.assign(l, { override: true }));
    }
    out.action = key;
    out.noReticle = W ? NO_RETICLE_STATES.has(W.state[ri]) : !!(actionOn && NO_RETICLE_ACTIONS.has(key));

    // ---- the motion and the crosshair ----
    this.motion(out, cl, t, s, W, ri, P, ads);
    const sp = this.spread(cl, t, s, W, ri, P);
    out.spread = sp.deg; out.spread255 = sp.scale255;
    return out;
  }

  /** the animation of the other player's event k (put away followed by a raise of the same weapon within
   *  3 s: the quick drop of an offhand throw; the raise after it: quick) */
  eventKey(E, k) {
    const ev = E.ev[k];
    let key = EVENT_ANIMS[ev] || 'idle';
    if (ev === EV.PUTAWAY) {
      for (let j = k + 1; j < E.t.length && E.t[j] - E.t[k] < 3000; j++) if (E.ev[j] === EV.RAISE) { if (E.w[j] === E.w[k]) key = 'quickDrop'; break; }
    } else if (ev === EV.RAISE) {
      for (let j = k - 1; j >= 0 && E.t[k] - E.t[j] < 3000; j--) if (E.ev[j] === EV.PUTAWAY || E.ev[j] === EV.PREP_OFFHAND) { if (E.w[j] === E.w[k]) key = 'quickRaise'; break; }
    }
    return key;
  }

  /** adsOther(cl, i x STEP, P)[0] for the grid points i = from .. to, into val (idlePhase's table): the same values in
   *  one pass - the sample walked to, not searched for, the aim flags read from adsFlagsOf; the ramp's start from an
   *  earlier run by adsOther itself */
  adsFill(cl, P, val, from, to, STEP) {
    const Ps = this.M.d.positions[cl], F = Ps && Ps.legs ? this.adsFlagsOf(cl, Ps) : null;
    if (!F) { for (let g = from; g <= to; g++) val[g] = this.adsOther(cl, g * STEP, P)[0]; return; }
    const T = Ps.t, N = T.length, tin = P.adsTransInTime || 0.25, tout = P.adsTransOutTime || 0.25;
    let i = lower(T, from * STEP);
    for (let g = from; g <= to; g++) {
      const t = g * STEP;
      while (i + 1 < N && T[i + 1] <= t) i++;
      if (i < 0) { val[g] = 0; continue; }
      const on = F[i] === 1, ramp = (on ? tin : tout) * 1000;
      let j = i;
      while (j > 0 && (F[j - 1] === 1) === on && t - T[j - 1] < ramp + 100) j--;
      const start = j > 0 ? (T[j - 1] + T[j]) / 2 : T[j], since = (t - start) / 1000;
      let v0 = on ? 0 : 1;
      if (j > 0 && since * 1000 < ramp) v0 = this.adsOther(cl, start - 0.001, P, 1)[0];
      val[g] = on ? Math.min(1, v0 + since / tin) : Math.max(0, v0 - since / tout);
    }
  }

  /** the last position sample at or before t (lower) - from the one found last when t moved on by little, as it does
   *  along the idle-sway grid and from frame to frame */
  indexAt(cl, T, t) {
    const c = this.cursor[cl], n = T.length;
    if (c >= 0 && c < n && T[c] <= t) {
      if (c + 1 >= n || T[c + 1] > t) return c;
      if (c + 2 >= n || T[c + 2] > t) return (this.cursor[cl] = c + 1);
    }
    return (this.cursor[cl] = lower(T, t));
  }

  /** per position sample of a client: 1 where its legs animation aims down the sights (legsAds), or null while the
   *  animation names are not loaded (legsAds asks again then) */
  adsFlagsOf(cl, Ps) {
    let F = this.adsFlags.get(cl);
    if (F) return F;
    const L = Ps.legs, n = L.length;
    F = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const k = L[i] & 0x1ff;
      if (!this.adsLegs.has(k) && (!this.legsName || this.legsName(k) == null)) return null;
      F[i] = this.legsAds(k) ? 1 : 0;
    }
    this.adsFlags.set(cl, F);
    return F;
  }

  /** the other player's ADS fraction: the legs animation's *_ads since its last change, at the weapon's
   *  transition times -> [fraction, aiming in] */
  adsOther(cl, t, P, depth = 0) {
    const Ps = this.M.d.positions[cl];
    if (!Ps || !Ps.legs) return [0, true];
    const i = this.indexAt(cl, Ps.t, t);
    if (i < 0) return [0, true];
    const F = this.adsFlagsOf(cl, Ps), ads = k => (F ? F[k] === 1 : this.legsAds(Ps.legs[k]));
    const on = ads(i);
    const tin = P.adsTransInTime || 0.25, tout = P.adsTransOutTime || 0.25, ramp = (on ? tin : tout) * 1000;
    // the start of this run of aiming / not aiming (past the ramp's time it no longer matters)
    let j = i;
    while (j > 0 && ads(j - 1) === on && t - Ps.t[j - 1] < ramp + 100) j--;
    const start = j > 0 ? (Ps.t[j - 1] + Ps.t[j]) / 2 : Ps.t[j], since = (t - start) / 1000;
    // the ramp starts where the previous run's had got to (aiming again before the sights were down: no jump to 0 / 1)
    let v0 = on ? 0 : 1;
    if (j > 0 && depth < 4 && since * 1000 < ramp) v0 = this.adsOther(cl, start - 0.001, P, depth + 1)[0];
    return on ? [Math.min(1, v0 + since / tin), true] : [Math.max(0, v0 - since / tout), false];
  }

  /** the gun's offsets from the view -> out.offset (model space: x forward, y left, z up; pitch > 0 down, yaw > 0
   *  left, roll), as the game computes them every frame (CG_CalculateWeaponPosition + BG_CalculateWeaponAngles):
   *  the movement and stance offsets and their rotation followed at the weapon's rates and the idle sway (gunFollow),
   *  the ADS aim pitch, the lean, the bob, the landing dip, the turn sway (sway) and the gun kick (kick) */
  motion(out, cl, t, s, W, ri, P, ads) {
    const pos = out.offset.pos, rot = out.offset.rot, v = k => P[k] || 0;
    const scoped = !!(out.entry.strings && out.entry.strings.adsOverlayShader);
    const now = this.gunInputs(cl, t, s, W, P);
    // the movement / stance offsets, their rotation and the idle sway (followed over the recent past)
    const g = this.gunFollow(cl, t, W, P, scoped);
    const ak = ads === 0 ? 1 : ads < 0.5 ? 1 - 2 * ads : 0;           // (the offsets leave over the first half of the ADS)
    pos[0] += g.pos[0] * ak; pos[1] -= g.pos[1] * ak; pos[2] += g.pos[2] * ak;
    rot[0] += g.rot[0] * ak; rot[1] += g.rot[1] * ak; rot[2] += g.rot[2] * ak;
    rot[0] += g.idle[0]; rot[1] += g.idle[1]; rot[2] += g.idle[2];
    // aiming down the sights: the weapon's adsAimPitch
    if (P.aimDownSight) rot[0] += ads * v('adsAimPitch');
    // leaning: the gun rolls -2 f and slides along the right vector of (0, 0, -2 f), (1 - ADS) x f x 1.6 units (not at
    // full ADS); f = GetLeanFraction(leanf)
    const lf = s && s.lean ? s.lean * (2 - Math.abs(s.lean)) : 0;
    if (lf) {
      rot[2] -= 2 * lf;
      if (ads < 1) { const d = (1 - ads) * lf * 1.6, r = -2 * lf * Math.PI / 180; pos[1] -= Math.cos(r) * d; pos[2] -= Math.sin(r) * d; }
    }
    // bob (BG_CalculateWeaponAngles): angles from the bob cycle, the speed and the stance's bg_bobAmplitude*;
    // less while aiming down the sights (adsBobFactor), none at full ADS with a scope
    const B = this.bobInputs(cl, t, s, W, ri, now.speed, now.crouch ? 1 : 0, now.prone ? 1 : 0), ph = B.cycle + Math.PI / 4;
    const bs = B.speed * 0.16, a1 = Math.min(10, B.amp * bs), a2 = Math.min(10, 1.5 * B.amp * bs);
    const bp = -0.75 * (Math.sin(4 * ph + Math.PI / 2) * 0.2 + Math.sin(2 * ph)) * a1, by = -Math.sin(ph) * a1;
    const br = Math.min(0, Math.sin(ph - 0.4712389) * a2);
    let bk = ads ? 1 - (1 - (P.adsBobFactor != null ? P.adsBobFactor : 1)) * ads : 1;
    if (scoped) bk *= 1 - ads;
    rot[0] += bp * bk; rot[1] += by * bk; rot[2] += br * bk;
    // the landing dip: the recording player's landing event (a quarter of the camera's dip, view3d.js), the others
    // from their fall
    const dip = this.landDip(cl, t);
    if (dip != null) pos[2] += dip * 0.25;
    else if (!W) {
      const land = this.landing(cl, t, W, ri);
      if (land) { const k = Math.min(1, land.speed / 350) * Math.sin(Math.PI * Math.min(1, land.dt / 0.3)) * Math.exp(-land.dt * 4); pos[2] -= 2.2 * k; rot[0] += 2.5 * k; }
    }
    // the turn sway (the gun lags behind the view)
    const sw = this.sway(cl, t, P, ads, scoped);
    rot[0] -= sw.pitch; rot[1] -= sw.yaw; pos[1] -= sw.horiz; pos[2] -= sw.vert;
    // the gun kick: the shots of the last 1.2 s through the weapon's kick spring
    const k = this.kick(cl, t, P, ads);
    rot[0] -= k[0]; rot[1] += k[1];
  }

  /** what the gun's position depends on at time tm: horizontal speed (the recorder's player state interpolated,
   *  the others' from their positions), stance (the eFlags' crouch / prone), the eye height heading for and current
   *  (11 / 40 / 60), the player's speed (g_speed), the ADS fraction, a reload (weapon state 5) */
  gunInputs(cl, tm, s, W, P) {
    const M = this.M;
    const smp = s || M.sampleAt(cl, tm);
    const prone = !!(smp && smp.prone), crouch = !prone && !!(smp && smp.crouch);
    const ri = W ? M.psRow(cl, tm) : -1;
    if (ri >= 0) {
      return { speed: Math.hypot(M.psLerp(ri, 'vx', tm), M.psLerp(ri, 'vy', tm)), prone, crouch,
        vht: W.vht ? W.vht[ri] : prone ? 11 : crouch ? 40 : 60, vhc: M.psLerp(ri, 'vh', tm), gspeed: (W.speed && W.speed[ri]) || 190,
        ads: M.psLerp(ri, 'ads', tm), reload: W.state[ri] === 5 };
    }
    // (the others: the positions are whole units - over 50 ms one unit of rounding was 20 units / s, the speed
    // alternating frame by frame at a crawl and the bob / the prone swing with it; centred over +-100 ms: ~5 units / s,
    // continuous in tm, no lag. A half faster than 600 units / s spans a teleport - a respawn, a spectator's switch -
    // and is left out)
    let speed = 0;
    if (smp) {
      const a = M.sampleAt(cl, tm - 100), b = M.sampleAt(cl, tm + 100);
      const half = p => (p ? Math.hypot(p.x - smp.x, p.y - smp.y) * 10 : Infinity);
      const okA = half(a) <= 600, okB = half(b) <= 600;
      if (okA && okB) speed = Math.hypot(b.x - a.x, b.y - a.y) * 5;      // (the chord over the 200 ms)
      else if (okA || okB) speed = okA ? half(a) : half(b);
    }
    const h = prone ? 11 : crouch ? 40 : 60;
    return { speed, prone, crouch, vht: h, vhc: h, gspeed: 190, ads: this.adsOther(cl, tm, P)[0], reload: false };
  }

  /** gunInputs at step n of the fixed 1/60 s grid (gunFollow, viewSway): the next frame asks for the same 150 steps but one or
   *  two, so the last 256 are kept - for one player and weapon (a change starts over) */
  gunStep(cl, n, W, P) {
    let G = this.gunSteps;
    if (!G || G.cl !== cl || G.W !== W || G.P !== P) G = this.gunSteps = { cl, W, P, n: new Array(256).fill(null), v: new Array(256).fill(null) };
    const k = n & 255;
    if (G.n[k] !== n) { G.v[k] = this.gunInputs(cl, stepTime(n), null, W, P); G.n[k] = n; }
    return G.v[k];
  }

  /** the gun's movement / stance offsets and their rotation as the game follows them frame by frame, simulated over
   *  the last 2.5 s in 1/60 s steps on a fixed time grid (the same t always gives the same result, also after a
   *  seek): the targets are the weapon file's *Move F / R / U and *Rot P / Y / R (stand / ducked / prone) times the
   *  speed's share above *MoveMinSpeed / *RotMinSpeed (none while reloading; the rotation x (1 - ADS)), plus the
   *  stance offsets duckedOfs / proneOfs by the eye height heading for; each axis moves (target - now) x dt x
   *  posMoveRate / posRotRate (posProne* when prone), at least 0.1 units / s, never past the target. The idle sway:
   *  hip / ADS idle amount and speed (by the ADS fraction; 80 and 1 without), the stance factor (idleCrouchFactor /
   *  idleProneFactor) followed at 0.5 / s, its phase advancing by the idle speed; roll / yaw / pitch sin(T x 0.0005 /
   *  0.0007 / 0.001) x amount / 100 -> {pos [f, r, u], rot [p, y, r], idle [p, y, r]} */
  gunFollow(cl, t, W, P, scoped) {
    const v = k => P[k] || 0, STEP = 1000 / 60, SPAN = 2500;
    // (the idle phase: idlePhase - integrated since the map's start; started at this window's start x the speed there
    // it jumped from frame to frame whenever the ADS fraction - the idle speed - changed near the window's start)
    const stance = (i, st, du, pr) => (i.prone ? v(pr) : i.crouch ? v(du) : v(st));
    const targets = i => {
      const minS = stance(i, 'standMoveMinSpeed', 'duckedMoveMinSpeed', 'proneMoveMinSpeed');
      const fm = i.speed <= minS || i.reload ? 0 : clamp01((i.speed - minS) / Math.max(1, i.gspeed - minS));
      const tp = [stance(i, 'standMoveF', 'duckedMoveF', 'proneMoveF') * fm, stance(i, 'standMoveR', 'duckedMoveR', 'proneMoveR') * fm,
        stance(i, 'standMoveU', 'duckedMoveU', 'proneMoveU') * fm];
      if (i.vht === 11) { tp[0] += v('proneOfsF'); tp[1] += v('proneOfsR'); tp[2] += v('proneOfsU'); }
      else if (i.vht === 40) { tp[0] += v('duckedOfsF'); tp[1] += v('duckedOfsR'); tp[2] += v('duckedOfsU'); }
      const minR = stance(i, 'standRotMinSpeed', 'duckedRotMinSpeed', 'proneRotMinSpeed');
      const fr = i.speed <= minR || i.reload ? 0 : clamp01((i.speed - minR) / Math.max(1, i.gspeed - minR)) * (1 - i.ads);
      const tr = [stance(i, 'standRotP', 'duckedRotP', 'proneRotP') * fr, stance(i, 'standRotY', 'duckedRotY', 'proneRotY') * fr,
        stance(i, 'standRotR', 'duckedRotR', 'proneRotR') * fr];
      const tf = i.prone ? (P.idleProneFactor != null ? P.idleProneFactor : 1) : i.crouch ? (P.idleCrouchFactor != null ? P.idleCrouchFactor : 1) : 1;
      return { tp, tr, tf };
    };
    const follow = (cur, tgt, dt, rate) => {
      for (let k = 0; k < 3; k++) {
        if (cur[k] === tgt[k]) continue;
        const d = (tgt[k] - cur[k]) * dt * rate;
        if (tgt[k] <= cur[k]) { cur[k] += Math.min(-0.1 * dt, d); if (cur[k] < tgt[k]) cur[k] = tgt[k]; }
        else { cur[k] += Math.max(0.1 * dt, d); if (cur[k] > tgt[k]) cur[k] = tgt[k]; }
      }
    };
    const idleOf = i => {
      if (P.aimDownSight) return [(v('adsIdleAmount') - v('hipIdleAmount')) * i.ads + v('hipIdleAmount'), (v('adsIdleSpeed') - v('hipIdleSpeed')) * i.ads + v('hipIdleSpeed')];
      return v('hipIdleAmount') ? [v('hipIdleAmount'), v('hipIdleSpeed')] : [80, 1];
    };
    let n = Math.floor((t - SPAN) / STEP), tm = stepTime(n), cur = null, i = null;
    while (true) {
      const next = Math.min(t, stepTime(++n)), dt = (next - tm) / 1000;
      i = next < t ? this.gunStep(cl, n, W, P) : this.gunInputs(cl, t, null, W, P);
      const T = targets(i);
      if (!cur) {
        // (the start of the window: settled at its targets)
        cur = { pos: T.tp.slice(), rot: T.tr.slice(), factor: T.tf };
      } else {
        follow(cur.pos, T.tp, dt, i.vhc === 11 ? v('posProneMoveRate') : v('posMoveRate'));
        follow(cur.rot, T.tr, dt, i.vhc === 11 ? v('posProneRotRate') : v('posRotRate'));
        const tf = scoped && i.ads ? cur.factor : T.tf;
        if (cur.factor < tf) cur.factor = Math.min(tf, cur.factor + dt * 0.5);
        else if (cur.factor > tf) cur.factor = Math.max(tf, cur.factor - dt * 0.5);
      }
      if (next >= t) break;
      tm = next;
    }
    const phase = this.idlePhase(cl, t, W, P);
    const [amt] = idleOf(i);
    let a = cur.factor * amt;
    if (scoped) a *= 1 - i.ads;
    const idle = [Math.sin(phase * 0.001) * a * 0.01, Math.sin(phase * 0.0007) * a * 0.01, Math.sin(phase * 0.0005) * a * 0.01];
    return { pos: cur.pos, rot: cur.rot, idle };
  }

  /** the recording player's scope sway on the camera (BG_CalculateViewAngles, its idle part - client-side, not in
   *  the demo's view angles): while aiming down the sights the weapon's idle amount (hip / ADS by the ADS fraction) x
   *  the stance factor (idleCrouchFactor / idleProneFactor, followed at 0.5 / s while aiming) x the ADS fraction x
   *  holdBreathScale, its phase advancing by the idle speed x holdBreathScale (holding the breath calms it, the gasp
   *  after a long hold speeds it up); pitch / yaw += sin(T x 0.001 / 0.0007) x amount / 100. Simulated over the last
   *  2.5 s in 1/60 s steps (the same t gives the same sway after a seek). entryOf: weapon name -> view model entry ->
   *  [pitch, yaw] (degrees) or null - another player's holdBreathScale is not in the demo */
  viewSway(cl, t, entryOf) {
    const M = this.M, W = this.rec && this.rec.W;
    const ri = this.recorderRow(cl, t);
    if (ri < 0) return null;
    const e = entryOf(M.weaponName(W.weapon[ri], t)), P = e && e.params;
    if (!P || !M.psLerp(ri, 'ads', t)) return null;                   // (none without aiming: the sway x the ADS fraction)
    const v = k => P[k] || 0, STEP = 1000 / 60, SPAN = 2500;
    const idleOf = ads => (P.aimDownSight ? [(v('adsIdleAmount') - v('hipIdleAmount')) * ads + v('hipIdleAmount'), (v('adsIdleSpeed') - v('hipIdleSpeed')) * ads + v('hipIdleSpeed')]
      : v('hipIdleAmount') ? [v('hipIdleAmount'), v('hipIdleSpeed')] : [80, 1]);
    let n = Math.floor((t - SPAN) / STEP), tm = stepTime(n), factor = null, ads = 0;
    while (true) {
      const next = Math.min(t, stepTime(++n)), dt = (next - tm) / 1000;
      const i = next < t ? this.gunStep(cl, n, W, P) : this.gunInputs(cl, t, null, W, P);
      ads = i.ads || 0;
      const tf = i.prone ? (P.idleProneFactor != null ? P.idleProneFactor : 1) : i.crouch ? (P.idleCrouchFactor != null ? P.idleCrouchFactor : 1) : 1;
      if (factor == null) factor = tf;
      else if (ads !== 0 && factor !== tf) factor = factor < tf ? Math.min(tf, factor + dt * 0.5) : Math.max(tf, factor - dt * 0.5);
      if (next >= t) break;
      tm = next;
    }
    // (the phase: integrated since the map's start, as gunFollow's idle)
    const phase = this.idlePhase(cl, t, W, P, true);
    const r = M.psRow(cl, t), breath = r >= 0 ? M.psLerp(r, 'breath', t) : 1;
    const k = factor * idleOf(ads)[0] * ads * breath * 0.01;
    return k ? [Math.sin(phase * 0.001) * k, Math.sin(phase * 0.0007) * k] : null;
  }

  /** the recording player's flinch when hit (CG_DamageFeedback + BG_CalculateViewAngles): the kick is the damage x 0.2
   *  (5 .. 90) along the view - pitch by the damage direction's share forward, roll by its share to the left (no
   *  direction: pitch up by all of it) - rising over 100 ms and falling over the next 400 ms (GetLeanFraction), half as
   *  much at full ADS (x (1 + ADS / 2) with an ADS weapon) -> [pitch, roll] (degrees) or null */
  damageKick(cl, t, entryOf) {
    const M = this.M, W = this.rec && this.rec.W;
    const ri = this.recorderRow(cl, t);
    if (ri < 0 || !W.dmgEv) return null;
    let k = ri;
    while (k > 0 && W.client[k - 1] === cl && t - W.t[k] < 500 && !(W.dmgEv[k] !== W.dmgEv[k - 1] && W.dmgCount[k])) k--;
    if (k <= 0 || W.client[k - 1] !== cl || W.dmgEv[k] === W.dmgEv[k - 1] || !W.dmgCount[k]) return null;
    const dt = t - W.t[k];
    if (dt < 0 || dt >= 500) return null;
    const lf = f => f * (2 - Math.abs(f));
    const ads = M.psLerp(ri, 'ads', t) || 0, e = entryOf(M.weaponName(W.weapon[ri], t));
    let scale = 1 - 0.5 * ads;
    if (ads && e && e.params && e.params.aimDownSight) scale *= 1 + 0.5 * ads;
    const v = dt < 100 ? scale * lf(dt / 100) : (1 - lf((dt - 100) / 400)) * scale;
    const kick = Math.min(90, Math.max(5, W.dmgCount[k] * 0.2));
    if (W.dmgYaw[k] === 255 && W.dmgPitch[k] === 255) return [-kick * v, 0];
    const s = M.sampleAt(cl, W.t[k]);
    if (!s) return null;
    const D2 = Math.PI / 180, dy = W.dmgYaw[k] / 255 * 360 * D2, dp = W.dmgPitch[k] / 255 * 360 * D2;
    const dir = [Math.cos(dp) * Math.cos(dy), Math.cos(dp) * Math.sin(dy), -Math.sin(dp)];
    const vy = s.yaw * D2, vp = s.pitch * D2;
    const fw = [Math.cos(vp) * Math.cos(vy), Math.cos(vp) * Math.sin(vy), -Math.sin(vp)], left = [-Math.sin(vy), Math.cos(vy), 0];
    const kp = (dir[0] * fw[0] + dir[1] * fw[1] + dir[2] * fw[2]) * kick, kr = -kick * (dir[0] * left[0] + dir[1] * left[1]);
    return [kp * v, kr * v];
  }

  /** the recording player's landing dip at t (CG_EntityEvent + CG_CalcViewValues): a landing sets the change
   *  (EV_LANDING: -parm; EV_LANDING_PAIN: the fall height between bg_fallDamageMinHeight 256 and MaxHeight 480 ->
   *  -min(24, 4 + (h - 12) / 26 x 4)); over 150 ms it goes down to it, then back over 300 ms -> units (the camera; the
   *  gun a quarter more) or null without a landing in the last 450 ms */
  landDip(cl, t) {
    const E = this.viewEventsOf(cl).land;
    const k = lower(E.t, t);
    if (k < 0 || t - E.t[k] >= 450) return null;
    const dt = t - E.t[k], ch = E.change[k];
    return dt < 150 ? ch * dt / 150 : ch * (450 - dt) / 300;
  }
  /** the recording player's landings / steps (DemoData.viewEvents) per client: land {t, change}, step {t, change, prev}
   *  (EV_STEP_VIEW: parm - 128, plus 90 % of what is left of the previous step within 100 ms, held within -16 .. 24) */
  viewEventsOf(cl) {
    let r = this.viewEv && this.viewEv.get(cl);
    if (r) return r;
    if (!this.viewEv) this.viewEv = new Map();
    const land = { t: [], change: [] }, step = { t: [], change: [], raw: [] };
    let lastStep = -1e9, lastChange = 0;
    const K = window.C2.constants.EV;
    for (const [t, c, ev, parm] of this.M.d.viewEvents || []) {
      if (c !== cl) continue;
      if (ev === K.STEP_VIEW) {
        const since = t - lastStep;
        let ch = (parm - 128) + (since < 100 ? (100 - since) * lastChange / 100 * 0.9 : 0);
        ch = Math.max(-16, Math.min(24, ch));
        step.t.push(t); step.change.push(ch); step.raw.push(parm - 128); lastStep = t; lastChange = ch;
      } else if (ev >= K.LANDING_PAIN_DEFAULT) {
        const h = parm * 0.01 * (480 - 256) + 256, n = h > 12 ? Math.trunc((h - 12) / 26 * 4 + 4) : 0, c24 = Math.min(24, n);
        if (c24 > 0) { land.t.push(t); land.change.push(-c24); }
      } else if (parm > 0) { land.t.push(t); land.change.push(-parm); }
    }
    r = { land, step };
    this.viewEv.set(cl, r);
    return r;
  }

  /** the bob's inputs: the cycle (rad, BG_GetBobCycle: the recorder's bobCycle / 255 * 2 pi, else the distance
   *  walked, one cycle per 2 steps), the horizontal speed and the stance's amplitude (bg_bobAmplitudeStanding
   *  0.007, Ducked 0.0075, Prone 0.03: the eye height heading for (viewHeightTarget) 40 / 11, else the stance mix) */
  bobInputs(cl, t, s, W, ri, speed, crouch, prone) {
    const M = this.M;
    let cycle;
    if (W) {
      let b = W.bob[ri];
      if (ri + 1 < W.t.length && W.client[ri + 1] === cl && W.t[ri + 1] > W.t[ri]) {
        let d = W.bob[ri + 1] - b; if (d < -128) d += 256;
        b += d * clamp01((t - W.t[ri]) / (W.t[ri + 1] - W.t[ri]));
      }
      cycle = b / 255 * Math.PI * 2 + Math.PI * 2;
    } else {
      const Ps = M.d.positions[cl], D = this.distOf(cl), i = lower(Ps.t, t);
      let d = i >= 0 ? D[i] : 0;
      if (i >= 0 && i + 1 < Ps.t.length && Ps.t[i + 1] > Ps.t[i]) d += (D[i + 1] - D[i]) * clamp01((t - Ps.t[i]) / (Ps.t[i + 1] - Ps.t[i]));
      cycle = d / 96 * Math.PI;
    }
    const vht = W ? (W.vht ? W.vht[ri] : Math.round(W.vh[ri])) : 0;
    const amp = W ? (vht === 40 ? BOB_AMP[1] : vht === 11 ? BOB_AMP[2] : BOB_AMP[0])
      : (1 - crouch - prone) * BOB_AMP[0] + crouch * BOB_AMP[1] + prone * BOB_AMP[2];
    return { cycle, speed, amp };
  }

  /** the first-person camera's bob at t (CG_CalcViewValues: BG_GetVerticalBobFactor / HorizontalBobFactor, at
   *  most bg_bobMax 8 units) -> {up, right} (units) */
  viewBob(cl, t, s) {
    const ri = this.recorderRow(cl, t), W = ri >= 0 ? this.rec.W : null;
    let speed = 0, crouch = 0, prone = 0;
    if (W) speed = Math.hypot(this.M.psLerp(ri, 'vx', t), this.M.psLerp(ri, 'vy', t));
    else {
      const a = this.M.sampleAt(cl, t - 50);
      if (a) speed = Math.hypot(s.x - a.x, s.y - a.y) * 20;
      prone = s.prone ? 1 : 0; crouch = !s.prone && s.crouch ? 1 : 0;
    }
    const B = this.bobInputs(cl, t, s, W, ri, speed, crouch, prone), a = Math.min(BOB_MAX, B.speed * B.amp);
    return { up: (Math.sin(4 * B.cycle + Math.PI / 2) * 0.2 + Math.sin(2 * B.cycle)) * 0.75 * a, right: Math.sin(B.cycle) * a };
  }

  /** the turn sway at t, as the game's BG_CalculateWeaponPosition_Sway tracks it frame by frame (60 frames / s
   *  here, from the view angles of the samples over the last 1.5 s): the view's change per 1/60 s, held within
   *  swayMaxAngle, times swayPitchScale / YawScale (angles) and swayVertScale / HorizScale (offset) is the target
   *  the sway follows at swayLerpSpeed (DiffTrack); while aiming down the sights the ads* values (by the ADS
   *  fraction), none for a scoped weapon -> {pitch, yaw (deg), horiz, vert (units)} */
  sway(cl, t, P, ads, scoped) {
    const out = { pitch: 0, yaw: 0, horiz: 0, vert: 0 };
    if (ads >= 1 && scoped) return out;
    const mix = (k, a) => (P[k] || 0) + ((P[a] || 0) - (P[k] || 0)) * (P.aimDownSight ? ads : 0);
    const max = mix('swayMaxAngle', 'adsSwayMaxAngle'), lerp = mix('swayLerpSpeed', 'adsSwayLerpSpeed');
    const sp = mix('swayPitchScale', 'adsSwayPitchScale'), sy = mix('swayYawScale', 'adsSwayYawScale');
    const sh = mix('swayHorizScale', 'adsSwayHorizScale'), sv = mix('swayVertScale', 'adsSwayVertScale');
    if (!lerp) return out;
    const dt = 1 / 60, track = (tgt, cur) => { const d = tgt - cur, step = d * lerp * dt; return Math.abs(step) > Math.abs(d) ? tgt : cur + step; };
    let prev = this.M.sampleAt(cl, t - 1500);
    for (let k = t - 1500 + dt * 1000; k <= t + 0.5; k += dt * 1000) {
      const s = this.M.sampleAt(cl, Math.min(k, t));
      if (!s || !prev) { prev = s; continue; }
      let dy = s.yaw - prev.yaw; dy = ((dy + 540) % 360) - 180;
      const dp = Math.max(-max, Math.min(max, s.pitch - prev.pitch)), dyc = Math.max(-max, Math.min(max, dy));
      out.horiz = track(sh * dyc, out.horiz); out.vert = track(sv * dp, out.vert);
      out.pitch = track(sp * dp, out.pitch); out.yaw = track(sy * dyc, out.yaw);
      prev = s;
    }
    // (a scope: the sway leaves over the aiming in - it was cut at its first frame, the gun jumping aside)
    if (scoped && ads > 0) { const k = 1 - ads; out.pitch *= k; out.yaw *= k; out.horiz *= k; out.vert *= k; }
    return out;
  }

  /** a fall that ended within 0.6 s before t -> {dt (s since), speed (units / s)} or null */
  landing(cl, t, W, ri) {
    if (W) {
      for (let j = ri; j > 0 && t - W.t[j] < 600 && W.client[j - 1] === cl; j--) {
        if (W.ground[j] !== ENTITYNUM_NONE && W.ground[j - 1] === ENTITYNUM_NONE) return W.vz[j - 1] < -120 ? { dt: (t - W.t[j]) / 1000, speed: -W.vz[j - 1] } : null;
      }
      return null;
    }
    const Ps = this.M.d.positions[cl], i = lower(Ps.t, t);
    for (let j = i; j > 1 && t - Ps.t[j] < 600; j--) {
      const dt0 = (Ps.t[j - 1] - Ps.t[j - 2]) / 1000, dt1 = (Ps.t[j] - Ps.t[j - 1]) / 1000;
      if (!(dt0 > 0 && dt1 > 0) || dt0 > 0.2 || dt1 > 0.2) continue;
      const v0 = (Ps.z[j - 1] - Ps.z[j - 2]) / dt0, v1 = (Ps.z[j] - Ps.z[j - 1]) / dt1;
      // (a fall: also over the 150 ms before, faster than 200 units / s down - a stair step drops as fast for one
      // snapshot, but going down stairs averages at most ~134 units / s; each step was taken for a landing; slower than
      // 2000 units / s - a teleport)
      const b = this.M.sampleAt(cl, Ps.t[j - 1] - 150), v150 = b ? (Ps.z[j - 1] - b.z) / 0.15 : v0;
      if (v0 < -150 && v150 < -200 && v150 > -2000 && v1 > -30) return { dt: (t - Ps.t[j - 1]) / 1000, speed: -v0 };
    }
    return null;
  }

  /** the gun kick's angles (deg: pitch up, yaw) at t, as the game's BG_CalculateWeaponPosition_GunRecoil_
   *  SingleAngle integrates them: every shot adds a speed in the weapon file's range (hip / adsGunKickPitchMin ..
   *  Max, YawMin .. Max; a random number per shot, the same after every seek); per step the angle moves by the
   *  speed (held within gunMaxPitch / gunMaxYaw), a constant acceleration (GunKickAccel) pulls it back, the speed
   *  decays by GunKickSpeedDecay (a share per second) and GunKickStaticDecay (deg / s), held within SpeedMax;
   *  below 0.25 deg and 1 deg / s both rest. Integrated from the shots of the last 1.5 s in 5 ms steps. */
  kick(cl, t, P, ads) {
    const shots = this.shotsOf(cl);
    const k = lower(shots, t);
    let j = k;
    while (j >= 0 && shots[j] > t - 1500) j--;
    if (k < 0 || j === k) return [0, 0];
    const pre = ads > 0.5 ? 'adsGunKick' : 'hipGunKick', g = n => P[pre + n] || 0;
    const accel = g('Accel'), smax = g('SpeedMax'), sdec = g('SpeedDecay'), stat = g('StaticDecay');
    const max = [P.gunMaxPitch || 0, P.gunMaxYaw || 0];
    const ang = [0, 0], spd = [0, 0], dt = 0.005;
    let tm = shots[j + 1], next = j + 1;
    while (tm < t) {
      while (next <= k && shots[next] <= tm) {
        spd[0] += g('PitchMin') + (g('PitchMax') - g('PitchMin')) * hash01(shots[next] * 7 + cl);
        spd[1] += g('YawMin') + (g('YawMax') - g('YawMin')) * hash01(shots[next] * 13 + cl);
        next++;
      }
      for (let a = 0; a < 2; a++) {
        if (Math.abs(ang[a]) <= 0.25 && Math.abs(spd[a]) < 1) { ang[a] = 0; spd[a] = 0; continue; }
        ang[a] += spd[a] * dt;
        if (ang[a] > max[a]) { ang[a] = max[a]; if (spd[a] > 0) spd[a] = 0; }
        else if (ang[a] < -max[a]) { ang[a] = -max[a]; if (spd[a] < 0) spd[a] = 0; }
        if (ang[a] > 0) spd[a] -= accel * dt; else if (ang[a] < 0) spd[a] += accel * dt;
        spd[a] -= sdec * spd[a] * dt;
        spd[a] = spd[a] > 0 ? Math.max(0, spd[a] - stat * dt) : Math.min(0, spd[a] + stat * dt);
        spd[a] = Math.max(-smax, Math.min(smax, spd[a]));
      }
      tm += dt * 1000;
    }
    return ang;
  }

  /** the shot times of a client (fire events: the recorder's and the others') */
  shotsOf(cl) {
    const key = 'shots' + cl;
    if (!this[key]) {
      const a = [];
      for (const r of this.M.d.weapEvents || []) if (r[1] === cl && SHOT_EVENTS.has(r[2])) a.push(r[0]);
      this[key] = Int32Array.from(a);
    }
    return this[key];
  }

  /** the crosshair's spread: the recorder's aimSpreadScale between the stance's minimum and maximum (by the view
   *  height, as the game's BG_GetSpreadForWeapon); the others: the stance by the flags, the scale from the speed
   *  and the recent shots (hipSpreadMoveAdd / FireAdd / DecayRate) -> {deg, scale255} */
  spread(cl, t, s, W, ri, P) {
    const v = k => P[k] || 0;
    let mn, mx, scale;
    if (W) {
      const vh = this.M.psLerp(ri, 'vh', t);
      if (vh <= 40) { const f = (vh - 11) / 29; mn = (v('hipSpreadDuckedMin') - v('hipSpreadProneMin')) * f + v('hipSpreadProneMin'); mx = (v('hipSpreadDuckedMax') - v('hipSpreadProneMax')) * f + v('hipSpreadProneMax'); }
      else { const f = (vh - 40) / 20; mn = (v('hipSpreadStandMin') - v('hipSpreadDuckedMin')) * f + v('hipSpreadDuckedMin'); mx = (v('hipSpreadMax') - v('hipSpreadDuckedMax')) * f + v('hipSpreadDuckedMax'); }
      let a = W.spread[ri];
      if (ri + 1 < W.t.length && W.client[ri + 1] === cl && W.t[ri + 1] > W.t[ri]) a += (W.spread[ri + 1] - a) * clamp01((t - W.t[ri]) / (W.t[ri + 1] - W.t[ri]));
      scale = a / 255;
    } else {
      [mn, mx] = s.prone ? [v('hipSpreadProneMin'), v('hipSpreadProneMax')] : s.crouch ? [v('hipSpreadDuckedMin'), v('hipSpreadDuckedMax')] : [v('hipSpreadStandMin'), v('hipSpreadMax')];
      const a = this.M.sampleAt(cl, t - 100);
      const speed = a ? Math.hypot(s.x - a.x, s.y - a.y) * 10 : 0;
      let fire = 0;
      const shots = this.shotsOf(cl), decay = (s.prone ? v('hipSpreadProneDecay') : s.crouch ? v('hipSpreadDuckedDecay') : v('hipSpreadDecayRate')) || 4;
      for (let k = lower(shots, t); k >= 0 && t - shots[k] < 2000; k--) fire += v('hipSpreadFireAdd') * 0.25 * Math.exp(-decay * (t - shots[k]) / 1000);
      scale = clamp01(clamp01(speed / RUN_SPEED) * Math.min(1, v('hipSpreadMoveAdd') / 5) + fire);
    }
    return { deg: (mx - mn) * scale + mn, scale255: scale * 255 };
  }
}
