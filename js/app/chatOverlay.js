/* The in-game chat over the view (the player bar's Chat button, key T - replay.js setChat; cod4-demo's), in two looks:
 *   'original' - CoD2's own (gameChat.js: CG_DrawChatMessages - its place in the 640 x 480 screen, the game's small font,
 *                the colour codes, the colour bars, 89 characters a line, 8 lines, 12 s, the 200 ms fade), drawn on a canvas
 *                over the view with the HUD's fonts (hud.js - the Tab scoreboard's Hud, shared); the default
 *   'custom'   - the viewer's readable lines: the sender's name in its team's colour, "(Team)" for team chat, "(Dead)" for a
 *                dead sender, at most CHAT_LINES, each for CHAT_TIME of demo time and then faded out in CHAT_FADE (a DOM layer)
 * Both in step with the playback (a seek, a round jump, every speed: the lines of the time shown), the same in 2D, 3D and
 * fullscreen; independent of the HUD button. A video export draws the original when the chat is on (exportVideo3d.js).
 * Note: a demo holds the team chat of the recording player's team only (the server sends no other). */
import { upperBound } from './match.js';
import { uiInsets } from './scoresOverlay.js';
import { CHAT, chatSettings, chatLines, chatShown, drawChat } from '../view3d/gameChat.js';
import { CHAT_MODES } from './defaults.js';

const C2 = window.C2;
const { el } = C2.ui;

// the game's cg_chatHeight, cg_chatTime and the fade (gameChat.js CHAT) - the custom look's too
export const CHAT_LINES = CHAT.height, CHAT_TIME = CHAT.time, CHAT_FADE = CHAT.fade;
export { CHAT_MODES };
const HUD_WAIT_MS = 1500;          // (the HUD's fonts for the original look: asked for this long after the demo opened)
// the original look in the 2D view: a line at least this high (CSS px) - the game's size follows the view's height, which
// left 11 - 12 px lines in a docked 2D view; never wider than the view (the longest line shown fits). The 3D view and the
// video export keep the game's size, matched to its HUD
const MIN_LINE_PX_2D = 16;

export class ChatOverlay {
  /** replay: the Replay; stage: the element over the view (#viewport); hud: the HUD whose fonts and strings it draws with */
  constructor(replay, stage, hud) {
    this.R = replay;
    this.hud = hud;
    this.msgs = (replay.d.chat || []).filter(c => c && c.text != null && Number.isFinite(c.t)).slice().sort((a, b) => a.t - b.t);
    this.times = this.msgs.map(c => c.t);
    this.S = chatSettings(replay.d);
    this.box = el('div', { class: 'chat-ov', 'aria-hidden': 'true' });
    this.box.hidden = true;
    // the game's look: a canvas over the whole view (device pixels), drawn when what it shows changes
    this.canvas = el('canvas', { class: 'chat-game', 'aria-hidden': 'true' });
    this.canvas.hidden = true;
    stage.append(this.canvas, this.box);
    this.stage = stage;
    this.mode = 'off';
    this.rows = [];               // [{i, c, node}] shown now, oldest first
    this.key = null;
    this.gameKey = null;
    this.lines = null;            // the original's lines (gameChat.js chatLines), once the HUD's strings are there
    this.noteTimer = 0;
    this.hudTimer = 0;
  }

  get empty() { return !this.msgs.length; }
  get on() { return this.mode !== 'off'; }

  /** 'off' / 'original' / 'custom'; user: turned on by the viewer (a demo without chat says so then - not at a demo's start) */
  setMode(mode, user = false) {
    this.mode = CHAT_MODES.includes(mode) ? mode : 'off';
    this.key = null;
    this.gameKey = null;
    this.canvas.hidden = this.mode !== 'original';
    clearTimeout(this.noteTimer);
    if (this.note) { this.note.remove(); this.note = null; }
    // (a demo without chat: the button works, a short note says why nothing comes)
    if (user && this.on && this.empty) {
      this.note = el('div', { class: 'chat-line chat-note' }, 'No chat in this demo');
      this.box.append(this.note);
      this.noteTimer = setTimeout(() => { if (this.note) { this.note.remove(); this.note = null; } this.box.hidden = this.mode !== 'custom'; }, 3000);
    }
    this.box.hidden = !(this.mode === 'custom' || this.note);
    if (this.mode !== 'custom') { this.rows = []; this.box.replaceChildren(...(this.note ? [this.note] : [])); }
    // the HUD's fonts and strings for the original look - a moment after the demo opened (its own load goes first), at once
    // when the viewer chose it
    if (this.mode === 'original' && !this.lines && !this.empty && !this.hudTimer) {
      if (user) { this.hudTimer = -1; this.loadLines(); } else this.hudTimer = setTimeout(() => this.loadLines(), HUD_WAIT_MS);
    }
  }
  /** the original's lines: the HUD's fonts and strings loaded (hud.js loadText: not its images), the chat cut into the game's
   *  lines (once) -> true when there */
  loadLines() {
    if (!this.linesReady) {
      this.linesReady = this.hud.loadText().then(ok => {
        if (!ok || this.dead) return false;
        // (the quick messages' texts are not among the HUD's strings: the game's English ones, events.js)
        const quick = (C2.events && C2.events.QUICK) || null;
        this.lines = chatLines(this.msgs, s => this.hud.localize(s, quick));
        this.lineTimes = this.lines.map(l => l.t);
        this.gameKey = null;
        this.R.pb.invalidate();
        return true;
      });
    }
    return this.linesReady;
  }
  /** the original look into a video export's frame g (w x h, the safe area insets) - the chat on, its lines loaded */
  drawInto(g, w, h, t, insets) {
    if (!this.on || !this.lines || !this.lines.length || !this.hud.fonts) return 0;
    this.hud.screen(g, w, h, insets);
    return drawChat(this.hud, t, this.lines, this.lineTimes, this.S);
  }

