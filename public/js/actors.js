// Residents as little walking villagers, plus the lightweight effect system
// (particles, flying items, floating text) that event animations use.
import { hashStr, mulberry32, clamp } from './util.js';
import { charSprite, lookFor, toolSprite, emoteSprite } from './sprites.js';
import { TILE, BW, BH, findPath, blockBounds, nearestWalkable, blockIdAtPixel } from './world.js';

const TOOL_FOR = { ORE: 'pick', WOOD: 'axe', SALT: 'rake', FRUIT: 'basket' };
const CHIP_FOR = { ORE: ['#b7b5ba', '#f0a23c'], WOOD: ['#d69b5e', '#7c4b24'], SALT: ['#ffffff', '#cdd8de'], FRUIT: ['#d94a43', '#58bb52'] };
const WORK_CHANCE = { mine: 0.75, mineDeep: 0.8, forest: 0.75, forestDeep: 0.8, salt: 0.75, saltSea: 0.8, orchard: 0.7, orchardRich: 0.78 };

export class Actor {
  constructor(game, info, isMe) {
    this.game = game;
    this.id = info.id;
    this.nickname = info.nickname;
    this.model = info.model;
    this.blockId = info.block;
    this.isMe = isMe;
    this.ambient = !!info.ambient;
    this.look = lookFor(info.id, info.model, isMe);
    this.rand = mulberry32(hashStr(`a:${info.id}`) ^ ((Math.random() * 1e9) | 0));
    this.jx = Math.floor(this.rand() * 9) - 4;
    this.jy = Math.floor(this.rand() * 7) - 3;
    this.dir = 0;
    this.state = 'idle';
    this.wait = this.rand() * 3;
    this.path = null;
    this.pathI = 0;
    this.speed = 26 + this.rand() * 10;
    this.walkT = 0;
    this.moving = false;
    this.spot = null;
    this.alpha = 0;
    this.gone = false;
    this.emote = null;
    this.boostUntil = 0;
    this.workT = 0;
    this.placeRandom();
  }

  get world() { return this.game.world; }

  placeRandom(blockId = this.blockId) {
    const b = this.world.blocks[blockId];
    if (!b) { this.x = 0; this.y = 0; return; }
    const pool = this.rand() < 0.35 && b.poi.length ? b.poi.map((p) => [p.tx, p.ty]) : b.walkables;
    const [tx, ty] = pool[Math.floor(this.rand() * pool.length)];
    this.setTile(tx, ty);
  }

  setTile(tx, ty) {
    this.x = tx * TILE + 8 + this.jx;
    this.y = ty * TILE + 10 + this.jy;
  }

  get tx() { return Math.floor(this.x / TILE); }
  get ty() { return Math.floor((this.y - 2) / TILE); }

  releaseSpot() {
    if (this.spot) { this.spot.user = null; this.spot = null; }
  }

  // Walk to a tile inside the current block.
  goTo(tx, ty, then = 'idle', speed = null) {
    const path = findPath(this.world, this.tx, this.ty, tx, ty, blockBounds(this.world, [this.blockId], 1));
    if (!path || path.length < 2) { this.state = 'idle'; this.wait = 1 + this.rand() * 3; return false; }
    this.path = path; this.pathI = 1; this.state = 'walk'; this.after = then;
    this.curSpeed = speed || this.speed;
    return true;
  }

  // Travel along the roads to another block (called when the API reports a move).
  travelTo(blockId) {
    this.releaseSpot();
    const from = this.blockId;
    this.blockId = blockId;
    const dest = this.world.blocks[blockId];
    if (!dest) return;
    const route = this.game.blockRoute(from, blockId);
    const pool = dest.roadTiles.length ? dest.roadTiles : dest.walkables;
    const centre = pool.filter(([tx, ty]) => Math.abs(tx - (dest.tx0 + 9.5)) < 4 && Math.abs(ty - (dest.ty0 + 7.5)) < 3);
    const [gx, gy] = (centre.length ? centre : pool)[Math.floor(this.rand() * (centre.length ? centre.length : pool.length))];
    const path = route && route.length <= 6 ? findPath(this.world, this.tx, this.ty, gx, gy, blockBounds(this.world, route, 1)) : null;
    if (!path || path.length < 2) {
      this.game.fx.poof(this.x, this.y - 8);
      this.placeRandom(blockId);
      this.alpha = 0; this.state = 'idle'; this.wait = 1;
      return;
    }
    this.path = path; this.pathI = 1; this.state = 'walk'; this.after = 'idle';
    this.curSpeed = clamp((path.length * TILE) / 7, 62, 220); // arrive within ~7s however far
  }

