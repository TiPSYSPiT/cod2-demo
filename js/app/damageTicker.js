/* The damage list over the view (the player bar's Damage button, key G - replay.js setDamage; cod4-demo's damageTicker.js on
 * CoD2's data): the hits of zPAM's damage log (build.js zpamHits: the recording player's own rifle, scoped, shotgun and
 * grenade hits, the server's own numbers; everybody's hits, partly calculated: hits.js), grouped by victim - a run of hits on one
 * victim is one group, the next victim starts a new one. The newest group at the top, at most TICKER_GROUPS; a group stays
 * TICKER_TIME of demo time after its last hit and fades out in TICKER_FADE; the list starts empty at each round's start. Per
 * group the victim in its team's colour (the player at the hit's place, ≈) and the damage summed, per hit the damage and the
 * hit location ("70 torso_upper"), a headshot in yellow with "HS", the hit that killed (the damage reached the victim's
 * health) in red with "✖". Only while the recording player is the one in view (Replay.povAt) - another player: a note.
 * In step with the playback (a seek, a round jump, every speed); the page's elements are only touched where it changed. A DOM
 * layer in the stage (#viewport): the same in 2D, 3D and fullscreen; independent of the HUD button; hidden while the scoreboard
 * (Tab) is shown, moved aside for the kill feed column in fullscreen (styles.css .dmg-tk). */
import { upperBound } from './match.js';

const C2 = window.C2;
const { el } = C2.ui;

export const TICKER_GROUPS = 4, TICKER_LINES = 6, TICKER_TIME = 5000, TICKER_FADE = 500;

/** zPAM's log as hits: [{t, victim, dmg, loc, head, lethal, weapon}] in time order, the shooter (the recording player) and his
 *  hits' times / indices (byShooter) */
export function zpamDamage(d) {
  const shooter = d.meta.povClient != null ? d.meta.povClient : null;
  const hits = (d.zpamHits || []).filter(h => Number.isFinite(h.t)).map(h => ({ t: h.t, victim: h.victim, dmg: Number.isFinite(h.damage) ? h.damage : null,
    loc: h.hitLoc || '?', head: h.hitLoc === 'head' || h.hitLoc === 'helmet', lethal: Number.isFinite(h.damage) && Number.isFinite(h.health) && h.damage >= h.health, weapon: h.weapon }));
  return { shooter, hits, times: hits.map(h => h.t) };
}

export class DamageTicker {
  /** replay: the Replay; stage: the element over the view (#viewport) */
  constructor(replay, stage) {
    this.R = replay;
    this.d = replay.d;
    this.M = zpamDamage(this.d);
    this.players = new Map(this.d.players.map(p => [p.client, p]));
    this.box = el('div', { class: 'dmg-tk', 'aria-hidden': 'true' });
    this.box.hidden = true;
    this.note = el('div', { class: 'dmg-tk-note' });
    this.note.hidden = true;
    this.box.append(this.note);
    stage.append(this.box);
    this.on = false;
    this.shown = new Map();          // group id (the index of its first hit) -> { node, tot, start, to, more, fade }
    this.key = null;
  }

  get hasHits() { return this.M.hits.length > 0 && this.M.shooter != null; }

  setOn(on) {
    this.on = !!on;
    this.box.hidden = !this.on;
    this.key = null;
    if (!this.on) this.clear();
  }

  clear() {
    for (const g of this.shown.values()) g.node.remove();
    this.shown.clear();
    this.note.hidden = true;
  }

  /** the start of the round (segment) at t: the list starts empty there */
  roundStart(t) {
    const ri = C2.events.roundAt(this.d.rounds, t);
    return ri >= 0 ? this.d.rounds[ri].segStart : -Infinity;
  }

  /** the groups shown at t, newest first: [{ id, victim, from, to, last }] (from / to: positions in the hits) */
  groupsAt(t) {
    const out = [], L = this.M.hits, r0 = this.roundStart(t), gone = t - TICKER_TIME - TICKER_FADE;
    let j = upperBound(this.M.times, t) - 1;
    while (j >= 0 && L[j].t >= r0 && out.length < TICKER_GROUPS) {
      const last = L[j].t;
      if (last <= gone) break;                       // (this group and every older one have faded out)
      const victim = L[j].victim;
      let k = j;
      while (k > 0 && L[k - 1].t >= r0 && L[k - 1].victim === victim) k--;
      out.push({ id: k, victim, from: k, to: j, last });
      j = k - 1;
    }
    return out;
  }

