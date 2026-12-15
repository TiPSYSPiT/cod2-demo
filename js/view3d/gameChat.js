/* The game's own chat, as CoD2 draws it - the 1.3 client's CG_AddToTeamChat / CG_DrawChatMessages, as CoD2x
 * (src/mss32/text.cpp, the vanilla code beside its changes) and cod2-webcore (packages/ui game-messages.ts ChatMessages)
 * reconstruct it, with the game's defaults (CG_RegisterDvars):
 *   lines      the server's chat commands (h / i) as the recording client received them (d.chat: raw), localized
 *              (SEH_LocalizeTextMessage: the \x14 / \x15 references), cut after 89 characters at the last space; a cut
 *              line goes on with the last colour code ("^" + lastColor) - the vanilla rule, codes do not count
 *   drawing    the newest cg_chatHeight (8) lines, the newest lowest, each for cg_chatTime (12 s), no fade-in, faded out
 *              over its last 200 ms; 10 virtual units a line, the newest line's bottom at cg_hudChatPosition's y (150) of
 *              the 640 x 480 screen, the text at its x (5), the baseline 9 units under the line's top; font 0 at scale 10 / 48
 *              (UI_GetFontHandle: the small font), white, shadowed; under each line the hudcolorbar from the screen's left
 *              edge, the text's width + 24 units wide, 10 high, in a quarter of the colour of the code the line starts with,
 *              at 0.6 alpha (x its fade)
 *   hudcolorbar  the game's image (iw_09.iwd images/hudcolorbar.iwi, 32 x 8, material hudcolorbar: 2d, blend SRCALPHA /
 *              INVSRCALPHA): white, alpha 0.6 to column 26, then 0.4, 0.333, 0.267, 0.133, 0.067 - drawn here from those
 *              numbers (no file)
 * The client dvars the server set for the recording player (d.psHud.dvars) win over the defaults. Used by the Chat button's
 * "CoD2 original" (chatOverlay.js: a canvas over the 2D and the 3D view) and the 3D view's video export. Drawn with the HUD's
 * fonts and placement (hud.js Hud: localize, place, text, textWidth - its colour codes with ^8 / ^9 the team colours). */

export const CHAT = { x: 5, y: 150, height: 8, time: 12000, fade: 200, lineChars: 89, row: 10, baseline: 9, barExtra: 24, scale: 10 / 48 };
const WHITE = [1, 1, 1];
const BAR_ALPHA = [0.6, 0.4, 0.333, 0.267, 0.133, 0.067];      // (columns 26 .. 31 of the image; 0.6 before)
const lower = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= x) lo = m + 1; else hi = m; } return lo - 1; };
const canvas = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));

/** the chat's settings for a demo: the game's defaults, the client dvars the server set for the recording player over them
 *  (cg_hudChatPosition "x y", cg_chatTime, cg_chatHeight - the last value set) */
export function chatSettings(d) {
  const s = Object.assign({}, CHAT);
  for (const [, n, v] of (d && d.psHud && d.psHud.dvars) || []) {
    const name = String(n).toLowerCase();
    if (name === 'cg_hudchatposition') { const a = String(v).trim().split(/\s+/).map(Number); if (a.length >= 2 && a.every(Number.isFinite)) { s.x = Math.trunc(a[0]); s.y = Math.trunc(a[1]); } }
    else if (name === 'cg_chattime' && Number.isFinite(Number(v))) s.time = Number(v);
    else if (name === 'cg_chatheight' && Number.isFinite(Number(v))) s.height = Math.max(0, Math.min(8, Math.trunc(Number(v))));
  }
  return s;
}

/** the chat's lines (CG_AddToTeamChat): d.chat [{t, raw}] -> [{t, text}] in order; localize: the HUD's (hud.js) */
export function chatLines(chat, localize) {
  const out = [];
  for (const c of chat || []) {
    if (!c || !Number.isFinite(c.t)) continue;
    const s = localize(String(c.raw != null ? c.raw : c.text || ''));
    let line = '', len = 0, lastSpace = -1, lastColor = '7', i = 0;
    while (i < s.length) {
      if (len > CHAT.lineChars) {
        // (the text after the last space is read again on the next line; vanilla keeps the colour it had reached)
        if (lastSpace >= 0) { i -= line.length - lastSpace - 1; line = line.slice(0, lastSpace); }
        out.push({ t: c.t, text: line });
        line = '^' + lastColor; len = 0; lastSpace = -1;
        continue;
      }
      if (s[i] === '^' && i + 1 < s.length && s[i + 1] !== '^' && s[i + 1] >= '0' && s[i + 1] <= '9') { line += s.slice(i, i + 2); lastColor = s[i + 1]; i += 2; continue; }
      if (s[i] === ' ') lastSpace = line.length;
      line += s[i++]; len++;
    }
    out.push({ t: c.t, text: line });
  }
  return out;
}

/** the lines shown at t: [{i, L, alpha}] - at most the settings' height, oldest first (CG_DrawChatMessages' loop) */
export function chatShown(lines, times, t, S = CHAT) {
  const n = lower(times, t) + 1, out = [];
  for (let i = n - 1; i >= 0 && i >= n - S.height; i--) {
    const left = S.time - (t - lines[i].t);
    if (left <= 0) break;
    out.unshift({ i, L: lines[i], alpha: left <= S.fade ? left / S.fade : 1 });
  }
  return out;
}

/** hudcolorbar in a colour (drawn once per colour) */
const bars = new Map();
function bar(color) {
  const key = color.map(v => v.toFixed(3)).join(',');
  let c = bars.get(key);
  if (!c) {
    c = canvas(32, 8);
    const g = c.getContext('2d'), rgb = color.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(',');
    for (let x = 0; x < 32; x++) { g.fillStyle = 'rgba(' + rgb + ',' + (x < 27 ? BAR_ALPHA[0] : BAR_ALPHA[x - 26]) + ')'; g.fillRect(x, 0, 1, 8); }
    bars.set(key, c);
  }
  return c;
}

/** CG_DrawChatMessages with the HUD hud (its screen set: hud.screen) - the lines at t -> how many were drawn */
export function drawChat(hud, t, lines, times, S = CHAT) {
  const shown = chatShown(lines, times, t, S);
  if (!shown.length || !hud.fonts) return 0;
  const g = hud.S.g, codes = hud.fonts.codes, n = shown[shown.length - 1].i + 1;
  g.save();
  for (const { i, L, alpha } of shown) {
    const y = S.y - (n - i) * S.row;
    // the bar: the colour of the code the line starts with, a quarter of it, 0.6 alpha (on the image's own)
    const m = /^\^([0-9])/.exec(L.text), base = m ? codes[Number(m[1])] || WHITE : WHITE;
    const r = hud.place(0, y, Math.trunc(hud.textWidth(L.text, S.scale, 0)) + S.barExtra, S.row, 1, 1);
    g.save(); g.globalAlpha = Math.max(0, Math.min(1, alpha * 0.6)); g.imageSmoothingEnabled = true;
    g.drawImage(bar(base.map(c => c * 0.25)), r[0], r[1], r[2], r[3]);
    g.restore();
    const p = hud.place(S.x, y + S.baseline, 0, 0, 1, 1);
    hud.text(L.text, p[0], p[1], S.scale, 0, WHITE, alpha, 3);
  }
  g.restore();
  return shown.length;
}
