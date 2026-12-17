/* One pass over the demo: collects the raw facts the analysis needs.
 * Times are absolute server times here; build.js converts them to "ms since the first snapshot".
 *
 * Sources per snapshot (see PLAN.md):
 * - the player state: the recording client, or the player it follows (pm_flags FOLLOW) - position,
 *   view angles, stance, weapon, health; free spectating (pm_type 4) and dead (6) are not positions
 * - the player entities (eType 1, number = client): every other player the server sends
 * - corpses (eType 2), missiles (eType 4: grenades), event entities (eType 10 + event: obituary,
 *   explosions, bullet impacts ...)
 * - the client states: name and team of every client
 * - the server commands (chat, messages, scores, round restarts, config string updates) */
C2.define('collect', function (C2) {
  'use strict';
  const { u2f } = C2.msg;
  const { ES, CS, PS } = C2.delta;
  const K = C2.constants;
  const { decode } = C2.servercmd;
  const EV = K.EV;

  const E = {
    type: ES.eType, flags: ES.eFlags, posType: ES['pos.trType'], posTime: ES['pos.trTime'],
    px: ES['pos.trBase[0]'], py: ES['pos.trBase[1]'], pz: ES['pos.trBase[2]'],
    vx: ES['pos.trDelta[0]'], vy: ES['pos.trDelta[1]'], vz: ES['pos.trDelta[2]'],
    pitch: ES['apos.trBase[0]'], yaw: ES['apos.trBase[1]'], roll: ES['apos.trBase[2]'],
    aType: ES['apos.trType'], aTime: ES['apos.trTime'], aDelta: [0, 1, 2].map(i => ES['apos.trDelta[' + i + ']']),
    posDur: ES['pos.trDuration'], aDur: ES['apos.trDuration'],
    other: ES.otherEntityNum, attacker: ES.attackerEntityNum, parm: ES.eventParm, weapon: ES.weapon,
    seq: ES.eventSequence, events: [0, 1, 2, 3].map(i => ES['events[' + i + ']']),
    parms: [0, 1, 2, 3].map(i => ES['eventParms[' + i + ']']), surf: ES.surfType, index: ES.index,
    legs: ES.legsAnim, torso: ES.torsoAnim, lean: ES.leanf, clientNum: ES.clientNum, time: ES.time, time2: ES.time2,
    scale: ES.scale, delay: ES['angles2[1]'], dir: [0, 1, 2].map(i => ES['origin2[' + i + ']']),
    torsoPitch: ES.fTorsoPitch, waistPitch: ES.fWaistPitch, ground: ES.groundEntityNum,
    aim: [ES['angles2[0]'], ES['angles2[1]']], loopSound: ES.loopSound, headIcon: ES.iHeadIcon, headIconTeam: ES.iHeadIconTeam,
    // a player's movement direction against the view (ps.movementYaw - BG_PlayerStateToEntityState puts it in
    // angles2[1]: +90 left, 45 forward-left, 0 forward / back, -90 right; the prone direction when prone)
    moveYaw: ES['angles2[1]']
  };
  const P = {
    client: PS.clientNum, pmType: PS.pm_type, pmFlags: PS.pm_flags, eFlags: PS.eFlags, weapon: PS.weapon,
    ox: PS['origin[0]'], oy: PS['origin[1]'], oz: PS['origin[2]'], pitch: PS['viewangles[0]'], yaw: PS['viewangles[1]'],
    seq: PS.eventSequence, events: [0, 1, 2, 3].map(i => PS['events[' + i + ']']),
    parms: [0, 1, 2, 3].map(i => PS['eventParms[' + i + ']']), legs: PS.legsAnim, torso: PS.torsoAnim,
    lean: PS.leanf, moveYaw: PS.movementDir, viewHeight: PS.viewHeightCurrent, damageEvent: PS.damageEvent, damageYaw: PS.damageYaw,
    damageCount: PS.damageCount, damagePitch: PS.damagePitch, hint: PS.cursorHint, hintString: PS.cursorHintString,
    mantleFlags: PS['mantleState.flags'],
    // the first-person weapon (viewanim.js): the view animation (index + 0x200 restart toggle), weapon state,
    // offhand grenade, ADS fraction, crosshair spread (0..255), hands model, bob cycle, velocity, ground
    weapAnim: PS.weapAnim, weaponState: PS.weaponstate, offhand: PS.offHandIndex, ads: PS.fWeaponPosFrac,
    spread: PS.aimSpreadScale, viewmodel: PS.viewmodelIndex, bob: PS.bobCycle, ground: PS.groundEntityNum,
    vel: [0, 1, 2].map(i => PS['velocity[' + i + ']']), breath: PS.holdBreathScale, fuse: PS.grenadeTimeLeft,
    // the HUD (hud.js): the weapons owned (two bit fields)
    weapBits: [PS['weapons[0]'], PS['weapons[1]']],
    // the first-person weapon's position (viewanim.js): the player's speed (g_speed), the eye height it heads for
    speed: PS.speed, viewHeightTarget: PS.viewHeightTarget,
    // on a mounted MG (turret_use): viewlocked 1 and the turret entity (viewlocked_entNum)
    viewlocked: PS.viewlocked, lockEnt: PS.viewlocked_entNum
  };
  const C = { team: CS.team, model: CS.modelindex, name: [0, 4, 8, 12, 16, 20, 24, 28].map(i => CS['name[' + i + ']']),
    attach: [0, 1, 2, 3, 4, 5].map(i => CS['attachModelIndex[' + i + ']']) };
  const SHOT_EVENTS = new Set([EV.FIRE_WEAPON, EV.FIRE_WEAPONB, EV.FIRE_WEAPON_LASTSHOT, EV.FIRE_WEAPON_MG42]);
  // the weapon events of every player (EV_RELOAD .. EV_USE_OFFHAND): what the first-person weapon of a
  // player without a player state plays (viewanim.js)
  const WEAP_EVENTS = new Set([EV.RELOAD, EV.RELOAD_FROM_EMPTY, EV.RELOAD_START, EV.RELOAD_END, EV.RAISE_WEAPON, EV.PUTAWAY_WEAPON,
    EV.PULLBACK_WEAPON, EV.FIRE_WEAPON, EV.FIRE_WEAPONB, EV.FIRE_WEAPON_LASTSHOT, EV.RECHAMBER_WEAPON, EV.MELEE_SWIPE, EV.FIRE_MELEE,
    EV.PREP_OFFHAND, EV.USE_OFFHAND, EV.EJECT_BRASS]);
  // the weapon events with a sound of the weapon file (sound.js WSND): event -> key (prep / use offhand: the
  // grenade is the event parm)
  const WEAPON_SOUND = new Map([[EV.RELOAD, 'reload'], [EV.RELOAD_FROM_EMPTY, 'reloadempty'], [EV.RELOAD_START, 'reloadstart'],
    [EV.RELOAD_END, 'reloadend'], [EV.RECHAMBER_WEAPON, 'rechamber'], [EV.RAISE_WEAPON, 'raise'], [EV.PUTAWAY_WEAPON, 'putaway'],
    [EV.WEAPON_ALT, 'alt'], [EV.PULLBACK_WEAPON, 'pullback'], [EV.PREP_OFFHAND, 'pullback'], [EV.USE_OFFHAND, 'throw']]);
  const ITEM_EVENTS = new Set([EV.ITEM_PICKUP, EV.AMMO_PICKUP, EV.EMPTY_OFFHAND]);
  const EXPLOSIONS = new Set([EV.GRENADE_EXPLODE, EV.ROCKET_EXPLODE, EV.ROCKET_EXPLODE_NOMARKS, EV.CUSTOM_EXPLODE,
    EV.CUSTOM_EXPLODE_NOMARKS]);
  const IMPACTS = new Set([EV.BULLET_HIT_SMALL, EV.BULLET_HIT_LARGE, EV.SHOTGUN_HIT, EV.BULLET_HIT_AP]);
  const FLESH = K.SURFACES.indexOf('flesh');
  const CLIENT_HITS = new Set([EV.BULLET_HIT_CLIENT_SMALL, EV.BULLET_HIT_CLIENT_LARGE]);

  /* position flags */
  // LINKED: held by an entity (zPAM / stock S&D link a planting / defusing player to the bomb trigger):
  // the POV's pm_type NORMAL_LINKED; another player: no ground entity (also true in the air)
  // TURRET: on a mounted MG (EF_USETURRET) - the gun is the turret, the player's own weapon is not drawn
  // ADS: aiming down the sights (EF_ADS; the player state's pm_flags 0x40), MANTLE: climbing over (EF_MANTLE) - both
  // steer the body's angles (controllers.js)
  const PF = { TRANSMITTED: 1, CROUCH: 2, PRONE: 4, FIRING: 8, DEAD: 16, FROM_PS: 32, LINKED: 64, TURRET: 128, ADS: 256, MANTLE: 512 };
  const ENTITYNUM_NONE = 1023;

  // a track's columns: typed, grown by doubling (plain arrays took a third of the parsing time); n: the samples in use
  const COLS = [['t', Float64Array], ['x', Float32Array], ['y', Float32Array], ['z', Float32Array], ['yaw', Float32Array], ['pitch', Float32Array],
    ['flags', Uint16Array], ['weapon', Uint8Array], ['legs', Uint16Array], ['torso', Uint16Array], ['lean', Float32Array], ['torsoPitch', Float32Array],
    ['waistPitch', Float32Array], ['icon', Uint8Array], ['moveYaw', Int8Array]];
  class PosTrack {
    constructor() {
      this.n = 0; this.cap = 0;
      for (const [k, T] of COLS) this[k] = new T(0);
    }
    /** icon: the player's sprites (CG_PlayerSprites) - bits 0-3 the script's head icon (config string 30 + n), 4-5 the
     *  team that sees it (0 every team, 1 axis, 2 allies, 3 spectators), 6 talking (EF_TALK), 7 connection problem */
    push(t, x, y, z, yaw, pitch, flags, weapon, legs, torso, lean, torsoPitch = 0, waistPitch = 0, icon = 0, moveYaw = 0) {
      const n = this.n;
      if (n && this.t[n - 1] === t) return;               // one sample per snapshot time
      if (n === this.cap) { this.cap = n * 2 || 1024; for (const [k, T] of COLS) { const a = new T(this.cap); a.set(this[k]); this[k] = a; } }
      this.t[n] = t; this.x[n] = x; this.y[n] = y; this.z[n] = z;
      this.yaw[n] = yaw; this.pitch[n] = pitch; this.flags[n] = flags; this.weapon[n] = weapon;
      this.legs[n] = legs; this.torso[n] = torso; this.lean[n] = lean || 0;
      this.torsoPitch[n] = torsoPitch || 0; this.waistPitch[n] = waistPitch || 0;    // (prone on a slope)
      this.icon[n] = icon; this.moveYaw[n] = Math.max(-90, Math.min(90, Math.round(moveYaw || 0)));
      this.n = n + 1;
    }
  }

  /** the 8 name words of a client state -> string (latin-1) */
  function clientName(st) {
    let s = '';
    for (const slot of C.name) {
      const v = st[slot];
      for (let k = 0; k < 4; k++) {
        const ch = (v >>> (8 * k)) & 255;
        if (!ch) return s;
        s += String.fromCharCode(ch);
      }
    }
    return s;
  }

  /** issues: the list the parts that could not be read go to (one for all sections of a demo) */
  function createCollector(issues = []) {
    const c = {
      gamestate: null,
      cs: new Map(),                // current config strings
      csInitial: null,
      csChanges: [],                // {t, index, old, value}
      commands: [],                 // {t, seq, text, d}
      names: new Map(),             // client -> {name, clantag}
      nameHistory: [],              // {t, client, name, clantag, source}
      teamTimeline: [],             // {t, client, team}
      modelTimeline: [],            // {t, client, model, attach: [model indices]}
      slotEvents: [],               // {t, client, kind: 'connected'|'disconnected'}
      kills: [],                    // {t, victim, attacker, parm, victimPos, attackerPos, attackerWeapon}
      tracks: new Map(),            // client -> PosTrack
      corpses: [],                  // {client, t0, t1, x, y, z, yaw, legs, torso, segments: trajectories as they change}
      grenades: new Map(),          // key -> grenade
      items: [],                    // {num, index, t0, t1, segments}: the items on the ground (eType 3; index = the weapon)
      earthquakes: [],              // [t, scale, duration ms, radius, x, y, z] (EV_EARTHQUAKE)
      mgFire: [],                   // [t, x, y, z]: the mounted MGs' shots (EV_FIRE_WEAPON_MG42 of the turret: a camera shake)
      // client -> [t]: the same shots by their user (the turret's otherEntityNum, set by turret_use): the turret's muzzle
      // flash - kept apart from shots: the player's own weapon does not fire (its kick, spread, the shot statistics)
      turretShots: new Map(),
      grenadeOrder: [],
      detonations: [],              // explosions without a matching grenade
      scoreboards: [],              // {t, axis, allies, entries}
      teamScores: [],               // {t, axis, allies} after each G / H (the first pair also from a scoreboard)
      restarts: [],                 // server times of 'n' (fast restart = new round)
      hudTimers: [],                // {t, type, end} HUD countdowns seen by the POV (round clock, strat time)
      hudClocks: [],                // {t, end} HUD clocks counting down (type 11 / 12, setClock: the bomb timer)
      bombModels: [],               // {t, x, y, z, pitch, yaw, roll} the planted bomb (script model xmodel/mp_tntbomb) when it appears
      issues,
      firstTime: null, lastTime: null,
      snapshots: 0,
      snapTimes: new Int32Array(4096), snapN: 0,   // every snapshot's server time (frame stepping: build.js snapTimes)
      povStates: [],                // {t, client, health, pmType, weapon, damageCount}
      shots: new Map(),             // client -> [t] of fire events
      // the recording player's weapon per snapshot (the player state: viewanim.js)
      psWeapon: { t: [], client: [], anim: [], state: [], weapon: [], offhand: [], ads: [], spread: [], viewmodel: [], bob: [],
        vx: [], vy: [], vz: [], ground: [], vh: [], breath: [], hold: [], fuse: [], friend: [], lock: [],
        // the HUD's player-state parts (hud.js): pm_flags (stance, prone blocked), the cursor hint and its string, the
        // mantle hint flag, the maximum health, the damage feedback (CG_DamageFeedback: event counter, yaw, pitch, count)
        pmf: [], hint: [], hintStr: [], mantle: [], maxHealth: [], dmgEv: [], dmgYaw: [], dmgPitch: [], dmgCount: [],
        pmType: [], health: [], ammoRef: [], objRef: [], hudRef: [], speed: [], vht: [] },
      // the recording player's landings and steps (EV_LANDING*, EV_LANDING_PAIN*, EV_STEP_VIEW: [t, client, event,
      // parm]): the first-person camera's and weapon's landing dip and the stair-step smoothing (view3d.js)
      viewEvents: [],
      // the recording player's HUD state (hud.js): the distinct ammo states ([weapons bits 0, 1, ammo[64],
      // clip[64]]), objective lists and HUD element lists (the elements in use, current then archival, after a
      // header [count current, count archival]) psWeapon's rows point to
      psTables: { ammo: [], obj: [], hud: [] },
      weapEvents: [],               // [t, client, event, weapon] (WEAP_EVENTS)
      itemEvents: [],               // [t, client, event, parm]: weapon / ammo pickups (parm: the item = weapon index), out of grenades
      impacts: [],                  // [t, x, y, z, dir, surfType, weapon, event]
      hitsTaken: [],                // bullet hits on the recording player or whom he watches: {t, victim, attacker, x, y, z}
      fleshHits: [],                // bullet hits on everybody else, and on corpses: {t, shooter, x, y, z} (hits.js)
      playFx: [],                   // [t, x, y, z, effect id]
      // the looping effects the server runs (playLoopedFx: the maps' ambient smoke, dust ... when the
      // server allows them - zPAM's rules switch them off): num -> {fx: config string index, delay (ms),
      // x y z, dir, t0, t1 (first / last seen)}
      loopFx: new Map(),
      // the sounds of the 3D view (CG_EntityEvent): [t, kind, a, b, x, y, z, entity]; kind 1 shot (a = weapon
      // index, b = 1 last shot), 2 footstep (a = surface, b = 0 run / 1 walk / 2 prone), 3 landing (a = surface,
      // b = 1 with fall damage), 4 melee (a = weapon, b = 0 swing / 1 hit / 2 into the world), 5 explosion
      // (a = weapon index, b = surface, smoke: custom explode), 6 bullet impact (a = surface, b = 1 large),
      // 7 sound alias (a = sound index: config string 590 + a), 8 weapon sound (a = weapon, b = WEAPON_SOUND
      // key), 9 jump (a = surface), 10 foliage, 11 grenade bounce (a = surface), 12 out of ammo,
      // 13 bullet into a player (a = surface, b = 1 large)
      sndEvents: [],
      // the bullets' paths (the tracers, the whizby): world and player hits [t, eye x y z of the shooter, impact x y z, shooter]
      whizEvents: [],
      // the entities' loop sounds (entityState.loopSound: the planted bomb, an MG firing, map fires):
      // [t0, t1, sound index, x, y, z, entity]
      loopSounds: [],
      // the mounted MGs (eType turret): num -> {x, y, z, yaw (the stand), t: [], pitch: [], aimYaw: []} - the gun's
      // aim relative to the stand (angles2: CG_UpdateTurretBones turns tag_aim / tag_aim_animated by it; idle
      // ones rest at pitch -20); a sample when it changes, plus the unchanged one before (for interpolation)
      turrets: new Map()
    };
    const track = cl => { let t = c.tracks.get(cl); if (!t) c.tracks.set(cl, t = new PosTrack()); return t; };
    const addTime = (map, cl, t) => { let a = map.get(cl); if (!a) map.set(cl, a = []); if (a[a.length - 1] !== t) a.push(t); };
    const SURF = K.SURFACES.length;
    /** the sound of a player event ev at x y z (entity number src; surf: the entity's surface type; own: from
     *  the player state - the offhand pin pull and throw are the local player's only, CG_EntityEvent) */
    const playerSound = (ev, parm, weapon, x, y, z, src, t, surf = 0, own = false) => {
      const S = c.sndEvents;
      if (SHOT_EVENTS.has(ev)) S.push([t, 1, weapon, ev === EV.FIRE_WEAPON_LASTSHOT ? 1 : 0, x, y, z, src]);
      else if (ev >= EV.FOOTSTEP_RUN_DEFAULT && ev < EV.JUMP_DEFAULT) {
        const k = ev - EV.FOOTSTEP_RUN_DEFAULT;
        S.push([t, 2, k % SURF, Math.floor(k / SURF), x, y, z, src]);
      } else if (ev >= EV.JUMP_DEFAULT && ev < EV.LANDING_DEFAULT) S.push([t, 9, ev - EV.JUMP_DEFAULT, 0, x, y, z, src]);
      else if (ev >= EV.LANDING_DEFAULT && ev < EV.FOLIAGE_SOUND) S.push([t, 3, (ev - EV.LANDING_DEFAULT) % SURF, ev >= EV.LANDING_PAIN_DEFAULT ? 1 : 0, x, y, z, src]);
      else if (ev === EV.FOLIAGE_SOUND) S.push([t, 10, 0, 0, x, y, z, src]);
      else if (ev === EV.MELEE_SWIPE || ev === EV.MELEE_HIT || ev === EV.MELEE_MISS) S.push([t, 4, weapon, ev === EV.MELEE_HIT ? 1 : ev === EV.MELEE_MISS ? 2 : 0, x, y, z, src]);
      else if (ev === EV.SOUND_ALIAS || ev === EV.SOUND_ALIAS_AS_MASTER) S.push([t, 7, parm, 0, x, y, z, src]);
      else if (ev === EV.GRENADE_BOUNCE) S.push([t, 11, surf, 0, x, y, z, src]);
      else if (ev === EV.NOAMMO) S.push([t, 12, weapon, 0, x, y, z, src]);
      // a pickup (CG_EntityEvent: the item's pickup / ammo pickup sound at the player; the item = the weapon of that index)
      else if ((ev === EV.ITEM_PICKUP || ev === EV.AMMO_PICKUP) && parm) S.push([t, 8, parm, ev === EV.ITEM_PICKUP ? 'pickup' : 'ammopickup', x, y, z, src]);
      else if (WEAPON_SOUND.has(ev)) {
        const key = WEAPON_SOUND.get(ev);
        if (ev === EV.PREP_OFFHAND || ev === EV.USE_OFFHAND) { if (own) S.push([t, 8, parm, key, x, y, z, src]); }
        else S.push([t, 8, weapon, key, x, y, z, src]);
      }
    };
    // per entity number (0 .. 1023) - the event entity there last: in which snapshot, its type and time (an event fires once);
    // the states of the previous snapshot (entA, the numbers in use: numsA) and of this one (entB), swapped after each
    const evSnap = new Int32Array(1024).fill(-9), evType = new Int32Array(1024), evTime = new Int32Array(1024);
    let entA = new Array(1024).fill(null), entB = new Array(1024).fill(null), numsA = [], numsB = [], snapNo = 0;
    const forgetEntities = () => { for (const n of numsA) entA[n] = null; numsA.length = 0; };
    const lastClient = new Map();   // client -> client state
    let prevPsSeq = null, prevPsClient = -1, lastScores = { axis: null, allies: null };
    const lastWeapon = new Map();   // client -> weapon index held (last sample)
    const lastPos = new Map();      // client -> [t, x, y, z]
    const corpseRec = new Map();    // corpse entity number -> record
    const missileKey = new Map();   // entity number -> grenade key
    const itemRec = new Map();      // entity number -> its item record while in the snapshots
    // the state an item / a corpse was recorded from last: the same one again (shared between snapshots) says nothing new
    const itemE = new Map(), corpseE = new Map(), corpseS = new Map();
    const itemLast = new Map();     // entity number -> its last record (an item back in view continues it)

    function setName(client, name, t, source) {
      const prev = c.names.get(client);
      if (prev && prev.name === name) return;
      c.names.set(client, { name, clantag: '' });
      c.nameHistory.push({ t, client, name, clantag: '', source });
    }
    function csUpdate(t, index, value) {
      if (index == null) return;
      const old = c.cs.has(index) ? c.cs.get(index) : null;
      c.cs.set(index, value);
      c.csChanges.push({ t, index, old, value });
    }

    // HUD countdowns (hud element type 7 = timer down; the round clock and zPAM's strat time are level
    // HUD elements, so every client gets them): each new one once, with its end time
    const HE = C2.delta.HE, NH = C2.delta.NH, timerSeen = new Set();
    // (the HUD element lists looked at last: an unchanged list is the same object)
    let hudLast0 = null, hudLast1 = null;
    function doHudTimers(ps, t) {
      for (const arr of [ps.hudCurrent, ps.hudArchival]) {
        if (!arr || arr === hudLast0 || arr === hudLast1) continue;
        for (let i = 0; i < C2.delta.MAX_HUDELEMS; i++) {
          const type = arr[i * NH + HE.type], end = arr[i * NH + HE.time];
          if ((type === 11 || type === 12) && end) {
            const ck = 'c|' + end;
            if (!timerSeen.has(ck)) { timerSeen.add(ck); c.hudClocks.push({ t, end }); }
            continue;
          }
          if (type !== 7 || !end) continue;
          const key = type + '|' + end;
          if (timerSeen.has(key)) continue;
          timerSeen.add(key);
          c.hudTimers.push({ t, type, end });
        }
      }
      hudLast0 = ps.hudCurrent; hudLast1 = ps.hudArchival;
    }

    // the HUD tables (psTables): the player state shares a part that did not change with the previous one,
    // so a new array is a candidate for a new entry (the same content again reuses the entry)
    const psLast = { ammo: null, clip: null, w0: null, w1: null, obj: null, cur: null, arc: null, refs: [0, 0, 0] };
    const psKeys = { ammo: new Map(), obj: new Map(), hud: new Map() };
    /** the table row of a list, by its hash (then compared: a hash can repeat) */
    function psRef(kind, arr) {
      let h = arr.length;
      for (let i = 0; i < arr.length; i++) h = Math.imul(h, 31) + arr[i] | 0;
      const T = c.psTables[kind], list = psKeys[kind].get(h);
      if (list) for (const r of list) { const b = T[r]; if (b.length !== arr.length) continue; let i = 0; while (i < b.length && b[i] === arr[i]) i++; if (i === b.length) return r; }
      const r = T.length; T.push(arr);
      if (list) list.push(r); else psKeys[kind].set(h, [r]);
      return r;
    }
    function hudUsed(a) {
      let n = 0;
      while (n < C2.delta.MAX_HUDELEMS && a[n * NH + HE.type]) n++;
      return n;
    }
    function doPsTables(ps, f) {
      const L = psLast, W = c.psWeapon;
      const w0 = f[P.weapBits[0]], w1 = f[P.weapBits[1]];
      if (ps.ammo !== L.ammo || ps.clip !== L.clip || w0 !== L.w0 || w1 !== L.w1) {
        const a = new Int32Array(130);
        a[0] = w0; a[1] = w1; a.set(ps.ammo.subarray(0, 64), 2); a.set(ps.clip.subarray(0, 64), 66);
        L.refs[0] = psRef('ammo', a); L.ammo = ps.ammo; L.clip = ps.clip; L.w0 = w0; L.w1 = w1;
      }
      if (ps.objectives !== L.obj) { L.refs[1] = psRef('obj', Int32Array.from(ps.objectives)); L.obj = ps.objectives; }
      if (ps.hudCurrent !== L.cur || ps.hudArchival !== L.arc) {
        const nc = hudUsed(ps.hudCurrent), na = hudUsed(ps.hudArchival);
        const a = new Int32Array(2 + (nc + na) * NH);
        a[0] = nc; a[1] = na; a.set(ps.hudCurrent.subarray(0, nc * NH), 2); a.set(ps.hudArchival.subarray(0, na * NH), 2 + nc * NH);
        L.refs[2] = psRef('hud', a); L.cur = ps.hudCurrent; L.arc = ps.hudArchival;
      }
      W.ammoRef.push(L.refs[0]); W.objRef.push(L.refs[1]); W.hudRef.push(L.refs[2]);
    }

    function onSnapshot(s) {
      const t = s.serverTime;
      if (c.firstTime === null) c.firstTime = t;
      if (c.lastTime !== null && t < c.lastTime) c.issues.push({ t, text: 'server time went backwards (' + c.lastTime + ' -> ' + t + ')' });
      c.lastTime = t;
      c.snapshots++;
      if (c.snapN === c.snapTimes.length) { const a = new Int32Array(c.snapTimes.length * 2); a.set(c.snapTimes); c.snapTimes = a; }
      c.snapTimes[c.snapN++] = t;
      doClients(s, t);
      doPlayerState(s, t);
      doHudTimers(s.ps, t);
      doEntities(s, t);
    }

    // (the client states of the snapshot before: mostly the very same objects)
    let clientsLast = [];
    function doClients(s, t) {
      const L = clientsLast, N = s.clients; clientsLast = N;
      if (N.length === L.length) { let i = 0; while (i < N.length && N[i] === L[i]) i++; if (i === N.length) return; }
      const seen = new Set();
      for (const st of s.clients) {
        const cl = st[0];
        seen.add(cl);
        const prev = lastClient.get(cl);
        if (!prev) c.slotEvents.push({ t, client: cl, kind: 'connected' });
        if (prev !== st) {
          setName(cl, clientName(st), t, 'clientstate');
          if (!prev || prev[C.team] !== st[C.team]) c.teamTimeline.push({ t, client: cl, team: st[C.team] });
          if (!prev || prev[C.model] !== st[C.model] || C.attach.some(a => prev[a] !== st[a])) {
            c.modelTimeline.push({ t, client: cl, model: st[C.model], attach: C.attach.map(a => st[a]) });
          }
        }
        lastClient.set(cl, st);
      }
      for (const cl of [...lastClient.keys()]) {
        if (seen.has(cl)) continue;
        lastClient.delete(cl);
        c.slotEvents.push({ t, client: cl, kind: 'disconnected' });
        c.teamTimeline.push({ t, client: cl, team: -1 });
      }
    }

    function doPlayerState(s, t) {
      const f = s.ps.f;
      const cl = f[P.client];
      const pmType = f[P.pmType], health = s.ps.stats[0];
      const lastState = c.povStates[c.povStates.length - 1];
      if (!lastState || lastState.client !== cl || lastState.health !== health || lastState.pmType !== pmType ||
        lastState.weapon !== f[P.weapon] || lastState.damageCount !== f[P.damageCount]) {
        c.povStates.push({ t, client: cl, health, pmType, weapon: f[P.weapon], damageCount: f[P.damageCount] });
      }
      // events of the player state (EV_FIRE_WEAPON ...), as CG_CheckPlayerstateEvents
      if (cl === prevPsClient && prevPsSeq != null) {
        const seq = f[P.seq];
        const n = (seq - prevPsSeq) & 255;
        if (n > 0 && n <= 4) {
          // BG_AddPredictableEventToPlayerstate: events[sequence & 3] = event, then sequence++
          for (let i = prevPsSeq; i < prevPsSeq + n; i++) {
            const ev = f[P.events[i & 3]] & 0xff;
            if (SHOT_EVENTS.has(ev)) addTime(c.shots, cl, t);
            if (WEAP_EVENTS.has(ev)) c.weapEvents.push([t, cl, ev, f[P.weapon]]);
            if ((ev >= EV.LANDING_DEFAULT && ev < EV.LANDING_DEFAULT + 46) || ev === EV.STEP_VIEW) c.viewEvents.push([t, cl, ev, f[P.parms[i & 3]] & 0xff]);
            if (ITEM_EVENTS.has(ev)) c.itemEvents.push([t, cl, ev, f[P.parms[i & 3]] & 0xff]);
            playerSound(ev, f[P.parms[i & 3]] & 0xff, f[P.weapon], u2f(f[P.ox]), u2f(f[P.oy]), u2f(f[P.oz]), cl, t, 0, true);
          }
        }
      }
      prevPsSeq = f[P.seq]; prevPsClient = cl;
      if (cl < 0 || cl >= 64) return;
      const W = c.psWeapon;
      W.t.push(t); W.client.push(cl); W.anim.push(f[P.weapAnim]); W.state.push(f[P.weaponState]); W.weapon.push(f[P.weapon]);
      W.offhand.push(f[P.offhand]); W.ads.push(u2f(f[P.ads])); W.spread.push(u2f(f[P.spread])); W.viewmodel.push(f[P.viewmodel]);
      W.bob.push(f[P.bob]); W.vx.push(u2f(f[P.vel[0]])); W.vy.push(u2f(f[P.vel[1]])); W.vz.push(u2f(f[P.vel[2]]));
      W.ground.push(f[P.ground]); W.vh.push(u2f(f[P.viewHeight])); W.breath.push(u2f(f[P.breath])); W.fuse.push(f[P.fuse] | 0);
      // pm_flags 0x4000: holding the breath (CG_AddPlayerWeapon: the breath sounds, the sounds ducked by hold_breath.shock)
      W.hold.push(f[P.pmFlags] & 0x4000 ? 1 : 0);
      W.pmf.push(f[P.pmFlags] | 0); W.hint.push(f[P.hint] | 0); W.hintStr.push(f[P.hintString] | 0); W.mantle.push(f[P.mantleFlags] | 0);
      W.maxHealth.push(s.ps.stats[2] | 0); W.dmgEv.push(f[P.damageEvent] | 0); W.dmgYaw.push(f[P.damageYaw] | 0);
      W.dmgPitch.push(f[P.damagePitch] | 0); W.dmgCount.push(f[P.damageCount] | 0);
      // pm_flags 0x100000: the crosshair rests on a teammate (the server sets it; CG_DrawCrosshair draws it green)
      W.friend.push(f[P.pmFlags] & 0x100000 ? 1 : 0);
      // on a mounted MG: the turret entity (the view's origin is its tag_player: CG_CalcViewValues), else -1
      W.lock.push(f[P.viewlocked] ? f[P.lockEnt] : -1);
      W.pmType.push(pmType); W.health.push(health); W.speed.push(f[P.speed] | 0); W.vht.push(f[P.viewHeightTarget] | 0);
      doPsTables(s.ps, f);
      const alive = (pmType === K.PM.NORMAL || pmType === K.PM.NORMAL_LINKED) && health > 0;
      if (!alive) return;
      const pmf = f[P.pmFlags], ef = f[P.eFlags];
      let flags = PF.TRANSMITTED | PF.FROM_PS;
      if (pmf & K.PMF.CROUCH) flags |= PF.CROUCH;
      if (pmf & K.PMF.PRONE) flags |= PF.PRONE;
      if (ef & K.EF.FIRING) flags |= PF.FIRING;
      if (ef & K.EF.USETURRET) flags |= PF.TURRET;
      if (pmf & 0x40) flags |= PF.ADS;
      if (ef & K.EF.MANTLE) flags |= PF.MANTLE;
      if (pmType === K.PM.NORMAL_LINKED) flags |= PF.LINKED;
      const x = u2f(f[P.ox]), y = u2f(f[P.oy]), z = u2f(f[P.oz]);
      // (the player state has no head icon: only the talk flag)
      track(cl).push(t, x, y, z, u2f(f[P.yaw]), u2f(f[P.pitch]), flags, f[P.weapon], f[P.legs], f[P.torso], u2f(f[P.lean]), 0, 0,
        ef & K.EF.TALK ? 64 : 0, (f[P.moveYaw] << 24) >> 24);
      lastWeapon.set(cl, f[P.weapon]);
      lastPos.set(cl, [t, x, y, z]);
    }

    function doTurret(e, num, t) {
      const p = u2f(e[E.aim[0]]), y = u2f(e[E.aim[1]]);
      let r = c.turrets.get(num);
      if (!r) c.turrets.set(num, r = { num, weapon: e[E.weapon], x: u2f(e[E.px]), y: u2f(e[E.py]), z: u2f(e[E.pz]), yaw: u2f(e[E.yaw]), t: [], pitch: [], aimYaw: [], last: null });
      const n = r.t.length;
      if (!n || r.pitch[n - 1] !== p || r.aimYaw[n - 1] !== y) {
        if (n && r.last && r.last[0] > r.t[n - 1]) { r.t.push(r.last[0]); r.pitch.push(r.last[1]); r.aimYaw.push(r.last[2]); }
        r.t.push(t); r.pitch.push(p); r.aimYaw.push(y);
      }
      r.last = [t, p, y];
    }

    function doEntities(s, t) {
      snapNo++;
      const cur = entB, curNums = numsB;
      const psClient = s.ps.f[P.client];
      for (const e of s.entities) {
        const num = e[0], et = e[E.type];
        cur[num] = e; curNums.push(num);
        if (et >= K.ET.EVENTS) {
          // an event entity fires once while it stays in the snapshots (CG_CheckEvents: previousEvent)
          const seen = evSnap[num] === snapNo - 1 && evType[num] === et && evTime[num] === e[E.time];
          evSnap[num] = snapNo; evType[num] = et; evTime[num] = e[E.time];
          if (!seen) onEvent(e, et - K.ET.EVENTS, t);
          continue;
        }
        const prev = entA[num];
        if (e[E.loopSound]) doLoopSound(e, num, t);
        // entity events (eventSequence ring), only when the entity was there before; an exploding
        // grenade turns into a general entity that carries EV_GRENADE_EXPLODE (G_ExplodeMissile)
        if (prev && prev[E.type] < K.ET.EVENTS && prev[E.seq] !== e[E.seq]) {
          const n = (e[E.seq] - prev[E.seq]) & 255;
          if (n > 0 && n <= 4) {
            for (let i = prev[E.seq]; i < prev[E.seq] + n; i++) {
              const ev = e[E.events[i & 3]] & 0xff;
              if (et === K.ET.PLAYER && SHOT_EVENTS.has(ev)) addTime(c.shots, num, t);
              // (a mounted MG's shot is the turret entity's event: CG_EntityEvent shakes the camera at its origin)
              if (et === K.ET.TURRET && ev === EV.FIRE_WEAPON_MG42) {
                c.mgFire.push([t, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz])]);
                if (e[E.other] < 64) addTime(c.turretShots, e[E.other], t);
              }
              if (et === K.ET.PLAYER && WEAP_EVENTS.has(ev) && num !== psClient) c.weapEvents.push([t, num, ev, e[E.weapon]]);
              if (et === K.ET.PLAYER && ITEM_EVENTS.has(ev) && num !== psClient) c.itemEvents.push([t, num, ev, e[E.parms[i & 3]] & 0xff]);
              if (EXPLOSIONS.has(ev)) onExplosion(e, ev, t, e[E.parms[i & 3]]);
              else playerSound(ev, e[E.parms[i & 3]] & 0xff, e[E.weapon], u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), num, t, e[E.surf]);
            }
          }
        }
        if (et === K.ET.PLAYER && num < 64 && num !== psClient) doPlayer(e, num, t);
        else if (et === K.ET.PLAYER_CORPSE) doCorpse(e, num, t);
        else if (et === K.ET.MISSILE) doMissile(e, num, t, prev);
        else if (et === K.ET.ITEM) doItem(e, num, t);
        else if (et === K.ET.SCRIPTMOVER && !prev && /\/mp_tntbomb$/i.test(c.cs.get(K.CS.MODELS + e[E.index]) || '')) {
          c.bombModels.push({ t, x: u2f(e[E.px]), y: u2f(e[E.py]), z: u2f(e[E.pz]),
            pitch: u2f(e[E.pitch]), yaw: u2f(e[E.yaw]), roll: u2f(e[E.roll]) });   // (sd.gsc: plant.angles, the ground's normal)
        }
        else if (et === K.ET.TURRET) doTurret(e, num, t);
        else if (et === K.ET.LOOP_FX) {
          const key = num + ':' + e[E.scale];
          let r = c.loopFx.get(key);
          if (!r) c.loopFx.set(key, r = { fx: e[E.scale], delay: u2f(e[E.delay]) | 0, x: u2f(e[E.px]), y: u2f(e[E.py]), z: u2f(e[E.pz]),
            dir: E.dir.map(k => u2f(e[k])), t0: t, t1: t });
          r.t1 = t;
        }
      }
      // corpses and missiles that left the snapshot
      for (const [num, rec] of corpseRec) if (!cur[num] || cur[num][E.type] !== K.ET.PLAYER_CORPSE) { rec.t1 = t; corpseRec.delete(num); }
      for (const [num, rec] of itemRec) if (!cur[num] || cur[num][E.type] !== K.ET.ITEM) { rec.t1 = t; itemRec.delete(num); }
      for (const [num, key] of missileKey) {
        const e = cur[num];
        if (!e || e[E.type] !== K.ET.MISSILE) { const g = c.grenades.get(key); if (g) g.gone = t; missileKey.delete(num); }
      }
      forgetEntities();
      entB = entA; entA = cur; numsB = numsA; numsA = curNums;
    }

    // the open loop sounds: entity number -> record (a loop ends where its entity stops sending it)
    const loopOpen = new Map();
    function doLoopSound(e, num, t) {
      const snd = e[E.loopSound];
      let r = loopOpen.get(num);
      if (r && (r[2] !== snd || t - r[1] > 300)) r = null;
      if (!r) { r = [t, t, snd, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), num]; loopOpen.set(num, r); c.loopSounds.push(r); }
      r[1] = t;
    }

    function doPlayer(e, num, t) {
      const ef = e[E.flags];
      let flags = PF.TRANSMITTED;
      if (ef & K.EF.CROUCH) flags |= PF.CROUCH;
      if (ef & K.EF.PRONE) flags |= PF.PRONE;
      if (ef & K.EF.FIRING) flags |= PF.FIRING;
      if (ef & K.EF.DEAD) flags |= PF.DEAD;
      if (ef & K.EF.USETURRET) flags |= PF.TURRET;
      if (ef & K.EF.ADS) flags |= PF.ADS;
      if (ef & K.EF.MANTLE) flags |= PF.MANTLE;
      if (e[E.ground] === ENTITYNUM_NONE) flags |= PF.LINKED;
      const x = u2f(e[E.px]), y = u2f(e[E.py]), z = u2f(e[E.pz]);
      const icon = (e[E.headIcon] & 15) | ((e[E.headIconTeam] & 3) << 4) | (ef & K.EF.TALK ? 64 : 0) | (ef & 0x80 ? 128 : 0);
      track(num).push(t, x, y, z, u2f(e[E.yaw]), u2f(e[E.pitch]), flags, e[E.weapon], e[E.legs], e[E.torso], u2f(e[E.lean]),
        u2f(e[E.torsoPitch]), u2f(e[E.waistPitch]), icon, u2f(e[E.moveYaw]));
      lastWeapon.set(num, e[E.weapon]);
      lastPos.set(num, [t, x, y, z]);
    }

    /** a corpse (ET_PLAYER_CORPSE): the server moves it after the death (G_RunCorpseMove) - the death animation's root
     *  motion as TR_INTERPOLATE (trBase updated frame by frame), a fall as TR_GRAVITY (from the spot it lost the
     *  ground, with the motion's velocity), at rest on landing (TR_INTERPOLATE, the angles tilted to the slope); the
     *  client draws it where the trajectory puts it (CG_Corpse: lerpOrigin / lerpAngles). Each change of its
     *  trajectories is kept (segments, as the items'), with the time it was seen - x, y, z, yaw: where it appeared */
    function doCorpse(e, num, t) {
      let rec = corpseRec.get(num);
      const cl = e[E.clientNum];
      if (!rec || rec.client !== cl) {
        rec = { num, client: cl, t0: t, t1: t, x: u2f(e[E.px]), y: u2f(e[E.py]), z: u2f(e[E.pz]), yaw: u2f(e[E.yaw]),
          legs: e[E.legs], torso: e[E.torso], segments: [] };
        corpseRec.set(num, rec);
        c.corpses.push(rec);
      }
      rec.t1 = t;
      if (corpseE.get(num) === rec && corpseS.get(num) === e) return;
      corpseE.set(num, rec); corpseS.set(num, e);
      const seg = trajectory(e), ls = rec.segments[rec.segments.length - 1];
      if (!ls || ls.some((v, i) => i < 18 && v !== seg[i])) { seg.push(t); rec.segments.push(seg); }
    }

    function doMissile(e, num, t, prev) {
      let key = missileKey.get(num);
      // a new missile in this slot: new entity, or another weapon / launch time
      if (key == null || !prev || prev[E.type] !== K.ET.MISSILE || prev[E.weapon] !== e[E.weapon]) {
        key = num + '@' + t;
        missileKey.set(num, key);
        c.grenades.set(key, { entity: num, weapon: e[E.weapon], launch: e[E.time2] || null, first: t, last: t, segments: [], detonation: null, gone: null });
        c.grenadeOrder.push(key);
      }
      const g = c.grenades.get(key);
      g.last = t;
      const seg = trajectory(e);
      const ls = g.segments[g.segments.length - 1];
      if (!ls || ls.some((v, i) => i < 18 && v !== seg[i])) { seg.push(t); g.segments.push(seg); }
    }

    /** an entity's trajectories (BG_EvaluateTrajectory): [pos.trTime, pos.trType, base xyz, delta xyz,
     *  apos.trTime, apos.trType, angles (pitch yaw roll), delta (degrees / s), pos.trDuration, apos.trDuration]
     *  (+ when it was first seen, pushed by the caller) */
    function trajectory(e) {
      return [e[E.posTime], e[E.posType], u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), u2f(e[E.vx]), u2f(e[E.vy]), u2f(e[E.vz]),
        e[E.aTime], e[E.aType], u2f(e[E.pitch]), u2f(e[E.yaw]), u2f(e[E.roll]), u2f(e[E.aDelta[0]]), u2f(e[E.aDelta[1]]), u2f(e[E.aDelta[2]]),
        e[E.posDur] | 0, e[E.aDur] | 0];
    }

    /** an item on the ground (a dropped weapon: index = the weapon, CS 7): one record while it stays; back in the
     *  snapshots (it was out of the recorder's view) unchanged, its last record goes on */
    function doItem(e, num, t) {
      let rec = itemRec.get(num);
      if (rec && itemE.get(num) === e) { rec.t1 = t; return; }
      itemE.set(num, e);
      const seg = trajectory(e);
      if (!rec || rec.index !== e[E.index]) {
        const last = itemLast.get(num);
        const ls = last && last.segments[last.segments.length - 1];
        if (last && last.index === e[E.index] && ls && seg.every((v, i) => v === ls[i])) rec = last;
        else {
          rec = { num, index: e[E.index], t0: t, t1: t, segments: [] };
          c.items.push(rec);
        }
        itemRec.set(num, rec);
        itemLast.set(num, rec);
      }
      rec.t1 = t;
      const ls = rec.segments[rec.segments.length - 1];
      if (!ls || ls.some((v, i) => i < 18 && v !== seg[i])) { seg.push(t); rec.segments.push(seg); }
    }

    function onExplosion(e, ev, t, parm) {
      const x = u2f(e[E.px]), y = u2f(e[E.py]), z = u2f(e[E.pz]);
      const det = { t, x, y, z, event: ev, surf: e[E.surf], dir: parm, start: null };
      c.sndEvents.push([t, 5, e[E.weapon], e[E.surf], x, y, z, e[0]]);
      // the grenade itself: the missile entity explodes in its own slot (eType missile -> general)
      const own = missileKey.has(e[0]) ? c.grenades.get(missileKey.get(e[0])) : null;
      if (own && !own.detonation) { own.detonation = det; return; }
      // else (an event entity): the grenade whose last known position is closest
      let best = null, bd = Infinity;
      for (const key of c.grenadeOrder.slice(-40)) {
        const g = c.grenades.get(key);
        if (g.detonation || g.last < t - 600 || g.first > t) continue;
        const s = g.segments[g.segments.length - 1];
        if (!s) continue;
        const dt = Math.max(0, (t - s[0]) / 1000);
        const gx = s[2] + (s[1] === 5 ? s[5] * dt : 0), gy = s[3] + (s[1] === 5 ? s[6] * dt : 0);
        const d = Math.hypot(gx - x, gy - y);
        if (d < bd) { bd = d; best = g; }
      }
      if (best && bd < 400) best.detonation = det;
      else c.detonations.push(Object.assign({ weapon: e[E.weapon] }, det));
    }

    function onEvent(e, ev, t) {
      // a script's earthquake() (the bomb's explosion ...): CG_StartShakeCamera(angles2[0] = scale, time = duration ms,
      // the event's origin, angles2[1] = radius)
      if (ev === EV.EARTHQUAKE) { c.earthquakes.push([t, u2f(e[E.aim[0]]), e[E.time] | 0, u2f(e[E.aim[1]]), u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz])]); return; }
      if (ev === EV.OBITUARY) {
        const victim = e[E.other], attacker = e[E.attacker];
        const vp = lastPos.get(victim), ap = lastPos.get(attacker);
        c.kills.push({ t, victim, attacker, parm: e[E.parm],
          victimPos: vp && t - vp[0] <= 1000 ? [vp[1], vp[2], vp[3]] : null,
          attackerPos: ap && t - ap[0] <= 1000 ? [ap[1], ap[2], ap[3]] : null,
          attackerWeapon: lastWeapon.has(attacker) ? lastWeapon.get(attacker) : null });
      } else if (EXPLOSIONS.has(ev)) {
        onExplosion(e, ev, t, e[E.parm]);
      } else if (IMPACTS.has(ev)) {
        const x = u2f(e[E.px]), y = u2f(e[E.py]), z = u2f(e[E.pz]);
        c.impacts.push([t, x, y, z, e[E.parm], e[E.surf], e[E.weapon], ev]);
        c.sndEvents.push([t, 6, e[E.surf], ev === EV.BULLET_HIT_SMALL ? 0 : 1, x, y, z, e[0]]);
        // the bullet's path for the whizby: from the shooter's eye (otherEntityNum, his last sample) to the impact
        const sh = e[E.other], tr = c.tracks.get(sh), n = tr ? tr.n : 0;
        if (e[E.surf] === FLESH) c.fleshHits.push({ t, shooter: sh, x, y, z });
        if (n && t - tr.t[n - 1] <= 250) {
          const fl = tr.flags[n - 1], eye = fl & PF.PRONE ? 11 : fl & PF.CROUCH ? 40 : 60;
          c.whizEvents.push([t, tr.x[n - 1], tr.y[n - 1], tr.z[n - 1] + eye, x, y, z, sh]);
        }
      } else if (ev === EV.MELEE_HIT || ev === EV.MELEE_MISS) {
        c.sndEvents.push([t, 4, e[E.weapon], ev === EV.MELEE_HIT ? 1 : 2, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), e[0]]);
      } else if (ev === EV.SOUND_ALIAS || ev === EV.SOUND_ALIAS_AS_MASTER) {
        c.sndEvents.push([t, 7, e[E.parm], 0, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), e[0]]);
      } else if (CLIENT_HITS.has(ev)) {
        // (PlayerCmd_finishPlayerDamage: the shooter in otherEntityNum, the victim in clientNum; weapon is always 0)
        c.hitsTaken.push({ t, victim: e[E.clientNum], attacker: e[E.other], x: u2f(e[E.px]), y: u2f(e[E.py]), z: u2f(e[E.pz]) });
        c.sndEvents.push([t, 13, e[E.surf], ev === EV.BULLET_HIT_CLIENT_SMALL ? 0 : 1, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), e[0]]);
        // a bullet into a player has its path too (CG_BulletHitClientEvent -> CG_BulletTrajectoryEffects: the tracer,
        // the whizby): from the shooter's eye to the hit
        const sh = e[E.other], tr = c.tracks.get(sh), n = tr ? tr.n : 0;
        if (sh >= 0 && sh < 64 && n && t - tr.t[n - 1] <= 250) {
          const fl = tr.flags[n - 1], eye = fl & PF.PRONE ? 11 : fl & PF.CROUCH ? 40 : 60;
          c.whizEvents.push([t, tr.x[n - 1], tr.y[n - 1], tr.z[n - 1] + eye, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), sh]);
        }
      } else if (ev === EV.PLAY_FX) {
        c.playFx.push([t, u2f(e[E.px]), u2f(e[E.py]), u2f(e[E.pz]), e[E.parm]]);
      }
    }

    const visitor = {
      onGamestate(gs) {
        if (!c.gamestate) c.gamestate = gs;
        for (const [k, v] of gs.configstrings) c.cs.set(k, v);
        if (!c.csInitial) c.csInitial = new Map(gs.configstrings);
        forgetEntities(); evSnap.fill(-9);
        missileKey.clear();
        loopOpen.clear();
      },
      onConfigstring(u) { csUpdate(u.serverTime, u.index, u.value); },
      onServerCommand(cmd) {
        const d = decode(cmd.text);
        const t = cmd.serverTime;
        c.commands.push({ t, seq: cmd.seq, text: cmd.text, d });
        if (d.verb === 'd') csUpdate(t, d.index, d.value);
        else if (d.verb === 'b') {
          c.scoreboards.push({ t, axis: d.scoreAxis, allies: d.scoreAllies, entries: d.entries });
          // (G and H come when a side's score changes: in a recording started during the match its scoreboard has both first)
          if ((lastScores.axis == null || lastScores.allies == null) && d.scoreAxis != null && d.scoreAllies != null) {
            lastScores = { axis: d.scoreAxis, allies: d.scoreAllies };
            c.teamScores.push({ t, axis: lastScores.axis, allies: lastScores.allies, changed: null });
          }
        }
        else if (d.verb === 'G' || d.verb === 'H') {
          lastScores = Object.assign({}, lastScores, { [d.team]: d.score });
          c.teamScores.push({ t, axis: lastScores.axis, allies: lastScores.allies, changed: d.team });
        } else if (d.verb === 'n' || d.verb === 'B') {
          c.restarts.push(t);
          forgetEntities();
          missileKey.clear();
        }
      },
      onSnapshot,
      onIssue(i) { c.issues.push({ t: null, text: i.text }); }
    };
    return { collector: c, visitor };
  }

  C2.collect = { createCollector, PF, clientName };
});
