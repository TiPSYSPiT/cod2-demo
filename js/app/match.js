/* Match model: DemoData prepared for playback. Shared by the 2D and the 3D view, so both
 * answer "where is player X at time t" with exactly the same rules (interpolation, gaps,
 * deaths, round boundaries). From cod4-demo3d (prepare / sampleAt / trailOf). */
const C2 = window.C2;
const CFG = C2.mapConfig;
const PF = C2.collect.PF;

export const upperBound = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m + 1; else hi = m; } return lo; };
export const lowerBound = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; };

/** shortest signed angle difference b - a in degrees */
const dAngle = (a, b) => ((b - a + 540) % 360) - 180;
export class Match {
  constructor(data, app) {
    const d = data, m = d.meta;
    this.d = d;
    this.app = app;
    this.players = new Map(d.players.map(p => [p.client, p]));
    // world rectangle: the map's exported top-down render (assets/maps/backgrounds.js, the BSP's
    // bounds) > the zPAM radar image > extent of positions. CoD2 has no compass map of its own.
    this.backgrounds = C2.maps && C2.maps.backgrounds ? C2.maps.backgrounds(m.map) : null;
    const toRect = c => ({ minX: Math.min(c[0], c[2]), maxX: Math.max(c[0], c[2]), minY: Math.min(c[1], c[3]), maxY: Math.max(c[1], c[3]) });
    let rect = null, rectSource = null, calibrated = false;
    const bgs = this.backgrounds;
    if (bgs && bgs.topdown) { rect = toRect(bgs.topdown.rect); rectSource = 'top-down render of ' + bgs.key + ' (map bounds from the BSP)'; calibrated = true; }
    else if (bgs && bgs.radar) { rect = toRect(bgs.radar.rect); rectSource = 'zPAM radar calibration of ' + bgs.key; calibrated = true; }
    let bbox = null, zMin = Infinity, zMax = -Infinity;
    for (const p of Object.values(d.positions)) {
      for (let i = 0; i < p.t.length; i++) {
        if (!bbox) bbox = { minX: p.x[i], maxX: p.x[i], minY: p.y[i], maxY: p.y[i] };
        else {
          if (p.x[i] < bbox.minX) bbox.minX = p.x[i]; if (p.x[i] > bbox.maxX) bbox.maxX = p.x[i];
          if (p.y[i] < bbox.minY) bbox.minY = p.y[i]; if (p.y[i] > bbox.maxY) bbox.maxY = p.y[i];
        }
        if (p.z[i] < zMin) zMin = p.z[i]; if (p.z[i] > zMax) zMax = p.z[i];
      }
    }
    if (!rect) {
      const b = bbox || { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 };
      const pad = 300;
      rect = { minX: b.minX - pad, maxX: b.maxX + pad, minY: b.minY - pad, maxY: b.maxY + pad };
      rectSource = 'no calibration: grid fitted to the bounding box of all positions';
    }
    Object.assign(this, { rect, rectSource, calibrated, bbox, zRange: Number.isFinite(zMin) ? [zMin, zMax] : [0, 0] });

    this.colors = new Map();
    for (const p of d.players) this.colors.set(p.client, app.teamColor(p.team));
    this.deaths = new Map();
    for (const k of d.kills) {
      if (!this.deaths.has(k.victim)) this.deaths.set(k.victim, []);
      this.deaths.get(k.victim).push(k);
    }
    // live start per round (end of the strat time); the countdown [segStart, live) is skipped
    this.live = d.rounds.map(r => r.start != null ? r.start : r.segStart);
    this.countdowns = d.rounds.map((r, i) => [r.segStart, this.live[i]]).filter(c => c[1] > c[0]);
    // segment boundaries (restarts): nothing drawn may cross one
    this.bounds = [...new Set(d.rounds.flatMap(r => [r.segStart, r.segEnd]))].sort((a, b) => a - b);
    this.grenades = d.grenades.map(g => prepareGrenade(g));
    this.bombTimes = (d.bombTrack || []).map(e => e.t);
  }

  player(cl) { return this.players.get(cl) || null; }
  name(cl) { const p = this.player(cl); return p ? p.cleanName : (cl === 1022 ? 'World' : 'Client ' + cl); }
  color(cl) { return this.colors.get(cl) || '#a3a3ab'; }

