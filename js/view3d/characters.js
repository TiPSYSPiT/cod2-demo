/* Player characters in 3D: the game's own body / head / helmet models, animated with the game's own
 * animations (maps3d/_characters, cod2-assets src/cod2ff/viewer/characters_export.py).
 *
 * - models.json / .bin: each model's LOD 0, skinned to its skeleton (bones: name, parent, local bind
 *   translation + rotation). The body's bones drive the attachments: a head or helmet binds its
 *   vertices to the body's bones of the same name (as the game does); its own extra bones (the face)
 *   ride along as children with their bind transforms.
 * - anims.json / .bin: the "multiplayer" anim tree's animations by the index the demo sends
 *   (legsAnim / torsoAnim, bit 0x200 = restart toggle): per bone rotation keys (replace the bind
 *   rotation) and translation keys (added to the bind translation), at the animation's frame rate.
 * A player plays the legs animation on the whole body and the torso animation (shooting, reloading,
 * throwing) on top for the bones it has keys for, from the time the demo switched to it; a new legs or torso
 * animation crossfades from the pose shown (also mid-way through the previous crossfade), a torso animation fades in
 * and out over the legs (actors.js animate, poseLayers).
 * Materials: the colour map, the normal map + specular map lit per pixel from the light grid (lightGrid.js), the
 * view models' detail maps; alpha test (soft edges: alpha to coverage) or blend - the uniforms' markings are
 * blended decals with the material's polygon offset. LODs: each body / head / helmet's coarser meshes by the
 * game's rule (XModelGetLodForDist: the first LOD whose distance is 0 or beyond the eye's distance x the lod scale)
 * with 8 % of hysteresis against switching back and forth at a threshold (setLod). The meshes are culled with a
 * sphere around the player (any pose: 80 units from 32 above the feet) - by every camera, the shadow cookie's too. */
import * as THREE from 'three';
import { fetchJSON, fetchBinary } from './data.js';
import { loadTexture, setMap, uniformMap, detailMap, polygonOffset, cloneMaterial } from './mapLoader.js';

import { gridUniforms, setGridUniforms, gridMaterial } from './lightGrid.js';

const BASE = 'maps3d/_characters/';
const D2R = Math.PI / 180;
/** the bones the game's angle controllers turn (controllers.js: 6 × [pitch, yaw, roll] in this order) */
export const CONTROLLER_BONES = ['back_low', 'back_mid', 'back_up', 'neck', 'head', 'pelvis'];

export class CharacterLibrary {
  constructor() {
    this.ready = null;
    this.templates = new Map();
    this.textures = new Map();
  }

  /** loads models + animations once -> true when available */
  load() {
    if (!this.ready) {
      this.ready = (async () => {
        try {
          const [mj, aj] = await Promise.all([fetchJSON(BASE + 'models.json'), fetchJSON(BASE + 'anims.json')]);
          const [mb, ab] = await Promise.all([fetchBinary(BASE + mj.file, { expected: mj.byteLength }), fetchBinary(BASE + aj.file, { expected: aj.byteLength })]);
          this.modelsInfo = mj; this.modelsBuf = mb;
          this.animsInfo = aj; this.animsBuf = ab;
          this.clips = new Map();
          return true;
        } catch (err) {
          this.error = err;
          if (err.name !== 'AbortError') console.warn('player models not available:', err.message);
          return false;
        }
      })();
    }
    return this.ready;
  }

  texture(file) {
    if (!file) return null;
    if (!this.textures.has(file)) {
      const t = loadTexture('maps3d/' + file);
      t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
      this.textures.set(file, t);
    }
    return this.textures.get(file);
  }

