/* The Hits tab's data, worked out when the tab first opens (hitsTab.js): every bullet that hit an enemy while a match round was live - the hit box and
 * the place on it - and the shooter's aim offset, and the shots that missed with an enemy close to the crosshair ("near misses"). The
 * counterpart of cod4-demo's js/c4/analysis/hits.js.
 *
 * The hits are those of the damage calculation (js/c2/analysis/hits.js, DemoData.hits: shooter, victim and impact point exact). Their hit
 * location is taken again here, with the victim's real posture (hitPoses.js) instead of a fixed one per stance: the ray from the shooter's eye
 * to the impact through the posed hit boxes, as the engine picks one. Exact where the demo tells it: zPAM's damage log of the recording
 * player, a killing headshot. What else is known narrows the others: a kill that was no headshot did not hit the head; a hit that left the
 * victim alive did less than the victim's health.
 * Time: a hit's event comes one server frame after the places and views it was traced with (checked: the view is then on the bullet's line,
 * median 0.5 degrees for the recorder, 0.9 for the others, no bias). A shot's event has the same time as its hits.
 * The aim offset: the angle between the shooter's view and the line from the eye to the centre of the enemy's head box / chest boxes: [+ right,
 * + above], degrees: where the target was, seen from the crosshair. */
import { FIGURE } from './hitFigure.js';

const C2 = window.C2, H = C2.hits, DEG = 180 / Math.PI;
export const MISS_CONE = 6;            // degrees: a shot without a hit is a near miss of the enemy this close to the crosshair
const SHORT = 0.5;                     // a bullet that ended before this share of the way to the enemy was not aimed at him: a wall between
const SLICE = 14;                      // ms of work at a time (the page stays usable)
export const GROUPS = ['HEAD', 'NECK', 'CHEST', 'STOMACH', 'ARMS', 'LEGS'];
const GROUP = [null, 0, 0, 1, 2, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, null];   // (a hit location's index -> its group)
const HEAD = 2, TORSO_UPPER = 4;
const r2 = v => Math.round(v * 100) / 100;
const stance = s => (s.prone ? 'prone' : s.crouch ? 'crouch' : 'stand');

/** the eye of a player: the stance's view height, the lean (AddLeanToPosition) */
export function eyeOf(s) {
  const e = [s.x, s.y, s.z + H.EYE[stance(s)]], f = (s.lean || 0) * (2 - Math.abs(s.lean || 0));
  if (f) { const r = 16 * f / DEG, y = s.yaw / DEG, d = 20 * f; e[0] += Math.cos(r) * Math.sin(y) * d; e[1] -= Math.cos(r) * Math.cos(y) * d; e[2] -= Math.sin(r) * d; }
  return e;
}
/** the target p seen from the crosshair of a view at eye: [+ right, + above], degrees */
function offset(s, eye, p) {
  const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
  let a = s.yaw - Math.atan2(dy, dx) * DEG; a -= Math.round(a / 360) * 360;
  return [r2(a), r2(s.pitch + Math.atan2(dz, Math.hypot(dx, dy)) * DEG)];
}
/** the centre of box i placed by matrix m */
function centre(i, m) { const b = C2.hitData.boxes[i], c = [(b[1] + b[4]) / 2, (b[2] + b[5]) / 2, (b[3] + b[6]) / 2]; return [0, 1, 2].map(k => m[9 + k] + m[k] * c[0] + m[3 + k] * c[1] + m[6 + k] * c[2]); }
function targets(M) {
  const of = loc => { const c = []; C2.hitData.boxes.forEach((b, i) => { if (b[0] === loc) c.push(centre(i, M[i])); }); return [0, 1, 2].map(k => c.reduce((a, x) => a + x[k], 0) / c.length); };
  return { head: of(HEAD), chest: of(TORSO_UPPER) };
}
/** the point p on box i: per axis -1 .. 1 within it, more outside */
function onBox(i, m, p) {
  const b = C2.hitData.boxes[i], d = [p[0] - m[9], p[1] - m[10], p[2] - m[11]];
  return [0, 1, 2].map(k => r2((m[3 * k] * d[0] + m[3 * k + 1] * d[1] + m[3 * k + 2] * d[2] - (b[1 + k] + b[4 + k]) / 2) / ((b[4 + k] - b[1 + k]) / 2)));
}
/** a stance's fixed pose in the world (no real posture: the character files are missing, a model without these bones) */
function fixedPose(s) {
  const a = s.yaw / DEG, c = Math.cos(a), n = Math.sin(a), t = (x, y) => [c * x - n * y, n * x + c * y];
  return C2.hitData.poses[stance(s)].map(m => [...t(m[0], m[1]), m[2], ...t(m[3], m[4]), m[5], ...t(m[6], m[7]), m[8], ...t(m[9], m[10]).map((v, k) => v + (k ? s.y : s.x)), m[11] + s.z]);
}

