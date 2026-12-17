/* Tab 2 - Round by Round, plus the shared kill renderer. */
(function (C2) {
  'use strict';
  const { el, clear, fmtTime, fmtRoundTime, na, approx, teamClass } = C2.ui;

  /* killfeed icons: the visible content of every icon is scaled to ICON_H (C2.weapons.ICONS has
   * the content box), the aspect ratio is kept; tooltip = readable weapon name */
  const ICON_H = 18;
  const RETRY_MS = [400, 1200, 2400];
  function iconNode(ic, fallbackText) {
    const s = ICON_H / ic.box[3];
    const px = v => (v * s).toFixed(2) + 'px';
    const wrap = el('span', { class: 'kf-icon', title: ic.title, style: { width: px(ic.box[2]) } });
    // a failed load is tried again with a new element (the browser cancels a request now and then: js/app/retry.js, cod4-demo's);
    // a missing file then shows the name as text, as for weapons without an icon
    const attempt = k => {
      const img = el('img', { src: ic.src, alt: ic.title, draggable: 'false',
        style: { width: px(ic.size[0]), height: px(ic.size[1]), marginLeft: px(-ic.box[0]), marginTop: px(-ic.box[1]) } });
      img.addEventListener('error', () => {
        if (k < RETRY_MS.length) setTimeout(() => { if (wrap.isConnected || !wrap.parentNode) attempt(k + 1); }, RETRY_MS[k]);
        else wrap.replaceWith(el('span', { class: 'weapon' }, fallbackText || ic.title));
      });
      wrap.replaceChildren(img);
    };
    attempt(0);
    return wrap;
  }
  C2.ui.iconNode = iconNode;

  /** like the game's killfeed: "Killer [weapon] [headshot] Victim" (icons from C2.weapons.killIcons) */
  function killNodes(app, k) {
    const victim = app.playerNode(k.victim, { team: k.victimTeam || undefined });
    const icons = C2.weapons.killIcons(k);
    const slot = (text, title) => el('span', { class: 'kf-weapon' },
      icons.weapon ? [iconNode(icons.weapon, text),
        icons.weapon.heuristic ? approx('the obituary of a headshot carries no weapon; this is the weapon the killer held at that moment') : null]
        : el('span', { class: 'weapon', title: title || null }, text),
      icons.headshot ? iconNode(icons.headshot, 'HS') : null);
    // (the texts come from C2.weapons.killText)
    if (k.suicide) return [slot(icons.text), victim, el('span', { class: 'dim kf-note' }, 'suicide')];
    if (k.world) return [slot(icons.text, 'killed by the world (map, falling, trigger)'), victim];
    if (k.entityAttacker) return [slot(icons.text, 'killed by entity ' + k.attacker + ' (not a player)'), victim];
    return [app.playerNode(k.attacker, { team: k.attackerTeam || undefined }), slot(icons.text), victim,
      k.teamkill ? el('span', { class: 'badge tk', title: 'attacker and victim were on the same side' }, 'Teamkill') : null,
      k.bomb ? el('span', { class: 'badge', title: 'killed by the bomb explosion' }, 'Bomb') : null];
  }
  C2.ui.killNodes = killNodes;

  /** a player joined / left (events.js joinsLeaves): "→ fink rejoined", "← fink left (timed out)" - the arrow in its colour, the rest muted */
  function joinNodes(app, e) {
    const cl = e.clients[0], p = app.data.players.find(x => x.client === cl), joined = e.type === 'joined';
    // (a slot somebody else had later: the player list has his name)
    const same = p && p.cleanName === C2.text.stripColors(e.name).trim();
    return [el('span', { class: 'jl-arrow ' + (joined ? 'jl-in' : 'jl-out'), 'aria-hidden': 'true' }, joined ? '→' : '←'),
      same ? app.playerNode(cl) : C2.ui.coloured(e.name, 'player dim'),
      el('span', { class: 'jl-text', title: joined && e.again ? 'this player was in the game before and came back' : e.reason }, (joined ? (e.again ? 'rejoined' : 'joined') : 'left') + (e.reason ? ' (' + e.reason + ')' : ''))];
  }
  C2.ui.joinNodes = joinNodes;

  /** the joins and leaves a round's card shows: from its start up to the next card's round (a break between two rounds goes with the one
   *  before it, the time before the first round with the first) */
  function joinsOf(d, i) {
    const cards = d.rounds.map((r, k) => k).filter(k => d.rounds[k].kind === 'round' || d.rounds[k].kind === 'aftermatch'), at = cards.indexOf(i);
    const from = at > 0 ? d.rounds[i].segStart : -Infinity, to = at + 1 < cards.length ? d.rounds[cards[at + 1]].segStart : Infinity;
    return d.events.filter(e => (e.type === 'joined' || e.type === 'left') && e.t >= from && e.t < to);
  }

  function sideLabel(side) {
    return el('span', { class: side === 'attack' ? 'side-attack' : 'side-defence' }, side === 'attack' ? 'Attack' : 'Defence');
  }

  function render(root, app) {
    const d = app.data;
    clear(root);
    if (!d.rounds.length) {
      root.append(el('div', { class: 'empty' }, d.meta.isSearchAndDestroy ? 'No rounds detected in this demo.' : 'No rounds detected - the round logic is built for Search & Destroy (this demo: ' + (d.meta.gametypeDisplay || d.meta.gametype) + ').'));
      return;
    }
    const [A, B] = d.teams;
    const bar = el('div', { class: 'toolbar' },
      el('button', { class: 'tb small', onclick: () => root.querySelectorAll('.round-card').forEach(c => { if (c.fill) c.fill(); c.setOpen(true); }) }, 'Expand all'),
      el('button', { class: 'tb small', onclick: () => root.querySelectorAll('.round-card').forEach(c => c.setOpen(false)) }, 'Collapse all'),
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted' }, 'Click an entry to open it on the map (' + C2.ui.jumpText() + ').'));
    const list = el('div', { class: 'rounds' });
    // Only the match rounds are numbered and counted. Rounds after the official match end (aftermatch) get
    // their own marked section.
    const idx = d.rounds.map((r, i) => i);
    const match = idx.filter(i => d.rounds[i].kind === 'round');
    const after = idx.filter(i => d.rounds[i].kind === 'aftermatch');
    // a recording that starts mid-match begins in a later half (d.halfInfo.offset halves not recorded)
    let lastHalf = match.length ? d.rounds[match[0]].half : 1;
    const halftimes = d.halftimes;
    for (const i of match) {
      const r = d.rounds[i];
      if (r.half > lastHalf) {
        const ht = halftimes[r.half - 2 - d.halfInfo.offset];
        list.append(el('div', { class: 'halftime' }, 'Halftime — teams switch sides' + (ht != null ? '  (' + fmtTime(ht) + ')' : '')));
        lastHalf = r.half;
      }
      list.append(roundCard(app, r, i, A, B));
    }
    if (after.length || (d.match.end != null && d.kills.some(k => k.phase === 'aftermatch'))) {
      const final = d.teams.map(t => t.wins).join(':');
      list.append(el('div', { class: 'phase-section after' }, 'Aftermatch — not counted',
        el('small', null, d.match.end != null
          ? 'official match end ' + fmtTime(d.match.end) + ' at ' + final + ' (' + (d.match.endSource === 'win rule' ? 'win condition of ' + (d.meta.ruleset || 'the ruleset') : 'score reset after the last round') + '); everything after it is not in the scoreboard'
          : 'after the last match round')));
      for (const i of after) list.append(roundCard(app, d.rounds[i], i, A, B));
    }
    root.append(bar, list);
  }

  function roundCard(app, r, i, A, B) {
    const d = app.data;
    const winner = r.winnerTeam ? app.team(r.winnerTeam) : null;
    const title = r.kind === 'aftermatch' ? 'After' : 'R' + r.label;
    const sub = r.kind === 'aftermatch' ? 'after the match end'
      : (d.halfInfo.unknown ? 'half ?' : 'half ' + r.half) + (r.end == null ? ' · unfinished' : '');
    const reason = r.reason ? [r.reason, r.reasonHeuristic ? approx(r.reasonSource) : null]
      : na(r.complete ? 'no reason detected' : (r.startedBeforeRecording ? 'round incomplete in the demo' : 'the demo ends before the round is decided'));
    const head = el('div', { class: 'round-head' },
      el('div', { class: 'round-no' }, title, el('small', null, sub)),
      el('div', null, winner ? el('span', { class: teamClass(winner.key), style: { fontWeight: 700 } }, winner.name + ' win') : na('no winner in the demo'),
        r.winnerSide ? el('span', { class: 'dim' }, '  (' + (r.winnerSide === d.meta.attackSide ? 'Attack' : 'Defence') + ')') : null),
      el('div', null, reason),
      el('div', { class: 'muted', title: 'from the start of the round timer to the decision' }, r.duration != null ? fmtTime(r.duration) : na('round not complete')),
      el('div', { class: 'round-score', title: 'score after this round' }, r.kind === 'round'
        ? [el('span', { class: 'team-a' }, r.scoreAfter.A), ' : ', el('span', { class: 'team-b' }, r.scoreAfter.B)]
        : el('span', { class: 'dim' }, 'not counted')),
      el('div', { class: 'muted' }, el('span', { class: 'team-a' }, A.name), ' ', sideLabel(r.sides.A), el('span', { class: 'dim' }, '  /  '), el('span', { class: 'team-b' }, B.name), ' ', sideLabel(r.sides.B)),
      el('div', { class: 'round-toggle', 'aria-hidden': 'true' }, '▶'));
    const body = el('div', { class: 'round-body' });
    const card = el('div', { class: 'round-card ' + (r.kind !== 'round' ? 'not-counted ' : '') + (r.winnerTeam === 'A' ? 'win-a' : r.winnerTeam === 'B' ? 'win-b' : '') }, head, body);
    // the kill list is built on the first opening (also by "Expand all")
    let filled = false;
    card.fill = () => { if (!filled) { fillTimeline(app, r, i, body); filled = true; } };
    card.setOpen = v => { card.classList.toggle('open', v); head.setAttribute('aria-expanded', String(v)); };
    head.addEventListener('click', () => {
      card.fill();
      card.setOpen(!card.classList.contains('open'));
    });
    C2.ui.pressable(head).setAttribute('aria-expanded', 'false');
    return card;
  }

  /** the round's combat facts (combat.js): opening duel, multikills, clutches */
  function combatLine(app, r) {
    const c = r.combat, d = app.data;
    if (!c) return null;
    const parts = [];
    if (c.opening != null) {
      const k = d.kills[c.opening];
      parts.push(el('span', { class: 'rc-item', title: 'the opening duel: the first kill of the round' },
        el('span', { class: 'badge' }, 'First blood'), ' ', app.playerNode(k.attacker), el('span', { class: 'dim' }, ' → '), app.playerNode(k.victim)));
    }
    for (const m of c.multikills.filter(m => m.kills >= 3)) {
      parts.push(el('span', { class: 'rc-item', title: m.kills + ' kills by one player in this round' }, el('span', { class: 'badge' }, m.kills + 'K'), ' ', app.playerNode(m.client)));
    }
    for (const x of c.clutches) {
      parts.push(el('span', { class: 'rc-item', title: 'the last player of the team alive against ' + x.vs + ' (' + (x.won ? 'the team won the round' : 'the team lost the round') + ')' },
        el('span', { class: 'badge' + (x.won ? ' win' : '') }, '1v' + x.vs + (x.won ? ' won' : '')), ' ', app.playerNode(x.client)));
    }
    return parts.length ? el('div', { class: 'round-combat' }, parts) : null;
  }

  /** zPAM's round report of the recording player (combat.js parseReport) as a small table */
  function reportBlock(app, r) {
    const rep = r.report, d = app.data;
    if (!rep) return null;
    const who = d.meta.povClient != null ? app.playerNode(d.meta.povClient) : 'the recording player';
    const loc = (o) => [o.damage != null ? o.damage + ' hp' : '', o.location ? (o.damage != null ? ' · ' : '') + o.location : ''];
    const rows = rep.lines.map(e => el('tr', { class: 'rr-' + e.kind + (e.team ? ' rr-team' : '') },
      el('td', { class: 'mono', title: e.bomb ? 'the bomb timer' : 'the round clock' }, (e.bomb ? 'B ' : '') + e.time),
      el('td', null, e.kind === 'kill' ? (e.team ? 'Team kill' : 'Kill') : e.kind === 'hit' ? (e.team ? 'Team hit' : 'Hit') : 'Killed'),
      el('td', null, e.kind === 'killed' ? (e.location || '') : loc(e), e.first ? el('span', { class: 'dim' }, '  (first hit ', loc(e.first), ')') : null),
      el('td', { class: 'dim' }, e.weapon || (e.first && e.first.weapon) || '')));
    return el('div', { class: 'round-report' },
      el('div', { class: 'rr-head', title: "zPAM's round report (scr_sd_round_report), printed to the recording player after the round: his own hits as the server counted them - the damage and hit location (zPAM 3: rifle, scoped rifle, shotgun and grenade hits only)" },
        'Round report of ', who, el('span', { class: 'dim' }, ' · ' + rep.kills + ' kill' + (rep.kills === 1 ? '' : 's') + ', ' + rep.hits + ' hit' + (rep.hits === 1 ? '' : 's') + ' without a kill' + (rep.hits ? ' (' + rep.damage + ' hp)' : ''))),
      el('table', { class: 'rr-table' }, el('tbody', null, rows)));
  }

  const LOC = { torso_upper: 'Torso upper', torso_lower: 'Torso lower', left_arm_upper: 'Left arm upper', left_arm_lower: 'Left arm lower',
    right_arm_upper: 'Right arm upper', right_arm_lower: 'Right arm lower', left_hand: 'Left hand', right_hand: 'Right hand',
    left_leg_upper: 'Left leg upper', left_leg_lower: 'Left leg lower', right_leg_upper: 'Right leg upper', right_leg_lower: 'Right leg lower',
    left_foot: 'Left foot', right_foot: 'Right foot', head: 'Head', helmet: 'Helmet', neck: 'Neck', none: '-' };
  /** zPAM's damage log of the round (build.js zpamHits): every hit of the recording player */
  function hitsBlock(app, i) {
    const d = app.data, hits = (d.zpamHits || []).filter(h => h.round === i);
    if (!hits.length) return null;
    const total = hits.reduce((a, h) => a + Math.min(h.damage, h.health), 0);
    const rows = hits.map(h => {
      const lethal = h.damage >= h.health, dist = h.my && h.enemy ? Math.hypot(h.enemy[0] - h.my[0], h.enemy[1] - h.my[1], h.enemy[2] - h.my[2]) : null;
      return el('tr', { class: 'clickable' + (lethal ? ' rr-kill' : ''), title: 'show on the map', onclick: () => app.gotoMap(h.t, i) },
        el('td', { class: 'mono', title: h.bomb ? 'the bomb timer' : 'the round clock' }, (h.bomb ? 'B ' : '') + h.clock),
        el('td', null, h.victim != null ? app.playerNode(h.victim) : na('nobody at the hit position in the demo')),
        el('td', { class: 'num', title: 'health ' + h.health + ' → ' + Math.max(0, h.health - h.damage) }, String(h.damage), lethal ? el('span', { class: 'dim' }, '  kill') : el('span', { class: 'dim' }, '  ' + h.health + '→' + (h.health - h.damage))),
        el('td', null, LOC[h.hitLoc] || h.hitLoc),
        el('td', { class: 'dim' }, C2.weapons.label(h.weapon)),
        el('td', { class: 'dim num', title: 'distance from the shooter to the victim (game units; 1 m ≈ 39 units)' }, dist != null ? Math.round(dist) + ' u' : ''));
    });
    return el('div', { class: 'round-report' },
      el('div', { class: 'rr-head', title: "zPAM's damage log (pam_damage_debug): the server's record of every rifle, scoped rifle, shotgun and grenade hit of the recording player - damage, the victim's health before the hit, hit location, both positions. The victim is the player at the logged position (checked: every lethal hit matches a kill of that player)" },
        'Hits of ', d.meta.povClient != null ? app.playerNode(d.meta.povClient) : 'the recording player',
        el('span', { class: 'dim' }, ' · ' + hits.length + ' hit' + (hits.length === 1 ? '' : 's') + ', ' + total + ' hp (zPAM damage log)')),
      el('table', { class: 'rr-table' }, el('tbody', null, rows)));
  }

  function fillTimeline(app, r, i, body) {
    const d = app.data;
    const extra = [combatLine(app, r), reportBlock(app, r), hitsBlock(app, i)].filter(Boolean);
    if (extra.length) body.append(...extra);
    const items = [];
    for (const ki of r.kills) items.push({ t: d.kills[ki].t, kill: d.kills[ki] });
    for (const b of r.bomb) if (b.action === 'planted' || b.action === 'defused') items.push({ t: b.t, bomb: b });
    for (const e of joinsOf(d, i)) items.push({ t: e.t, join: e });
    items.sort((a, b) => a.t - b.t);
    if (!items.length) { body.append(el('div', { class: 'empty' }, 'No kills or bomb events in this round.')); return; }
    const time = t => el('div', { class: 'tl-time', title: 'match time ' + fmtTime(t) }, fmtRoundTime(d, i, t));
    for (const it of items) {
      if (it.kill) {
        const k = it.kill, avenged = k.tradeOf != null ? d.kills[k.tradeOf] : null;
        const mate = avenged ? d.players.find(p => p.client === avenged.victim) : null;
        body.append(el('div', { class: 'tl-row clickable', onclick: () => app.gotoMap(it.t, i), title: 'show on the map' },
          time(it.t), el('div', { class: 'tl-what' }, killNodes(app, k),
            k.opening ? el('span', { class: 'badge', title: 'the first kill of the round' }, 'First blood') : null,
            avenged ? el('span', { class: 'badge', title: 'a trade: avenges ' + (mate ? mate.cleanName : 'a teammate') + ', killed by this victim ' + ((k.t - avenged.t) / 1000).toFixed(1) + ' s before' }, 'Trade') : null)));
      } else if (it.join) {
        body.append(el('div', { class: 'tl-row join clickable', onclick: () => app.gotoMap(it.t, it.join.round >= 0 ? it.join.round : undefined), title: 'show on the map' },
          time(it.t), el('div', { class: 'tl-what' }, joinNodes(app, it.join), C2.ui.phaseBadge(it.join.phase))));
      } else {
        const b = it.bomb;
        // (CoD2's message names nobody: the player found by build.js, ≈ when only his standing still points to him)
        body.append(el('div', { class: 'tl-row bomb clickable', onclick: () => app.gotoMap(it.t, i), title: 'show on the map' },
          time(it.t), el('div', { class: 'tl-what' }, 'Bomb ' + b.action + (b.client != null ? ' by ' : ''), b.client != null ? app.playerNode(b.client) : null,
            b.clientHeuristic ? approx('the demo does not name the player: the one standing still at the bomb') : null)));
      }
    }
    C2.ui.rowKeys(body, '.clickable');
  }

  C2.tabs.rounds = { render };
})(window.C2);
