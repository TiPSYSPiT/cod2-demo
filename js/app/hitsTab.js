/* Match details, tab "Hits" (cod4-demo's js/c4/ui/hits.js on CoD2's data; this file, its data and the postures load when the tab first opens -
 * main.js): the aim offset (the crosshair against the enemy's head / chest at each hit and near miss, a polar chart) and the hit distribution
 * (every hit on the game's player model, front and back, and per body part), filtered by shooter, team, weapon and round. The data:
 * hitsModel.js, kept per demo; drawn on two canvases at the screen's resolution (the figure: tools/hits/make_hitfigure.mjs). */
import { FIGURE as FG } from './hitFigure.js';
import { buildHits, GROUPS, MISS_CONE } from './hitsModel.js';

const C2 = window.C2, { el, clear } = C2.ui;
const RINGS = [2, 5, 10], EDGE = 15;          // degrees: the chart's rings and its edge (offsets beyond: on the edge, faint)
const RIGHT = { bullet: 88, shotgun: 82 };    // % of the body parts right, against zPAM's log (tools/hits/check_tab.mjs)
let figureImg = null;
const loadFigure = () => figureImg || (figureImg = new Promise((ok, no) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => { figureImg = null; no(new Error(FG.image + ' not loaded')); };
  im.src = FG.image;
}));
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const median = a => { const v = a.slice().sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
const pct = (n, of) => (of ? (n / of * 100).toFixed(1) + '%' : '–');
/** a canvas of w x h CSS px, drawn at the screen's resolution -> {cv, g} */
function canvas(w, h, label) {
  const cv = el('canvas', { class: 'hits-canvas', role: 'img', 'aria-label': label }), k = Math.min(3, window.devicePixelRatio || 1);
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  cv.style.width = w + 'px'; cv.style.height = h + 'px';
  const g = cv.getContext('2d');
  g.scale(k, k);
  return { cv, g };
}

/** the tab's data of a demo, worked out once: {hits, misses, real, posesError} */
const models = new WeakMap();
function modelOf(app, replay, step) {
  const d = app.data;
  let m = models.get(d);
  if (m) { m.steps.add(step); return m.promise; }
  models.set(d, m = { steps: new Set([step]) });
  m.promise = (async () => {
    const match = replay.match, v3 = replay.views['3d'], gone = () => app.data !== d;
    let poses = null, posesError = null;
    if (d.hits.some(h => h.kind === 'bullet')) {
      try {
        const { HitPoses } = await import('../view3d/hitPoses.js');
        poses = await new HitPoses(match, FG.bones, v3 && v3.actors && v3.actors.library).load();
      } catch (err) { console.warn('player postures not available:', err.message); posesError = err; }
    }
    const out = gone() ? null : await buildHits(d, match, poses, gone, s => { for (const f of m.steps) f(s); });
    return out && Object.assign(out, { posesError });
  })();
  // (stopped or failed: made again the next time)
  m.promise.then(r => { if (!r) models.delete(d); }, () => models.delete(d));
  return m.promise;
}

/** replay: the viewer (its Match, the 3D view's characters where it has been opened) */
export async function render(root, app, replay) {
  const d = app.data;
  clear(root);
  const note = (strong, text) => root.append(el('div', { class: 'banner banner-note' }, el('strong', null, strong), text));
  if (!d.hits.some(h => h.kind === 'bullet' && h.x != null)) { note('n/a: ', 'this demo has no bullet hits on players (the server did not send its hit events).'); return; }
  const busy = el('p', { class: 'muted hits-busy', role: 'status' }, 'Placing the hits on the players’ postures…');
  root.append(busy);
  const H = await modelOf(app, replay, s => { busy.textContent = 'Placing the hits on the players’ postures… ' + Math.round(s * 100) + ' %'; });
  if (!H || app.data !== d) return;
  clear(root);
  if (!H.hits.length && !H.misses.length) { note('n/a: ', 'no bullet hits on enemies while a match round was live.'); return; }

  // ---- the filters: shooter, team, weapon, round
  const f = { shooter: '', team: '', weapon: '', round: '', target: 'head', misses: true };
  const both = H.hits.concat(H.misses);
  const select = (label, opts, key) => el('label', { class: 'sel hits-sel' }, el('small', null, label), el('select', { onchange: e => { f[key] = e.target.value; update(); } }, opts));
  const shooters = new Set(both.map(h => h.shooter));
  const players = [...d.teams.map(x => x.key), 'spectator'].map(t => {
    const ps = d.players.filter(p => p.team === t && shooters.has(p.client));
    return ps.length ? el('optgroup', { label: app.teamName(t) }, ps.map(p => el('option', { value: String(p.client) }, p.cleanName))) : null;
  }).filter(Boolean);
  const teamKeys = ['A', 'B'].filter(k => both.some(h => h.team === k));
  const weapons = [...new Set(both.map(h => h.weapon).filter(Boolean))].sort((a, b) => C2.weapons.label(a).localeCompare(C2.weapons.label(b)));
  const rounds = d.rounds.map((r, i) => [r, i]).filter(([r]) => r.kind === 'round');
  const targetSeg = C2.ui.segmented([['head', 'Head', 'the angle to the centre of the head'], ['chest', 'Chest', 'the angle to the centre of the upper chest']], v => { targetSeg.value = v; f.target = v; update(); });
  targetSeg.value = 'head';
  const nExact = H.hits.filter(h => h.exact).length;
  const bar = el('div', { class: 'toolbar hits-bar' },
    select('Player', [el('option', { value: '' }, 'All players'), ...players], 'shooter'),
    teamKeys.length > 1 ? select('Team', [el('option', { value: '' }, 'Both teams'), ...teamKeys.map(k => el('option', { value: k }, app.teamName(k)))], 'team') : null,
    select('Weapon', [el('option', { value: '' }, 'All weapons'), ...weapons.map(w => el('option', { value: w }, C2.weapons.label(w)))], 'weapon'),
    rounds.length ? select('Round', [el('option', { value: '' }, 'Whole match'), ...rounds.map(([r, i]) => el('option', { value: String(i) }, 'Round ' + r.label))], 'round') : null,
    el('label', { class: 'sw hits-sw', title: 'shots that hit nobody, with an enemy within ' + MISS_CONE + '° of the crosshair: faint dots. ≈: there is no line-of-sight test, only bullets known to have ended before half of the way are left out' },
      el('span', { class: 'sw-l' }, 'Near misses ≈'), el('input', { type: 'checkbox', class: 'tog', checked: true, onchange: e => { f.misses = e.target.checked; update(); } })),
    el('span', { class: 'spacer' }),
    el('span', { class: 'muted hits-src', title: 'exact: from zPAM’s damage log (the recording player) and the kill feed (headshots)' }, 'hit location: ' + nExact + ' of ' + H.hits.length + ' hits exact, the others ≈'));

  // ---- the two cards
  const aimStats = el('div', { class: 'hits-stats' }), aimBox = el('div', { class: 'hits-chart' });
  const figBox = el('div', { class: 'hits-figure' }), table = el('table', { class: 'hits-groups' }), groupNote = el('p', { class: 'note hits-gnote' });
  const key = (cls, text) => el('span', null, el('i', { class: 'dot ' + cls }), text);
  const legend = miss => el('div', { class: 'hits-legend' }, key('hit', 'hit'), key('head', 'head hit'), key('kill', 'kill shot'), key('miss', miss));
  root.append(bar, el('div', { class: 'hits-cards' },
    el('section', { class: 'hits-card' },
      el('div', { class: 'hits-head' }, el('h4', null, 'Aim offset — crosshair vs enemy'), targetSeg),
      el('p', { class: 'note' }, 'At each hit: where the victim’s head or chest was, seen from the shooter’s crosshair; near misses: the enemy nearest the crosshair. ' +
        'The crosshair is known to about 0.5° for the player who recorded the demo and 0.9° for the others. Hits on enemies while a match round was live; not from a mounted MG.'),
      el('div', { class: 'hits-aim' }, aimBox, aimStats), legend('near miss ≈')),
    el('section', { class: 'hits-card' },
      el('div', { class: 'hits-head' }, el('h4', null, 'Hit distribution')),
      el('p', { class: 'note' }, 'Where the bullets hit, on the game’s model, front and back: each hit on the hit box it went through, ' +
        (H.posesError ? 'with one fixed posture per stance (the animations could not be loaded: less accurate).' : 'with the victim in the posture of that moment.') + ' A shotgun’s pellets count one by one.'),
      el('div', { class: 'hits-dist' }, figBox, el('div', null, table, groupNote)), legend('near miss ≈ (where the crosshair passed)'))));

  // ---- drawing
  const C = { hit: css('--hit-blue'), head: css('--hit-yellow'), kill: css('--hit-red'), grid: 'rgba(255,255,255,.1)', label: css('--dim') };
  const FONT = '500 10px "JetBrains Mono", monospace', color = h => (h.lethal ? C.kill : h.head ? C.head : C.hit);
  const disc = (g, x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
  function drawAim(hits, misses) {
    const size = Math.max(260, Math.min(420, aimBox.parentElement.clientWidth)), R = size / 2 - 14, c = size / 2, per = R / EDGE;
    const { cv, g } = canvas(size, size, 'aim offset chart'), k = f.target === 'head' ? 'aimHead' : 'aimChest';
    g.strokeStyle = C.grid; g.lineWidth = 1;
    for (const r of RINGS.concat(EDGE)) { g.beginPath(); g.arc(c, c, r * per, 0, Math.PI * 2); g.stroke(); }
    g.beginPath(); g.moveTo(c - R, c); g.lineTo(c + R, c); g.moveTo(c, c - R); g.lineTo(c, c + R); g.stroke();
    g.fillStyle = C.label; g.font = FONT;
    for (const r of RINGS) g.fillText(r + '°', c + r * per + 3, c - 4);
    const dot = (o, col, faint) => {
      const r = Math.hypot(o[0], o[1]), q = r > EDGE ? EDGE / r : 1;
      g.globalAlpha = faint ? 0.3 : q < 1 ? 0.45 : 0.95; g.fillStyle = col;
      disc(g, c + o[0] * q * per, c - o[1] * q * per, faint ? 1.6 : 2.8);
    };
    if (f.misses) for (const m of misses) dot(m[k], C.hit, true);
    const aimed = hits.filter(h => h[k]);
    for (const h of aimed) dot(h[k], color(h), false);
    clear(aimBox).append(cv);
    const rh = aimed.map(h => Math.hypot(...h[k])), rm = misses.map(m => Math.hypot(...m[k])), mh = median(rh), mm = median(rm);
    const stat = (label, value, cls) => el('div', { class: cls || null }, el('small', null, label), el('b', null, value));
    clear(aimStats).append(stat('target', f.target), stat('hits', String(rh.length)), stat('median offset', mh == null ? '–' : mh.toFixed(1) + '°'),
      stat('within 2°', rh.length ? Math.round(rh.filter(r => r <= 2).length / rh.length * 100) + '%' : '–'));
    if (f.misses) aimStats.append(stat('near misses ≈', rm.length + (mm == null ? '' : ' · ' + mm.toFixed(1) + '°'), 'faint'));
  }
  // the figure: the image (front | back) scaled down; a hit at its place on its box, the box in the figure's pose
  const K = Math.min(0.42, (figBox.parentElement.clientWidth || 420) / (2 * FG.viewWidth)), VW = FG.viewWidth * K, VH = FG.viewHeight * K, S = FG.pxPerUnit * K;
  const project = (p, back) => [(back ? VW : 0) + VW / 2 + (back ? -p[1] : p[1]) * S, VH - (p[2] + FG.feet) * S];
  // (-1 .. 1 on the box, more beside it: squeezed smoothly into it, the centre as it is)
  const into = u => 0.92 * Math.tanh(0.9 * u);
  function hitPoint(h) {
    const b = C2.hitData.boxes[h.box], m = FG.boxes[h.box], q = [0, 1, 2].map(k => (b[1 + k] + b[4 + k]) / 2 + into(h.uvw[k]) * (b[4 + k] - b[1 + k]) / 2);
    return project([0, 1, 2].map(k => m[9 + k] + m[k] * q[0] + m[3 + k] * q[1] + m[6 + k] * q[2]), h.back);
  }
  let drawn = 0;
  async function drawFigure(hits, misses) {
    const turn = ++drawn, { cv, g } = canvas(2 * VW, VH + 16, 'hits on the player model, front and back');
    let img = null, failed = '';
    try { img = await loadFigure(); } catch (err) { failed = err.message; }
    if (turn !== drawn) return;                    // (a filter changed meanwhile)
    g.fillStyle = C.label; g.font = FONT;
    if (img) g.drawImage(img, 0, 0, 2 * VW, VH); else g.fillText(failed, 10, 20);
    g.textAlign = 'center'; g.fillText('FRONT', VW / 2, VH + 12); g.fillText('BACK', VW * 1.5, VH + 12);
    if (f.misses) {
      // (a lying enemy does not map onto the standing figure: up is null)
      g.globalAlpha = 0.3; g.fillStyle = C.hit;
      for (const m of misses) if (m.up != null && Math.abs(m.side) < FG.halfWidth && m.up > -FG.feet && m.up < FG.top) disc(g, ...project([0, m.side, m.up], m.back), 1.5);
    }
    g.globalAlpha = 0.95;
    for (const h of hits) {
      const [x, y] = hitPoint(h);
      g.fillStyle = color(h); disc(g, x, y, 2.8);
      if (h.lethal && h.head) { g.strokeStyle = C.head; g.lineWidth = 1.2; g.stroke(); }
    }
    clear(figBox).append(cv);
  }
  function drawTable(hits) {
    const n = hits.length, rows = GROUPS.map(k => { const a = hits.filter(h => h.group === k); return [k, a.length, a.some(h => !h.exact)]; });
    const derived = 'the body part is worked out from the impact point and the victim’s posture: right for ' + RIGHT.bullet + '% of the bullets and ' + RIGHT.shotgun + '% of the shotgun pellets, checked against zPAM’s damage log';
    clear(table).append(...rows.map(([k, c, approx]) => el('tr', null, el('td', { class: 'g' }, k, approx ? el('i', { class: 'approx', title: derived }, '≈') : null), el('td', { class: 'n' }, String(c)), el('td', { class: 'p' }, pct(c, n)))),
      el('tr', { class: 'total' }, el('td', { class: 'g' }, 'TOTAL'), el('td', { class: 'n' }, String(n)), el('td', null, '')));
    groupNote.textContent = (hits.every(h => h.exact) && n ? 'Exact hit locations. ' : H.posesError ? '' : 'Killing headshots and the recording player’s logged hits are exact; of the others (≈) ' + RIGHT.bullet + '% are right, shotgun pellets ' + RIGHT.shotgun + '%. ') +
      'HEAD = head and helmet, CHEST = upper torso, STOMACH = lower torso and hips, ARMS with the hands, LEGS with the feet.';
  }
  function update() {
    const pass = h => (!f.shooter || h.shooter === Number(f.shooter)) && (!f.team || h.team === f.team) && (!f.weapon || h.weapon === f.weapon) && (f.round === '' || h.round === Number(f.round));
    const hits = H.hits.filter(pass), misses = H.misses.filter(pass);
    drawAim(hits, misses);
    drawTable(hits);
    return drawFigure(hits, misses);
  }
  await update();
}