  /** model template of a LOD (0 the finest): {geometry, materials, bones, bindWorld (Matrix4 per bone), lods (the
   *  model's LOD count), dists (their switch distances)} or null */
  template(name, lod = 0) {
    if (!name || !this.modelsInfo) return null;
    name = String(name).toLowerCase();
    const key = lod ? name + '#' + lod : name;
    if (this.templates.has(key)) return this.templates.get(key);
    const m0 = this.modelsInfo.models[name];
    const m = m0 && (lod ? m0.lods && m0.lods[lod - 1] : m0);
    if (!m) { this.templates.set(key, null); return null; }
    const B = this.modelsBuf, G = m.geometry;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(B, G.position.offset, G.position.length / 4), 3));
    geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Int8Array(B, G.normal.offset, G.normal.length), 4), 3, 0, true));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(B, G.uv.offset, G.uv.length / 4), 2));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(B, G.joints.offset, G.joints.length), 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array(B, G.weights.offset, G.weights.length), 4, true));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array(B, G.index.offset, G.index.length / 2), 1));
    // the tangent of the normal-mapped surfaces (int8 x 4: xyz, w = the binormal's sign; lightGrid.js skins it)
    if (G.tangent) geo.setAttribute('cTangent', new THREE.BufferAttribute(new Int8Array(B, G.tangent.offset, G.tangent.length), 4, true));
    const materials = [];
    m.groups.forEach((g, i) => {
      geo.addGroup(g.start, g.count, i);
      const tex = this.texture(g.texture);
      const cut = !!g.alphaTest || !!g.blend;
      // a little of the colour map as emission: the scene lights alone leave the characters dark (until the grid)
      const opts = { color: tex ? 0xffffff : 0x777777, alphaTest: g.alphaTest ? 0.5 : 0, alphaToCoverage: !!g.alphaTest,
        emissive: 0x4a4a4a, side: cut ? THREE.DoubleSide : THREE.FrontSide, forceSinglePass: true };   // (mapLoader.js)
      if (g.blend) {
        opts.transparent = true; opts.depthWrite = false;
        if (g.blend === 'add') opts.blending = THREE.AdditiveBlending;
      }
      polygonOffset(opts, g.polygonOffset || 0, !!g.blend);   // (the markings on the uniforms lie on the cloth)
      const mat = new THREE.MeshLambertMaterial(opts);
      setMap(mat, 'map', tex, cut ? 'clear' : 'grey');
      setMap(mat, 'emissiveMap', tex, cut ? 'clear' : 'grey');
      if (tex && g.normalMap && G.tangent) {
        mat.userData.bump = { normalMap: uniformMap(this.texture(g.normalMap), 'normal'), specMap: g.specularMap ? uniformMap(this.texture(g.specularMap), 'black') : null };
      }
      if (tex && g.detailMap) detailMap(mat, this.texture(g.detailMap), g.detailScale);
      materials.push(mat);
    });
    // the game's own normals (smoothing as the artists set it; posed with the bones)
    geo.computeBoundingSphere();
    // the bind pose in model space
    const bindWorld = [];
    const local = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    m.bones.forEach((b, i) => {
      local.compose(p.fromArray(b.t), q.set(b.q[0], b.q[1], b.q[2], b.q[3]), one);
      bindWorld[i] = b.parent >= 0 ? bindWorld[b.parent].clone().multiply(local) : local.clone();
    });
    const tpl = { name, geometry: geo, materials, bones: m.bones, bindWorld,
      lods: 1 + (m0.lods ? m0.lods.length : 0), dists: m0.lodDistances || [0] };
    this.templates.set(key, tpl);
    return tpl;
  }

  /** the animation of a tree index (null when none / not exported) */
  clip(index) {
    if (!this.animsInfo || index == null) return null;
    const name = this.animsInfo.table[index & 0x1ff];
    if (!name) return null;
    if (this.clips.has(name)) return this.clips.get(name);
    const a = this.animsInfo.anims[name];
    let clip = null;
    if (a) {
      const B = this.animsBuf;
      clip = { name, frames: a.frames, keyFrames: a.keyFrames, rate: a.rate || 30, loop: a.loop, speed: a.speed || 0, gunhand: a.gunhand || null, tracks: a.tracks.map(t => ({
        bone: this.animsInfo.bones[t[0]],
        rf: t[2] ? new Uint16Array(B, t[1], t[2]) : null, rq: t[2] ? new Float32Array(B, t[3], t[2] * 4) : null,
        tf: t[5] ? new Uint16Array(B, t[4], t[5]) : null, tv: t[5] ? new Float32Array(B, t[6], t[5] * 3) : null })) };
    }
    this.clips.set(name, clip);
    return clip;
  }
  /** the world model of a weapon ('kar98k_mp' -> 'xmodel/weapon_kar98') or null */
  weaponModel(weapon) {
    const t = this.modelsInfo && this.modelsInfo.weapons;
    return (t && weapon && t[String(weapon).toLowerCase()]) || null;
  }
  /** the tree index of an animation name (fallback poses) */
  indexOf(name) { return this.animsInfo ? this.animsInfo.table.indexOf(name) : -1; }

  /** a mounted MG's gunner blend block (legsAnim 52 - 55: anims.json "blends") or null */
  blendDef(index) {
    const B = this.animsInfo && this.animsInfo.blends;
    return B && index != null ? B[index & 0x1ff] || null : null;
  }

  /** the gunner's pose at the gun's aim - the game's turret_think: the two rows whose root height below the gun's
   *  tag_weapon (dz) brackets the player's own (feet z - tag_weapon z), in each the two columns on either side of the
   *  gun's yaw relative to its stand (> 0 left; clamped at the outermost) -> {clip: {blend: [[clip, weight], ...]},
   *  dyaw: the blend of the clips' root turns} */
  gunnerBlend(def, dz, yaw) {
    const pair = (list, v, key) => {
      if (v <= list[0][key]) return [0, 0, 0];
      const n = list.length;
      if (v >= list[n - 1][key]) return [n - 1, n - 1, 0];
      let i = 0;
      while (i < n - 2 && list[i + 1][key] <= v) i++;
      return [i, i + 1, (v - list[i][key]) / (list[i + 1][key] - list[i][key])];
    };
    if (!def.byDz) def.byDz = def.rows.slice().sort((a, b) => a.dz - b.dz);
    const rows = def.byDz, [r0, r1, fr] = pair(rows, dz, 'dz');
    const blend = [];
    let dyaw = 0;
    for (const [r, wr] of [[r0, 1 - fr], [r1, fr]]) {
      if (wr <= 0) continue;
      const cols = rows[r].cols, [c0, c1, fc] = pair(cols, yaw, 'yaw');
      for (const [c, wc] of [[c0, 1 - fc], [c1, fc]]) {
        const w = wr * wc, clip = w > 0 ? this.clip(this.indexOf(cols[c].anim)) : null;
        if (clip) { blend.push([clip, w]); dyaw += w * cols[c].dyaw; }
      }
    }
    return blend.length ? { clip: { blend }, dyaw } : null;
  }

  /** a turret weapon's gun shake while firing (anims.json "turretGuns": its fire animation) -> [roll, pitch, yaw] in
   *  degrees at t ms into the loop, or null */
  gunShake(weapon, t) {
    const g = this.animsInfo && this.animsInfo.turretGuns && this.animsInfo.turretGuns[weapon];
    if (!g || g.keys.length < 2) return null;
    const n = g.keys.length - 1, f = ((t / 1000 * g.rate) % n + n) % n, i = Math.floor(f), u = f - i;
    const a = g.keys[i], b = g.keys[i + 1];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }
}