  /** start of the segment (round) containing t */
  epochStart(t) {
    const i = upperBound(this.bounds, t) - 1;
    return i >= 0 ? this.bounds[i] : -Infinity;
  }

  /** position of client cl at time t, interpolated between two samples when they are close
   *  enough (same life, same round, gap <= GAP_MS, no jump); null when dead / not in this life.
   *  -> {x, y, z, yaw, pitch, lean (leanf: -1 .. 1), age (ms since the sample, 0 = interpolated), crouch, prone, firing,
   *  turret, weapon, ps} - the same object again for the same client and time (the last two per client are kept: a
   *  frame asks for a player from several places; callers must not change it) */
  sampleAt(cl, t) {
    const C = this.sampleCache || (this.sampleCache = []);
    const e = C[cl];
    if (e) { if (e.t0 === t) return e.s0; if (e.t1 === t) return e.s1; }
    const s = this.sampleNow(cl, t);
    if (!e) C[cl] = { t0: t, s0: s, t1: NaN, s1: null };
    else { e.t1 = e.t0; e.s1 = e.s0; e.t0 = t; e.s0 = s; }
    return s;
  }
  /** the samples of client cl as drawn: the other players' rounded positions and view angles smoothed within half a
   *  unit / degree of the data (built by the analysis: build.js drawnTrack, PLAN.md steps 95 / 96) -> {x, y, z, yaw,
   *  pitch} (the raw arrays where nothing is smoothed) or null */
  drawn(cl) {
    const P = this.d.positions[cl];
    return P ? P.drawn || P : null;
  }

  sampleNow(cl, t) {
    const P = this.d.positions[cl];
    if (!P || !P.t.length) return null;
    const i = upperBound(P.t, t) - 1;
    if (i < 0) return null;
    const t0 = P.t[i];
    if (P.flags[i] & PF.DEAD) return null;
    const dl = this.deaths.get(cl);
    if (dl) for (const k of dl) if (k.t >= t0 && k.t <= t) return null;      // (=: killed in the snapshot of his last sample)
    if (t0 < this.epochStart(t)) return null;
    const Q = this.drawn(cl);
    let x = Q.x[i], y = Q.y[i], z = Q.z[i], yaw = Q.yaw[i], pitch = Q.pitch[i], age = t - t0, lean = P.lean ? P.lean[i] : 0;
    if (i + 1 < P.t.length && this.epochStart(P.t[i + 1]) <= t0) {
      const t1 = P.t[i + 1];
      const dx = P.x[i + 1] - P.x[i], dy = P.y[i + 1] - P.y[i];
      if (t1 - t0 <= CFG.GAP_MS && Math.hypot(dx, dy) <= CFG.JUMP_UNITS && !(P.flags[i + 1] & PF.DEAD)) {
        const f = (t - t0) / (t1 - t0);
        x += (Q.x[i + 1] - x) * f; y += (Q.y[i + 1] - y) * f; z += (Q.z[i + 1] - z) * f;
        yaw += dAngle(yaw, Q.yaw[i + 1]) * f;
        pitch += dAngle(pitch, Q.pitch[i + 1]) * f;
        if (P.lean) lean += (P.lean[i + 1] - lean) * f;
        age = 0;
      }
    }
    const fl = P.flags[i];
    return { x, y, z, yaw, pitch, lean, age, crouch: !!(fl & PF.CROUCH), prone: !!(fl & PF.PRONE), firing: !!(fl & PF.FIRING), turret: !!(fl & PF.TURRET),
      weapon: P.weapon[i], ps: !!(fl & PF.FROM_PS), i, legs: P.legs ? P.legs[i] : 0, torso: P.torso ? P.torso[i] : 0,
      icon: P.icon ? P.icon[i] : 0 };
  }

