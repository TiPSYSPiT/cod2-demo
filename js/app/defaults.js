/* THE defaults of the viewer's options and the keys they are remembered under (cod4-demo's defaults.js, with the CoD2 viewer's
 * options): nothing else names a default - the replay, the 2D and 3D views, hud.js and audio.js read them here, and "Reset to
 * defaults" (the Display section) goes back to them. A saved choice wins over a default; only a choice is saved, so a default
 * changed here reaches everyone who never chose. Where a choice is kept: LOCAL - in localStorage (remembered), SESSION - in
 * sessionStorage (this browser session only, the CoD2 viewer's choice for these). Every key starts with PREFIX (settings.js
 * version 9 moved the older "cod2demo3d." keys there). */
export const PREFIX = 'cod2demo.';

export const DEFAULTS = {
  // the camera at the start: 'fp' = POV, first person of the demo's POV (the recording player, or the player they followed
  // then); fallback: when the demo has no POV to look through (no player state in it) - the free camera over the players' area
  camera: { mode: 'fp', fallback: 'free' },
  // the 3D view's Display and Camera sections
  display: {
    players: 'models',       // 'models' / 'simple'
    props: 'high',           // 'high' / 'boxes' / 'off'
    fx: 'game',              // 'game' / 'simple'
    xray: 'off',             // 'off' / 'player' / 'names'
    shadows: true,
    viewmodel: true,         // the first-person weapon
    killfeed: false,         // the viewer's kill feed overlay - never on with the HUD's (hud.killfeed)
    headIcons: true,
    tracers: false,
    enemyNames: false,
    items: true,             // grenades in flight, dropped weapons
    casings: false,
    viewLines: false,
    rings: false,
    shake: true              // the camera shake in first person
  },
  // the game's HUD in first person (hud.js HUD_PARTS: the Camera section's "First person HUD")
  hud: { compass: true, score: false, killfeed: true, ammo: true, grenades: true, server: true, lowHealth: false, health: false,
    damage: false, hitmarker: true, stance: false, hints: false, matchinfo: false },
  sound: { on: true, volume: 0.2 },
  // the viewer's own (both views: the Layers section's "Viewer" group)
  viewer: { fps: false }
};

// the keys: [storage, key]; a switch is kept as 'on' / 'off', the others as their value
const L = 'local', S = 'session';
export const KEYS = {
  players: [L, PREFIX + 'players'], props: [L, PREFIX + 'props'], fx: [L, PREFIX + 'fx'], shadows: [L, PREFIX + 'shadows'],
  viewmodel: [L, PREFIX + 'viewmodel'], killfeed: [L, PREFIX + 'killfeed'],
  xray: [S, PREFIX + 'xray'], headIcons: [S, PREFIX + 'headIcons'], tracers: [S, PREFIX + 'tracers'], enemyNames: [S, PREFIX + 'enemyNames'],
  items: [S, PREFIX + 'items'], casings: [S, PREFIX + 'casings'], viewLines: [S, PREFIX + 'viewLines'], rings: [S, PREFIX + 'rings'],
  shake: [S, PREFIX + 'shake']
};
export const HUD_KEY = PREFIX + 'hud.';           // + the part (SESSION)
export const SOUND_KEY = PREFIX + 'sound';        // 'on' / 'off', and '.volume' (0 - 1) (LOCAL)
export const FPS_KEY = PREFIX + 'fps';            // 'on' / 'off' (SESSION)
export const CAMERA_KEY = PREFIX + 'camera2';     // the camera mode, stored only by the viewer's own choice (LOCAL)
// the camera modes, in the order the Cam button and C cycle them (both views: 3D cameras.js, 2D view2d.js centre)
export const CAMERA_MODES = [['fp', 'POV'], ['follow', 'Follow'], ['free', 'Free']];
// the Chat button's (T) modes in the order it cycles them (replay.js; chatOverlay.js draws them)
export const CHAT_MODES = ['off', 'original', 'custom'];

const store = kind => (kind === S ? window.sessionStorage : window.localStorage);
/** a remembered choice (null: none) */
export function getChoice(key) {
  const [kind, k] = KEYS[key];
  try { return store(kind).getItem(k); } catch (err) { return null; }
}
/** a Display option: the remembered choice, else the default */
export function displayValue(key) {
  const v = getChoice(key), def = DEFAULTS.display[key];
  if (typeof def === 'boolean') return v === 'on' ? true : v === 'off' ? false : def;
  return v != null && v !== '' ? v : def;
}

/** forget every saved Display, HUD, sound and viewer choice and the camera mode ("Reset to defaults") */
export function clearOptions() {
  for (const [kind, k] of Object.values(KEYS)) { try { store(kind).removeItem(k); } catch (err) { /* not stored */ } }
  try {
    for (const part of Object.keys(DEFAULTS.hud)) sessionStorage.removeItem(HUD_KEY + part);
    sessionStorage.removeItem(FPS_KEY);
    localStorage.removeItem(SOUND_KEY); localStorage.removeItem(SOUND_KEY + '.volume');
    localStorage.removeItem(CAMERA_KEY);
  } catch (err) { /* not stored */ }
}