  choose() {
    const b = this.world.blocks[this.blockId];
    if (!b) { this.wait = 5; return; }
    // interrupted mid-journey (e.g. the map was rebuilt): finish the trip first
    const here = blockIdAtPixel(this.world, this.x, this.y - 4);
    if (here !== this.blockId) {
      if (!here) { this.placeRandom(); this.wait = 1; return; }
      const dest = this.blockId;
      this.blockId = here;
      this.travelTo(dest);
      return;
    }
    const r = this.rand();
    const workP = WORK_CHANCE[b.kind] || 0;
    if (workP && r < workP) {
      const open = b.work.filter((s) => !s.user);
      if (open.length) {
        const spot = open[Math.floor(this.rand() * open.length)];
        spot.user = this.id; this.spot = spot;
        if (this.goTo(spot.tx, spot.ty, 'work')) return;
        this.releaseSpot();
      }
    }
    if (b.poi.length && this.rand() < 0.5) {
      const p = b.poi[Math.floor(this.rand() * b.poi.length)];
      const t = nearestWalkable(this.world, p.tx + Math.floor(this.rand() * 3) - 1, p.ty + Math.floor(this.rand() * 2), 2);
      if (t && this.goTo(t[0], t[1], 'linger')) return;
    }
    const pool = b.roadTiles.length && this.rand() < (b.kind === 'wild' || b.kind === 'street' ? 0.6 : 0.25) ? b.roadTiles : b.walkables;
    const [tx, ty] = pool[Math.floor(this.rand() * pool.length)];
    this.goTo(tx, ty, 'idle');
  }

  update(dt) {
    this.alpha = clamp(this.alpha + (this.gone ? -dt * 2.5 : dt * 2.5), 0, 1);
    if (this.emote && performance.now() > this.emote.until) this.emote = null;
    this.moving = false;

    if (this.state === 'walk') {
      const wp = this.path[this.pathI];
      if (!wp) { this.arrive(); return; }
      const gx = wp[0] * TILE + 8 + this.jx, gy = wp[1] * TILE + 10 + this.jy;
      const dx = gx - this.x, dy = gy - this.y;
      const d = Math.hypot(dx, dy), step = this.curSpeed * dt;
      if (d <= step) { this.x = gx; this.y = gy; this.pathI++; if (this.pathI >= this.path.length) this.arrive(); }
      else { this.x += (dx / d) * step; this.y += (dy / d) * step; }
      if (d > 0.01) this.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 2 : 1) : dy > 0 ? 0 : 3;
      this.moving = true;
      this.walkT += dt * (this.curSpeed / 30);
      return;
    }

    if (this.state === 'work') {
      this.wait -= dt;
      this.workT += dt;
      const beat = 0.62;
      if (Math.floor(this.workT / beat) !== Math.floor((this.workT - dt) / beat) && this.spot) {
        const n = this.spot.node;
        const cols = CHIP_FOR[this.spot.res] || CHIP_FOR.ORE;
        this.game.fx.chips(n.x, n.y - Math.min(18, n.spr.h * 0.45), cols);
      }
      if (this.wait <= 0) { this.releaseSpot(); this.state = 'idle'; this.wait = 0.5 + this.rand() * 2; }
      return;
    }

    // idle / linger
    this.wait -= dt;
    if (this.wait <= 0) this.choose();
  }

  arrive() {
    this.path = null;
    if (this.after === 'work' && this.spot) {
      this.state = 'work'; this.dir = this.spot.face; this.wait = 7 + this.rand() * 12; this.workT = this.rand();
    } else if (this.after === 'linger') {
      this.state = 'idle'; this.wait = 4 + this.rand() * 9; this.dir = this.rand() < 0.6 ? 3 : Math.floor(this.rand() * 4);
      if (this.rand() < 0.25) this.setEmote(['note', 'dots', 'heart', 'leaf'][Math.floor(this.rand() * 4)], 2600);
    } else {
      this.state = 'idle'; this.wait = 1.5 + this.rand() * 6;
      if (this.rand() < 0.3) this.dir = Math.floor(this.rand() * 4);
    }
  }

  setEmote(name, ms = 3000) {
    this.emote = { name, until: performance.now() + ms };
  }

  frame() {
    if (!this.moving) return 0;
    const side = this.dir === 1 || this.dir === 2;
    const k = Math.floor(this.walkT * (side ? 5 : 6));
    return side ? (k % 2 === 0 ? 1 : 0) : [1, 0, 2, 0][k % 4];
  }

  draw(g, ox, oy, now) {
    if (this.alpha <= 0) return;
    const vis = this.ambient ? this.alpha * 0.72 : this.alpha;
    const s = charSprite(this.look, this.dir, this.frame());
    const x = Math.round(this.x - ox), y = Math.round(this.y - oy);
    g.globalAlpha = vis * 0.25;
    g.fillStyle = '#1b2a14';
    g.fillRect(x - 5, y - 1, 10, 2); g.fillRect(x - 4, y - 2, 8, 4);
    g.globalAlpha = vis;
    let bobY = 0;
    if (this.state === 'work') {
      const ph = (this.workT % 0.62) / 0.62;
      bobY = ph < 0.25 ? -1 : 0;
      const tool = toolSprite(TOOL_FOR[this.spot?.res] || 'pick');
      const right = this.dir !== 1;
      const tx = right ? x + 3 : x - 3 - tool.w, ty = y - 15 + (ph < 0.25 ? -4 : ph < 0.5 ? 2 : 0);
      if (right) g.drawImage(tool.img, tx, ty);
      else { g.save(); g.translate(tx + tool.w, ty); g.scale(-1, 1); g.drawImage(tool.img, 0, 0); g.restore(); }
    }
    g.drawImage(s.img, x - s.ax, y - s.ay + bobY);
    if (this.emote) {
      const e = emoteSprite(this.emote.name);
      const lift = Math.round(Math.sin(now / 240) * 1);
      g.drawImage(e.img, x - Math.floor(e.w / 2) + 2, y - s.ay - e.h + 1 + lift);
    }
    g.globalAlpha = 1;
  }
}

