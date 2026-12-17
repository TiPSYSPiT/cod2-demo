/* Damage - the one place the viewer works it out (DOM-free, in the worker; build.js runs it on the finished data): every hit on a
 * player with its hit location, the victim's health before it, its full and its effective damage (DemoData.hits), and from them
 * the players' damage, team damage, damage per round and ADR. The counterpart of cod4-demo's js/app/damage.js and hits.js.
 *
 * The bullet hits. PlayerCmd_finishPlayerDamage sends every bullet that does damage to a player as an event: EV_BULLET_HIT_*
 * with the surface "flesh" to everybody but the victim, EV_BULLET_HIT_CLIENT_* to the victim (and who watches him): the impact
 * point and the shooter, exact. No damage, no hit location, no weapon, and in the first event no victim:
 *   victim    the living player whose hit boxes are nearest to the impact (a kill's hit: who died); none within VICTIM_DIST: a
 *             bullet into a corpse (flesh as well), no hit
 *   weapon    the one the shooter held
 *   the players stand where they were a server frame before the event's snapshot: it arrives with the next one
 *   location  as the engine picks it (DObjTraceline): the bullet's ray against the model's hit boxes (hitData.js) - a rifle
 *             bullet takes the box of the highest priority on it, the others the first. The boxes stand in a fixed pose per
 *             stance (the real posture needs the 3D view's data), so it is an estimate; a lethal hit on the head is exact (the
 *             obituary names it)
 * The exact sources, where the demo has them:
 *   log       zPAM's damage log of the recording player (zpamHits: his rifle, scoped, shotgun and grenade hits): damage,
 *             health, location
 *   health    the health in the player state: of the recording player and, while he is dead, of whom he watches - before a hit,
 *             and by its drop the damage
 * The full damage of any other hit: the weapon file's, with its falloff and the location's multiplier (Bullet_Fire_Extended),
 * and zPAM's own rules (_callbacksetup.gsc): the shotgun by distance, the neck as the head (and the mounted MG's 100 on the head;
 * its 75 on the body shows in none of the demos so far: there it is the weapon file's 35). A hit that did not
 * kill did less than the health left: a location that would have killed gives way to the next one.
 * The effective damage: min(full damage, health before) - overkill does not count; a lethal hit: the health left. The health is
 * simulated per life: MAX_HEALTH at a round's start and after a death, minus each hit, full again REGEN_MS after the last one
 * (_healthoverlay.gsc; "very hurt" within a second) - set to the exact value where there is one.
 * Shotgun pellets: all that reach a player in one frame are in the demo, but the ones after the pellet that killed did no damage (zPAM's
 * log: never one after it) and are no hits; zPAM counts only the first one beyond 500 units, none from 800.
 * A kill without a bullet (grenade, bash ...) is one hit with the health left, its own damage unknown. NOT in the demo: a
 * grenade's damage that did not kill, dealt by anybody but the recording player.
 * Counted: hits on enemies while a match round is live, up to its decision (zPAM's own rule for its match statistics; without
 * round logic every hit); on teammates apart; on oneself never. ADR = damage / the rounds played (on a team and spawned when the
 * round went live). Checked against zPAM's log: tools/hits/check_hits.mjs. */
