/* Event list, chat and console lines. All times in ms since the first snapshot. */
C2.define('events', function (C2) {
  'use strict';
  const { stripColors } = C2.text;

  const EVENT_TYPES = [
    // [key, label, default visible, requested by the brief]
    ['ready', 'Player ready', true],
    ['connected', 'Player connected', true],
    ['disconnected', 'Player disconnected', true],
    ['joined', 'Joined the server', true],
    ['left', 'Left the server', true],
    ['attack_eliminated', 'Attack eliminated', true],
    ['defence_eliminated', 'Defence eliminated', true],
    ['bomb_planted', 'Bomb planted', true],
    ['bomb_defused', 'Bomb defused', true],
    ['kill', 'Kill', true],
    ['halftime', 'Halftime', true],
    ['timeout', 'Timeout called', true],
    ['team_join', 'Joined team', false],
    ['bomb_pickup', 'Bomb picked up', false],
    ['bomb_drop', 'Bomb dropped', false],
    ['pickup', 'Weapon picked up', false],
    ['ammo_pickup', 'Ammo picked up', false],
    ['no_grenade', 'Out of grenades', false],
    ['damage', 'Damage', true]
  ];

  /**
   * THE bomb event detection (the only one - rounds, events, scoreboard and map use its result):
   * CoD2's game message f "MP_EXPLOSIVESPLANTED" / "MP_EXPLOSIVESDEFUSED" (it names nobody: the
   * planter / defuser is found from the positions, build.js). -> [{t, action: planted|defused, name, raw, seq}]
   * The commands must be the executed ones (each sequence number once - demo.js). There is no
   * message for the explosion: it is derived from the round win (rounds.js, "Bomb exploded").
   */
  const BOMB_RE = /^MP_EXPLOSIVES(PLANTED|DEFUSED)$/;
  function bombEvents(commands) {
    const out = [];
    for (const c of commands) {
      if (c.d.verb !== 'f') continue;
      const m = stripColors(c.d.text).trim().match(BOMB_RE);
      if (m) out.push({ t: c.t, action: m[1].toLowerCase(), name: '', raw: c.text, seq: c.seq });
    }
    return out;
  }

  const BOMB_TYPE = { planted: 'bomb_planted', defused: 'bomb_defused', recovered: 'bomb_pickup', dropped: 'bomb_drop' };
  const BOMB_VERB = { planted: 'planted the bomb', defused: 'defused the bomb', recovered: 'picked up the bomb', dropped: 'dropped the bomb' };

  /** name -> client resolver over every name a client ever had */
  function nameResolver(nameHistory, names) {
    const all = [];
    for (const h of nameHistory) all.push([stripColors(h.name).trim(), h.client]);
    for (const [cl, v] of names) {
      all.push([stripColors(v.name).trim(), cl]);
    }
    all.sort((a, b) => b[0].length - a[0].length);
    // a chat line's sender as the server spells him: each "^1" taken out once ("^3^^0EYE" -> "^EYE"), letters beyond ASCII dropped
    const said = new Map();
    for (const [n, cl] of nameHistory.map(h => [h.name, h.client]).concat([...names].map(([cl, v]) => [v.name, cl]))) {
      const once = stripColors(String(n || '').replace(/\^[0-9]/g, '')).trim();
      for (const s of [once, once.replace(/[^\x20-\x7e]/g, '').trim()]) if (s.length > 1 && !said.has(s)) said.set(s, cl);
    }
    const exact = new Map();
    for (const [n, cl] of all) if (n && !exact.has(n)) exact.set(n, cl);
    return {
      exact(text) { const n = stripColors(text).trim(); return exact.has(n) ? exact.get(n) : null; },
      /** longest known name the text starts with (else a name as a chat line spells it, up to its ":"); returns [client, rest] */
      prefix(text) {
        const hit = all.find(([n]) => n && text.startsWith(n));
        if (hit && text[hit[0].length] === ':') return [hit[1], text.slice(hit[0].length)];
        for (const [n, cl] of said) if (text.startsWith(n + ':')) return [cl, text.slice(n.length)];
        return hit ? [hit[1], text.slice(hit[0].length)] : [null, text];
      },
      /** first known name contained in the text */
      contained(text) {
        for (const [n, cl] of all) if (n.length >= 3 && text.includes(n)) return cl;
        return null;
      }
    };
  }

  // the drop reason of SV_DropClient in the viewer's words; the server's own text (a kick with a reason) stays as it is
  const REASONS = { EXE_SERVERCOMMANDOVERFLOW: 'lost connection', EXE_SERVERMESSAGEOVERFLOW: 'lost connection', EXE_LOSTRELIABLECOMMANDS: 'lost connection',
    EXE_TIMEDOUT: 'timed out', EXE_PLAYERKICKED: 'kicked', EXE_UNPURECLIENTDETECTED: 'kicked: modified game files', EXE_CANNOTVALIDATEPURECLIENT: 'kicked: modified game files' };
  /**
   * THE detection of players joining and leaving (the only one - Events, Round by Round, the kill feed and the scoreboard's "left" use it):
   * a player's client slot is taken / freed in the snapshots; the server's messages give the exact moment and the reason:
   *   left    'J <slot>' (sent at every drop), before it 'e "<name> <reason>"' unless he left by himself
   *   joined  f "MP_CONNECTED<name>", a few seconds after the slot is taken (he loads the map); without it the slot's time
   * The messages alone are not enough: after a map restart or change everybody "connects" again in a slot he never left. No entries:
   * the players there when the recording started, other maps of the demo, the server's end or a map change that frees every slot at once.
   * ctx: {commands, slotEvents [{t, client, kind}], nameAt(client, t), window {start, end}} -> [{t, client, kind: joined|left, name (raw), again, reason}]
   */
  function joinsLeaves({ commands, slotEvents, nameAt, window }) {
    const clean = s => stripColors(s || '').trim(), drops = [], hellos = [];
    commands.forEach((c, i) => {
      if (c.d.verb === 'f') {
        const m = clean(c.d.text).match(/^MP_CONNECTED(.+)$/);
        if (m) hellos.push({ t: c.t, name: m[1].trim() });
        return;
      }
      const m = /^J (\d+)/.exec(c.text || '');
      if (!m) return;
      const client = Number(m[1]), name = clean(nameAt(client, c.t));
      let reason = null;
      for (let k = i - 1; k >= 0 && k >= i - 4 && commands[k].t === c.t && name; k--) {
        if (commands[k].d.verb !== 'e') continue;
        const text = clean(commands[k].d.text);
        if (text.startsWith(name + ' ')) { const r = text.slice(name.length).trim(); reason = REASONS[r] || (/^(EXE|PC)_/.test(r) ? r.replace(/^EXE_/, '').toLowerCase().replace(/_/g, ' ') : r) || null; break; }
      }
      drops.push({ t: c.t, client, reason });
    });
    const out = [], there = new Set(), gone = new Set(), carried = new Set(), ev = slotEvents.slice().sort((a, b) => a.t - b.t);
    for (let i = 0; i < ev.length; i++) {
      const s = ev[i];
      if (s.kind === 'connected') {
        there.add(s.client);
        // (back after everybody's slot was freed - a map change that does that: he never left)
        if (carried.delete(clean(nameAt(s.client, s.t)))) continue;
        if (s.t <= 0 || s.t < window.start || s.t >= window.end) continue;
        const next = ev.find((x, k) => k > i && x.client === s.client), until = next ? next.t : Infinity;
        const named = [nameAt(s.client, s.t), nameAt(s.client, Math.min(until, s.t + 10000))].map(clean);
        const h = hellos.find(x => x.t >= s.t - 100 && x.t < until && named.includes(x.name));
        const t = h && h.t < window.end ? h.t : s.t, name = nameAt(s.client, t);
        out.push({ t, client: s.client, kind: 'joined', name, again: gone.has(clean(name)), reason: null });
        continue;
      }
      // (the server's end: everybody's slot freed in one snapshot)
      const together = ev.filter(x => x.t === s.t && x.kind === 'disconnected');
      if (together[0] === s && together.length >= 2 && together.length === there.size) {
        for (const x of together) carried.add(clean(nameAt(x.client, s.t)));
        there.clear();
        i += together.length - 1;
        continue;
      }
      there.delete(s.client);
      const j = drops.filter(x => x.client === s.client && x.t <= s.t && s.t - x.t < 2000).pop(), t = j ? j.t : s.t;
      gone.add(clean(nameAt(s.client, t)));
      if (t <= 0 || t < window.start || t >= window.end) continue;
      out.push({ t, client: s.client, kind: 'left', name: nameAt(s.client, t), again: false, reason: j ? j.reason : null });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  const ORDER = Object.fromEntries(EVENT_TYPES.map(([key], i) => [key, i]));
  ORDER.damage = ORDER.kill - 0.5;                // (the hit that killed before its kill)
  const byTime = (a, b) => a.t - b.t || ORDER[a.type] - ORDER[b.type];

  /** the damage events: one per hit of hits.js (DemoData.hits, worked out after the other events), added to d.events in order; as a
   *  kill's, the row's text is the tab's (ui/events.js) */
  function addDamage(d, phaseAt) {
    d.hits.forEach((h, i) => d.events.push({ t: h.t, type: 'damage', text: '', clients: [h.shooter, h.victim], hit: i, round: h.round, phase: phaseAt(h.t) }));
    d.events.sort(byTime);
  }

  function buildEvents(ctx) {
    const { commands, rounds, kills, slotEvents, resolver, povClient, playerName, endTime } = ctx;
    const ev = [];
    const add = (t, type, text, clients = [], extra = {}) => ev.push(Object.assign({ t, type, text, clients }, extra));

    for (const s of slotEvents) {
      if (s.t <= 0) continue;                       // already connected when the demo started
      add(s.t, s.kind, playerName(s.client) + (s.kind === 'connected' ? ' connected (client slot ' + s.client + ' appears)' : ' disconnected (client slot ' + s.client + ' freed)'), [s.client]);
    }
    for (const j of joinsLeaves(ctx)) {
      add(j.t, j.kind, stripColors(j.name).trim() + (j.kind === 'left' ? ' left the server' : j.again ? ' rejoined the server' : ' joined the server') + (j.reason ? ' (' + j.reason + ')' : ''),
        [j.client], { name: j.name, again: j.again, reason: j.reason });
    }
    let lastReadyWaiting = null, lastSelfReady = null;
    for (const c of commands) {
      const d = c.d;
      if (d.verb === 'f' || d.verb === 'e' || d.verb === 'c' || d.verb === 'g') {
        const text = stripColors(d.text).trim();
        let m;
        if ((m = text.match(/^MP_JOINED_(ALLIES|AXIS|SPECTATORS?)(.+)$/i))) {
          const cl = resolver.exact(m[2]);
          const team = { ALLIES: 'Allies', AXIS: 'Axis' }[m[1].toUpperCase()] || 'Spectators';
          add(c.t, 'team_join', m[2].trim() + ' joined ' + team, cl != null ? [cl] : []);
        } else if ((m = text.match(/^(.+?) called a time-?out for team (\w+)/i))) {
          const cl = resolver.exact(m[1]);
          add(c.t, 'timeout', 'Timeout called by ' + m[1].trim() + ' (' + m[2] + ')', cl != null ? [cl] : []);
        }
      } else if (d.verb === 'v') {
        for (const [name, value] of d.dvars) {
          if (name === 'self_ready') {
            if (value === '1' && lastSelfReady !== '1') add(c.t, 'ready', playerName(povClient) + ' is ready (demo POV)', [povClient], { pov: true });
            lastSelfReady = value;
          } else if (name === 'waiting_on') {
            const n = parseInt(value, 10);
            if (Number.isFinite(n) && lastReadyWaiting != null && n < lastReadyWaiting) {
              const k = lastReadyWaiting - n;
              add(c.t, 'ready', (k === 1 ? 'A player is' : k + ' players are') + ' ready - waiting on ' + n + ' more', [], { anonymous: true });
            }
            if (Number.isFinite(n)) lastReadyWaiting = n;
          }
        }
      }
    }
    // status lines: "All Players are Ready!", "Attack eliminated", "Defence eliminated"
    const seen = new Map();
    for (const s of ctx.status) {
      let type = null;
      let text = s.text;
      if (/^all players are ready/i.test(s.text)) type = 'ready';
      else if (/^MP_(ALLIES|AXIS)HAVEBEENELIMINATED$/.test(s.text)) {
        const side = /ALLIES/.test(s.text) ? 'allies' : 'axis';
        type = side === ctx.attackSide ? 'attack_eliminated' : 'defence_eliminated';
        text = (side === 'allies' ? 'Allies' : 'Axis') + ' eliminated';
      }
      if (!type) continue;
      const key = type + s.text;
      if (seen.has(key) && s.t - seen.get(key) < 3000) continue;
      seen.set(key, s.t);
      add(s.t, type, text, [], type === 'ready' ? { all: true } : {});
    }
    // bomb events: the accepted ones of the central detection (bombEvents + the S&D rule in rounds.js)
    for (const b of ctx.bomb || []) {
      const cl = b.client != null ? b.client : resolver.exact(b.name);
      const who = cl != null ? playerName(cl) : (b.name || 'Someone');
      add(b.t, BOMB_TYPE[b.action], who + ' ' + BOMB_VERB[b.action], cl != null ? [cl] : [], b.clientHeuristic ? { heuristic: true } : {});
    }
    for (const h of ctx.halftimes) add(h, 'halftime', 'Halftime - teams switch sides', [], { heuristic: true });
    for (const k of kills) add(k.t, 'kill', '', [k.attacker, k.victim].filter(x => x != null && x < 64), { kill: k.index });

    ev.sort(byTime);
    const phaseOf = ctx.phaseAt || (() => 'live');
    for (const e of ev) { e.t = Math.max(0, Math.min(e.t, endTime)); e.round = roundAt(rounds, e.t); e.phase = phaseOf(e.t); }
    return ev;
  }

  /** index of the round a time belongs to (by segment), or -1 */
  function roundAt(rounds, t) {
    for (let i = 0; i < rounds.length; i++) if (t >= rounds[i].segStart && t < rounds[i].segEnd + 1) return i;
    return -1;
  }

  /* ---- chat ---- */
  function buildChat(ctx) {
    const { commands, resolver, rounds } = ctx;
    const phaseOf = ctx.phaseAt || (() => 'live');
    const out = [];
    for (const c of commands) {
      if (c.d.verb !== 'h' && c.d.verb !== 'i') continue;
      const raw = c.d.text || '';
      let clean = stripColors(raw);
      const prefixes = [];
      while (/^[([]/.test(clean)) {
        const close = clean.indexOf(clean[0] === '(' ? ')' : ']');
        if (close < 0 || close > 40) break;
        prefixes.push(clean.slice(1, close));
        clean = clean.slice(close + 1).trimStart();
      }
      let [client, rest] = resolver.prefix(clean);
      let message;
      if (client != null && rest.startsWith(':')) message = rest.slice(1).trim();
      else {
        client = null;
        const i = clean.indexOf(': ');
        message = i >= 0 ? clean.slice(i + 2) : clean;
      }
      const dead = prefixes.some(p => /dead/i.test(p));
      out.push({ t: c.t, round: roundAt(rounds, c.t), phase: phaseOf(c.t), scope: c.d.scope, client, dead,
        senderRaw: client == null ? (clean.indexOf(':') > 0 ? clean.slice(0, clean.indexOf(':')) : '') : null,
        text: quickMessage(message), raw });
    }
    return out;
  }

  const QUICK = {
    QUICKMESSAGE_FOLLOW_ME: 'Follow me!', QUICKMESSAGE_MOVE_IN: 'Move in!', QUICKMESSAGE_FALL_BACK: 'Fall back!',
    QUICKMESSAGE_SUPPRESSING_FIRE: 'Suppressing fire!', QUICKMESSAGE_ATTACK_LEFT_FLANK: 'Attack left flank!',
    QUICKMESSAGE_ATTACK_RIGHT_FLANK: 'Attack right flank!', QUICKMESSAGE_HOLD_THIS_POSITION: 'Hold this position!',
    QUICKMESSAGE_REGROUP: 'Regroup!', QUICKMESSAGE_ENEMY_SPOTTED: 'Enemy spotted!', QUICKMESSAGE_ENEMIES_SPOTTED: 'Enemies spotted!',
    QUICKMESSAGE_IM_IN_POSITION: "I'm in position.", QUICKMESSAGE_AREA_SECURE: 'Area secure!', QUICKMESSAGE_GRENADE: 'Grenade!',
    QUICKMESSAGE_SNIPER: 'Sniper!', QUICKMESSAGE_NEED_REINFORCEMENTS: 'Need reinforcements!', QUICKMESSAGE_HOLD_YOUR_FIRE: 'Hold your fire!',
    QUICKMESSAGE_YES_SIR: 'Yes sir!', QUICKMESSAGE_NO_SIR: 'No sir!', QUICKMESSAGE_IM_ON_MY_WAY: "I'm on my way.",
    QUICKMESSAGE_SORRY: 'Sorry.', QUICKMESSAGE_GREAT_SHOT: 'Great shot!', QUICKMESSAGE_TOOK_LONG_ENOUGH: 'Took long enough!',
    QUICKMESSAGE_ARE_YOU_CRAZY: 'Are you crazy?', QUICKMESSAGE_COME_ON: 'Come on.', QUICKMESSAGE_WATCH_SIX: 'Watch your six!'
  };
  function quickMessage(text) {
    const k = String(text || '').trim();
    return QUICK[k] ? QUICK[k] + ' [quick message]' : text;
  }

  // (QUICK: the quick messages' English texts - also the CoD2-original chat's, whose HUD strings do not hold them)
  C2.events = { EVENT_TYPES, nameResolver, bombEvents, joinsLeaves, buildEvents, addDamage, buildChat, roundAt, QUICK };
});
