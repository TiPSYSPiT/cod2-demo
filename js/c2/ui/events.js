/* Tab 6 - Events: chronological list with search, type chips and player filter. */
(function (C2) {
  'use strict';
  const { el, clear, fmtTime, approx, virtualList, pressable } = C2.ui;

  const COLORS = {
    ready: '#58d68d', connected: '#7fd1b9', disconnected: '#a3a3ab', joined: '#3ea8ff', left: '#ff8f8f',
    attack_eliminated: '#ff9f9f', defence_eliminated: '#9fd4ff', bomb_planted: '#f5c451', bomb_defused: '#b0e57c',
    kill: '#ff6a3d', halftime: '#ffb35c', timeout: '#b48cff', team_join: '#8d8d95', bomb_pickup: '#d9c27a', bomb_drop: '#c9a45a',
    damage: '#e8d56a'
  };

  // a damage row (a hit of hits.js), in cod4-demo's words: "fink damage done: 135 torso_lower (effective 100) to gotys"; "–" with the
  // reason where the demo does not tell the damage, one ≈ that names the calculated numbers
  const BY = { grenade: 'the grenade', bash: 'the bash', bomb: 'the bomb' };
  /** the hit location to show ('' = none): of a kill whose calculated hit would not have killed it is most likely wrong */
  const placeOf = h => (h.loc === 'none' || (h.damage == null && !h.locExact) ? '' : h.loc);
  const unknownDamage = h => (h.kind !== 'bullet' ? 'the demo does not tell the damage of ' + (BY[h.kind] || 'this hit') + ': at least the health the victim had left'
    : h.distance == null ? 'the hit itself is not in the demo, only the kill: at least the health the victim had left'
      : h.lethal ? 'not known: at least the health the victim had left (the calculated hit would not have killed)' : h.effective != null || h.health <= 1 ? 'not known: less than the health the victim had left (the calculated hit would have killed, but the victim survived)' : 'the damage of this weapon is not known');
  const naText = reason => el('span', { class: 'na', title: reason }, '–');
  function damageNodes(app, h) {
    const loc = placeOf(h), calc = [];
    if (h.damage != null && h.source === 'calc') calc.push('the damage');
    if (loc && !h.locExact) calc.push('the hit location');
    if (h.effective != null && !h.exact) calc.push(h.lethal ? 'the health the victim had left' : h.damage == null ? 'the effective damage (the most it can have been)' : 'the effective damage');
    return [app.playerNode(h.shooter),
      el('span', null, 'damage done: ', h.damage == null ? naText(unknownDamage(h)) : String(h.damage), (loc ? ' ' + loc : '') + ' (effective ', h.effective == null ? naText(unknownDamage(h)) : String(h.effective), ') to'),
      app.playerNode(h.victim),
      calc.length ? approx('calculated from the impact point, the weapon and the earlier hits: ' + calc.join(', ')) : null,
      h.team ? el('span', { class: 'badge tk', title: 'shooter and victim were on the same side: not counted in DMG' }, 'Teammate') : null];
  }
  const damageText = (app, h) => app.playerLabel(h.shooter) + ' damage done: ' + [h.damage == null ? '–' : h.damage, placeOf(h)].filter(x => x !== '').join(' ') +
    ' (effective ' + (h.effective == null ? '–' : h.effective) + ') to ' + app.playerLabel(h.victim) + (h.team ? ' teammate' : '');

  function render(root, app) {
    const d = app.data;
    clear(root);
    const labels = Object.fromEntries(d.eventTypes.map(t => [t[0], t[1]]));
    const on = new Set(d.eventTypes.filter(t => t[2]).map(t => t[0]));
    let query = '', player = '';
    const counts = {};
    for (const e of d.events) counts[e.type] = (counts[e.type] || 0) + 1;
    const chips = el('div', { class: 'toolbar', role: 'group', 'aria-label': 'Event types shown' });
    for (const [key, label] of d.eventTypes) {
      const chip = el('span', { class: 'chip' + (on.has(key) ? ' on' : ''), 'aria-pressed': String(on.has(key)), style: { '--chip': COLORS[key] } },
        el('span', { class: 'dot' }), label, el('span', { class: 'count' }, counts[key] || 0));
      if (key === 'ready') chip.title = 'Per-player ready status is not in a client demo: shown are the POV’s own status, anonymous "a player is ready" steps and "All Players are Ready!"';
      if (key === 'damage') chip.title = 'every hit on a player: the full damage, the hit location and the effective damage (at most the health the victim had left). ≈ = calculated. A grenade that did not kill is in the demo only for the player who recorded it';
      chip.addEventListener('click', () => { if (on.has(key)) on.delete(key); else on.add(key); chip.classList.toggle('on'); chip.setAttribute('aria-pressed', String(on.has(key))); update(); });
      pressable(chip);
      chips.append(chip);
    }
    const sel = el('select', { 'aria-label': 'Filter the events by player', onchange: e => { player = e.target.value; update(); } }, el('option', { value: '' }, 'All players'));
    for (const t of [...d.teams.map(t => t.key), 'spectator']) {
      const ps = d.players.filter(p => p.team === t);
      if (!ps.length) continue;
      const g = el('optgroup', { label: app.teamName(t) });
      for (const p of ps) g.append(el('option', { value: String(p.client) }, p.cleanName));
      sel.append(g);
    }
    const search = el('input', { class: 'search', type: 'search', placeholder: 'Search events…', 'aria-label': 'Search the events', oninput: e => { query = e.target.value.trim().toLowerCase(); update(); } });
    const count = el('span', { class: 'muted' });

    const describe = e => {
      if (e.type === 'kill') return C2.ui.killNodes(app, d.kills[e.kill]);
      if (e.type === 'damage') return damageNodes(app, d.hits[e.hit]);
      if (e.type === 'joined' || e.type === 'left') return C2.ui.joinNodes(app, e);
      const nodes = [e.text];
      if (e.type === 'ready' && e.anonymous) nodes.push(approx('the demo only has the count of players still not ready, not who readied up'));
      if (e.type === 'halftime' && e.heuristic) nodes.push(approx('no halftime announcement; detected from all players switching sides'));
      return nodes;
    };
    const searchText = e => {
      if (e.type === 'damage') return damageText(app, d.hits[e.hit]).toLowerCase();
      if (e.type !== 'kill') return (e.text + ' ' + labels[e.type]).toLowerCase();
      const k = d.kills[e.kill];
      return (app.playerLabel(k.attacker) + ' ' + app.playerLabel(k.victim) + ' ' + k.weaponLabel + ' kill' + (k.headshot ? ' headshot' : '')).toLowerCase();
    };
    const CLICK = new Set(['kill', 'bomb_planted', 'bomb_defused', 'damage', 'joined', 'left']), clickable = e => CLICK.has(e.type);
    const list = virtualList(e => {
      const row = el('div', { class: clickable(e) ? 'clickable' : null, title: clickable(e) ? 'show on the map (' + C2.ui.jumpText() + ')' : null },
        el('span', { class: 'time' }, fmtTime(e.t)),
        el('span', { class: 'round' }, C2.ui.roundCell(d, e)),
        el('span', { class: 'type' }, el('span', { class: 'ev-badge', style: { '--chip': COLORS[e.type] } }, labels[e.type])),
        el('span', { class: 'text tl-what' }, describe(e)));
      if (clickable(e)) row.addEventListener('click', () => app.gotoMap(e.t, e.round));
      return row;
    }, undefined, 'Events');
    function update() {
      const pl = player === '' ? null : Number(player);
      const items = d.events.filter(e => on.has(e.type) && (pl == null || e.clients.includes(pl)) && (!query || searchText(e).includes(query)));
      count.textContent = items.length.toLocaleString('en') + ' of ' + d.events.length.toLocaleString('en') + ' events';
      list.setItems(items);
    }
    root.append(
      el('p', { class: 'note' }, 'Connected / disconnected = the player’s client slot appears / disappears; joined / left the server = a player came or went, at the time of the server’s message (not after a map restart, when everybody "joins" again, nor at the server’s end). ',
        'Players already connected when the recording started have no "connected" event.'),
      chips, el('div', { class: 'toolbar' }, search, sel, el('span', { class: 'spacer' }), count),
      el('div', { class: 'vhead' }, el('span', { style: { width: '58px' } }, 'Time'), el('span', { style: { width: '64px' } }, 'Round'), el('span', { style: { width: '150px' } }, 'Event'), el('span', null, 'Description')),
      list.node);
    update();
  }

  C2.tabs.events = { render };
})(window.C2);
