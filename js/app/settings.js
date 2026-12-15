/* The version of the remembered settings: a version step drops the keys whose meaning or default changed, once
 * per storage, so that the new defaults apply; every other remembered setting stays.
 *   2: Kill icons removed (cod2demo3d.killIcons); the 2D dropped weapons, the low health, damage direction, stance
 *      and hints HUD parts default to off (trails were never remembered: their new default needs nothing)
 *   3: the zPAM match info HUD part and the shell casings default to off
 *   4: the view lines and the player rings (new switches, off by default; their keys never held anything before)
 *   5: the server HUD and the kill feed HUD parts default to on
 *   6: the 3D view's kill feed overlay (Display, Kill feed) defaults to off
 *   7: the two kill feeds exclusive (view3d.js): the HUD's (Camera, First person HUD, Kill feed) on, the overlay
 *      (Display, Kill feed) off - both back to these defaults once
 *   8: the 2D dropped weapons layer removed (cod2demo.layer.items); Layers, Kill lines defaults to off (it was never
 *      remembered: the new default needs nothing)
 *   9: one prefix for every key (defaults.js PREFIX): the "cod2demo3d." keys move to "cod2demo." - each value kept, in the
 *      storage it was in; the sound's "cod2demo3d.sound2" becomes "cod2demo.sound" (the older "cod2demo3d.sound", whose
 *      choices were deliberately not carried over before, is dropped first so it does not come back under the new name) */
const VERSION_KEY = 'cod2demo.settingsVersion';
const STEPS = [
  { version: 2,
    local: ['cod2demo3d.killIcons'],
    session: ['cod2demo.layer.items', 'cod2demo3d.hud.lowHealth', 'cod2demo3d.hud.damage', 'cod2demo3d.hud.stance', 'cod2demo3d.hud.hints'] },
  { version: 3,
    local: [],
    session: ['cod2demo3d.hud.matchinfo', 'cod2demo3d.casings'] },
  { version: 4,
    local: [],
    session: ['cod2demo3d.viewLines', 'cod2demo3d.rings'] },
  { version: 5,
    local: [],
    session: ['cod2demo3d.hud.server', 'cod2demo3d.hud.killfeed'] },
  { version: 6,
    local: ['cod2demo3d.killfeed'],
    session: [] },
  { version: 7,
    local: ['cod2demo3d.killfeed'],
    session: ['cod2demo3d.hud.killfeed'] },
  { version: 8,
    local: [],
    session: ['cod2demo.layer.items'] },
  { version: 9,
    local: ['cod2demo3d.sound', 'cod2demo3d.sound.volume'],
    session: [],
    rename: { 'cod2demo3d.sound2': 'cod2demo.sound', 'cod2demo3d.sound2.volume': 'cod2demo.sound.volume' },
    prefix: ['cod2demo3d.', 'cod2demo.'] }
];
export const SETTINGS_VERSION = STEPS[STEPS.length - 1].version;

/** bring localStorage and sessionStorage to the current version (before anything reads them) */
export function migrateSettings() {
  for (const [kind, name] of [['local', 'localStorage'], ['session', 'sessionStorage']]) {
    try {
      const store = window[name];
      const v = Number(store.getItem(VERSION_KEY)) || 1;
      if (v >= SETTINGS_VERSION) continue;
      for (const step of STEPS) {
        if (step.version <= v) continue;
        for (const key of step[kind]) store.removeItem(key);
        // (a move: the value under the new key - one already there is the newer choice and stays - and the old key gone)
        const move = (from, to) => { const x = store.getItem(from); if (x == null) return; if (store.getItem(to) == null) store.setItem(to, x); store.removeItem(from); };
        for (const [from, to] of Object.entries(step.rename || {})) move(from, to);
        if (step.prefix) {
          const [from, to] = step.prefix, keys = [];
          for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.startsWith(from)) keys.push(k); }
          for (const k of keys) move(k, to + k.slice(from.length));
        }
      }
      store.setItem(VERSION_KEY, String(SETTINGS_VERSION));
    } catch (err) { /* storage blocked: nothing remembered */ }
  }
}