const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
const CULL_SPHERE = new THREE.Sphere(new THREE.Vector3(0, 0, 32), 80);   // (any pose: standing, prone, a corpse)
const LOD_HYSTERESIS = 0.08;
/** a skinned mesh of a template on the bones, culled with the player's sphere */
function skinned(t, bones, group) {
  const mesh = new THREE.SkinnedMesh(t.geometry, t.materials);
  mesh.boundingSphere = CULL_SPHERE;
  group.add(mesh);
  mesh.bind(new THREE.Skeleton(bones, t.bindWorld.map(m => m.clone().invert())), new THREE.Matrix4());
  return mesh;
}
const EMISSIVE = 0x4a / 255;                             // the materials' emissive grey (template())
const NOOP = () => {};
/** a bone the animations turn by its quaternion: three.js keeps the Euler rotation in step on every change (a matrix and
 *  its decomposition per bone and layer - ~2.6 % of the playback's main thread); nothing reads a bone's Euler angles
 *  (PLAN.md step 104) */
export function animBone(name, t, q) {
  const o = new THREE.Bone();
  o.quaternion._onChange(NOOP);
  o.name = name; o.position.fromArray(t); o.quaternion.set(q[0], q[1], q[2], q[3]);
  return o;
}
const clampLight = v => Math.round(Math.min(1, Math.max(0.2, v)) * 50) / 50;   // (steps of 0.02: fewer updates)
/** key interval of frame f in a key frame list -> [i, j, fraction] */
const KEY = { i: 0, j: 0, u: 0 };          // (keyAt's result, reused: read it before the next call)
function keyAt(frames, f) {
  const n = frames.length;
  if (n === 1 || f <= frames[0]) { KEY.i = KEY.j = 0; KEY.u = 0; return KEY; }
  if (f >= frames[n - 1]) { KEY.i = KEY.j = n - 1; KEY.u = 0; return KEY; }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (frames[m] <= f) lo = m; else hi = m; }
  KEY.i = lo; KEY.j = hi; KEY.u = (f - frames[lo]) / Math.max(1, frames[hi] - frames[lo]);
  return KEY;
}

