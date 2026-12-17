/* Camera modes of the 3D view (world Z up), in the order the Cam button and C cycle them (defaults.js CAMERA_MODES):
 *   fp      - POV: first person, the selected player's eye with their view angles
 *   follow  - a camera that travels with the selected player (drag to turn around them, wheel: distance)
 *   free    - fly: drag to look, W A S D move, R / F (or Q / E) up / down, Shift fast, wheel = speed; two fingers: spread
 *             them to fly forward, pinch to fly back
 * (the Orbit camera of before is gone, as in cod4-demo: the overview is the free camera's) */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { forward } from './actors.js';
import { FP_FOV } from './viewmodel.js';

export const FREE_FOV = 60;             // the free and the follow camera (degrees, vertical)

const DAMPING = 0.12;                // the follow camera's damping per 60 Hz frame
const PINCH_FLY = 0.004;             // seconds of flight per pixel of a two-finger spread
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ShiftLeft', 'ShiftRight']);

export class Cameras {
  constructor(camera, dom, onChange) {
    this.camera = camera;
    this.dom = dom;
    this.onChange = onChange;
    this.mode = 'free';
    this.yaw = 0;
    this.pitch = 0;
    camera.up.set(0, 0, 1);
    this.orbit = new OrbitControls(camera, dom);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = DAMPING;
    // the damping by time, not by call: three.js steps it at every update - each frame and each pointer move -, so it
    // settled 2.4x faster at 144 Hz than at 60 Hz and lagged behind after a long frame; DAMPING per 60 Hz frame as
    // before (PLAN.md step 103)
    const update = this.orbit.update.bind(this.orbit);
    let lastUpdate = null;
    this.orbit.update = dt => {
      const now = performance.now(), ms = lastUpdate == null ? 1000 / 60 : Math.min(100, Math.max(0, now - lastUpdate));
      lastUpdate = now;
      this.orbit.dampingFactor = 1 - Math.pow(1 - DAMPING, ms * 60 / 1000);
      return update(dt);
    };
    this.orbit.screenSpacePanning = false;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.addEventListener('change', () => onChange());
    // free fly state
    this.keys = new Set();
    this.yaw = 0; this.pitch = 0;      // radians; pitch > 0 looks up
    this.speed = 500;                  // units per second
    this.drag = null;
    this.followLast = null;
    this.bindFree();
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.orbit.enabled = mode === 'follow';
    if (mode === 'free') {
      // keep the current view
      const d = new THREE.Vector3();
      this.camera.getWorldDirection(d);
      this.yaw = Math.atan2(d.y, d.x);
      this.pitch = Math.asin(Math.max(-1, Math.min(1, d.z)));
    }
    if (mode === 'follow') this.followLast = null;
    this.fpLast = null;
    this.camera.fov = mode === 'fp' ? FP_FOV : FREE_FOV;
    this.camera.updateProjectionMatrix();
    this.onChange();
  }

  /** free camera at (x, y, z) looking along yaw / pitch (degrees, pitch > 0 up) - the ?cam= deep link */
  place(x, y, z, yawDeg, pitchDeg) {
    this.setMode('free');
    this.yaw = yawDeg * Math.PI / 180;
    this.pitch = pitchDeg * Math.PI / 180;
    this.camera.position.set(x, y, z);
    this.tick(0, null);
    this.onChange();
  }