  /** grenade gr (this.grenades) in flight at t: its place on its trajectory segment (TR_GRAVITY, else its base - as
   *  prepareGrenade's path) into out -> out, or null before its launch / after it went off. The path's points (gr.pts) are
   *  every 40 ms; the marker and the path's end are here - no step at slow speeds (cod4-demo's) */
  grenadeAt(gr, t, out) {
    const g = gr.g, S = g.segments, det = g.detonation;
    if (!S || !S.length || t < (g.launch != null ? g.launch : g.first) || t > (det ? det.t : g.last + 50)) return null;
    let k = S.length - 1;
    while (k > 0 && segmentStart(S[k]) > t) k--;
    const sg = S[k], dt = Math.max(0, (t - sg[0]) / 1000);
    if (sg[1] === 5) { out[0] = sg[2] + sg[5] * dt; out[1] = sg[3] + sg[6] * dt; out[2] = sg[4] + sg[7] * dt - 0.5 * CFG.GRAVITY * dt * dt; }
    else { out[0] = sg[2]; out[1] = sg[3]; out[2] = sg[4]; }
    return out;
  }

  /** the frame stepping's steps: the first snapshot after t / the last one before t (the demo's own times, d.snapTimes: the
   *  server's snapshot rate - 50 ms apart at sv_fps 20, 33 ms at 30) -> ms, or null past the first / last */
  snapAfter(t) { const S = this.d.snapTimes, i = S ? upperBound(S, t) : 0; return S && i < S.length ? S[i] : null; }
  snapBefore(t) { const S = this.d.snapTimes, i = S ? lowerBound(S, t) - 1 : -1; return i >= 0 ? S[i] : null; }

  /** client cl's last place seen alive in t's round: the sample at t, else (dead, no longer sent) the last one alive before it
   *  in the same round - the 2D camera's POV / Follow centre (view2d.js centre), the same after a step or a seek back as when
   *  played (cod4-demo's lastSeenInto) -> a sample (sampleAt / sampleNow) or null */
  lastSeen(cl, t) {
    const s = this.sampleAt(cl, t);
    if (s) return s;
    const P = this.d.positions[cl];
    if (!P || !P.t.length) return null;
    const ep = this.epochStart(t), i = upperBound(P.t, t) - 1;
    // (the rows while dead are walked back once: the last answer per client is kept - no new sample every frame)
    const C = this.seenCache || (this.seenCache = new Map()), c = C.get(cl);
    if (c && c.i === i && c.ep === ep) return c.s;
    let j;
    for (j = i; j >= 0 && P.t[j] >= ep && (P.flags[j] & PF.DEAD); j--);
    if (j >= 0 && P.t[j] < ep) j = -1;
    const held = j < 0 ? null : this.sampleNow(cl, P.t[j]);
    C.set(cl, { i, ep, s: held });
    return held;
  }

