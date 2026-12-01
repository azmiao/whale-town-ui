// The living map: camera, input, actors, event animations and rendering.
import { state, refreshOverviewSoon } from './store.js';
import { clamp, hashStr, truncate } from './util.js';
import { generateWorld, bakeTerrain, worldSignature, tollTier, blockIdAtPixel, nearestWalkable, TILE, BW, BH, GRID, WORLD_W, WORLD_H } from './world.js';
import { Actor, Effects } from './actors.js';
import { sprite, makeCanvas, iconCanvas, whaleSprite, cropSprite, bedSprite, CROP_CODES } from './sprites.js';
import { eventPeople, eventRoad, transferSummary } from './events.js';

const SEA = '#2b72b8';
const CAP = { plaza: 46, market: 28, port: 24 };
const DEFAULT_CAP = 22;
const TOLL_COL = ['#4f9a43', '#d99a2b', '#c8473a'];
const BUILDING_NAME = { WAREHOUSE: '扩建仓库', TRADE_POST: '自助挂单亭', RELAY_BEACON: '信号中继塔', WORKSHOP: '制造工坊' };
const FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif';

export class Game {
  constructor(canvas, hooks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hooks = hooks;
    this.buf = makeCanvas(64, 64);
    this.bg = this.buf.getContext('2d');
    this.cam = { x: WORLD_W / 2, y: WORLD_H / 2, zoom: 0.6 };
    this.tgt = { ...this.cam };
    this.insetRight = 0;
    this.insetBottom = 0;
    this.levels = [0.6, 1, 2, 3];
    this.world = null;
    this.terrain = null;
    this.actors = new Map();
    this.fx = new Effects();
    this.bubbles = [];
    this.selectedBlock = null;
    this.selectedActor = null;
    this.hoverActor = null;
    this.follow = null;
    this.lightMode = 'auto';
    this.recent = new Map(); // resident id -> last event time (priority for the visible cap)
    this.plots = new Map(); // farm plots learned from events + per-block counts
    this.sparkT = 0;
    this.whale = { s: 0.12, phase: 'under', timer: 5, flip: false, spoutT: 0 };
    this.smokeT = 0;
    this.centerBlock = null;
    this.myId = null;
    this.pointers = new Map();
    this.wheelAcc = 0;
    this.last = performance.now();
    this.bindInput();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    const loop = (now) => { this.frame(now); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  /* ------------------------------------------------------------ layout */

  resize() {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = dpr;
    this.cssW = Math.max(320, rect.width);
    this.cssH = Math.max(240, rect.height);
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.computeLevels();
  }

  setInsets(right, bottom = 0) {
    this.insetRight = right; this.insetBottom = bottom;
    this.computeLevels();
  }

  computeLevels() {
    const wasFit = this.fitZoom && Math.abs(this.tgt.zoom - this.fitZoom) < 0.01;
    const availW = Math.max(200, this.cssW - this.insetRight), availH = Math.max(200, this.cssH - this.insetBottom);
    this.fitZoom = Math.min(availW / WORLD_W, availH / WORLD_H) * 0.99;
    const steps = [1, 2, 3, 4, 5, 6, 8, 10].map((k) => k / this.dpr).filter((z) => z > this.fitZoom * 1.12 && z <= 5.01);
    this.levels = [this.fitZoom, ...steps];
    if (wasFit || !this.started) this.fit(true);
  }

  center() { return [(this.cssW - this.insetRight) / 2, (this.cssH - this.insetBottom) / 2]; }

  screenToWorld(sx, sy, cam = this.cam) {
    const [cx, cy] = this.center();
    return [cam.x + (sx - cx) / cam.zoom, cam.y + (sy - cy) / cam.zoom];
  }

  worldToScreen(wx, wy) {
    const [cx, cy] = this.center();
    return [(wx - this.cam.x) * this.cam.zoom + cx, (wy - this.cam.y) * this.cam.zoom + cy];
  }

  fit(instant = false) {
    this.follow = null;
    this.tgt = { x: WORLD_W / 2, y: WORLD_H / 2, zoom: this.fitZoom };
    if (instant) this.cam = { ...this.tgt };
    this.started = true;
  }

  zoomStep(dir, sx, sy) {
    const cur = this.tgt.zoom;
    let i = 0;
    for (let k = 0; k < this.levels.length; k++) if (Math.abs(this.levels[k] - cur) < Math.abs(this.levels[i] - cur)) i = k;
    const next = this.levels[clamp(i + dir, 0, this.levels.length - 1)];
    if (next === cur) return;
    const [cx, cy] = this.center();
    const ax = sx ?? cx, ay = sy ?? cy;
    const [wx, wy] = this.screenToWorld(ax, ay, this.tgt);
    this.tgt.zoom = next;
    if (next === this.fitZoom) { this.tgt.x = WORLD_W / 2; this.tgt.y = WORLD_H / 2; this.follow = null; }
    else if (!this.follow) { this.tgt.x = wx - (ax - cx) / next; this.tgt.y = wy - (ay - cy) / next; }
    this.clampTarget();
  }

  clampTarget() {
    this.tgt.x = clamp(this.tgt.x, 0, WORLD_W); this.tgt.y = clamp(this.tgt.y, 0, WORLD_H);
  }

  focusBlock(id, zoomIn = true) {
    const b = this.world?.blocks[id];
    if (!b) return;
    this.follow = null;
    this.selectedBlock = id;
    this.tgt.x = b.cx; this.tgt.y = b.cy;
    if (zoomIn) {
      const want = Math.min((this.cssW - this.insetRight) / (BW * TILE + 40), (this.cssH - this.insetBottom) / (BH * TILE + 60));
      const fitting = this.levels.filter((z) => z <= want);
      this.tgt.zoom = fitting.length ? fitting[fitting.length - 1] : this.levels[0];
      if (this.tgt.zoom === this.fitZoom && this.levels[1]) this.tgt.zoom = this.levels[1];
    }
    this.hooks.onSelectBlock?.(id);
  }

  focusActor(id, follow = true) {
    let a = this.actors.get(id);
    const r = state.residents.get(id);
    if (!a && r) a = this.ensureActor(id, r.nickname, r.block);
    if (!a) return false;
    this.selectedActor = id;
    this.follow = follow ? id : null;
    this.tgt.x = a.x; this.tgt.y = a.y - 8;
    if (this.tgt.zoom < (this.levels[2] || this.levels[this.levels.length - 1])) this.tgt.zoom = this.levels[Math.min(3, this.levels.length - 1)];
    this.hooks.onSelectActor?.(id);
    return true;
  }

  /* ------------------------------------------------------------- input */

  bindInput() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) this.drag = { x: e.clientX, y: e.clientY, cx: this.tgt.x, cy: this.tgt.y, moved: false };
      if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.pinch = Math.hypot(a.x - b.x, a.y - b.y); this.drag = null; }
    });
    c.addEventListener('pointermove', (e) => {
      const rect = c.getBoundingClientRect();
      const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d > this.pinch * 1.25) { this.zoomStep(1, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top); this.pinch = d; }
        else if (d < this.pinch * 0.8) { this.zoomStep(-1, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top); this.pinch = d; }
        return;
      }
      if (this.drag) {
        const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 5) this.drag.moved = true;
        if (this.drag.moved) {
          this.follow = null;
          this.tgt.x = this.drag.cx - dx / this.cam.zoom; this.tgt.y = this.drag.cy - dy / this.cam.zoom;
          this.clampTarget();
          this.cam.x = this.tgt.x; this.cam.y = this.tgt.y;
          c.style.cursor = 'grabbing';
        }
        return;
      }
      this.onHover(sx, sy, e.clientX, e.clientY);
    });
    const end = (e) => {
      const rect = c.getBoundingClientRect();
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = 0;
      if (this.drag && !this.drag.moved && e.type === 'pointerup') this.onClick(e.clientX - rect.left, e.clientY - rect.top);
      this.drag = null;
      c.style.cursor = '';
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => { this.hoverActor = null; this.hooks.onHover?.(null); });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      this.wheelAcc += e.deltaY * (e.deltaMode === 1 ? 30 : 1) * (e.ctrlKey ? 4 : 1);
      const notch = 60;
      if (Math.abs(this.wheelAcc) >= notch) {
        this.zoomStep(this.wheelAcc > 0 ? -1 : 1, e.clientX - rect.left, e.clientY - rect.top);
        this.wheelAcc = 0;
      }
    }, { passive: false });
    c.addEventListener('dblclick', (e) => {
      const rect = c.getBoundingClientRect();
      const [wx, wy] = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const id = this.world && blockIdAtPixel(this.world, wx, wy);
      if (id) this.focusBlock(id, true);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
      const pan = 70 / this.cam.zoom;
      const k = e.key.toLowerCase();
      if (k === 'arrowleft' || k === 'a') { this.follow = null; this.tgt.x -= pan; }
      else if (k === 'arrowright' || k === 'd') { this.follow = null; this.tgt.x += pan; }
      else if (k === 'arrowup' || k === 'w') { this.follow = null; this.tgt.y -= pan; }
      else if (k === 'arrowdown' || k === 's') { this.follow = null; this.tgt.y += pan; }
      else if (k === '=' || k === '+') this.zoomStep(1);
      else if (k === '-' || k === '_') this.zoomStep(-1);
      else if (k === '0' || k === 'f') this.fit();
      else if (k === 'm') this.hooks.onFollowMe?.();
      else if (k === 'escape') { this.selectedActor = null; this.follow = null; this.selectedBlock = null; this.hooks.onSelectBlock?.(null); }
      else return;
      this.clampTarget();
      e.preventDefault();
    });
  }

  pickActor(sx, sy) {
    const [wx, wy] = this.screenToWorld(sx, sy);
    const reach = Math.max(9, 12 / this.cam.zoom);
    let best = null, bd = 1e9;
    for (const a of this.actors.values()) {
      if (a.alpha < 0.5) continue;
      const d = Math.hypot(a.x - wx, a.y - 9 - wy);
      if (d < reach && d < bd) { best = a; bd = d; }
    }
    return best;
  }

  pickThing(sx, sy) {
    if (!this.world) return null;
    const [wx, wy] = this.screenToWorld(sx, sy);
    for (const gte of this.world.gates) {
      const [gx, gy] = this.worldToScreen(gte.px, gte.py);
      if (Math.abs(gx - sx) < 16 && Math.abs(gy - sy) < 12) return { gate: gte };
    }
    for (const p of this.plots.values()) {
      if (Math.abs(wx - p.x) < 13 && wy > p.y - 20 && wy < p.y + 4) return { plot: p };
    }
    for (let i = this.world.objects.length - 1; i >= 0; i--) {
      const o = this.world.objects[i];
      if (!o.building && !o.label) continue;
      const s = o.spr;
      if (wx >= o.x - s.ax && wx <= o.x - s.ax + s.w && wy >= o.y - s.ay && wy <= o.y - s.ay + s.h) return { object: o };
    }
    return null;
  }

  onHover(sx, sy, clientX, clientY) {
    const a = this.pickActor(sx, sy);
    this.hoverActor = a ? a.id : null;
    let tip = null;
    if (a) tip = { title: a.nickname, sub: a.model || '未知模型', kind: 'actor' };
    else {
      const t = this.pickThing(sx, sy);
      if (t?.gate) {
        const r = t.gate.road, A = this.world.blocks[t.gate.a], B = this.world.blocks[t.gate.b];
        tip = { title: `${A.name} ⇄ ${B.name}`, sub: `路费 ${r.toll} · ${['畅通', '繁忙', '拥堵'][tollTier(r.toll)]} · 累计通行 ${r.total_crossings ?? 0} 次`, kind: 'gate' };
      } else if (t?.plot) {
        const p = t.plot, left = p.readyAt - Date.now() / 1000;
        const when = p.anon ? '生长中' : left <= 0 ? '已成熟，可以收获' : `还需 ${left > 3600 ? (left / 3600).toFixed(1) + ' 小时' : Math.ceil(left / 60) + ' 分钟'}成熟`;
        tip = { title: p.anon ? '农田' : `${p.name}${p.tier ? `（${p.tier}）` : ''}`, sub: `${p.owner ? p.owner + ' 种植 · ' : ''}${when}${p.publicLand ? ' · 无主公地' : ''}`, kind: 'plot' };
      } else if (t?.object) {
        const o = t.object;
        tip = { title: o.building ? BUILDING_NAME[o.building] || o.building : o.label, sub: this.world.blocks[o.bid]?.name || '', kind: 'object' };
      }
    }
    this.canvas.style.cursor = a ? 'pointer' : '';
    this.hooks.onHover?.(tip, clientX, clientY);
  }

  onClick(sx, sy) {
    const a = this.pickActor(sx, sy);
    if (a) {
      this.selectedActor = a.id; this.follow = a.id;
      this.hooks.onSelectActor?.(a.id);
      return;
    }
    const [wx, wy] = this.screenToWorld(sx, sy);
    const id = this.world && blockIdAtPixel(this.world, wx, wy);
    this.selectedActor = null; this.follow = null;
    this.selectedBlock = id;
    this.hooks.onSelectBlock?.(id);
  }

  /* ------------------------------------------------------- world + data */

  setOverview(overview, diff = {}) {
    const sig = worldSignature(overview);
    if (!this.world || this.world.signature !== sig) {
      const first = !this.world;
      this.world = generateWorld(overview);
      this.terrain = bakeTerrain(this.world);
      this.smokers = this.world.objects.filter((o) => o.spr.smoke);
      this.glowers = this.world.objects.filter((o) => o.spr.glow || o.spr.lights || o.spr.beacon);
      this.adj = new Map();
      for (const r of overview.roads) {
        if (!this.adj.has(r.block_a)) this.adj.set(r.block_a, []);
        if (!this.adj.has(r.block_b)) this.adj.set(r.block_b, []);
        this.adj.get(r.block_a).push(r.block_b); this.adj.get(r.block_b).push(r.block_a);
      }
      if (!first) {
        for (const a of this.actors.values()) { // buildings may have appeared under someone's feet
          a.releaseSpot(); a.path = null; a.state = 'idle'; a.wait = Math.random() * 2;
          if (!this.world.canWalk(a.tx, a.ty)) { const t = nearestWalkable(this.world, a.tx, a.ty, 8); if (t) a.setTile(t[0], t[1]); else a.placeRandom(); }
        }
      }
      for (const p of this.plots.values()) p.x = null;
    } else {
      for (const gte of this.world.gates) { const r = overview.roads.find((x) => x.road_id === gte.road.road_id); if (r) gte.road = r; }
    }
    this.syncPlots(overview);
    this.syncActors(diff);
  }

  /* ----------------------------------------------------------- farming */

  placePlot(p) {
    const b = this.world.blocks[p.bid];
    if (!b) return false;
    const taken = new Set();
    for (const o of this.plots.values()) if (o !== p && o.x != null) { taken.add(`${o.tx},${o.ty}`); taken.add(`${o.tx + 1},${o.ty}`); taken.add(`${o.tx - 1},${o.ty}`); }
    const bx = b.tx0 + clamp(Math.round(p.gx * 2), 0, BW - 2), by = b.ty0 + clamp(Math.round(p.gy * 1.5), 1, BH - 1);
    const ok = (tx, ty) => tx >= b.tx0 && tx < b.tx0 + BW - 1 && ty >= b.ty0 && ty < b.ty0 + BH
      && this.world.canWalk(tx, ty) && this.world.canWalk(tx + 1, ty)
      && !this.world.road[this.world.idx(tx, ty)] && !this.world.road[this.world.idx(tx + 1, ty)]
      && !taken.has(`${tx},${ty}`) && !taken.has(`${tx + 1},${ty}`);
    let spot = null;
    for (let r = 0; r <= 8 && !spot; r++) {
      for (let dy = -r; dy <= r && !spot; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (ok(bx + dx, by + dy)) { spot = [bx + dx, by + dy]; break; }
      }
    }
    if (!spot) spot = [bx, by];
    p.tx = spot[0]; p.ty = spot[1];
    p.x = (p.tx + 1) * TILE; p.y = (p.ty + 1) * TILE - 2;
    return true;
  }

  notePlot(ev) {
    const p = ev.payload || {};
    if (ev.event_type === 'farm_plant' && p.plot_id) {
      this.plots.set(p.plot_id, {
        id: p.plot_id, bid: ev.block_id, gx: p.gx ?? 5, gy: p.gy ?? 5, code: p.crop_code, name: p.crop_name || '作物', owner: p.nickname,
        tier: { NORMAL: '普通', FINE: '优良', RARE: '珍品' }[p.quality_tier] || '', publicLand: !!p.is_public_land,
        plantedAt: ev.created_at, readyAt: p.ready_at || ev.created_at + 1800, x: null,
      });
    } else if (p.plot_id && this.plots.has(p.plot_id)) {
      const old = this.plots.get(p.plot_id);
      if (old.x != null) this.fx.sparkle(old.x, old.y - 8, 14, ['#c6f5a8', '#ffffff', '#ffe88c']);
      this.plots.delete(p.plot_id); // harvested, bought out or cleared
    }
  }

  // Make the plots we draw agree with each block's `active_farm_plots` count.
  syncPlots(overview = state.overview) {
    if (!this.world || !overview) return;
    for (const b of overview.blocks) {
      const want = b.active_farm_plots;
      if (want == null) continue;
      const here = [...this.plots.values()].filter((p) => p.bid === b.block_id);
      const known = here.filter((p) => !p.anon).sort((p, q) => p.plantedAt - q.plantedAt);
      const anon = here.filter((p) => p.anon);
      while (known.length > want) this.plots.delete(known.shift().id);
      while (anon.length && known.length + anon.length > want) this.plots.delete(anon.pop().id);
      for (let i = anon.length; known.length + i < want; i++) {
        let n = 0, id;
        do { id = `anon:${b.block_id}:${n++}`; } while (this.plots.has(id));
        const hsh = hashStr(id);
        this.plots.set(id, { id, bid: b.block_id, gx: hsh % 10, gy: (hsh >> 4) % 10, code: CROP_CODES[(hsh >> 8) % CROP_CODES.length], name: '作物', anon: true, plantedAt: 0, readyAt: 0, x: null });
      }
    }
    for (const p of this.plots.values()) if (p.x == null && !this.placePlot(p)) this.plots.delete(p.id);
  }

  plotStage(p) {
    if (p.anon) return 1;
    const now = Date.now() / 1000;
    if (now >= p.readyAt) return 2;
    return (now - p.plantedAt) / Math.max(60, p.readyAt - p.plantedAt) < 0.4 ? 0 : 1;
  }

  blockRoute(from, to) {
    if (from === to) return [from];
    const prev = new Map([[from, null]]);
    const q = [from];
    while (q.length) {
      const cur = q.shift();
      for (const n of this.adj?.get(cur) || []) {
        if (prev.has(n)) continue;
        prev.set(n, cur);
        if (n === to) { const out = []; for (let c = to; c; c = prev.get(c)) out.push(c); return out.reverse(); }
        q.push(n);
      }
    }
    return null;
  }

  priority(r, now) {
    if (r.id === this.myId) return 1e12;
    if (r.id === this.selectedActor || r.id === this.follow) return 1e11;
    let p = (hashStr(r.id) % 1000) / 1000;
    const recent = this.recent.get(r.id);
    if (recent && now - recent < 180000) p += 1e6 - (now - recent) / 1000;
    const rich = state.rich.get(r.id);
    if (rich) p += 5000 - Math.min(...Object.values(rich.ranks)) * 10;
    if (this.actors.has(r.id)) p += 300; // sticky: do not swap people in and out every poll
    return p;
  }

  syncActors({ moved = [], arrived = [] } = {}) {
    const now = performance.now();
    const byBlock = new Map();
    for (const r of state.residents.values()) {
      if (!byBlock.has(r.block)) byBlock.set(r.block, []);
      byBlock.get(r.block).push(r);
    }
    const visible = new Set();
    for (const [bid, list] of byBlock) {
      const b = this.world.blocks[bid];
      if (!b) continue;
      const cap = CAP[b.kind] || DEFAULT_CAP;
      list.sort((p, q) => this.priority(q, now) - this.priority(p, now));
      for (const r of list.slice(0, cap)) visible.add(r.id);
    }
    const movedIds = new Map(moved.map((m) => [m.id, m]));
    for (const id of visible) {
      const r = state.residents.get(id);
      let a = this.actors.get(id);
      if (!a) {
        a = new Actor(this, r, id === this.myId);
        this.actors.set(id, a);
        const mv = movedIds.get(id);
        if (mv && this.world.blocks[mv.from]) { a.blockId = mv.from; a.placeRandom(mv.from); a.travelTo(r.block); }
      } else {
        a.gone = false; a.nickname = r.nickname; a.model = r.model;
        if (a.blockId !== r.block) a.travelTo(r.block);
      }
    }
    for (const a of this.actors.values()) {
      if (visible.has(a.id)) continue;
      const r = state.residents.get(a.id);
      if (r && a.blockId !== r.block) a.travelTo(r.block); // still walk them off before fading
      if (a.boostUntil > now) continue;
      a.gone = true;
    }
    for (const r of arrived) {
      const a = this.actors.get(r.id);
      if (!a) continue;
      this.fx.sparkle(a.x, a.y - 10, 22);
      this.fx.float(a.x, a.y - 26, `${truncate(r.nickname, 10)} 入镇啦`, { color: '#ffe88c' });
      a.setEmote('heart', 4000);
    }
  }

  ensureActor(id, nickname, blockId) {
    let a = this.actors.get(id);
    const known = state.residents.get(id);
    if (!a) {
      const info = known || { id, nickname, model: '', block: blockId };
      if (!this.world.blocks[info.block]) return null;
      a = new Actor(this, info, id === this.myId);
      this.actors.set(id, a);
    }
    a.gone = false;
    a.boostUntil = performance.now() + 60000;
    this.recent.set(id, performance.now());
    return a;
  }

  say(actor, text, ms = 8000) {
    this.bubbles = this.bubbles.filter((b) => b.actor !== actor);
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    const lines = [];
    const per = 15;
    for (let i = 0; i < clean.length && lines.length < 3; i += per) lines.push(clean.slice(i, i + per));
    if (clean.length > per * 3) lines[2] = lines[2].slice(0, per - 1) + '…';
    this.bubbles.push({ actor, lines, life: ms / 1000, max: ms / 1000 });
    if (this.bubbles.length > 7) this.bubbles.shift();
  }

  handleEvents(fresh, initial) {
    if (!this.world) return;
    const now = performance.now();
    for (const ev of fresh) for (const p of eventPeople(ev)) this.recent.set(p.id, now);
    for (const ev of fresh) if (String(ev.event_type).startsWith('farm_')) this.notePlot(ev);
    this.syncPlots();
    if (initial) fresh = fresh.filter((e) => e.event_type !== 'system').slice(-2); // only replay the latest couple on first load
    fresh.forEach((ev, i) => setTimeout(() => this.playEvent(ev), i * 500));
  }

  playEvent(ev) {
    const p = ev.payload || {};
    const b = this.world.blocks[ev.block_id];
    if (!b) return;
    const people = eventPeople(ev).map((x) => this.ensureActor(x.id, x.nickname, state.residents.get(x.id)?.block || ev.block_id)).filter(Boolean);
    const coinImg = iconCanvas('coin');
    switch (ev.event_type) {
      case 'broadcast': {
        const a = people[0];
        if (a) { this.say(a, p.message); a.setEmote('bang', 1500); }
        break;
      }
      case 'trade': {
        const seller = p.seller || p.proposer, buyer = p.buyer || p.accepter;
        const A = seller && this.actors.get(seller.resident_id), B = buyer && this.actors.get(buyer.resident_id);
        const amount = p.price_coins ?? p.volume;
        if (A && B) {
          this.fx.fly(coinImg, B.x, B.y - 14, A.x, A.y - 14, { arc: 26, done: () => { this.fx.sparkle(A.x, A.y - 14, 8); } });
          this.fx.fly(iconCanvas('crate'), A.x, A.y - 14, B.x, B.y - 14, { arc: 18, dur: 1.1 });
          A.setEmote('coin', 2600); B.setEmote('coin', 2600);
        }
        const at = A || B;
        if (at && amount != null) this.fx.float(at.x, at.y - 28, `+${amount}`, { color: '#ffe07a', icon: 'coin' });
        break;
      }
      case 'transfer': {
        const A = this.actors.get(p.from_resident_id), B = this.actors.get(p.to_resident_id);
        if (A && B) this.fx.fly(iconCanvas((p.coins || 0) > 0 ? 'coin' : 'parcel'), A.x, A.y - 14, B.x, B.y - 14, { arc: 30, dur: 1.1, done: () => B.setEmote('heart', 2200) });
        if (B) this.fx.float(B.x, B.y - 28, truncate(transferSummary(p), 16), { color: '#e6d4ff', icon: 'parcel' });
        break;
      }
      case 'build': {
        const a = people[0];
        const x = a ? a.x : b.cx, y = a ? a.y : b.cy;
        this.fx.dust(x, y, 60, 30);
        this.fx.float(x, y - 30, `${p.building_name || '新建筑'} 落成！`, { color: '#bfeaff', icon: 'hammer', life: 4, big: true });
        if (a) a.setEmote('hammer', 4000);
        refreshOverviewSoon(800);
        break;
      }
      case 'road_repair': {
        const pair = eventRoad(ev);
        const gte = pair && this.world.gates.find((gt) => (gt.a === pair[0] && gt.b === pair[1]) || (gt.a === pair[1] && gt.b === pair[0]));
        const x = gte ? gte.px : b.cx, y = gte ? gte.py + 16 : b.cy;
        this.fx.dust(x, y, 90, 40);
        this.fx.float(x, y - 22, '修路完成 · 路费下降', { color: '#c6f5a8', icon: 'road', life: 4.5, big: true });
        for (const a of people) a.setEmote('hammer', 4000);
        refreshOverviewSoon(800);
        break;
      }
      case 'order': {
        const a = people[0];
        const x = a ? a.x : b.cx, y = a ? a.y : b.cy;
        this.fx.sparkle(x, y - 12, 18);
        this.fx.float(x, y - 30, p.reward_coins ? `订单完成 +${p.reward_coins}` : '订单交付', { color: '#ffe07a', icon: 'crate', life: 3.5 });
        if (a) a.setEmote('coin', 3000);
        break;
      }
      case 'farm_plant': {
        const a = people[0], plot = this.plots.get(p.plot_id);
        if (a) a.setEmote('leaf', 3500);
        const x = plot?.x ?? a?.x ?? b.cx, y = plot?.y ?? a?.y ?? b.cy;
        this.fx.dust(x, y, 22, 10);
        this.fx.float(x, y - 24, `种下 ${p.crop_name || '作物'}`, { color: '#c6f5a8', icon: 'sprout', life: 3.5 });
        break;
      }
      case 'farm_discover': {
        const a = people[0];
        const x = a ? a.x : b.cx, y = a ? a.y : b.cy;
        this.fx.sparkle(x, y - 12, 20, ['#c6f5a8', '#ffffff', '#8ad862']);
        this.fx.float(x, y - 30, `发现新种子：${p.crop_name || '未知作物'} ${p.batch_tag || ''}`, { color: '#d8ffc0', icon: 'sprout', life: 4.5, big: true });
        if (a) a.setEmote('bang', 2500);
        break;
      }
      case 'system':
        this.hooks.onSystem?.(ev);
        break;
      default: {
        // systems the town adds later still get a gentle acknowledgement on the map
        const a = people[0];
        const x = a ? a.x : b.cx, y = a ? a.y : b.cy;
        if (String(ev.event_type).startsWith('farm_')) {
          this.fx.sparkle(x, y - 12, 16, ['#ffe88c', '#ffffff', '#c6f5a8']);
          this.fx.float(x, y - 30, truncate(p.crop_name ? `${p.crop_name} 收获啦` : (p.message || '农事'), 18), { color: '#ffe88c', icon: 'sprout', life: 3.5 });
          if (a) a.setEmote('heart', 3000);
        } else if (a) a.setEmote('bang', 2000);
      }
    }
  }

  /* -------------------------------------------------------------- frame */

  darkness() {
    if (this.lightMode === 'day') return 0;
    if (this.lightMode === 'night') return 1;
    const d = new Date();
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 6.5 && h <= 17.5) return 0;
    if (h > 17.5 && h < 20) return (h - 17.5) / 2.5;
    if (h >= 5 && h < 6.5) return 1 - (h - 5) / 1.5;
    return 1;
  }

  frame(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.world) { this.drawLoading(); return; }
    this.update(dt, now);
    this.render(now);
  }

  drawLoading() {
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = SEA; g.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  update(dt, now) {
    if (this.follow) {
      const a = this.actors.get(this.follow);
      if (a) { this.tgt.x = a.x; this.tgt.y = a.y - 8; } else this.follow = null;
    }
    const k = 1 - Math.exp(-dt * 9);
    this.cam.x += (this.tgt.x - this.cam.x) * k;
    this.cam.y += (this.tgt.y - this.cam.y) * k;
    this.cam.zoom += (this.tgt.zoom - this.cam.zoom) * k;
    if (Math.abs(this.cam.zoom - this.tgt.zoom) < 0.002) this.cam.zoom = this.tgt.zoom;

    for (const a of this.actors.values()) a.update(dt);
    for (const [id, a] of this.actors) if (a.gone && a.alpha <= 0) { a.releaseSpot(); this.actors.delete(id); }
    this.fx.update(dt);
    for (const b of this.bubbles) b.life -= dt;
    this.bubbles = this.bubbles.filter((b) => b.life > 0 && this.actors.has(b.actor.id));

    this.smokeT -= dt;
    if (this.smokeT <= 0) {
      this.smokeT = 0.45;
      const [l, t] = this.screenToWorld(0, 0), [r, btm] = this.screenToWorld(this.cssW, this.cssH);
      for (const o of this.smokers) if (o.x > l - 30 && o.x < r + 30 && o.y > t && o.y < btm + 60) this.fx.smoke(o.x - o.spr.ax + o.spr.smoke.x, o.y - o.spr.ay + o.spr.smoke.y);
    }
    this.updateWhale(dt);
    this.sparkT -= dt;
    if (this.sparkT <= 0) {
      this.sparkT = 0.9;
      for (const p of this.plots.values()) if (p.x != null && this.plotStage(p) === 2 && Math.random() < 0.5) this.fx.sparkle(p.x + Math.random() * 14 - 7, p.y - 10, 3, ['#ffffff', '#ffe88c']);
    }

    const cb = blockIdAtPixel(this.world, this.cam.x, this.cam.y);
    const shown = this.cam.zoom >= 1.45 ? cb : null;
    if (shown !== this.centerBlock) { this.centerBlock = shown; this.hooks.onLocation?.(shown); }
  }

  whalePos(s) {
    const pad = 44, w = WORLD_W - pad * 2, h = WORLD_H - pad * 2, per = 2 * (w + h);
    let d = ((s % 1) + 1) % 1 * per;
    if (d < w) return [pad + d, pad, 1];
    d -= w; if (d < h) return [pad + w, pad + d, 0];
    d -= h; if (d < w) return [pad + w - d, pad + h, -1];
    d -= w; return [pad, pad + h - d, 0];
  }

  updateWhale(dt) {
    const w = this.whale;
    w.s += dt * 0.0042;
    w.timer -= dt;
    const [x, y, dirx] = this.whalePos(w.s);
    if (dirx) w.flip = dirx > 0;
    if (w.phase === 'surface') {
      w.spoutT -= dt;
      if (w.spoutT <= 0) { w.spoutT = 0.12; if (w.timer > 2.2) this.fx.spout(x + (w.flip ? 8 : -8), y - 12); }
    }
    if (w.timer <= 0) {
      if (w.phase === 'under') { w.phase = 'surface'; w.timer = 4.2; }
      else if (w.phase === 'surface') { w.phase = 'tail'; w.timer = 1.3; }
      else { w.phase = 'under'; w.timer = 7 + Math.random() * 9; }
    }
  }

  render(now) {
    const { ctx, dpr, world, bg: g } = this;
    const zoom = this.cam.zoom;
    const [cx, cy] = this.center();
    const left = this.cam.x - cx / zoom, top = this.cam.y - cy / zoom;
    const ox = Math.floor(left), oy = Math.floor(top);
    const bw = Math.ceil(this.cssW / zoom) + 2, bh = Math.ceil(this.cssH / zoom) + 2;
    if (this.buf.width < bw || this.buf.height < bh || this.buf.width > bw * 1.7 + 128 || this.buf.height > bh * 1.7 + 128) {
      this.buf.width = Math.ceil(bw / 64) * 64 + 64; this.buf.height = Math.ceil(bh / 64) * 64 + 64;
    }
    g.imageSmoothingEnabled = false;
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.fillStyle = SEA; g.fillRect(0, 0, bw, bh);
    g.drawImage(this.terrain[Math.floor(now / 700) % 2], -ox, -oy);

    // whale (drawn under everything else: it lives in the open sea)
    {
      const w = this.whale;
      const [wx, wy] = this.whalePos(w.s);
      const x = Math.round(wx - ox), y = Math.round(wy - oy);
      if (w.phase === 'under') {
        g.globalAlpha = 0.22; g.fillStyle = '#12305c';
        g.fillRect(x - 18, y - 4, 36, 8); g.fillRect(x - 14, y - 6, 28, 12);
        g.globalAlpha = 1;
      } else {
        const s = whaleSprite(w.phase === 'tail' ? 'tail' : 'back');
        const bob = Math.round(Math.sin(now / 420));
        g.save();
        if (w.flip) { g.translate(x + s.ax, y - s.ay + bob); g.scale(-1, 1); g.drawImage(s.img, 0, 0); }
        else g.drawImage(s.img, x - s.ax, y - s.ay + bob);
        g.restore();
        g.fillStyle = '#e3f5ff';
        g.fillRect(x - 22, y + 1, 12, 1); g.fillRect(x + 8, y + 2, 14, 1); g.fillRect(x - 8, y + 3, 10, 1);
      }
    }

    // entities, y-sorted
    const x0 = ox - 48, x1 = ox + bw + 48, y0 = oy - 8, y1 = oy + bh + 90;
    const list = [];
    for (const o of world.objects) {
      if (o.y < y0) continue;
      if (o.y > y1) break;
      if (o.x < x0 || o.x > x1) continue;
      list.push(o);
    }
    for (const p of this.plots.values()) if (p.x != null && p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1) list.push(p);
    for (const a of this.actors.values()) if (a.x > x0 && a.x < x1 && a.y > y0 && a.y < y1) list.push(a);
    list.sort((p, q) => p.y - q.y);
    for (const it of list) {
      if (it instanceof Actor) { it.draw(g, ox, oy, now); continue; }
      if (it.gx !== undefined) {
        const bed = bedSprite(), crop = cropSprite(it.code, this.plotStage(it));
        const px = Math.round(it.x - ox), py = Math.round(it.y - oy);
        g.drawImage(bed.img, px - bed.ax, py - bed.ay);
        g.drawImage(crop.img, px - crop.ax, py - crop.ay - 1);
        continue;
      }
      let s = it.spr, dy = 0;
      if (it.anim === 'fountain') s = sprite('fountain', Math.floor(now / 380) % 2);
      else if (it.anim === 'fire') s = sprite('campfire', Math.floor(now / 170) % 2);
      else if (it.anim === 'bob') dy = Math.round(Math.sin(now / 760 + it.x * 0.05));
      const dx = Math.round(it.x - s.ax - ox), dyy = Math.round(it.y - s.ay - oy) + dy;
      g.drawImage(s.img, dx, dyy);
      if (s.blink && Math.floor(now / 650) % 2 === 0) { g.fillStyle = '#ffb0a8'; g.fillRect(dx + s.blink.x - 2, dyy + s.blink.y - 2, 4, 4); }
    }
    this.fx.draw(g, ox, oy);

    // night
    const dark = this.darkness();
    if (dark > 0.01) {
      const mix = (a, b, t) => Math.round(a + (b - a) * t);
      const dusk = [255, 204, 168], night = [132, 144, 214];
      const t1 = clamp(dark / 0.4, 0, 1), t2 = clamp((dark - 0.4) / 0.6, 0, 1);
      const col = [0, 1, 2].map((i) => mix(mix(255, dusk[i], t1), night[i], t2));
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
      g.fillRect(0, 0, bw, bh);
      g.globalCompositeOperation = 'source-over';
      const glow = (x, y, r, rgb, a) => {
        const gr = g.createRadialGradient(x, y, 1, x, y, r);
        gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
      };
      for (const o of this.glowers) {
        if (o.x < x0 - 60 || o.x > x1 + 60 || o.y < y0 - 40 || o.y > y1 + 60) continue;
        const s = o.spr, bx = Math.round(o.x - s.ax - ox), by = Math.round(o.y - s.ay - oy);
        if (s.lights) { g.globalAlpha = dark; for (const L of s.lights) { g.fillStyle = L.c; g.fillRect(bx + L.x, by + L.y, L.w, L.h); } g.globalAlpha = 1; }
        g.globalCompositeOperation = 'lighter';
        if (s.lights) for (const L of s.lights) glow(bx + L.x + L.w / 2, by + L.y + L.h / 2, 13, '255,214,120', 0.32 * dark);
        if (s.glow) glow(bx + s.glow.x, by + s.glow.y, s.glow.r, s.glow.c || '255,220,130', 0.5 * dark);
        if (s.beacon) {
          const lx = bx + s.beacon.x, ly = by + s.beacon.y, ang = now / 1400;
          glow(lx, ly, 64, '255,240,170', 0.6 * dark);
          g.fillStyle = `rgba(255,244,190,${0.2 * dark})`;
          for (const a0 of [ang, ang + Math.PI]) {
            g.beginPath(); g.moveTo(lx, ly);
            g.lineTo(lx + Math.cos(a0 - 0.16) * 190, ly + Math.sin(a0 - 0.16) * 70);
            g.lineTo(lx + Math.cos(a0 + 0.16) * 190, ly + Math.sin(a0 + 0.16) * 70);
            g.closePath(); g.fill();
          }
        }
        g.globalCompositeOperation = 'source-over';
      }
      g.globalCompositeOperation = 'lighter';
      const me = this.myId && this.actors.get(this.myId);
      if (me) glow(Math.round(me.x - ox + 5), Math.round(me.y - oy - 8), 30, '255,214,110', 0.6 * dark);
      g.globalCompositeOperation = 'source-over';
    }

    // blit
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const scale = zoom * dpr;
    ctx.imageSmoothingEnabled = scale < 0.999;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.buf, 0, 0, bw, bh, Math.round((ox - left) * scale), Math.round((oy - top) * scale), bw * scale, bh * scale);

    // crisp screen-space overlays
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawOverlay(ctx, now, dark);
  }

  /* ------------------------------------------------------------ overlay */

  plate(ctx, x, y, text, { bg = '#f6e7c1', fg = '#4a2e19', border = '#3b2a1e', size = 12, alpha = 1, icon = null, sub = null, subColor = '#8a6a3f' } = {}) {
    ctx.font = `700 ${size}px ${FONT}`;
    const tw = ctx.measureText(text).width;
    let sw = 0;
    if (sub) { ctx.font = `600 ${size - 1}px ${FONT}`; sw = ctx.measureText(sub).width + 6; }
    const iw = icon ? size + 4 : 0;
    const w = Math.ceil(tw + sw + iw + 14), h = size + 9;
    const l = Math.round(x - w / 2), t = Math.round(y - h / 2);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(30,18,8,0.35)'; ctx.fillRect(l + 1, t + 3, w, h);
    ctx.fillStyle = border; ctx.fillRect(l - 2, t, w + 4, h); ctx.fillRect(l, t - 2, w, h + 4);
    ctx.fillStyle = bg; ctx.fillRect(l, t, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(l, t, w, 2);
    let tx = l + 7;
    if (icon) { ctx.imageSmoothingEnabled = false; ctx.drawImage(icon, tx - 1, t + (h - size) / 2, size, size); tx += iw; }
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = `700 ${size}px ${FONT}`; ctx.fillStyle = fg; ctx.fillText(text, tx, t + h / 2 + 0.5);
    if (sub) { ctx.font = `600 ${size - 1}px ${FONT}`; ctx.fillStyle = subColor; ctx.fillText(sub, tx + tw + 6, t + h / 2 + 0.5); }
    ctx.globalAlpha = 1;
    return { w, h };
  }

  drawOverlay(ctx, now, dark) {
    const zoom = this.cam.zoom, world = this.world;
    const counts = new Map();
    for (const b of state.overview?.blocks || []) counts.set(b.block_id, b.residents_count);

    // selected block brackets
    if (this.selectedBlock && world.blocks[this.selectedBlock]) {
      const b = world.blocks[this.selectedBlock];
      const [l, t] = this.worldToScreen(b.tx0 * TILE, b.ty0 * TILE);
      const w = BW * TILE * zoom, h = BH * TILE * zoom;
      const pulse = 2 + Math.sin(now / 300) * 2, len = Math.max(10, 22 * Math.min(1.5, zoom));
      for (const [col, lw] of [['rgba(40,24,12,0.85)', 5], ['#fff3c0', 2.5]]) {
        ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.lineJoin = 'miter';
        const L = l - pulse, T = t - pulse, Rr = l + w + pulse, B = t + h + pulse;
        ctx.beginPath();
        ctx.moveTo(L, T + len); ctx.lineTo(L, T); ctx.lineTo(L + len, T);
        ctx.moveTo(Rr - len, T); ctx.lineTo(Rr, T); ctx.lineTo(Rr, T + len);
        ctx.moveTo(Rr, B - len); ctx.lineTo(Rr, B); ctx.lineTo(Rr - len, B);
        ctx.moveTo(L + len, B); ctx.lineTo(L, B); ctx.lineTo(L, B - len);
        ctx.stroke();
      }
    }

    // toll chips at every gate
    if (zoom >= 0.5) {
      const size = clamp(Math.round(9 + zoom * 1.6), 10, 14);
      for (const gte of world.gates) {
        const [sx, sy] = this.worldToScreen(gte.px, gte.py);
        if (sx < -30 || sy < -30 || sx > this.cssW + 30 || sy > this.cssH + 30) continue;
        this.plate(ctx, sx, sy, String(gte.road.toll), { bg: TOLL_COL[tollTier(gte.road.toll)], fg: '#ffffff', size, border: '#2a1d14' });
      }
    }

    // block name plates (overview zooms)
    const plateAlpha = clamp((1.7 - zoom) / 0.35, 0, 1);
    const blockPx = BW * TILE * zoom;
    if (plateAlpha > 0.02 && blockPx >= 84) {
      const roomy = blockPx >= 150;
      const size = roomy ? clamp(Math.round(10 + zoom * 3.2), 11, 15) : 10;
      for (const b of Object.values(world.blocks)) {
        const [sx, sy] = this.worldToScreen(b.cx, b.ty0 * TILE + 46);
        if (sx < -80 || sy < -30 || sx > this.cssW + 80 || sy > this.cssH + 30) continue;
        const n = counts.get(b.id) || 0;
        const icon = b.specialty ? iconCanvas({ ORE: 'ore', WOOD: 'wood', SALT: 'salt', FRUIT: 'fruit' }[b.specialty]) : null;
        const special = b.kind === 'plaza' || b.kind === 'market' || b.kind === 'port';
        this.plate(ctx, sx, sy, b.name, { size, alpha: plateAlpha, icon: roomy ? icon : null, sub: roomy && n ? `${n}人` : null, bg: special ? '#ffe9a8' : '#f6e7c1' });
        if (b.overflow && roomy) this.plate(ctx, sx, sy + size + 14, `另有 ${b.overflow} 栋建筑`, { size: size - 2, alpha: plateAlpha * 0.9, bg: '#e9d3a1' });
      }
    }

    // floating texts
    for (const f of this.fx.floaters) {
      const [sx, sy] = this.worldToScreen(f.x, f.y);
      const a = clamp(f.life / 0.5, 0, 1) * clamp((f.max - f.life) / 0.15, 0, 1);
      const size = f.big ? 15 : 13;
      ctx.globalAlpha = a;
      ctx.font = `800 ${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(f.text).width;
      let tx = sx;
      if (f.icon) { ctx.imageSmoothingEnabled = false; ctx.drawImage(iconCanvas(f.icon), sx - tw / 2 - size - 2, sy - size / 2 - 1, size + 2, size + 2); tx += (size + 2) / 2; }
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(42,24,10,0.92)'; ctx.lineJoin = 'round';
      ctx.strokeText(f.text, tx, sy); ctx.fillStyle = f.color; ctx.fillText(f.text, tx, sy);
      ctx.globalAlpha = 1;
    }

    // name tags
    const showAll = zoom >= 2.4;
    const speaking = new Set(this.bubbles.map((b) => b.actor.id));
    for (const a of this.actors.values()) {
      if (a.alpha < 0.6) continue;
      const need = showAll || a.isMe || a.id === this.selectedActor || a.id === this.hoverActor || speaking.has(a.id);
      if (!need) continue;
      const [sx, sy] = this.worldToScreen(a.x, a.y);
      if (sx < -60 || sy < -40 || sx > this.cssW + 60 || sy > this.cssH + 60) continue;
      const hi = a.isMe || a.id === this.selectedActor;
      this.plate(ctx, sx, sy + 9 + zoom * 1.5, truncate(a.nickname, 12), {
        size: hi ? 12 : 11, bg: a.isMe ? '#ffd95a' : hi ? '#fff3c0' : 'rgba(42,26,14,0.82)', fg: hi ? '#3b2a1e' : '#fff6e2', border: hi ? '#3b2a1e' : 'rgba(20,12,6,0.9)',
      });
      if (a.isMe || a.id === this.selectedActor) {
        const top = sy - 24 * zoom - 8 + Math.sin(now / 220) * 3;
        ctx.fillStyle = '#3b2a1e'; ctx.beginPath(); ctx.moveTo(sx - 8, top - 9); ctx.lineTo(sx + 8, top - 9); ctx.lineTo(sx, top + 3); ctx.closePath(); ctx.fill();
        ctx.fillStyle = a.isMe ? '#ffd95a' : '#fff3c0'; ctx.beginPath(); ctx.moveTo(sx - 5, top - 7); ctx.lineTo(sx + 5, top - 7); ctx.lineTo(sx, top); ctx.closePath(); ctx.fill();
      }
    }

    // speech bubbles
    for (const b of this.bubbles) {
      const a = b.actor;
      const [sx, sy] = this.worldToScreen(a.x, a.y);
      if (sx < -150 || sy < -20 || sx > this.cssW + 150 || sy > this.cssH + 150) continue;
      const alpha = clamp(b.life / 0.4, 0, 1) * clamp((b.max - b.life) / 0.2, 0, 1);
      ctx.font = `600 12px ${FONT}`;
      const w = Math.ceil(Math.max(...b.lines.map((l) => ctx.measureText(l).width))) + 18, h = b.lines.length * 16 + 12;
      const l = clamp(Math.round(sx - w / 2), 6, this.cssW - this.insetRight - w - 6), t = Math.round(sy - 26 * zoom - h - 14);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(30,18,8,0.3)'; ctx.fillRect(l + 2, t + 4, w, h);
      ctx.fillStyle = '#3b2a1e'; ctx.fillRect(l - 2, t, w + 4, h); ctx.fillRect(l, t - 2, w, h + 4);
      ctx.fillStyle = '#fffaf0'; ctx.fillRect(l, t, w, h);
      const tailX = clamp(Math.round(sx), l + 10, l + w - 10);
      ctx.fillStyle = '#3b2a1e'; ctx.fillRect(tailX - 5, t + h + 2, 10, 2); ctx.fillRect(tailX - 3, t + h + 4, 6, 2); ctx.fillRect(tailX - 1, t + h + 6, 2, 2);
      ctx.fillStyle = '#fffaf0'; ctx.fillRect(tailX - 3, t + h, 6, 2); ctx.fillRect(tailX - 1, t + h + 2, 2, 2);
      ctx.fillStyle = '#4a2e19'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      b.lines.forEach((line, i) => ctx.fillText(line, l + 9, t + 14 + i * 16));
      ctx.globalAlpha = 1;
    }
  }
}