export class Character {
  constructor(lib, body, attach) {
    this.lib = lib;
    this.group = new THREE.Group();
    const tb = lib.template(body);
    this.ok = !!tb;
    if (!tb) return;
    // the body's bones in their bind pose
    this.bones = tb.bones.map(b => animBone(b.name, b.t, b.q));
    this.bind = tb.bones;
    this.byName = new Map();
    this.indexOf = new Map(tb.bones.map((b, i) => [this.bones[i], i]));
    tb.bones.forEach((b, i) => { this.byName.set(b.name, this.bones[i]); if (b.parent >= 0) this.bones[b.parent].add(this.bones[i]); else this.group.add(this.bones[i]); });
    this.group.updateMatrixWorld(true);
    this.meshes = [];                  // every mesh (all LODs): lighting, disposal
    this.parts = [];                   // [{meshes: [LOD 0 ..], dists, level}]
    this.addPart(body, this.bones);
    for (const a of attach || []) this.attach(a);
  }

  /** one model with its LODs on the given bones (the coarser LODs share LOD 0's skeleton) */
  addPart(name, bones) {
    const t0 = this.lib.template(name);
    const part = { meshes: [], dists: t0.dists, level: 0 };
    for (let lv = 0; lv < t0.lods; lv++) {
      const t = lv ? this.lib.template(name, lv) : t0;
      if (!t) break;
      const mesh = skinned(t, bones, this.group);
      mesh.visible = lv === 0;
      part.meshes.push(mesh);
      this.meshes.push(mesh);
    }
    this.parts.push(part);
  }

  /** the LODs for an eye at distance d (lod scale applied): per part the game's choice, with hysteresis - a part
   *  goes coarser past its distance x 1.08, back finer under x 0.92 */
  setLod(d) {
    for (const p of this.parts) {
      const D = p.dists, n = p.meshes.length;
      let lv = n - 1;
      for (let k = 0; k < Math.min(D.length, n); k++) {
        const lim = D[k] * (k >= p.level ? 1 + LOD_HYSTERESIS : 1 - LOD_HYSTERESIS);
        if (D[k] === 0 || lim > d) { lv = k; break; }
      }
      if (lv !== p.level) { p.meshes[p.level].visible = false; p.meshes[lv].visible = true; p.level = lv; }
    }
  }

  /** a head / helmet: bound to the bones of the same name of the models attached before it (the body's, and
   *  the earlier attachments' own: the helmet's root j_helmet is a bone of the head, as the game's DObj matches
   *  them); its other bones become children, available to the next attachment */
  attach(name) {
    const t = this.lib.template(name);
    if (!t) return;
    this.extraBones = this.extraBones || new Map();
    const known = n => this.byName.get(n) || this.extraBones.get(n);
    const bones = t.bones.map((b, i) => {
      const own = known(b.name);
      if (own) return own;
      return animBone(b.name, b.t, b.q);
    });
    const fresh = t.bones.map(b => !known(b.name));
    t.bones.forEach((b, i) => { if (!fresh[i]) return; const parent = b.parent >= 0 ? bones[b.parent] : this.group; parent.add(bones[i]); this.extraBones.set(b.name, bones[i]); });
    this.addPart(name, bones);
  }