  /** client cl on a mounted MG around t (PLAN.md step 85) -> {turret: the DemoData.turrets entry, t0, t1: the use's
   *  first and last sample, tIn: the sample before it (the server moves the player onto the turret's spot between the
   *  two), on: t within tIn .. t1} or null; margin (ms): also that long after the use (the view's way back).
   *  A use: a run of the client's position samples with EF_USETURRET (PF.TURRET), gaps under 500 ms; its turret: the
   *  recording player's viewlocked_entNum (psWeapon.lock), else the turret nearest to where the player stands (45 -
   *  50 units behind its origin: playerPositionDist); seeking anywhere gives the same answer */
  turretUse(cl, t, margin = 0) {
    const spans = this.turretSpans(cl);
    let lo = 0, hi = spans.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (spans[m].tIn <= t) lo = m + 1; else hi = m; }
    const u = lo > 0 ? spans[lo - 1] : null;
    return u && u.turret && t <= u.t1 + margin ? { turret: u.turret, t0: u.t0, t1: u.t1, tIn: u.tIn, on: t <= u.t1 } : null;
  }
  turretSpans(cl) {
    const C = this.turretSpanCache || (this.turretSpanCache = new Map());
    if (C.has(cl)) return C.get(cl);
    const P = this.d.positions[cl], T = this.d.turrets || [], W = this.d.psWeapon, out = [];
    if (P && T.length) {
      let cur = null;
      for (let i = 0; i < P.t.length; i++) {
        if (!(P.flags[i] & PF.TURRET)) continue;
        if (cur && P.t[i] - cur.t1 < 500) { cur.t1 = P.t[i]; continue; }
        const r = W ? this.psRow(cl, P.t[i]) : -1, ent = r >= 0 && W.lock ? W.lock[r] : -1;
        let turret = ent >= 0 ? T.find(x => x.num === ent) : null;
        if (!turret) {
          let best = 120;
          for (const x of T) { const d = Math.hypot(x.x - P.x[i], x.y - P.y[i]); if (d < best) { best = d; turret = x; } }
        }
        const tIn = i > 0 && P.t[i] - P.t[i - 1] < 500 && !(P.flags[i - 1] & PF.DEAD) ? P.t[i - 1] : P.t[i];
        out.push(cur = { t0: P.t[i], t1: P.t[i], tIn, turret: turret || null });
      }
    }
    C.set(cl, out);
    return out;
  }

  /** the recording player's player state at t (DemoData.psWeapon, one row per snapshot): the row of client cl at or
   *  before t (at most 250 ms old) or -1. With psLerp the one place the first-person weapon, camera and HUD read the
   *  player state from, so they agree */
  psRow(cl, t) {
    const W = this.d.psWeapon;
    if (!W || !W.t.length) return -1;
    const i = upperBound(W.t, t) - 1;
    return i >= 0 && W.client[i] === cl && t - W.t[i] < 250 ? i : -1;
  }
  /** a numeric player state field (psWeapon[key]) of row i at t, interpolated towards the next snapshot as the
   *  positions are (the same client, gap <= GAP_MS) */
  psLerp(i, key, t) {
    const W = this.d.psWeapon, a = W[key];
    let v = a[i];
    if (i + 1 < W.t.length && W.client[i + 1] === W.client[i] && W.t[i + 1] > W.t[i] && W.t[i + 1] - W.t[i] <= CFG.GAP_MS)
      v += (a[i + 1] - v) * Math.min(1, Math.max(0, (t - W.t[i]) / (W.t[i + 1] - W.t[i])));
    return v;
  }

  /** trail of the last TRAIL_MS before t: segments of [x, y, z, age 0..1], broken at gaps / jumps / deaths */
  trailOf(cl, t, ms = CFG.TRAIL_MS) {
    const P = this.d.positions[cl];
    if (!P) return [];
    const from = Math.max(t - ms, this.epochStart(t));
    let i = lowerBound(P.t, from);
    const end = upperBound(P.t, t);
    const segs = [];
    let seg = [], prev = null;
    const brk = () => { if (seg.length > 1) segs.push(seg); seg = []; };
    // the tail: where the player was exactly ms before t, between the two samples around that moment (else the tail would
    // shorten a whole sample at a time - at 0.1x a visible step every snapshot; cod4-demo's)
    if (i > 0 && i < end && P.t[i] > from) {
      const a = i - 1;
      if (!(P.flags[a] & PF.DEAD) && !(P.flags[i] & PF.DEAD) && P.t[a] >= this.epochStart(t) && P.t[i] - P.t[a] <= CFG.GAP_MS &&
          Math.hypot(P.x[i] - P.x[a], P.y[i] - P.y[a]) <= CFG.JUMP_UNITS) {
        const f = (from - P.t[a]) / (P.t[i] - P.t[a]);
        seg.push([P.x[a] + (P.x[i] - P.x[a]) * f, P.y[a] + (P.y[i] - P.y[a]) * f, P.z[a] + (P.z[i] - P.z[a]) * f, (t - from) / ms]);
        prev = a;
      }
    }
    for (; i < end; i++) {
      if (P.flags[i] & PF.DEAD) { brk(); prev = null; continue; }
      if (prev != null) {
        const gap = P.t[i] - P.t[prev];
        const jump = Math.hypot(P.x[i] - P.x[prev], P.y[i] - P.y[prev]);
        if (gap > CFG.GAP_MS || jump > CFG.JUMP_UNITS) brk();
      }
      seg.push([P.x[i], P.y[i], P.z[i], (t - P.t[i]) / ms]);
      prev = i;
    }
    const cur = this.sampleAt(cl, t);
    if (cur && cur.age === 0 && seg.length) seg.push([cur.x, cur.y, cur.z, 0]);
    brk();
    return segs;
  }

  /** the death position of kill k (victim position from the kill, else the last sample <= 2 s old) */
  deathPos(k) {
    if (k.victimPos) return k.victimPos;
    const P = this.d.positions[k.victim];
    const i = P ? upperBound(P.t, k.t) - 1 : -1;
    if (i >= 0 && k.t - P.t[i] <= 2000) return [P.x[i], P.y[i], P.z[i]];
    return null;
  }
  attackerPos(k) {
    if (k.attackerPos) return k.attackerPos;
    const s = this.sampleAt(k.attacker, k.t);
    return s && s.age <= CFG.STALE_MS ? [s.x, s.y, s.z] : null;
  }

  /** the player the POV follows (player state) at time t */
  followedAt(t) {
    const pov = this.d.meta.povClient;
    const P = this.d.positions[pov];
    if (P) { const i = upperBound(P.t, t) - 1; if (i >= 0 && t - P.t[i] < 200 && (P.flags[i] & PF.FROM_PS)) return pov; }
    for (const [cl, Q] of Object.entries(this.d.positions)) {
      const i = upperBound(Q.t, t) - 1;
      if (i >= 0 && t - Q.t[i] < 200 && (Q.flags[i] & PF.FROM_PS)) return Number(cl);
    }
    return pov;
  }

  /** the bomb entry valid at t (nothing from another round) */
  bombAt(t) {
    const T = this.d.bombTrack;
    if (!T || !T.length) return null;
    const i = upperBound(this.bombTimes, t) - 1;
    const e = i >= 0 ? T[i] : null;
    if (!e || e.state === 'none' || e.t < this.epochStart(t)) return null;
    return e;
  }

  /** a team's faction at t (DemoData.teamFactions: from the player models) -> 'american' | 'british' | 'russian' | 'german' | null */
  factionAt(key, t) {
    const F = this.d.teamFactions && this.d.teamFactions[key];
    if (!F || !F.length) return null;
    let f = F[0][1];
    for (const [ft, name] of F) if (ft <= t) f = name; else break;
    return f;
  }

  /** the planted bomb's timer at t -> {left (ms), heuristic} or null (no bomb ticking) */
  bombTimer(t) {
    const e = this.bombAt(t);
    if (!e || e.state !== 'planted' || e.explodeAt == null || t >= e.explodeAt) return null;
    return { left: e.explodeAt - t, heuristic: e.timerSource !== 'clock', source: e.timerSource };
  }

  /** the round at t; between two rounds the last one before t (null before the first) */
  roundAtOrBefore(t) {
    const d = this.d;
    let ri = C2.events.roundAt(d.rounds, t);
    if (ri < 0) for (let i = 0; i < d.rounds.length; i++) if (d.rounds[i].segStart <= t) ri = i;
    return ri >= 0 ? d.rounds[ri] : null;
  }

  /** weapon index held at time t -> internal name (ak47_acog_mp) or null */
  weaponName(index, t) {
    if (!index) return null;
    let list = null;
    for (const w of this.d.weaponLists || []) { if (w.t <= t) list = w.list; else break; }
    return list && index <= list.length ? list[index - 1] : null;
  }
  /** weapon index held at time t -> readable name */
  weaponLabel(index, t) {
    if (!index) return '-';
    const name = this.weaponName(index, t);
    return name ? C2.weapons.label(name) : '#' + index;
  }
}

