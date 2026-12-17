/* The players' postures for the Hits tab: where a player's hit boxes are at a demo time, posed by the demo's animations and the game's angle
 * controllers exactly as the 3D view poses its characters (actors.js animate), without a picture. Of the character files only the
 * skeletons and the animations are read (no meshes, no textures) - or nothing at all when the 3D view has them already. */
import * as THREE from 'three';
import { fetchJSON, fetchBinary } from './data.js';
import { CharacterLibrary } from './characters.js';
import { Actors } from './actors.js';

const BASE = 'maps3d/_characters/', D2R = Math.PI / 180, E = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14];

class Skeletons extends CharacterLibrary {
  /** from: the 3D view's library, when it is loaded */
  constructor(from) {
    super();
    this.empty = new THREE.BufferGeometry();
    if (from && from.animsBuf) { this.modelsInfo = from.modelsInfo; this.animsInfo = from.animsInfo; this.animsBuf = from.animsBuf; this.clips = from.clips; this.ready = Promise.resolve(true); }
  }
  load() {
    return this.ready || (this.ready = (async () => {
      const [mj, aj] = await Promise.all([fetchJSON(BASE + 'models.json'), fetchJSON(BASE + 'anims.json')]);
      const ab = await fetchBinary(BASE + aj.file, { expected: aj.byteLength });
      this.modelsInfo = mj; this.animsInfo = aj; this.animsBuf = ab; this.clips = new Map();
      return true;
    })());
  }
  /** the bones of a model, no geometry */
  template(name, lod = 0) {
    name = String(name || '').toLowerCase();
    if (lod || !name) return null;
    if (this.templates.has(name)) return this.templates.get(name);
    const m = this.modelsInfo.models[name], bindWorld = [], one = new THREE.Vector3(1, 1, 1);
    if (m) m.bones.forEach((b, i) => {
      const local = new THREE.Matrix4().compose(new THREE.Vector3().fromArray(b.t), new THREE.Quaternion(b.q[0], b.q[1], b.q[2], b.q[3]), one);
      bindWorld[i] = b.parent >= 0 ? bindWorld[b.parent].clone().multiply(local) : local;
    });
    const t = m ? { name, geometry: this.empty, materials: [], bones: m.bones, bindWorld, lods: 1, dists: [0] } : null;
    this.templates.set(name, t);
    return t;
  }
  weaponModel() { return null; }
}

export class HitPoses {
  /** match: the demo's Match; bones: the bone of every hit box (hitFigure.js); from: the 3D view's character library or null */
  constructor(match, bones, from) {
    this.M = match; this.bones = bones; this.lib = new Skeletons(from); this.items = new Map();
  }
  async load() { await this.lib.load(); this.actors = new Actors(new THREE.Scene(), null, this.M, this.lib); return this; }

  /** the hit boxes of client cl at t -> {s (the sample), m: a matrix per box as hitData.js's poses, in the world} or null (dead, not in the demo
   *  then, a model without these bones). The same object for the same question: asked in time order it is cheapest (the controllers) */
  at(cl, t) {
    const s = this.M.sampleAt(cl, t), A = this.actors;
    if (!s || s.age > 150) return null;
    const models = A.modelsAt(cl, t);
    if (!models) return null;
    let it = this.items.get(cl);
    if (!it) this.items.set(cl, it = {});
    const ch = A.character(it, models);
    if (!ch) return null;
    ch.group.position.set(s.x, s.y, s.z);
    ch.group.rotation.set(0, 0, s.yaw * D2R);
    A.animate(ch, cl, s, t);
    ch.group.updateMatrixWorld(true);
    const m = [];
    for (const n of this.bones) {
      const b = ch.byName.get(n);
      if (!b) return null;
      const e = b.matrixWorld.elements;
      m.push(E.map(i => e[i]));
    }
    return { s, m };
  }
}