  /** the lines at demo time t (Replay.frame: every frame drawn, playing or not) */
  update(t) {
    if (this.mode === 'original') { this.drawGame(t); return; }
    if (this.mode !== 'custom' || !this.msgs.length) return;
    const n = upperBound(this.times, t), show = [];
    for (let i = n - 1; i >= 0 && show.length < CHAT_LINES; i--) {
      if (t - this.msgs[i].t >= CHAT_TIME) break;
      show.unshift(i);
    }
    const key = show.join();
    if (key !== this.key) {
      this.key = key;
      const kept = new Map(this.rows.map(r => [r.i, r]));
      this.rows = show.map(i => kept.get(i) || { i, c: this.msgs[i], node: this.line(this.msgs[i]) });
      this.box.replaceChildren(...this.rows.map(r => r.node), ...(this.note ? [this.note] : []));
    }
    for (const r of this.rows) {
      const left = CHAT_TIME - (t - r.c.t), a = left <= CHAT_FADE ? Math.max(0, left / CHAT_FADE) : 1;
      const s = a.toFixed(2);
      if (r.alpha !== s) { r.alpha = s; r.node.style.opacity = s; }
    }
  }

  /** a message's line: tags, the name in its team's colour, the text (all text nodes: nothing of a demo is read as HTML) */
  line(c) {
    const M = this.R.match, app = this.R.app, p = c.client != null ? M.player(c.client) : null;
    const team = p && (p.team === 'A' || p.team === 'B') ? p.team : 'spectator';
    const name = p ? p.cleanName : (c.senderRaw || 'Unknown');
    return el('div', { class: 'chat-line' + (c.scope === 'team' ? ' team' : '') },
      c.dead ? el('span', { class: 'chat-tag' }, '(Dead) ') : null,
      c.scope === 'team' ? el('span', { class: 'chat-tag' }, '(Team) ') : null,
      el('span', { class: 'chat-name', style: { color: app.teamColor(team) } }, name),
      el('span', { class: 'chat-sep' }, ': '),
      el('span', { class: 'chat-text' }, c.text));
  }

  /** the game's look at t: drawn again only when its lines, their fades or the view's size changed */
  drawGame(t) {
    if (!this.lines || !this.lines.length || !this.hud.fonts || !this.hud.M) return;
    const shown = chatShown(this.lines, this.lineTimes, t, this.S), c = this.canvas;
    const dpr = window.devicePixelRatio || 1, r = this.stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    const in2d = this.R.view === this.R.views['2d'];
    const key = w + 'x' + h + (in2d ? '|2d|' : '|3d|') + shown.map(s => s.i + ':' + s.alpha.toFixed(2)).join();
    if (key === this.gameKey) return;
    this.gameKey = key;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!shown.length) return;
    // the HUD's placement: the viewer's controls over the view as the safe area (a panel opened over it on a narrow window)
    this.hud.screen(g, w, h, uiInsets(c, dpr));
    const H = this.hud.S, min = MIN_LINE_PX_2D * dpr / this.S.row;
    if (in2d && H.s < min) {
      // (larger, but the longest line's text stays inside the view - its width in the 640 x 480 screen's units, measured
      //  again at the new size: a larger size picks a larger font, a little wider in those units; the bar may run on)
      const s0 = H.s, wide = () => 2 * this.S.x + Math.max(...shown.map(s => this.hud.textWidth(s.L.text, this.S.scale, 0)));
      H.s = Math.min(min, H.aw / wide());
      H.s = Math.max(s0, Math.min(H.s, H.aw / wide()));
    }
    drawChat(this.hud, t, this.lines, this.lineTimes, this.S);
  }

  destroy() { this.dead = true; clearTimeout(this.noteTimer); if (this.hudTimer > 0) clearTimeout(this.hudTimer); this.box.remove(); this.canvas.remove(); }
}