  /** the weapon in the hand: its world model (origin = the grip) on the body's tag_weapon_right, or on
   *  tag_weapon_left while an anim_gunhand notetrack has put it there (left: CG_CreateDObj's cg_weaponleftbone);
   *  null / unknown removes it. One mesh per model, kept for when the player switches back. */
  setWeapon(model, left = false) {
    if (model === this.weaponKey && left === this.weaponLeft) return;
    this.weaponKey = model; this.weaponLeft = left;
    if (this.weapon) this.weapon.visible = false;
    this.weapon = null;
    const hand = this.byName.get(left ? 'tag_weapon_left' : 'tag_weapon_right') || this.byName.get('tag_weapon_right');
    if (!model || !hand) return;
    this.weapons = this.weapons || new Map();
    let mesh = this.weapons.get(model);
    if (mesh === undefined) {
      const t = this.lib.template(model);
      mesh = t ? new THREE.Mesh(t.geometry, t.materials) : null;
      if (mesh) {
        hand.add(mesh);                 // (culled by its own bounds, where the hand holds it)
        if (this.lit && ![].concat(mesh.material).some(x => !x.map || x.map.isDataTexture)) this.ownMaterials(mesh);
        // the muzzle: the model's tag_flash in its bind pose (fx.js plays the flash there)
        const k = t.bones.findIndex(b => b.name === 'tag_flash');
        if (k >= 0) mesh.userData.flash = new THREE.Vector3().setFromMatrixPosition(t.bindWorld[k]);
        // the ejection port: tag_brass (fx.js plays the shell eject effect in its frame)
        const kb = t.bones.findIndex(b => b.name === 'tag_brass');
        if (kb >= 0) mesh.userData.brass = t.bindWorld[kb];
      }
      this.weapons.set(model, mesh);
    }
    if (mesh) { if (mesh.parent !== hand) hand.add(mesh); mesh.visible = true; this.weapon = mesh; }
  }

  /** reset every body bone to the bind pose */
  rest() {
    this.bones.forEach((o, i) => { const b = this.bind[i]; o.position.fromArray(b.t); o.quaternion.set(b.q[0], b.q[1], b.q[2], b.q[3]); });
  }

  /** apply a clip at time `sec` since its start (looping or held at the end) */
  apply(clip, sec) {
    if (!clip) return;
    const last = Math.max(1, (clip.loop ? clip.keyFrames - 1 : clip.frames - 1));
    let f = sec * clip.rate;
    f = clip.loop ? ((f % last) + last) % last : Math.min(Math.max(0, f), last);
    for (const tr of clip.tracks) {
      const o = this.byName.get(tr.bone);
      if (!o) continue;
      if (tr.rf) {
        const { i, j, u } = keyAt(tr.rf, f);
        qa.fromArray(tr.rq, i * 4);
        if (i !== j) { qb.fromArray(tr.rq, j * 4); qa.slerp(qb, u); }
        o.quaternion.copy(qa);
      }
      if (tr.tf) {
        const { i, j, u } = keyAt(tr.tf, f);
        const b = this.bind[this.indexOf.get(o)];
        const v = tr.tv;
        const x = v[i * 3] + (v[j * 3] - v[i * 3]) * u, y = v[i * 3 + 1] + (v[j * 3 + 1] - v[i * 3 + 1]) * u, z = v[i * 3 + 2] + (v[j * 3 + 2] - v[i * 3 + 2]) * u;
        o.position.set(b.t[0] + x, b.t[1] + y, b.t[2] + z);
      }
    }
  }

  /** one clip at `sec` on the whole body (a corpse's death animation) */
  pose(clip, sec) {
    this.rest();
    this.apply(clip, sec);
  }