/** which box a hit went through, the victim's boxes placed by M (o: bulletDamage's) -> its index */
function pickBox(h, M, eye, o) {
  const D = C2.hitData, W = D.weapons[h.turret ? H.MG : h.weapon], at = [h.x, h.y, h.z];
  const list = H.testBoxes(M, at, eye).boxes(!!(W && W[4])), loc = i => D.boxes[i][0];
  const first = f => { const i = list.find(f); return i == null ? null : i; };
  // (head and helmet are one box)
  if (h.locExact) { const want = D.locs.indexOf(h.loc), i = first(x => loc(x) === want || (want === 1 && loc(x) === HEAD)); return i != null ? i : list[0]; }
  // (the next box that would have killed is no better: it was tried on zPAM's log)
  if (h.lethal) { const i = first(x => loc(x) !== HEAD); return i != null ? i : list[0]; }
  const i = first(x => { const dmg = H.bulletDamage(h.weapon, loc(x), h.distance, o); return dmg == null || dmg < h.health; });
  return i != null ? i : list[0];
}

/** d: the demo's data, M: its Match, poses: HitPoses or null, gone(): stop (another demo), step(share): progress ->
 *  {hits, misses, real (hits with the real posture), behindWall} or null when stopped */
export async function buildHits(d, M, poses, gone = () => false, step = () => {}) {
  const frame = H.frameOf(d), D = C2.hitData, zpam = /zpam/i.test(d.meta.mod || ''), o = { zpam, neck: zpam && Number.parseFloat(d.meta.zpamVersion) < 4 };
  const teamOf = new Map(d.players.map(p => [p.client, p.team])), team = cl => teamOf.get(cl), side = cl => (team(cl) === 'A' || team(cl) === 'B' ? team(cl) : null);
  const rounds = d.rounds.some(r => r.kind === 'round');
  const roundOf = t => { if (!rounds) return -1; const i = C2.events.roundAt(d.rounds, t), r = i >= 0 ? d.rounds[i] : null; return r && r.kind === 'round' && t >= (r.start != null ? r.start : r.segStart) && t <= (r.end != null ? r.end : r.segEnd) ? i : null; };
  const pose = (cl, t) => { const p = poses && poses.at(cl, t); if (p) return { s: p.s, m: p.m, real: true }; const s = M.sampleAt(cl, t); return s && s.age <= 150 ? { s, m: fixedPose(s), real: false } : null; };
  // the work, in time order (the postures are cheapest so)
  const jobs = [], hitAt = new Set();
  for (const h of d.hits) {
    if (h.kind !== 'bullet') continue;
    hitAt.add(h.shooter + ':' + h.t);
    if (h.counted && !h.team && h.x != null) jobs.push({ t: h.t, h });
  }
  for (const [k, ts] of Object.entries(d.shotsSeen || {})) { const cl = Number(k); if (cl < 64) for (const t of ts) if (!hitAt.has(cl + ':' + t) && roundOf(t) != null) jobs.push({ t, cl }); }
  jobs.sort((a, b) => a.t - b.t);
  // where the bullets ended (those the demo has the impact of): shooter:time -> the longest way
  const ended = new Map();
  for (const w of (d.sounds3d && d.sounds3d.whiz) || []) { const k = w[7] + ':' + w[0], l = Math.hypot(w[4] - w[1], w[5] - w[2], w[6] - w[3]); if (!(ended.get(k) > l)) ended.set(k, l); }
  const clients = d.players.map(p => p.client).filter(cl => cl < 64 && d.positions[cl]), hits = [], misses = [];
  let real = 0, behindWall = 0, t0 = performance.now();
  for (let n = 0; n < jobs.length; n++) {
    if (performance.now() - t0 > SLICE) { step(n / jobs.length); await new Promise(r => setTimeout(r)); if (gone()) return null; t0 = performance.now(); }
    const { t, h } = jobs[n], shooter = h ? h.shooter : jobs[n].cl, s = M.sampleAt(shooter, t - frame);
    const eye = s && s.age <= 150 ? eyeOf(s) : null;
    if (h) {
      const v = pose(h.victim, t - frame);
      if (!v) continue;
      const i = pickBox(h, v.m, eye, o), loc = D.boxes[i][0], g = GROUP[loc], T = targets(v.m), a = v.s.yaw / DEG;
      if (v.real) real++;
      const from = eye || [h.x, h.y, h.z];
      // (on a mounted MG the view is not the player's eye: no offset)
      const aim = eye && !h.turret && !s.turret;
      hits.push({ t, shooter, victim: h.victim, team: team(shooter), round: h.round, weapon: h.weapon, loc: h.locExact ? h.loc : D.locs[loc], group: GROUPS[g], exact: !!h.locExact, real: v.real, head: g === 0, lethal: !!h.lethal,
        back: (from[0] - v.s.x) * Math.cos(a) + (from[1] - v.s.y) * Math.sin(a) < 0, box: i, uvw: onBox(i, v.m[i], [h.x, h.y, h.z]),
        aimHead: aim ? offset(s, eye, T.head) : null, aimChest: aim ? offset(s, eye, T.chest) : null });
      continue;
    }
    if (!eye || s.turret) continue;
    const weapon = M.weaponName(s.weapon, t);
    if (!D.weapons[weapon]) continue;
    // the enemy closest to the crosshair (his chest, roughly: the stance's height)
    let best = null, ba = MISS_CONE;
    for (const cl of clients) {
      if (cl === shooter || (side(shooter) && side(cl) === side(shooter)) || (side(shooter) && !side(cl))) continue;
      const v = M.sampleAt(cl, t - frame);
      if (!v || v.age > 150) continue;
      const q = offset(s, eye, [v.x, v.y, v.z + H.EYE[stance(v)] - 10]), a = Math.hypot(q[0], q[1]);
      if (a < ba) { ba = a; best = cl; }
    }
    if (best == null) continue;
    const v = pose(best, t - frame), dist = Math.hypot(v.s.x - eye[0], v.s.y - eye[1]), way = ended.get(shooter + ':' + t);
    if (way != null && way < SHORT * dist) { behindWall++; continue; }
    const T = targets(v.m), p = s.pitch / DEG, y = s.yaw / DEG, l = dist / Math.max(0.2, Math.cos(p)), a = v.s.yaw / DEG;
    // where the crosshair passed him: the view's line at his distance, in his own frame; the height scaled to the standing figure
    const dx = eye[0] + Math.cos(p) * Math.cos(y) * l - v.s.x, dy = eye[1] + Math.cos(p) * Math.sin(y) * l - v.s.y, up = eye[2] - Math.sin(p) * l - v.s.z, head = T.head[2] - v.s.z;
    misses.push({ t, shooter, victim: best, team: team(shooter), round: roundOf(t), weapon, back: (eye[0] - v.s.x) * Math.cos(a) + (eye[1] - v.s.y) * Math.sin(a) < 0,
      side: Math.round((-dx * Math.sin(a) + dy * Math.cos(a)) * 10) / 10, up: head > 24 ? Math.round(up * FIGURE_HEAD / head * 10) / 10 : null,
      aimHead: offset(s, eye, T.head), aimChest: offset(s, eye, T.chest) });
  }
  return { hits, misses, real, behindWall };
}
const FIGURE_HEAD = centre(C2.hitData.boxes.findIndex(b => b[0] === HEAD), FIGURE.boxes[C2.hitData.boxes.findIndex(b => b[0] === HEAD)])[2];