C2.define('hits', function (C2) {
  'use strict';
  const MAX_HEALTH = 100, REGEN_MS = 5000;
  const EYE = { stand: 60, crouch: 40, prone: 11 };
  const VICTIM_DIST = 30;          // units from an impact to the nearest hit box of its victim, at most
  const POS_GAP = 150;             // ms: a position this far from t at most
  const KILL_BEFORE = 60, KILL_AFTER = 300;    // a kill's hit: from KILL_AFTER before the obituary to KILL_BEFORE after it
  const CORPSE = 400;              // ms after a death in which a bullet cannot hit that player (nobody is back that fast)
  const LOG_WINDOW = 120;          // ms: the log's time (the server's) and the event's
  const PRIORITY = [1, 9, 9, 9, 8, 7, 6, 6, 6, 6, 5, 5, 4, 4, 4, 4, 3, 3, 0];       // riflePriorityMap
  const HEAD = 2, NECK = 3, TORSO_LOWER = 5;
  const SHOTGUN = 'shotgun_mp', MG = 'mg42_bipod_stand_mp';

  /** an impact P against the hit boxes placed by M (a matrix per box: hitData.js), the bullet coming from O (or null), all in one
   *  space -> {dist: of the impact to the nearest box, boxes(rifle): the boxes' indices, the likeliest first} */
  function testBoxes(M, P, O) {
    const D = C2.hitData, dir = O ? [P[0] - O[0], P[1] - O[1], P[2] - O[2]] : null;
    const past = O ? 1 + 60 / Math.max(60, Math.hypot(dir[0], dir[1], dir[2])) : 1;
    const near = [], ray = [];
    for (let i = 0; i < D.boxes.length; i++) {
      const b = D.boxes[i], m = M[i];
      const into = (x, y, z, k) => m[3 * k] * x + m[3 * k + 1] * y + m[3 * k + 2] * z;
      let e = 0, lo = 0, hi = past;
      for (let k = 0; k < 3; k++) {
        const mn = b[1 + k], mx = b[4 + k], q = into(P[0] - m[9], P[1] - m[10], P[2] - m[11], k), o = Math.max(mn - q, 0, q - mx);
        e += o * o;
        if (!O || lo > hi) continue;
        const p0 = into(O[0] - m[9], O[1] - m[10], O[2] - m[11], k), d = into(dir[0], dir[1], dir[2], k);
        if (Math.abs(d) < 1e-9) { if (p0 < mn || p0 > mx) hi = -1; continue; }
        const t1 = (mn - p0) / d, t2 = (mx - p0) / d;
        lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
      }
      near.push([Math.sqrt(e), i]);
      if (O && lo <= hi) ray.push([lo, i]);
    }
    near.sort((x, y) => x[0] - y[0]);
    return { dist: near[0][0], boxes: rifle => {
      ray.sort((x, y) => (rifle ? PRIORITY[D.boxes[y[1]][0]] - PRIORITY[D.boxes[x[1]][0]] : 0) || x[0] - y[0]);
      return [...new Set([...ray, ...near].map(x => x[1]))];
    } };
  }

  /** impact h against the boxes of a player standing at v (feet, yaw, stance), the bullet coming from eye -> {dist: of the impact
   *  to the nearest box, locs(rifle): the hit locations, the likeliest first} */
  function boxTest(v, h, eye) {
    const D = C2.hitData, a = v.yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const local = p => { const x = p[0] - v.x, y = p[1] - v.y; return [c * x + s * y, -s * x + c * y, p[2] - v.z]; };
    const r = testBoxes(D.poses[v.stance], local([h.x, h.y, h.z]), eye ? local(eye) : null);
    return { dist: r.dist, locs: rifle => [...new Set(r.boxes(rifle).map(i => D.boxes[i][0]))] };
  }

  /** per stance: no hit box reaches further from the player's origin (his feet) than this -> {stance: units} */
  let reach = null;
  function reachOf() {
    if (reach) return reach;
    const D = C2.hitData;
    reach = {};
    for (const [stance, M] of Object.entries(D.poses)) {
      let r = 0;
      M.forEach((m, i) => {
        const b = D.boxes[i];
        r = Math.max(r, Math.hypot(m[9], m[10], m[11]) + Math.hypot(...[0, 1, 2].map(k => Math.max(Math.abs(b[1 + k]), Math.abs(b[4 + k])))));
      });
      reach[stance] = r + 1;                       // (the matrices are rounded)
    }
    return reach;
  }

  /** the full damage of a bullet: weapon w at hit location loc over dist units; o: {zpam, turret, pelvis (eye to pelvis)} */
  function bulletDamage(w, loc, dist, o = {}) {
    if (o.zpam && w === SHOTGUN) {
      const d = o.pelvis != null ? o.pelvis : dist;
      return d <= 280 ? 100 : d <= 400 ? 75 : d <= 500 ? 35 : Math.max(1, Math.trunc(34 * (800 - d) / 300));
    }
    if (o.zpam && o.turret && loc > 0 && loc <= NECK) return 100;
    const W = C2.hitData.weapons[o.turret ? MG : w];
    if (!W) return null;
    const [full, min, from, to, , mult] = W;
    let dmg = full;
    if (dist > from) { const span = to - from, f = (dist - from) / span; dmg = dist >= to || span <= 0 ? min : Math.trunc(full * (1 - f) + min * f); }
    return Math.max(1, Math.trunc(dmg * mult[o.zpam && loc === NECK && !o.neck ? HEAD : loc]));
  }

  /** the server's frame (ms), from the snapshots: a hit's event is in the one after the players' places it was traced with */
  function frameOf(d) {
    const steps = []; for (let i = 1; i < Math.min(400, d.snapTimes.length); i++) steps.push(d.snapTimes[i] - d.snapTimes[i - 1]);
    return steps.length ? Math.min(50, steps.sort((a, b) => a - b)[steps.length >> 1]) : 0;
  }

  /** d: the demo's data; raw: {flesh: [{t, x, y, z, shooter}], client: [{t, victim, shooter, x, y, z}], health: [{t, client, health}]
   *  (change points of the player state)}; sideAt(client, t): 1 axis, 2 allies, else none; weaponName(index, t) */
  function analyze(d, raw, { sideAt, weaponName }) {
    const PF = C2.collect.PF, D = C2.hitData, zpam = /zpam/i.test(d.meta.mod || '');
    // (zPAM 3 leaves a neck hit a neck hit: scr_hitbox_neck_kill came with version 4)
    const neck = zpam && Number.parseFloat(d.meta.zpamVersion) < 4, pov = d.meta.povClient;
    const frame = frameOf(d);
    const clients = Object.keys(d.positions).map(Number).filter(cl => cl < 64);
    /** the snapshot row of player cl nearest to t, -1: none within POS_GAP */
    const rowAt = (cl, t) => {
      const P = d.positions[cl];
      if (!P || !P.t.length) return -1;
      let lo = 0, hi = P.t.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (P.t[m] <= t) lo = m + 1; else hi = m; }
      let i = Math.max(0, lo - 1);
      if (lo < P.t.length && P.t[lo] - t < t - P.t[i]) i = lo;
      return Math.abs(P.t[i] - t) > POS_GAP ? -1 : i;
    };
    const stanceOf = f => (f & PF.PRONE ? 'prone' : f & PF.CROUCH ? 'crouch' : 'stand');
    /** a player at t: the nearest snapshot row -> null without one */
    const at = (cl, t) => {
      const i = rowAt(cl, t), P = d.positions[cl];
      if (i < 0) return null;
      const f = P.flags[i];
      // (none while a weapon is put away and the next one raised: the one before)
      let w = P.weapon ? P.weapon[i] : 0;
      for (let j = i - 1; P.weapon && j >= 0 && t - P.t[j] < 1500 && (!w || weaponName(w, t) === 'none'); j--) w = P.weapon[j];
      return { x: P.x[i], y: P.y[i], z: P.z[i], yaw: P.yaw[i], weapon: w, dead: !!(f & PF.DEAD), turret: !!(f & PF.TURRET),
        stance: stanceOf(f) };
    };
    const eyeOf = s => [s.x, s.y, s.z + EYE[s.stance]];

    /** killed shortly before t: what lies there is the corpse (the player state's "dead" comes a little later) */
    const deaths = new Map();              // client -> the times he was killed, ascending
    for (const k of d.kills) { const a = deaths.get(k.victim); if (a) a.push(k.t); else deaths.set(k.victim, [k.t]); }
    for (const a of deaths.values()) a.sort((x, y) => x - y);
    const below = (a, t, of) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (of(a[m]) < t) lo = m + 1; else hi = m; } return lo; };
    const time = x => x, timeOf = k => k.t;
    const corpse = (cl, t) => { const a = deaths.get(cl), i = a ? below(a, t, time) : 0; return i > 0 && t - a[i - 1] < CORPSE; };
    const far = reachOf();
    /** player cl at t stands too far from impact h (or is dead, not there) to be its victim: further than VICTIM_DIST, or than
     *  the best one so far (a full server: 64 players for each of thousands of hits) */
    const tooFar = (cl, t, h, best) => {
      const i = rowAt(cl, t), P = d.positions[cl];
      if (i < 0 || (P.flags[i] & PF.DEAD)) return true;
      const least = Math.hypot(h.x - P.x[i], h.y - P.y[i], h.z - P.z[i]) - far[stanceOf(P.flags[i])];
      return least > VICTIM_DIST || (!!best && least >= best.b.dist);
    };

    // ---- the bullet hits: both events of a bullet, the victim, the weapon
    const hits = [], seen = new Set();
    const add = (h, victim) => {
      const key = h.t + ':' + h.shooter + ':' + h.x + ':' + h.y + ':' + h.z;
      if (seen.has(key)) return;
      seen.add(key);
      const s = at(h.shooter, h.t - frame), eye = s ? eyeOf(s) : null;
      let best = null;
      for (const cl of victim != null ? [victim] : clients) {
        if (cl === h.shooter || (victim == null && (tooFar(cl, h.t - frame, h, best) || corpse(cl, h.t)))) continue;
        const v = at(cl, h.t - frame);
        if (!v || v.dead) continue;
        const b = boxTest(v, h, eye);
        if (!best || b.dist < best.b.dist) best = { cl, v, b };
      }
      if (!best && victim != null) best = { cl: victim, v: null, b: null };
      if (!best || (victim == null && best.b.dist > VICTIM_DIST)) return;
      const weapon = s ? weaponName(s.weapon, h.t) : null, turret = !!(s && s.turret), v = best.v;
      const W = D.weapons[turret ? MG : weapon], m = v && D.poses[v.stance][0];
      hits.push({ t: h.t, shooter: h.shooter, victim: best.cl, kind: 'bullet', weapon: turret ? MG : weapon, x: h.x, y: h.y, z: h.z,
        distance: eye ? Math.round(Math.hypot(h.x - eye[0], h.y - eye[1], h.z - eye[2])) : null, locs: best.b ? best.b.locs(!!(W && W[4])) : [TORSO_LOWER], turret,
        pelvis: eye && v ? Math.hypot(v.x - eye[0], v.y - eye[1], v.z + m[11] - eye[2]) : null });
    };
    // (who died at t of shooter's bullet, the impact within reach of him: he is the victim, also with somebody else beside him)
    const inOrder = d.kills.every((k, i) => !i || k.t >= d.kills[i - 1].t);
    const died = (h, reach = 60) => {
      for (let i = inOrder ? below(d.kills, h.t - KILL_BEFORE, timeOf) : 0; i < d.kills.length; i++) {
        const k = d.kills[i];
        if (k.t < h.t - KILL_BEFORE) continue;
        if (k.t > h.t + KILL_BEFORE) break;
        if (k.attacker !== h.shooter || k.victim >= 64 || k.victim === h.shooter || k.nade || k.knife || k.bomb) continue;
        const v = at(k.victim, h.t - frame);
        if (v && Math.hypot(v.x - h.x, v.y - h.y) < reach) return k.victim;
      }
      return null;
    };
    for (const h of raw.client) if (h.shooter < 64 && h.shooter !== h.victim) add(h, h.victim);
    for (const h of raw.flesh) if (h.shooter < 64) add(h, died(h));
    const found = hits.length;

    // ---- zPAM's log: the recording player's hits as the server counted them (one entry per bullet or pellet)
    const own = hits.filter(h => h.shooter === pov), taken = new Set();
    for (const z of d.zpamHits || []) {
      const grenade = /grenade/.test(z.weapon);
      let h = null, bd = Infinity;
      if (!grenade) for (const o of own) {
        if (taken.has(o) || Math.abs(o.t - z.t) > LOG_WINDOW) continue;
        const dd = z.hit ? Math.hypot(o.x - z.hit[0], o.y - z.hit[1], o.z - z.hit[2]) : Math.abs(o.t - z.t);
        if (dd < bd) { bd = dd; h = o; }
      }
      if (!h) {
        if (z.victim == null) continue;
        hits.push(h = { t: z.t, shooter: pov, victim: z.victim, kind: grenade ? 'grenade' : 'bullet', weapon: z.weapon, x: z.hit ? z.hit[0] : null, y: z.hit ? z.hit[1] : null,
          z: z.hit ? z.hit[2] : null, distance: null, locs: [0], turret: false, pelvis: null });
      }
      taken.add(h);
      if (z.victim != null) h.victim = z.victim;
      h.weapon = z.weapon;
      h.log = { damage: Math.max(1, Math.trunc(z.damage)), health: z.health, loc: Math.max(0, D.locs.indexOf(z.hitLoc)) };
    }

    // ---- the kills: the hit that killed, or - without a bullet - a hit of their own
    const pair = new Map(), keyOf = (a, b) => a + ':' + b;
    for (const h of hits) { const k = keyOf(h.shooter, h.victim); if (!pair.has(k)) pair.set(k, []); pair.get(k).push(h); }
    const missed = new Map();              // shooter -> his bullet kills without a hit in the demo
    for (const k of d.kills) {
      if (k.attacker >= 64 || k.victim >= 64 || k.suicide || k.world || k.falling) continue;
      const bullet = !k.knife && !k.nade && !k.bomb && (!k.mod || k.headshot) && !/^panzer/.test(k.weaponName || '');
      let h = null;
      for (const o of pair.get(keyOf(k.attacker, k.victim)) || []) {
        if (o.t < k.t - KILL_AFTER || o.t > k.t + KILL_BEFORE || o.kill != null || (o.kind === 'bullet') !== bullet) continue;
        if (!h || o.t >= h.t) h = o;
      }
      if (!h && bullet) { if (!missed.has(k.attacker)) missed.set(k.attacker, []); missed.get(k.attacker).push(k); }
      if (!h) hits.push(h = { t: k.t, shooter: k.attacker, victim: k.victim, kind: bullet ? 'bullet' : k.knife ? 'bash' : k.nade ? 'grenade' : k.bomb ? 'bomb' : 'other',
        weapon: k.weaponName || k.bashWeapon || null, x: null, y: null, z: null, distance: null, locs: [k.headshot ? HEAD : 0], turret: false, pelvis: null });
      h.kill = k.index;
      // (a shotgun: the first pellet that would have killed is the one that did - found below, with the victim's health)
      if (h.weapon === SHOTGUN && h.x != null) { const V = pair.get(keyOf(k.attacker, k.victim)).filter(o => o.t === h.t && o.weapon === SHOTGUN && o.kill == null || o === h); for (const o of V) o.volley = { V, k }; }
      if (k.headshot) h.locs = [HEAD];
      else if (bullet) { h.locs = h.locs.filter(l => l !== HEAD); if (!h.locs.length) h.locs = [4]; }
      if (bullet && k.weaponName && !k.weaponHeuristic && !h.log) h.weapon = k.weaponName;
    }

    for (const h of hits) if (h.kill == null && !h.log && h.kind === 'bullet' && corpse(h.victim, h.t)) h.void = true;

    // ---- the health before each hit and its damage, life by life in time order
    const ev = hits.map(h => ({ t: h.t, k: 1, h }));
    for (const r of d.rounds) ev.push({ t: r.segStart, k: 0 });
    for (const k of d.kills) if (k.victim < 64) ev.push({ t: k.t, k: 2, v: k.victim });
    ev.sort((a, b) => a.t - b.t || a.k - b.k);
    const life = new Map(), H = raw.health;
    /** the index of the last change of the player state's health before t */
    const before = t => { let lo = 0, hi = H.length; while (lo < hi) { const m = (lo + hi) >> 1; if (H[m].t < t) lo = m + 1; else hi = m; } return lo - 1; };
    for (const e of ev) {
      if (e.k === 0) { life.clear(); continue; }
      if (e.k === 2) { life.delete(e.v); continue; }
      const h = e.h;
      if (h.void) continue;
      let s = life.get(h.victim);
      if (!s) life.set(h.victim, s = { hp: MAX_HEALTH, hurt: -Infinity });
      if (h.t - s.hurt >= REGEN_MS) s.hp = MAX_HEALTH;
      // (the health the demo shows)
      const i = before(h.t), shown = i >= 0 && H[i].client === h.victim && H[i].health > 0 && h.t !== s.hurt ? H[i].health : null;
      if (h.log) s.hp = h.log.health; else if (shown != null) s.hp = shown;
      if (s.hp <= 0) s.hp = MAX_HEALTH;                // (a life the simulation missed)
      const hp = s.hp, o = { zpam, neck, turret: h.turret, pelvis: h.pelvis };
      if (h.volley && h.kill == null && (h.log ? h.log.damage >= hp : h.distance != null && bulletDamage(h.weapon, h.locs[0], h.distance, o) >= hp)) {
        const { V, k } = h.volley, last = V.find(q => q.kill != null);
        last.kill = null; h.kill = k.index; h.locs = last.locs;
        for (const q of V.slice(V.indexOf(h) + 1)) q.void = true;
      } else if (zpam && h.weapon === SHOTGUN && h.kill == null && !h.log && h.pelvis > 500) {
        const first = hits.find(q => q.t === h.t && q.shooter === h.shooter && q.victim === h.victim && q.weapon === SHOTGUN);
        if (first !== h || h.pelvis >= 800) { h.void = true; continue; }
      }
      const lethal = h.kill != null;
      let dmg = null, most = null, loc = h.locs[0], source = 'calc';
      if (h.log) { dmg = h.log.damage; loc = h.log.loc; source = 'log'; }
      else if (h.kind === 'bullet' && h.distance != null) {
        if (lethal) { dmg = bulletDamage(h.weapon, loc, h.distance, o); if (dmg != null && dmg < hp) dmg = null; }
        else {
          for (const l of h.locs) { const x = bulletDamage(h.weapon, l, h.distance, o); if (x == null) break; if (x < hp) { dmg = x; loc = l; break; } }
          const n = i >= 0 ? H[i + 1] : null;
          // (the player state's next value, in the hit's snapshot or the one after: what this one hit took)
          if (shown != null && n && n.client === h.victim && n.health > 0 && n.health < hp && n.t - h.t <= 70 &&
            !ev.some(q => q.k === 1 && q.h !== h && q.h.victim === h.victim && Math.abs(q.t - h.t) <= 70)) { dmg = hp - n.health; source = 'health'; }
          // (every place would have killed, but he lived: the damage unknown, at most all but one of his health)
          if (dmg == null && h.weapon && D.weapons[h.weapon] && hp > 1) most = hp - 1;
        }
      }
      h.damage = dmg;
      h.health = hp;
      h.effective = lethal ? hp : dmg == null ? most : Math.min(dmg, hp);
      h.loc = D.locs[loc];
      h.locExact = !!h.log || (lethal && loc === HEAD);
      h.head = loc === HEAD || loc === 1;
      h.lethal = lethal;
      h.source = source;
      // (exact: the server's own numbers)
      h.exact = source !== 'calc' || (lethal && shown != null);
      if (h.effective != null) s.hp = Math.max(0, hp - h.effective);
      s.hurt = h.t;
    }

    for (let i = hits.length - 1; i >= 0; i--) if (hits[i].void) hits.splice(i, 1);

    // ---- what counts, the players' totals
    const isRound = r => r.kind === 'round', roundLogic = d.rounds.some(isRound);
    const liveFrom = r => (r.start != null ? r.start : r.segStart), liveTo = r => (r.end != null ? r.end : r.segEnd);
    const liveRound = t => { const i = C2.events.roundAt(d.rounds, t), r = i >= 0 ? d.rounds[i] : null; return r && isRound(r) && t >= liveFrom(r) && t <= liveTo(r) ? i : -1; };
    const per = new Map(d.players.map(p => [p.client, { dmg: 0, team: 0, hits: 0, approx: 0, byRound: new Map(), missed: 0 }]));
    for (const h of hits) {
      const a = sideAt(h.shooter, h.t), b = sideAt(h.victim, h.t);
      h.team = h.kill != null ? !!d.kills[h.kill].teamkill : (a === 1 || a === 2) && a === b;
      h.round = C2.events.roundAt(d.rounds, h.t);
      h.counted = h.shooter !== h.victim && (!roundLogic || liveRound(h.t) >= 0);
      const s = per.get(h.shooter);
      if (!s || !h.counted || h.effective == null) continue;
      if (h.team) { s.team += h.effective; continue; }
      s.dmg += h.effective;
      s.hits++;
      if (!h.exact) s.approx++;
      s.byRound.set(h.round, (s.byRound.get(h.round) || 0) + h.effective);
    }
    for (const [cl, ks] of missed) { const s = per.get(cl); if (s) s.missed = ks.filter(k => !roundLogic || liveRound(k.t) >= 0).length; }
    for (const p of d.players) {
      const s = per.get(p.client);
      p.roundsPlayed = !roundLogic ? null : d.rounds.filter(r => { if (!isRound(r)) return false; const t = liveFrom(r) + 100, side = sideAt(p.client, t), v = at(p.client, t); return (side === 1 || side === 2) && !!v && !v.dead; }).length;
      // (a demo whose server did not send this player's hits - bullet kills without one: no number, not a low one)
      p.damageIncomplete = s.missed || null;             // (how many of his kills have no hit)
      const ok = found > 0 && !p.damageIncomplete;
      p.damage = ok ? s.dmg : null;
      p.teamDamage = ok ? s.team : null;
      p.damageHits = ok ? s.hits : null;
      p.damageApprox = ok ? s.approx : 0;                // (of these hits: calculated, not the server's own number)
      p.damageByRound = ok ? [...s.byRound].sort((a, b) => a[0] - b[0]).map(([round, damage]) => ({ round, damage })) : null;
      p.adr = ok && p.roundsPlayed ? s.dmg / p.roundsPlayed : null;
    }
    for (const h of hits) { delete h.locs; delete h.log; delete h.pelvis; delete h.volley; }
    d.hits = hits.sort((a, b) => a.t - b.t);
  }

  C2.hits = { analyze, testBoxes, bulletDamage, frameOf, EYE, MG };
});