/** an entity's position and angles at t from one of its trajectories (collect.js trajectory(): pos and apos), as
 *  BG_EvaluateTrajectory: TR_STATIONARY / INTERPOLATE the base, TR_LINEAR base + delta x dt, TR_LINEAR_STOP the same
 *  up to trTime + trDuration, TR_GRAVITY with the gravity on z -> out [x, y, z, pitch, yaw, roll] */
export function evalTrajectory(s, t, out = new Array(6)) {
  const lin = (type, time, dur) => {
    if (type !== 2 && type !== 3 && type !== 5) return 0;
    let tt = t;
    if (type === 3 && dur > 0 && tt > time + dur) tt = time + dur;
    return (tt - time) / 1000;
  };
  const dp = lin(s[1], s[0], s[16]), da = lin(s[9], s[8], s[17]);
  out[0] = s[2] + s[5] * dp; out[1] = s[3] + s[6] * dp; out[2] = s[4] + s[7] * dp;
  if (s[1] === 5) out[2] -= 0.5 * CFG.GRAVITY * dp * dp;
  out[3] = s[10] + s[13] * da; out[4] = s[11] + s[14] * da; out[5] = s[12] + s[15] * da;
  return out;
}

/** when a grenade's trajectory segment begins: its own time (a launch, a bounce: trTime) - but lying still it has none of
 *  the demo's (trTime 0: long before the recording): the snapshot it was first seen in (s[18]) */