  /** the pose from two chains of layers, each oldest first ({clip, sec, w}; actors.js animate): every layer fades in
   *  over the result of the ones before it by its weight w (0 .. 1; the first layer's is ignored), so a change that
   *  comes while the one before is still fading starts from the pose on screen - the game's animation weights ramp
   *  from where they are, too.
   *    legs   whole-body clips (a layer's bones without keys stay at the bind pose)
   *    torso  over the legs' result: a clip replaces the bones it has keys for; clip null = the legs alone (a torso
   *           animation fading in starts from it, one ending fades back to it)
   *  A layer's clip may also be {blend: [[clip, weight], ...]} (the mounted MG's gunner, by the gun's aim). */
  poseLayers(legs, torso) {
    this.rest();
    for (let k = 0; k < legs.length; k++) {
      const L = legs[k];
      if (k > 0) {
        if (L.w <= 0) continue;
        if (L.w < 1) this.snapshot(0);
        this.rest();
      }
      this.layer(L.clip, L.sec);
      if (k > 0 && L.w < 1) this.mixFrom(0, L.w);
    }
    if (!torso.length || (torso.length === 1 && !torso[0].clip)) return;
    this.snapshot(1);                                 // (the legs' pose: each torso layer starts from it)
    for (let k = 0; k < torso.length; k++) {
      const T = torso[k];
      if (k > 0) {
        if (T.w <= 0) continue;
        if (T.w < 1) this.snapshot(0);
        this.restore(1);
      }
      if (T.clip) this.layer(T.clip, T.sec);
      if (k > 0 && T.w < 1) this.mixFrom(0, T.w);
    }
  }

  /** a clip, or a weighted blend of clips ({blend}: the first applied, each further one mixed in by its share of the
   *  weight so far - a normalised weighted average) */
  layer(clip, sec) {
    if (!clip || !clip.blend) { this.apply(clip, sec); return; }
    let sum = 0;
    for (const [c, w] of clip.blend) {
      if (w <= 0) continue;
      sum += w;
      if (sum === w) { this.apply(c, sec); continue; }
      this.snapshot(2);
      this.apply(c, sec);
      this.mixFrom(2, w / sum);
    }
  }

  /** the game's angle controllers (controllers.js) on top of the animation: the root (tag_origin)
   *  gets its yaw / pitch / roll and offset, the controller bones (back_low, back_mid, back_up, neck,
   *  head, pelvis) turn about the root's axes at their own position, parents first (from cod4-demo3d); f: their share
   *  (1; less while the mounted MG's gunner pose fades in - the gunner animations aim the body themselves) */
  applyControllers(c, f = 1) {
    if (!this.ctrl) {
      const bones = CONTROLLER_BONES.map((n, k) => ({ bone: this.byName.get(n), k })).filter(x => x.bone)
        .sort((x, y) => this.bones.indexOf(x.bone) - this.bones.indexOf(y.bone));
      this.ctrl = { root: this.byName.get('tag_origin'), bones, q: new THREE.Quaternion(), W: new THREE.Quaternion(), Wi: new THREE.Quaternion(), e: new THREE.Euler(0, 0, 0, 'ZYX') };
    }
    if (f <= 0) return;
    const { root, bones, q, W, Wi, e } = this.ctrl;
    const angles = (a, k) => q.setFromEuler(e.set(a[k + 2] * D2R * f, a[k] * D2R * f, a[k + 1] * D2R * f, 'ZYX'));   // yaw · pitch · roll
    if (root) {
      root.quaternion.premultiply(angles(c.tag, 0));
      root.position.x += c.offset[0] * f; root.position.y += c.offset[1] * f; root.position.z += (c.offset[2] || 0) * f;
    }
    for (const { bone, k } of bones) {
      const a = c.angles;
      if (!a[3 * k] && !a[3 * k + 1] && !a[3 * k + 2]) continue;
      // the parent's orientation in the root's frame
      W.identity();
      for (let o = bone.parent; o && o !== root && o !== this.group; o = o.parent) W.premultiply(o.quaternion);
      angles(a, 3 * k);
      bone.quaternion.premultiply(Wi.copy(W).invert().multiply(q).multiply(W)).normalize();
    }
  }