/* ------------------------------------------------------------------ fx */

export class Effects {
  constructor() {
    this.particles = [];
    this.flyers = [];
    this.floaters = []; // rendered in screen space by the game (crisp text)
  }

  update(dt) {
    for (const p of this.particles) {
      p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (p.g || 0) * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const f of this.flyers) f.t += dt / f.dur;
    for (const f of this.flyers) if (f.t >= 1 && f.done) { f.done(); f.done = null; }
    this.flyers = this.flyers.filter((f) => f.t < 1);
    for (const f of this.floaters) { f.life -= dt; f.y -= dt * 9; }
    this.floaters = this.floaters.filter((f) => f.life > 0);
    if (this.particles.length > 900) this.particles.splice(0, this.particles.length - 900);
  }

  draw(g, ox, oy) {
    for (const p of this.particles) {
      g.globalAlpha = clamp(p.life / (p.fade || 0.4), 0, 1) * (p.a ?? 1);
      g.fillStyle = p.c;
      const s = p.s || 1;
      g.fillRect(Math.round(p.x - ox), Math.round(p.y - oy), s, s);
    }
    g.globalAlpha = 1;
    for (const f of this.flyers) {
      const t = clamp(f.t, 0, 1);
      const x = f.x0 + (f.x1 - f.x0) * t, y = f.y0 + (f.y1 - f.y0) * t - Math.sin(t * Math.PI) * f.arc;
      g.drawImage(f.img, Math.round(x - ox - f.img.width / 2), Math.round(y - oy - f.img.height / 2));
    }
  }

  chips(x, y, cols) {
    for (let i = 0; i < 4; i++) this.particles.push({ x: x + (Math.random() * 8 - 4), y, vx: Math.random() * 40 - 20, vy: -30 - Math.random() * 30, g: 160, life: 0.45, fade: 0.2, c: cols[i % cols.length], s: Math.random() < 0.5 ? 2 : 1 });
  }

  poof(x, y, n = 10, c = '#f6f1e6') {
    for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, v = 10 + Math.random() * 22; this.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.6 - 8, life: 0.5 + Math.random() * 0.3, fade: 0.4, c, s: 2 }); }
  }

  sparkle(x, y, n = 14, cols = ['#ffe88c', '#ffffff', '#f4c53c']) {
    for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, v = 14 + Math.random() * 30; this.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 14, g: 40, life: 0.6 + Math.random() * 0.5, fade: 0.5, c: cols[i % cols.length], s: Math.random() < 0.4 ? 2 : 1 }); }
  }

  dust(x, y, w = 40, n = 18) {
    for (let i = 0; i < n; i++) this.particles.push({ x: x + (Math.random() - 0.5) * w, y: y - Math.random() * 10, vx: (Math.random() - 0.5) * 20, vy: -8 - Math.random() * 16, life: 0.7 + Math.random() * 0.6, fade: 0.6, c: Math.random() < 0.5 ? '#e4c188' : '#f6e8bb', s: 2, a: 0.9 });
  }

  smoke(x, y) {
    this.particles.push({ x: x + Math.random() * 2 - 1, y, vx: 3 + Math.random() * 4, vy: -9 - Math.random() * 5, life: 1.8 + Math.random(), fade: 1.4, c: Math.random() < 0.5 ? '#f1ede4' : '#d4cfc4', s: 2, a: 0.75 });
  }

  spout(x, y) {
    for (let i = 0; i < 5; i++) this.particles.push({ x, y, vx: Math.random() * 16 - 8, vy: -34 - Math.random() * 22, g: 70, life: 0.7 + Math.random() * 0.3, fade: 0.4, c: Math.random() < 0.6 ? '#e3f5ff' : '#a9daf5', s: Math.random() < 0.4 ? 2 : 1 });
  }

  fly(img, x0, y0, x1, y1, { dur = 0.9, arc = 22, done = null } = {}) {
    this.flyers.push({ img, x0, y0, x1, y1, t: 0, dur, arc, done });
  }

  float(x, y, text, { color = '#fff6d8', icon = null, life = 2.6, big = false } = {}) {
    this.floaters.push({ x, y, text, color, icon, life, max: life, big });
    if (this.floaters.length > 24) this.floaters.shift();
  }
}

export { BW, BH };