  update(t) {
    if (!this.on) return;
    const pov = this.R.povAt(t), mine = pov != null && pov === this.M.shooter;
    const groups = mine ? this.groupsAt(t) : [];
    const key = (mine ? 'pov' : 'other') + '|' + groups.map(g => g.id + '-' + g.to).join(',');
    if (key !== this.key) {
      this.key = key;
      this.render(groups, mine);
    }
    // the fades: only a group past its TICKER_TIME changes
    for (const g of groups) {
      const s = this.shown.get(g.id), a = Math.max(0, Math.min(1, (g.last + TICKER_TIME + TICKER_FADE - t) / TICKER_FADE));
      const o = a >= 1 ? '' : String(Math.round(a * 20) / 20);
      if (s.fade !== o) { s.fade = o; s.node.style.opacity = o; }
    }
  }

  /** the page's elements for these groups: new ones made, hits appended, gone ones removed, the order newest first */
  render(groups, mine) {
    const L = this.M.hits, want = new Set(groups.map(g => g.id));
    for (const [id, s] of this.shown) if (!want.has(id)) { s.node.remove(); this.shown.delete(id); }
    // the note: another player in view - zPAM logs the recording player's hits only
    const note = mine ? '' : "zPAM's damage log has the recording player's hits only – select " + ((this.players.get(this.M.shooter) || {}).cleanName || 'the POV');
    if (this.note.textContent !== note) this.note.textContent = note;
    this.note.hidden = !note;
    let prev = this.note;
    for (const g of groups) {
      let s = this.shown.get(g.id);
      if (!s) {
        const p = g.victim != null ? this.players.get(g.victim) : null;
        const name = el('span', { class: 'n', title: 'the player at the hit\'s place (≈)' }, p ? p.cleanName : 'unknown');
        if (p) name.style.color = this.R.app.teamColor(p.team);
        const tot = el('span', { class: 'tot' });
        const node = el('div', { class: 'dmg-tk-g' }, el('div', { class: 'dmg-tk-h' }, name, tot));
        s = { node, tot, start: g.from, to: g.from - 1, more: null, fade: '' };
        this.shown.set(g.id, s);
      }
      this.lines(s, g);
      let sum = 0;
      for (let j = g.from; j <= g.to; j++) if (L[j].dmg != null) sum += L[j].dmg;
      const text = sum ? String(sum) : '';
      if (s.tot.textContent !== text) s.tot.textContent = text;
      if (prev.nextSibling !== s.node) prev.after(s.node);
      prev = s.node;
    }
  }

  /** a group's hit lines: the last TICKER_LINES of its hits (a "+n earlier" line above when there are more); appended as the
   *  group grows, cut back after a seek backwards */
  lines(s, g) {
    const start = Math.max(g.from, g.to - TICKER_LINES + 1);
    if (start !== s.start) {                         // (the window moved: the lines again)
      while (s.node.childNodes.length > 1) s.node.lastChild.remove();
      s.more = null; s.start = start; s.to = start - 1;
    }
    if (start > g.from) {
      if (!s.more) { s.more = el('div', { class: 'dmg-tk-more' }); s.node.firstChild.after(s.more); }
      const text = '+' + (start - g.from) + ' earlier';
      if (s.more.textContent !== text) s.more.textContent = text;
    } else if (s.more) { s.more.remove(); s.more = null; }
    while (s.to > g.to) { s.node.lastChild.remove(); s.to--; }
    for (let j = s.to + 1; j <= g.to; j++) s.node.append(this.line(this.M.hits[j]));
    s.to = g.to;
  }

  /** one hit: "70 torso_upper   HS ✖" (the weapon in its tooltip) */
  line(h) {
    const kids = [];
    if (h.dmg != null) kids.push(el('span', { class: 'v' }, String(h.dmg)));
    // (zPAM's location of a grenade's splash is 'none')
    kids.push(el('span', { class: 'p' }, h.loc === 'none' && /grenade/.test(h.weapon || '') ? 'grenade (splash)' : h.loc));
    const mark = (h.head ? 'HS' : '') + (h.head && h.lethal ? ' ' : '') + (h.lethal ? '✖' : '');
    if (mark) kids.push(el('span', { class: 'm' }, mark));
    return el('div', { class: 'dmg-tk-l' + (h.lethal ? ' kill' : h.head ? ' hs' : ''), title: h.weapon || null }, ...kids);
  }

  destroy() { this.box.remove(); }
}