  /** remember the body bones' pose in buffer b (0: the running blend, 1: the legs' pose, 2: a clip blend) */
  snapshot(b) {
    const n = this.bones.length, S = this.snaps || (this.snaps = []);
    if (!S[b] || S[b].length < n * 7) S[b] = new Float32Array(n * 7);
    const A = S[b], B = this.bones;
    for (let i = 0; i < n; i++) { B[i].quaternion.toArray(A, i * 7); B[i].position.toArray(A, i * 7 + 4); }
  }

  /** the body bones back to the pose in buffer b */
  restore(b) {
    const A = this.snaps[b], B = this.bones;
    for (let i = 0; i < B.length; i++) { B[i].quaternion.fromArray(A, i * 7); B[i].position.fromArray(A, i * 7 + 4); }
  }

  /** the pose = buffer b -> current by w (slerp / lerp per bone) */
  mixFrom(b, w) {
    const S = this.snaps[b], B = this.bones;
    for (let i = 0; i < B.length; i++) {
      const o = B[i];
      qa.fromArray(S, i * 7);
      qa.slerp(o.quaternion, w);
      o.quaternion.copy(qa);
      const k = i * 7 + 4;
      o.position.set(S[k] + (o.position.x - S[k]) * w, S[k + 1] + (o.position.y - S[k + 1]) * w, S[k + 2] + (o.position.z - S[k + 2]) * w);
    }
  }

  /** the map's light at the player ([r, g, b], 1 = the texture's own colour; lightProbe.js): tints the
   *  character with its own copies of the shared materials (made once its textures have arrived) */
  /** the light of the map's light grid at the model (lightGrid.js: sample): the game's model lighting */
  setGrid(s) {
    if (!s) return;
    if (!this.gridU) {
      if (!this.lit) {
        const meshes = this.meshes.concat(this.weapons ? [...this.weapons.values()].filter(Boolean) : []);
        if (meshes.some(m => [].concat(m.material).some(x => !x.map || x.map.isDataTexture))) return;   // (still loading)
        this.gridU = gridUniforms();
        this.lit = [];
        for (const m of meshes) this.ownMaterials(m);
      } else {
        // lit by the floor light so far (setLight): now from the grid
        this.gridU = gridUniforms();
        for (const mat of this.lit) gridMaterial(mat, this.gridU);
      }
    }
    setGridUniforms(this.gridU, s);
  }

  setLight(rgb) {
    if (!rgb || this.gridU) return;
    if (!this.lit) {
      const meshes = this.meshes.concat(this.weapons ? [...this.weapons.values()].filter(Boolean) : []);
      if (meshes.some(m => [].concat(m.material).some(x => !x.map || x.map.isDataTexture))) return;   // (still loading)
      this.lit = [];
      for (const m of meshes) this.ownMaterials(m);
    }
    const r = clampLight(rgb[0]), g = clampLight(rgb[1]), b = clampLight(rgb[2]);
    if (this.light && this.light[0] === r && this.light[1] === g && this.light[2] === b) return;
    this.light = [r, g, b];
    for (const mat of this.lit) {
      mat.color.setRGB(r, g, b);
      mat.emissive.setRGB(EMISSIVE * r, EMISSIVE * g, EMISSIVE * b);
    }
  }

  ownMaterials(mesh) {
    mesh.material = [].concat(mesh.material).map(cloneMaterial);
    if (mesh.material.length === 1) mesh.material = mesh.material[0];
    for (const mat of [].concat(mesh.material)) {
      this.lit.push(mat);
      if (this.gridU) gridMaterial(mat, this.gridU);
      else if (this.light) { mat.color.setRGB(...this.light); mat.emissive.setRGB(...this.light.map(c => EMISSIVE * c)); }
    }
  }

  dispose() {
    this.group.removeFromParent();
    if (this.lit) for (const mat of this.lit) mat.dispose();
    for (const m of this.meshes || []) m.skeleton.dispose();        // (each mesh's own bone texture)
  }
}