  /** the overview: the free camera above and south of a world box {mins, maxs}, looking at its centre */
  frame(box) {
    const c = new THREE.Vector3((box.mins[0] + box.maxs[0]) / 2, (box.mins[1] + box.maxs[1]) / 2, box.mins[2]);
    const size = Math.max(box.maxs[0] - box.mins[0], box.maxs[1] - box.mins[1]);
    this.camera.position.set(c.x - size * 0.15, c.y - size * 0.65, c.z + size * 0.75);
    const d = c.clone().sub(this.camera.position).normalize();
    this.yaw = Math.atan2(d.y, d.x);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, d.z)));
    this.camera.lookAt(c);
    this.onChange();
  }

  bindFree() {
    const el = this.dom, fingers = new Map();
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    const look = (x, y) => { this.drag = { x, y, yaw: this.yaw, pitch: this.pitch }; };
    el.addEventListener('pointerdown', e => {
      if (this.mode !== 'free') return;
      el.setPointerCapture(e.pointerId);
      if (e.pointerType === 'touch') { fingers.set(e.pointerId, [e.clientX, e.clientY]); if (fingers.size > 1) { this.drag = null; return; } }
      look(e.clientX, e.clientY);
    });
    el.addEventListener('pointermove', e => {
      if (fingers.has(e.pointerId)) {
        const d0 = fingers.size === 2 ? spread() : 0;
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        if (this.mode === 'free' && fingers.size === 2) {
          this.camera.translateZ((d0 - spread()) * this.speed * PINCH_FLY);
          this.onChange();
          return;
        }
      }
      if (this.mode !== 'free' || !this.drag) return;
      this.yaw = this.drag.yaw - (e.clientX - this.drag.x) * 0.004;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.drag.pitch - (e.clientY - this.drag.y) * 0.004));
      this.onChange();
    });
    // (a touch the browser takes over or a lost capture ends the drag too - cod4-demo's)
    const lift = e => {
      const pinched = fingers.delete(e.pointerId) && fingers.size === 1;
      this.drag = null;
      // (one finger left of two: it goes on looking around, from where it is)
      if (pinched && this.mode === 'free') look(...fingers.values().next().value);
    };
    el.addEventListener('pointerup', lift);
    el.addEventListener('pointercancel', lift);
    el.addEventListener('wheel', e => {
      if (this.mode !== 'free') return;
      e.preventDefault();
      this.speed = Math.min(4000, Math.max(60, this.speed * Math.exp(-e.deltaY * 0.001)));
    }, { passive: false });
    // (on window: a key released outside the view still counts; removed by dispose - they would keep the
    // cameras, the view and its demo alive after another demo is opened)
    const keyup = e => this.keys.delete(e.code), blur = () => this.keys.clear();
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', blur);
    this.unbindWindow = () => { window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur); };
  }

  /** the free camera on its way: a move key held (Shift alone is none) */
  get flying() { for (const k of this.keys) if (!k.startsWith('Shift')) return this.mode === 'free'; return false; }
  /** key handling of the free camera; true = the key was used (the app ignores it) */
  captureKey(e) {
    if (this.mode !== 'free' || !MOVE_KEYS.has(e.code)) return false;
    this.keys.add(e.code);
    return true;
  }

  /** per animation frame; dt in seconds. target: {pos: Vector3 (feet), eye: Vector3, yaw, pitch} of the
   *  selected player or null. Returns true while the camera moves. */
  tick(dt, target) {
    const cam = this.camera;
    if (this.mode === 'free') {
      const k = this.keys;
      const f = new THREE.Vector3(Math.cos(this.pitch) * Math.cos(this.yaw), Math.cos(this.pitch) * Math.sin(this.yaw), Math.sin(this.pitch));
      const r = new THREE.Vector3(Math.sin(this.yaw), -Math.cos(this.yaw), 0);
      const v = new THREE.Vector3();
      if (k.has('KeyW')) v.add(f);
      if (k.has('KeyS')) v.sub(f);
      if (k.has('KeyD')) v.add(r);
      if (k.has('KeyA')) v.sub(r);
      if (k.has('KeyR') || k.has('KeyE')) v.z += 1;
      if (k.has('KeyF') || k.has('KeyQ')) v.z -= 1;
      const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
      if (v.lengthSq()) cam.position.addScaledVector(v.normalize(), this.speed * fast * dt);
      cam.lookAt(cam.position.clone().add(f));
      return v.lengthSq() > 0 || !!this.drag;
    }
    if (!target) return false;
    if (this.mode === 'follow') {
      const look = new THREE.Vector3(target.pos.x, target.pos.y, target.pos.z + 50);
      if (!this.followLast) {
        // start behind the player, looking where they look
        const back = forward(target.yaw, 0).multiplyScalar(-220);
        cam.position.set(look.x + back.x, look.y + back.y, look.z + 110);
      } else {
        cam.position.add(look.clone().sub(this.followLast));        // travel with the player
      }
      // (true only when the camera moved: a paused view was drawn again every frame - PLAN.md step 104)
      const moved = !this.followLast || !look.equals(this.followLast);
      this.orbit.target.copy(look);
      this.followLast = look.clone();
      return this.orbit.update() || moved;
    }
    if (this.mode === 'fp') {
      // (the same eye and angles as the last frame and the camera still where it was put - frame() moves it when the
      // map arrives: nothing to move, nothing to draw - PLAN.md step 104)
      const L = this.fpLast, roll = target.roll || 0, e = target.eye;
      if (L && L.x === e.x && L.y === e.y && L.z === e.z && L.yaw === target.yaw && L.pitch === target.pitch && L.roll === roll
        && cam.position.equals(L.pos) && cam.quaternion.equals(L.q)) return false;
      cam.position.copy(target.eye);
      cam.lookAt(target.eye.clone().add(forward(target.yaw, target.pitch)));
      if (roll) cam.rotateZ(roll * Math.PI / 180);         // (the camera shake's roll)
      this.fpLast = { x: e.x, y: e.y, z: e.z, yaw: target.yaw, pitch: target.pitch, roll, pos: cam.position.clone(), q: cam.quaternion.clone() };
      return true;
    }
    return false;
  }

  dispose() { this.orbit.dispose(); this.unbindWindow(); }
}