const segmentStart = s => (s[1] === 5 || s[18] == null ? s[0] : s[18]);

/** the trajectory of an entity's list that holds at t: the last one seen by then (s[18]), else the first */
export function trajectoryAt(segs, t) {
  for (let i = segs.length - 1; i > 0; i--) if (segs[i][18] <= t) return segs[i];
  return segs[0] || null;
}

/** where a corpse is at t (PLAN.md step 100) - CG_Corpse draws it at its lerpOrigin / lerpAngles: the trajectory the
 *  server gives it after the death (G_RunCorpseMove, collect.js doCorpse) evaluated - TR_GRAVITY falling (never below
 *  where the next snapshot has it: the server stopped it at the floor; and held where it is when the fall starts again
 *  from the same spot - a body the server cannot move restarts it every frame, and once the round is over the last of
 *  those is never followed by another: it would sink through the floor), TR_INTERPOLATE (the death animation's
 *  slide, at rest) its base, between two snapshots blended over the last snapshot interval before the change, as the
 *  client interpolates. A corpse without trajectories (an older DemoData): where it appeared
 *  -> out [x, y, z, pitch, yaw, roll] */
const CORPSE_SNAP_MS = 60;
export function corpseAt(c, t, out = new Array(6)) {
  const S = c.segments;
  if (!S || !S.length) { out[0] = c.x; out[1] = c.y; out[2] = c.z; out[3] = 0; out[4] = c.yaw; out[5] = 0; return out; }
  let i = 0;
  while (i + 1 < S.length && S[i + 1][18] <= t) i++;
  const s = S[i], n = S[i + 1];
  if (s[1] === 5 || s[1] === 2 || s[1] === 3) {
    const p = S[i - 1];
    evalTrajectory(s, p && p[1] === s[1] && p[2] === s[2] && p[3] === s[3] && p[4] === s[4] ? s[0] : Math.max(t, s[18]), out);
    if (n && out[2] < n[4] && (n[1] !== 5 || n[4] <= s[4])) out[2] = n[4];
    return out;
  }
  out[0] = s[2]; out[1] = s[3]; out[2] = s[4]; out[3] = s[10]; out[4] = s[11]; out[5] = s[12];
  if (n && n[1] !== 5) {
    const a = Math.max(s[18], n[18] - CORPSE_SNAP_MS);
    if (t > a) {
      const f = (t - a) / (n[18] - a);
      out[0] += (n[2] - s[2]) * f; out[1] += (n[3] - s[3]) * f; out[2] += (n[4] - s[4]) * f;
      out[3] += dAngle(s[10], n[10]) * f; out[4] += dAngle(s[11], n[11]) * f; out[5] += dAngle(s[12], n[12]) * f;
    }
  }
  return out;
}

/** grenade flight path from the trajectory segments: points [t, x, y, z] every 40 ms */
function prepareGrenade(g) {
  const pts = [];
  const end = g.detonation ? g.detonation.t : g.last + 50;
  const G = CFG.GRAVITY;
  for (let s = 0; s < g.segments.length; s++) {
    const [trTime, trType, bx, by, bz, vx, vy, vz] = g.segments[s];
    const begins = segmentStart(g.segments[s]);
    const from = Math.max(begins, s === 0 ? (g.launch != null ? g.launch : g.first) : begins);
    const to = s + 1 < g.segments.length ? segmentStart(g.segments[s + 1]) : end;
    for (let t = from; t <= to; t += 40) {
      const dt = (t - trTime) / 1000;
      if (trType === 5) pts.push([t, bx + vx * dt, by + vy * dt, bz + vz * dt - 0.5 * G * dt * dt]);
      else { pts.push([t, bx, by, bz]); break; }
    }
  }
  if (g.detonation) pts.push([g.detonation.t, g.detonation.x, g.detonation.y, g.detonation.z]);
  const start = pts.length ? pts[0][0] : (g.detonation ? g.detonation.t : g.first);
  const c = CFG.GRENADE[g.kind] || CFG.GRENADE.other;
  return { g, pts, start, end: g.detonation ? g.detonation.t + c.duration : end + 500, cfg: c };
}
