/* Map renderer: HiDPI canvas, world <-> screen transform, zoom / pan / rotation,
 * background image (or neutral grid) and all drawing primitives.
 *
 * ONE transform for everything: the affine matrix of matrix() maps world units to css px
 * (scale, pan and the rotation in quarter turns counter-clockwise). Points, lines and circles go
 * through pt(); the background image and the heatmap raster are drawn with the same matrix as
 * canvas transform; view directions use dirAngle(). Texts are drawn at the transformed point,
 * so they always stay upright.
 *
 * Inspect (js/view2d/inspect.js): cam = {yaw (radians, on top of the quarter turns), tilt (radians, 0 = from
 * above), zRef (world z of the plane the matrix maps)} - an orthographic camera tilted about the screen's x axis.
 * The matrix then maps the plane z = zRef; pt(x, y, z) adds the height (a point higher up is drawn higher on the
 * screen) and depth() its distance. Flat (tilt 0, yaw 0): the matrix of the quarter turns as before, z ignored.
 * layer: a background drawn instead of the image (the inspect mesh) - layer.render(renderer) -> a canvas. */
(function (C2) {
  'use strict';
  const CFG = C2.mapConfig;

  class MapRenderer {
    /**
     * @param {HTMLElement} stage container
     * @param {{minX, minY, maxX, maxY}} world rectangle the view is fitted to
     * @param {{dpr?: number, noInput?: boolean, readback?: boolean}} opts dpr: fixed pixel ratio (video
     *        export: the view drawn at another resolution, everything scaled alike); noInput: no mouse
     *        handling; readback: the pixels are read every frame (GIF export: willReadFrequently)
     */
    constructor(stage, world, opts = {}) {
      this.fixedDpr = opts.dpr || null;
      this.stage = stage;
      this.canvas = document.createElement('canvas');
      stage.append(this.canvas);
      this.ctx = this.canvas.getContext('2d', opts.readback ? { willReadFrequently: true } : undefined);
      this.world = world;
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };      // screen offset in css px
      this.rot = 0;                   // quarter turns counter-clockwise (0..3)
      this.image = null;
      this.imageRect = null;          // world rect the image covers
      this.cam = { yaw: 0, tilt: 0, zRef: 0 };
      this.layer = null;
      this.orbit = null;              // inspect: {minTilt, maxTilt} - the right button / Shift + drag orbits
      this.dpr = 1;
      this.resize();
      if (!opts.noInput) {
        this.resizeObs = new ResizeObserver(() => {
          // (drawn at once - onResize: a canvas with a new size is empty, and the page is shown right after this)
          if (this.fits()) return;
          this.resize();
          if (this.onResize) this.onResize(); else if (this.onChange) this.onChange();
        });
        this.resizeObs.observe(stage);
        this.bindInput();
      }
    }

    /** the canvas has the stage's size already */
    fits() {
      const r = this.stage.getBoundingClientRect();
      return this.w === Math.max(1, r.width) && this.h === Math.max(1, r.height) && this.dpr === (this.fixedDpr || Math.min(3, window.devicePixelRatio || 1));
    }
    resize() {
      const r = this.stage.getBoundingClientRect();
      this.dpr = this.fixedDpr || Math.min(3, window.devicePixelRatio || 1);
      this.w = Math.max(1, r.width);
      this.h = Math.max(1, r.height);
      this.canvas.width = Math.round(this.w * this.dpr);
      this.canvas.height = Math.round(this.h * this.dpr);
      const W = this.world, pad = 16;
      // a quarter turn swaps the world extents on the screen
      const ew = this.rot % 2 ? W.maxY - W.minY : W.maxX - W.minX;
      const eh = this.rot % 2 ? W.maxX - W.minX : W.maxY - W.minY;
      this.baseScale = Math.min((this.w - 2 * pad) / (ew || 1), (this.h - 2 * pad) / (eh || 1));
      this.mKey = null;           // the matrix depends on the size and the rotation
    }

    get scale() { return this.baseScale * this.zoom; }

    /** rotation in quarter turns counter-clockwise; the view turns around the screen centre
     * (the pan offset turns with it, the zoom is kept) */
    setRotation(q) {
      q = ((q % 4) + 4) % 4;
      let steps = (q - this.rot + 4) % 4;
      while (steps--) this.pan = { x: this.pan.y, y: -this.pan.x };     // one quarter turn ccw on the screen
      this.rot = q;
      this.resize();
      if (this.onChange) this.onChange();
    }

    /** world -> css px: X = a*x + c*y + e, Y = b*x + d*y + f (canvas setTransform order) */
    matrix() {
      const C = this.cam, K = this.mKey;
      // (asked for some 35 times a frame: compared number by number)
      if (K && K[0] === this.scale && K[1] === this.pan.x && K[2] === this.pan.y && K[3] === this.rot && K[4] === this.w && K[5] === this.h &&
        K[6] === C.yaw && K[7] === C.tilt && K[8] === C.zRef) return this.m;
      this.mKey = [this.scale, this.pan.x, this.pan.y, this.rot, this.w, this.h, C.yaw, C.tilt, C.zRef];
      return (this.m = this.computeMatrix());
    }
    /** inspecting: tilted or turned off the quarter turns */
    get tilted() { return this.cam.tilt !== 0 || this.cam.yaw !== 0; }
    computeMatrix() {
      const s = this.scale, W = this.world, C = this.cam;
      const cx = (W.minX + W.maxX) / 2, cy = (W.minY + W.maxY) / 2;
      let a, b, c, d, kz = 0;
      if (!this.tilted) {
        // screen y points down; each quarter turn ccw maps the screen vector (u, v) to (v, -u)
        [a, b, c, d] = [[s, 0, 0, -s], [0, -s, -s, 0], [-s, 0, 0, s], [0, s, s, 0]][this.rot];
      } else {
        // turned by th (the quarter turns + yaw), then tilted by ph about the screen's x axis (orthographic)
        const th = this.rot * Math.PI / 2 + C.yaw, ct = Math.cos(th), st = Math.sin(th), cp = Math.cos(C.tilt);
        a = s * ct; c = -s * st; b = -s * cp * st; d = -s * cp * ct;
        kz = s * Math.sin(C.tilt);
      }
      return { a, b, c, d, kz, cx, cy, e: this.w / 2 + this.pan.x - (a * cx + c * cy), f: this.h / 2 + this.pan.y - (b * cx + d * cy) };
    }
    /** world -> css px; z: the height (inspect - ignored from above) */
    pt(x, y, z) {
      const m = this.matrix(), Y = m.b * x + m.d * y + m.f;
      return [m.a * x + m.c * y + m.e, m.kz && z != null ? Y - m.kz * (z - this.cam.zRef) : Y];
    }
    /** css px -> world */
    inv(px, py) {
      const m = this.matrix(), det = m.a * m.d - m.b * m.c;
      const X = px - m.e, Y = py - m.f;
      return [(m.d * X - m.c * Y) / det, (-m.b * X + m.a * Y) / det];
    }
    /** screen angle (radians) of the world direction yaw (degrees; 0 = +x, counter-clockwise) */
    dirAngle(yawDeg) {
      const m = this.matrix(), r = yawDeg * Math.PI / 180, dx = Math.cos(r), dy = Math.sin(r);
      return Math.atan2(m.b * dx + m.d * dy, m.a * dx + m.c * dy);
    }
    /** draw callback fn() in world units (the matrix as canvas transform) */
    inWorld(fn) {
      const g = this.ctx, m = this.matrix(), k = this.dpr;
      g.save();
      g.setTransform(k * m.a, k * m.b, k * m.c, k * m.d, k * m.e, k * m.f);
      fn(g);
      g.restore();
    }

    /** the window listeners off (the view is closed) */
    dispose() {
      if (this.unbindWindow) this.unbindWindow();
      this.unbindWindow = null;
      if (this.resizeObs) this.resizeObs.disconnect();
      this.resizeObs = null;
      this.onChange = this.onResize = null;
    }

    bindInput() {
      const c = this.canvas;
      c.addEventListener('wheel', e => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        const [wx, wy] = this.inv(mx, my);
        const f = Math.exp(-e.deltaY * 0.0015);
        this.zoom = Math.min(12, Math.max(0.5, this.zoom * f));
        // keep the point under the mouse fixed
        const [nx, ny] = this.pt(wx, wy);
        this.pan.x += mx - nx;
        this.pan.y += my - ny;
        if (this.onChange) this.onChange();
      }, { passive: false });
      let drag = null;
      // (inspect: the right button or Shift + drag orbits - this.orbit {minTilt, maxTilt} while it may)
      c.addEventListener('contextmenu', e => { if (this.orbit) e.preventDefault(); });
      c.addEventListener('mousedown', e => {
        const orbit = !!this.orbit && (e.button === 2 || e.shiftKey);
        if (e.button === 2 && !orbit) return;
        drag = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y, orbit, yaw: this.cam.yaw, tilt: this.cam.tilt };
        c.style.cursor = orbit ? 'move' : 'grabbing';
      });
      // (on window, so a drag may leave the canvas; removed by dispose - they would keep the renderer and its
      // demo alive after another demo is opened)
      const move = e => {
        if (!drag) return;
        if (drag.orbit && this.orbit) {
          const O = this.orbit;
          this.cam.yaw = drag.yaw + (e.clientX - drag.x) * 0.006;
          this.cam.tilt = Math.min(O.maxTilt, Math.max(O.minTilt, drag.tilt - (e.clientY - drag.y) * 0.005));
          if (this.onOrbit) this.onOrbit();
        } else {
          this.pan.x = drag.px + e.clientX - drag.x;
          this.pan.y = drag.py + e.clientY - drag.y;
        }
        if (this.onChange) this.onChange();
      };
      // (an orbit with the right button that ends off the map: no context menu where it ends)
      let noMenu = 0;
      const up = () => { if (drag && drag.orbit) noMenu = performance.now() + 400; drag = null; c.style.cursor = ''; };
      const menu = e => { if (performance.now() < noMenu) { e.preventDefault(); noMenu = 0; } };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      window.addEventListener('contextmenu', menu, true);
      this.unbindWindow = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); window.removeEventListener('contextmenu', menu, true); };
      c.addEventListener('dblclick', () => { this.zoom = 1; this.pan = { x: 0, y: 0 }; if (this.onChange) this.onChange(); });
      // touch: one finger pans, two fingers pinch-zoom around their midpoint (the mouse keeps the handlers above)
      const touches = new Map();
      const mid = () => { const [a, b] = [...touches.values()]; return [(a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(a.x - b.x, a.y - b.y)]; };
      c.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'touch') return;
        c.setPointerCapture(e.pointerId);
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      });
      c.addEventListener('pointermove', e => {
        if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
        const p = touches.get(e.pointerId);
        if (touches.size === 1) {
          this.pan.x += e.clientX - p.x; this.pan.y += e.clientY - p.y;
          p.x = e.clientX; p.y = e.clientY;
        } else if (touches.size === 2) {
          const [x0, y0, d0] = mid();
          p.x = e.clientX; p.y = e.clientY;
          const [x1, y1, d1] = mid();
          this.pan.x += x1 - x0; this.pan.y += y1 - y0;
          const r = c.getBoundingClientRect(), mx = x1 - r.left, my = y1 - r.top;
          const [wx, wy] = this.inv(mx, my);
          this.zoom = Math.min(12, Math.max(0.5, this.zoom * (d0 > 0 ? d1 / d0 : 1)));
          const [nx, ny] = this.pt(wx, wy);
          this.pan.x += mx - nx; this.pan.y += my - ny;
        } else return;
        if (this.onChange) this.onChange();
      });
      const lift = e => { touches.delete(e.pointerId); };
      c.addEventListener('pointerup', lift);
      c.addEventListener('pointercancel', lift);
    }

    setImage(img, rect) { this.image = img; this.imageRect = rect; }

    begin() {
      const g = this.ctx;
      g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      g.fillStyle = '#07090c';
      g.fillRect(0, 0, this.w, this.h);
      return g;
    }

    /** a background layer instead of the image (the inspect mesh): its canvas, the size of this one */
    drawLayer() {
      const src = this.layer && this.layer.render(this);
      if (!src) return false;
      const g = this.ctx;
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(src, 0, 0, this.canvas.width, this.canvas.height);
      g.restore();
      return true;
    }

    /** a raster (image / heatmap) covering world rect R: top-left pixel at (minX, maxY) */
    drawRaster(src, R, alpha) {
      this.inWorld(g => {
        g.imageSmoothingEnabled = true;
        g.globalAlpha = alpha;
        g.translate(R.minX, R.maxY);
        g.scale((R.maxX - R.minX) / src.width, -(R.maxY - R.minY) / src.height);
        g.drawImage(src, 0, 0);
      });
    }

    drawBackground() {
      const g = this.ctx;
      if (this.layer && this.drawLayer()) return;
      if (this.image && this.imageRect) { this.drawRaster(this.image, this.imageRect, 0.9); return; }
      // neutral grid over the world rectangle
      const W = this.world;
      const corners = [[W.minX, W.minY], [W.maxX, W.minY], [W.maxX, W.maxY], [W.minX, W.maxY]].map(p => this.pt(p[0], p[1]));
      const poly = () => { g.beginPath(); corners.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); };
      g.fillStyle = '#121214';
      poly(); g.fill();
      const step = 256;
      g.strokeStyle = 'rgba(150,150,160,0.10)';
      g.lineWidth = 1;
      g.beginPath();
      const line = (x0, y0, x1, y1) => { const a = this.pt(x0, y0), b = this.pt(x1, y1); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); };
      for (let x = Math.ceil(W.minX / step) * step; x <= W.maxX; x += step) line(x, W.minY, x, W.maxY);
      for (let y = Math.ceil(W.minY / step) * step; y <= W.maxY; y += step) line(W.minX, y, W.maxX, y);
      g.stroke();
      g.strokeStyle = 'rgba(150,150,160,0.32)';
      poly(); g.stroke();
    }


    /** trail: array of segments (each an array of points [x, y, age 0..1, z]) */
    drawTrail(segments, color, alphaScale = 1) {
      const g = this.ctx;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.lineWidth = 2;
      g.strokeStyle = color;
      for (const seg of segments) {
        for (let i = 1; i < seg.length; i++) {
          const a = this.pt(seg[i - 1][0], seg[i - 1][1], seg[i - 1][3]), b = this.pt(seg[i][0], seg[i][1], seg[i][3]);
          g.globalAlpha = Math.max(0.05, 1 - seg[i][2]) * 0.9 * alphaScale;     // fade out towards the old end
          g.beginPath();
          g.moveTo(a[0], a[1]);
          g.lineTo(b[0], b[1]);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }

    /** p: {x, y, z, yaw, crouch, prone}; opts: {hollow, alpha, firing, highlight (POV follow: white ring), hover (from
     *  the player table), label} */
    drawPlayer(p, color, opts) {
      const g = this.ctx;
      const [x, y] = this.pt(p.x, p.y, p.z);
      const alpha = opts.alpha == null ? 1 : opts.alpha;
      g.globalAlpha = alpha;
      if (!opts.hollow) {
        // view cone from the yaw angle, through the same transform as the positions
        const len = Math.max(18, CFG.VIEW_LENGTH * this.scale);
        const a = this.dirAngle(p.yaw), h = CFG.VIEW_HALF_ANGLE * Math.PI / 180;
        const grad = g.createRadialGradient(x, y, 2, x, y, len);
        grad.addColorStop(0, hexA(color, 0.45));
        grad.addColorStop(1, hexA(color, 0));
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(x, y);
        g.arc(x, y, len, a - h, a + h);
        g.closePath();
        g.fill();
      }
      const r = CFG.PLAYER_RADIUS_PX * (p.crouch ? 0.9 : 1) * (p.prone ? 0.8 : 1);
      if (opts.hover) {
        g.beginPath();
        g.arc(x, y, r + 6, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,255,255,0.18)'; g.fill();
        g.lineWidth = 2; g.strokeStyle = '#ffffff'; g.stroke();
      }
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      if (opts.hollow) {
        g.lineWidth = 1.6;
        g.strokeStyle = color;
        g.setLineDash([2, 2]);
        g.stroke();
        g.setLineDash([]);
      } else {
        g.fillStyle = color;
        g.fill();
        g.lineWidth = opts.highlight ? 2.4 : 1.3;
        g.strokeStyle = opts.highlight ? '#ffffff' : 'rgba(0,0,0,0.85)';
        g.stroke();
      }
      if (opts.firing && !opts.hollow) {
        g.beginPath();
        g.arc(x, y, r + 3.5, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255,240,180,0.9)';
        g.lineWidth = 1.2;
        g.stroke();
      }
      if (opts.label) {
        g.font = (opts.hover ? '700 12.5px' : '600 11.5px') + ' Inter, "Segoe UI", system-ui, sans-serif';
        g.textBaseline = 'middle';
        g.lineWidth = 3;
        g.strokeStyle = 'rgba(0,0,0,0.85)';
        g.strokeText(opts.label, x + r + 5, y - 1);
        g.fillStyle = opts.hollow ? '#a3a3ab' : '#f3f3f4';
        g.fillText(opts.label, x + r + 5, y - 1);
      }
      g.globalAlpha = 1;
    }

    drawDeath(x, y, color, alpha, z) {
      const g = this.ctx;
      const [X, Y] = this.pt(x, y, z), s = 6;
      g.globalAlpha = alpha;
      g.lineWidth = 2.6;
      g.strokeStyle = 'rgba(0,0,0,0.9)';
      g.beginPath(); g.moveTo(X - s, Y - s); g.lineTo(X + s, Y + s); g.moveTo(X + s, Y - s); g.lineTo(X - s, Y + s); g.stroke();
      g.lineWidth = 1.8;
      g.strokeStyle = color;
      g.beginPath(); g.moveTo(X - s, Y - s); g.lineTo(X + s, Y + s); g.moveTo(X + s, Y - s); g.lineTo(X - s, Y + s); g.stroke();
      g.globalAlpha = 1;
    }

    /** a world box (x / y of mins, maxs) outlined, dashed, with a label at its top-left corner (inspect: at its bottom) */
    drawBox(mins, maxs, color, label) {
      const g = this.ctx, c = [[mins[0], mins[1]], [maxs[0], mins[1]], [maxs[0], maxs[1]], [mins[0], maxs[1]]].map(p => this.pt(p[0], p[1], mins[2]));
      g.save();
      g.globalAlpha = 0.9; g.strokeStyle = color; g.lineWidth = 1.6; g.setLineDash([7, 4]);
      g.fillStyle = color + '1a';
      g.beginPath(); c.forEach(([X, Y], i) => (i ? g.lineTo(X, Y) : g.moveTo(X, Y))); g.closePath(); g.fill(); g.stroke();
      g.setLineDash([]);
      if (label) {
        const X = Math.min(...c.map(p => p[0])) + 6, Y = Math.min(...c.map(p => p[1])) + 12;
        g.font = '600 10.5px Inter, "Segoe UI", system-ui, sans-serif'; g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(label, X, Y);
        g.fillStyle = color; g.fillText(label, X, Y);
      }
      g.restore();
    }

    /** a camera at a world point looking along yaw (degrees): a small body with its view cone, and a label */
    drawCamera(x, y, yaw, label, z) {
      const g = this.ctx, [X, Y] = this.pt(x, y, z), a = this.dirAngle(yaw);
      g.save();
      g.translate(X, Y); g.rotate(a);
      g.globalAlpha = 0.95; g.lineWidth = 1.6;
      g.fillStyle = 'rgba(230,230,230,0.18)'; g.strokeStyle = '#e6e6e6';
      g.beginPath(); g.moveTo(0, 0); g.lineTo(34, -18); g.lineTo(34, 18); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#e6e6e6'; g.strokeStyle = 'rgba(0,0,0,0.85)';
      g.beginPath(); g.rect(-9, -6, 12, 12); g.fill(); g.stroke();
      g.restore();
      if (label) {
        g.font = '600 10.5px Inter, "Segoe UI", system-ui, sans-serif'; g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(label, X + 10, Y + 14);
        g.fillStyle = '#e6e6e6'; g.fillText(label, X + 10, Y + 14);
      }
    }

    /** a hit (zPAM's damage log): a ring at the point and its damage beside it */
    drawHit(x, y, color, alpha, text, z) {
      const g = this.ctx;
      const [X, Y] = this.pt(x, y, z);
      g.globalAlpha = alpha;
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)';
      g.beginPath(); g.arc(X, Y, 4.5, 0, Math.PI * 2); g.stroke();
      g.lineWidth = 1.8; g.strokeStyle = color;
      g.beginPath(); g.arc(X, Y, 4.5, 0, Math.PI * 2); g.stroke();
      if (text) {
        g.font = '700 10.5px Inter, "Segoe UI", system-ui, sans-serif';
        g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(text, X + 7, Y + 11);      // (below: the name label is beside the player)
        g.fillStyle = color; g.fillText(text, X + 7, Y + 11);
      }
      g.globalAlpha = 1;
    }

    drawPath(points, color, alpha, dash) {
      if (points.length < 2) return;
      const g = this.ctx;
      g.globalAlpha = alpha;
      g.strokeStyle = color;
      g.lineWidth = 1.6;
      if (dash) g.setLineDash(dash);
      g.beginPath();
      for (let i = 0; i < points.length; i++) {
        const [X, Y] = this.pt(points[i][0], points[i][1], points[i][2]);
        if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
      }
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
    }

    /** a path through the first n rows [t, x, y, z] of rows, then to head [x, y, z] (or null) - a grenade's flight so far: no
     *  arrays made per frame (cod4-demo's, with the height of the tilted map) */
    drawRows(rows, n, head, color, alpha, dash) {
      if (n + (head ? 1 : 0) < 2) return;
      const g = this.ctx, m = this.matrix(), kz = m.kz, zRef = this.cam.zRef;
      g.globalAlpha = alpha;
      g.strokeStyle = color;
      g.lineWidth = 1.6;
      if (dash) g.setLineDash(dash);
      g.beginPath();
      for (let i = 0; i < n; i++) {
        const r = rows[i], X = m.a * r[1] + m.c * r[2] + m.e, Y = m.b * r[1] + m.d * r[2] + m.f - (kz ? kz * (r[3] - zRef) : 0);
        if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
      }
      if (head) g.lineTo(m.a * head[0] + m.c * head[1] + m.e, m.b * head[0] + m.d * head[1] + m.f - (kz ? kz * (head[2] - zRef) : 0));
      g.stroke();
      if (dash) g.setLineDash([]);
      g.globalAlpha = 1;
    }

    drawCircle(x, y, radiusWorld, color, alpha, fill, z) {
      const g = this.ctx;
      const r = Math.max(3, radiusWorld * this.scale);
      const [X, Y] = this.pt(x, y, z);
      g.globalAlpha = alpha;
      g.beginPath();
      // (inspect: a circle on the ground, seen tilted)
      if (this.cam.tilt) g.ellipse(X, Y, r, Math.max(1.5, r * Math.cos(this.cam.tilt)), 0, 0, Math.PI * 2);
      else g.arc(X, Y, r, 0, Math.PI * 2);
      if (fill) { g.fillStyle = hexA(color, fill); g.fill(); }
      g.strokeStyle = color;
      g.lineWidth = 1.6;
      g.stroke();
      g.globalAlpha = 1;
    }

    /** the bomb: small diamond with a light border (carried: a small round dot); opts {color, alpha,
     *  hollow, round, pulse 0..1 (planted ring), burst 0..1 (explosion), dx, dy (screen offset, e.g.
     *  next to the carrier), label (text right of it: the bomb timer), z (inspect: its height)} -> screen position */
    drawBomb(x, y, opts) {
      const g = this.ctx, B = CFG.BOMB;
      const p = this.pt(x, y, opts.z);
      const X = p[0] + (opts.dx || 0), Y = p[1] + (opts.dy || 0), s = B.size;
      const color = opts.color || B.color;
      g.globalAlpha = opts.alpha == null ? 1 : opts.alpha;
      if (opts.burst != null) {
        const r = 6 + 26 * opts.burst;
        g.beginPath(); g.arc(X, Y, r, 0, Math.PI * 2);
        g.fillStyle = hexA(color, 0.35 * (1 - opts.burst)); g.fill();
        g.strokeStyle = hexA(color, 1 - opts.burst); g.lineWidth = 2; g.stroke();
      }
      if (opts.pulse != null) {
        g.beginPath(); g.arc(X, Y, s + 3 + 9 * opts.pulse, 0, Math.PI * 2);
        g.strokeStyle = hexA(color, 0.9 * (1 - opts.pulse)); g.lineWidth = 2; g.stroke();
      }
      g.beginPath();
      if (opts.round) {
        // carried: small round dot with a dark outline and the light border (next to the carrier)
        g.arc(X, Y, B.carriedRadius + 1.2, 0, Math.PI * 2);
        g.fillStyle = 'rgba(0,0,0,0.85)'; g.fill();
        g.beginPath(); g.arc(X, Y, B.carriedRadius, 0, Math.PI * 2);
      } else {
        g.moveTo(X, Y - s - 1); g.lineTo(X + s + 1, Y); g.lineTo(X, Y + s + 1); g.lineTo(X - s - 1, Y); g.closePath();
      }
      if (opts.hollow) {
        // last known position: faint fill, dashed light edge and a "?" - clearly not a current position
        g.fillStyle = hexA(color, 0.3); g.fill();
        g.setLineDash([2, 2]); g.lineWidth = 1.6; g.strokeStyle = B.edge; g.stroke(); g.setLineDash([]);
        g.font = '700 11px Inter, "Segoe UI", system-ui, sans-serif';
        g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText('?', X + s + 4, Y);
        g.fillStyle = B.edge; g.fillText('?', X + s + 4, Y);
      } else {
        g.fillStyle = color; g.fill();
        g.lineWidth = 1.6; g.strokeStyle = B.edge; g.stroke();
      }
      if (opts.label) {
        g.font = '700 11px Inter, "Segoe UI", system-ui, sans-serif';
        g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(opts.label, X + s + 6, Y);
        g.fillStyle = B.edge; g.fillText(opts.label, X + s + 6, Y);
      }
      g.globalAlpha = 1;
      return { x: X, y: Y };
    }

    /** ring around a player dot (the bomb carrier) */
    drawRing(x, y, color, radiusPx, alpha, z) {
      const g = this.ctx;
      const [X, Y] = this.pt(x, y, z);
      g.globalAlpha = alpha == null ? 1 : alpha;
      g.beginPath(); g.arc(X, Y, radiusPx, 0, Math.PI * 2);
      g.strokeStyle = color; g.lineWidth = 1.8; g.stroke();
      g.globalAlpha = 1;
    }

    /** an S&D bomb site: a ring with its letter (screen-size, does not scale with the zoom) */
    drawSite(x, y, label, z) {
      const g = this.ctx;
      const [X, Y] = this.pt(x, y, z);
      g.beginPath(); g.arc(X, Y, 11, 0, Math.PI * 2);
      g.fillStyle = 'rgba(11,11,12,0.62)'; g.fill();
      g.strokeStyle = '#ffc27a'; g.lineWidth = 2; g.stroke();
      g.fillStyle = '#ffc27a'; g.font = '700 13px Inter, "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, X, Y + 0.5);
      g.textAlign = 'start'; g.textBaseline = 'alphabetic';
    }

    drawDot(x, y, color, alpha, r = 2.5, z) {
      const g = this.ctx;
      const [X, Y] = this.pt(x, y, z);
      g.globalAlpha = alpha;
      g.fillStyle = color;
      g.beginPath();
      g.arc(X, Y, r, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
    }
  }

  function hexA(hex, a) {
    if (hex.startsWith('hsl')) return hex.replace('hsl(', 'hsla(').replace(')', ',' + a + ')');
    if (hex.startsWith('rgb')) return hex.replace(/rgba?\(([^)]+?)(?:,\s*[\d.]+)?\)/, (m0, c) => 'rgba(' + c.split(',').slice(0, 3).join(',') + ',' + a + ')');
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  C2.MapRenderer = MapRenderer;
})(window.C2);
