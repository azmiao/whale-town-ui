// Turns the spectator overview (25 blocks + roads + buildings) into a tile world:
// ground tiles, placed props/buildings, a walk grid and per-block activity spots.
import { mulberry32, hashStr, hash2, noise2, clamp } from './util.js';
import { sprite, makeCanvas } from './sprites.js';

export const TILE = 16, BW = 20, BH = 15, MARGIN = 9, GRID = 5;
export const WT = GRID * BW + MARGIN * 2;
export const HT = GRID * BH + MARGIN * 2;
export const WORLD_W = WT * TILE, WORLD_H = HT * TILE;

export const T = {
  DEEP: 0, WATER: 1, SHALLOW: 2, PAN: 3, SAND: 4, SALT: 5, ROCK: 6,
  GRASS: 7, MEADOW: 8, FOREST: 9, COBBLE: 10, PSTONE: 11, PDIRT: 12, PROUGH: 13, PLANK: 14,
};
const isWater = (t) => t <= T.PAN;
const isGreen = (t) => t === T.GRASS || t === T.MEADOW || t === T.FOREST;
const isPaved = (t) => t >= T.COBBLE && t <= T.PROUGH;
const isBare = (t) => t === T.SAND || t === T.SALT || t === T.ROCK;

// Used when the API is unreachable so the island still renders.
const DEFAULT_BLOCKS = [
  ['极北深矿', 'ORE'], ['北境荒道', null], ['北港驿站', null], ['东北林道', null], ['极东巨林', 'WOOD'],
  ['西北商道', null], ['浅层矿区', 'ORE'], ['北郊果园', 'FRUIT'], ['浅层林区', 'WOOD'], ['东境商道', null],
  ['西部自由港', null], ['西新手街', null], ['鲸鲸广场', null], ['东新手街', null], ['东部自由港', null],
  ['西南商道', null], ['浅层盐场', 'SALT'], ['南新手街', null], ['内圈集市', null], ['东南商道', null],
  ['极南晶盐海', 'SALT'], ['南境荒道', null], ['南境丰产果园', 'FRUIT'], ['东南航道', null], ['远洋大港', null],
];

export function fallbackOverview() {
  const blocks = [], roads = [];
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    const [name, specialty] = DEFAULT_BLOCKS[y * GRID + x];
    blocks.push({ block_id: `${x},${y}`, x, y, name, specialty, description: '', residents_count: 0, residents: [], buildings: {}, occupied_grids: 0, event_count: 0, open_listings: 0 });
    const inner = (a, b) => a >= 1 && a <= 3 && b >= 1 && b <= 3;
    if (x < GRID - 1) roads.push({ road_id: `${x},${y}__${x + 1},${y}`, block_a: `${x},${y}`, block_b: `${x + 1},${y}`, toll: inner(x, y) && inner(x + 1, y) ? 10 : 40, total_crossings: 0 });
    if (y < GRID - 1) roads.push({ road_id: `${x},${y}__${x},${y + 1}`, block_a: `${x},${y}`, block_b: `${x},${y + 1}`, toll: inner(x, y) && inner(x, y + 1) ? 10 : 40, total_crossings: 0 });
  }
  return { town: { name: '鲸鲸小镇', grid_dim: 5 }, blocks, roads, summary: {}, top_batches: [] };
}

export function gridDimOf(overview) {
  const fromTown = Number(overview?.town?.grid_dim);
  if (Number.isInteger(fromTown) && fromTown >= 1 && fromTown <= 15) return fromTown;
  let m = 0;
  for (const b of overview?.blocks || []) m = Math.max(m, (b.x ?? 0) + 1, (b.y ?? 0) + 1);
  return m >= 1 ? m : GRID;
}

// Each block is further divided into an N×N grid of plots (`block_grid_dim`, 15 on the live town).
export function blockGridDimOf(overview) {
  const n = Number(overview?.town?.block_grid_dim);
  return Number.isInteger(n) && n >= 1 && n <= 64 ? n : 10;
}

// "A:3,0:9,9" / "3,0:9,9" -> { town, blockId, gx, gy }; "3,0" -> { blockId } (no plot).
export function parseGridId(str) {
  const s = String(str ?? '').trim().replace(/[，]/g, ',').replace(/[：]/g, ':').replace(/\s+/g, '');
  const m = /^(?:([A-Za-z]+):)?(\d{1,2}),(\d{1,2})(?::(\d{1,2}),(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const out = { town: m[1] ? m[1].toUpperCase() : null, blockId: `${Number(m[2])},${Number(m[3])}` };
  if (m[4] != null) { out.gx = Number(m[4]); out.gy = Number(m[5]); }
  return out;
}

// Centre of plot (gx, gy) inside a block, in world pixels.
export function subGridToWorld(world, blockId, gx, gy, dim) {
  const b = world?.blocks?.[blockId];
  if (!b) return null;
  const n = Math.max(1, dim || 10);
  const cx = clamp(gx, 0, n - 1), cy = clamp(gy, 0, n - 1);
  return { x: (b.tx0 + ((cx + 0.5) / n) * BW) * TILE, y: (b.ty0 + ((cy + 0.5) / n) * BH) * TILE, gx: cx, gy: cy, w: (BW / n) * TILE, h: (BH / n) * TILE };
}

export function subGridAtPixel(world, wx, wy, dim) {
  const id = blockIdAtPixel(world, wx, wy);
  if (!id) return null;
  const b = world.blocks[id], n = Math.max(1, dim || 10);
  const gx = clamp(Math.floor(((wx / TILE - b.tx0) / BW) * n), 0, n - 1);
  const gy = clamp(Math.floor(((wy / TILE - b.ty0) / BH) * n), 0, n - 1);
  return { blockId: id, gx, gy };
}

export function kindOf(block, grid = GRID) {
  const name = block.name || '';
  const outer = grid >= 5
    ? (block.x === 0 || block.y === 0 || block.x === grid - 1 || block.y === grid - 1)
    : /深|巨|晶盐海|丰产/.test(name);
  switch (block.specialty) {
    case 'ORE': return outer ? 'mineDeep' : 'mine';
    case 'WOOD': return outer ? 'forestDeep' : 'forest';
    case 'SALT': return outer ? 'saltSea' : 'salt';
    case 'FRUIT': return outer ? 'orchardRich' : 'orchard';
    default:
  }
  if (/广场/.test(name)) return 'plaza';
  if (/集市/.test(name)) return 'market';
  if (/大港|港口/.test(name)) return 'port';
  if (/驿站|自由港/.test(name)) return 'station';
  if (/新手街/.test(name)) return 'street';
  const mid = Math.floor(grid / 2);
  if (block.x === mid && block.y === mid) return 'plaza';
  return 'wild';
}

export const KIND_LABEL = {
  plaza: '中心广场', market: '集市', port: '远洋港口', station: '驿站', street: '新手街', wild: '荒野商道',
  mine: '浅层矿区', mineDeep: '深层矿脉', forest: '浅层林场', forestDeep: '原始巨林', salt: '盐田', saltSea: '晶盐海', orchard: '果园', orchardRich: '丰产果园',
};

export const TOLL_TIER_BY_KEY = { LOW: 0, MEDIUM: 1, HIGH: 2, UNKNOWN: -1 };
export const ACTIVITY_SCORE = { HIGH: 4, MEDIUM: 3, LOW: 2, QUIET: 1, WARMING_UP: 0 };

// Returns 0 (LOW/畅通), 1 (MEDIUM/繁忙), 2 (HIGH/拥堵), or -1 (UNKNOWN/预热中).
export function roadTier(road) {
  if (road == null) return 0;
  if (typeof road === 'number') return road <= 15 ? 0 : road <= 35 ? 1 : 2;
  if (typeof road === 'string') return TOLL_TIER_BY_KEY[road] ?? -1;
  if (road.toll != null && !Number.isNaN(Number(road.toll))) {
    const n = Number(road.toll);
    return n <= 15 ? 0 : n <= 35 ? 1 : 2;
  }
  if (road.toll_tier != null) return TOLL_TIER_BY_KEY[road.toll_tier] ?? -1;
  return -1;
}

export const tollTier = (tollOrRoad) => {
  const t = roadTier(tollOrRoad);
  return t < 0 ? 1 : t;
};

// A compact signature: when it changes the static world must be rebuilt.
export function worldSignature(overview) {
  const g = gridDimOf(overview);
  const b = overview.blocks.map((x) => `${x.block_id}:${x.name || ''}:${x.specialty || ''}:${Object.entries(x.buildings || {}).sort().map(([k, v]) => k[0] + k[1] + v).join('')}`).join('|');
  const r = overview.roads.map((x) => tollTier(x)).join('');
  const lm = (overview.top_landmarks || []).map((x) => x?.grid_id || '').join(',');
  return `${g}:${b}#${r}#${lm}`;
}

const BASE = {
  plaza: T.GRASS, market: T.GRASS, port: T.GRASS, station: T.GRASS, street: T.GRASS, wild: T.GRASS,
  mine: T.GRASS, mineDeep: T.ROCK, forest: T.FOREST, forestDeep: T.FOREST, salt: T.SAND, saltSea: T.SALT,
  orchard: T.MEADOW, orchardRich: T.MEADOW,
};

const RING_LOTS = [
  [6, 0], [11, 0], [6, 12], [11, 12], [3, 0], [14, 0], [3, 12], [14, 12],
  [0, 3], [17, 3], [0, 9], [17, 9], [0, 0], [17, 0], [0, 12], [17, 12],
];
const PORT_LOTS = [[6, 0], [3, 0], [0, 0], [0, 3], [3, 3], [6, 3], [0, 9], [3, 6], [0, 6], [6, 6]];
const BUILD_ORDER = ['LANDMARK', 'WORKSHOP', 'KITCHEN', 'TRADE_POST', 'WAREHOUSE', 'RELAY_BEACON'];

export function generateWorld(overview) {
  const grid = gridDimOf(overview);
  const wt = grid * BW + MARGIN * 2;
  const ht = grid * BH + MARGIN * 2;
  const width = wt * TILE, height = ht * TILE;
  const tiles = new Uint8Array(wt * ht);
  const occ = new Uint8Array(wt * ht);
  const road = new Uint8Array(wt * ht); // 0 none, else tier+1
  const objects = [];
  const blocks = {};
  const gates = [];
  const idx = (tx, ty) => ty * wt + tx;
  const inB = (tx, ty) => tx >= 0 && ty >= 0 && tx < wt && ty < ht;

  const RX0 = MARGIN, RY0 = MARGIN, RX1 = MARGIN + grid * BW - 1, RY1 = MARGIN + grid * BH - 1;

  for (const raw of overview.blocks) {
    const b = {
      id: raw.block_id, x: raw.x, y: raw.y, name: raw.name, specialty: raw.specialty, kind: kindOf(raw, grid),
      tx0: MARGIN + raw.x * BW, ty0: MARGIN + raw.y * BH,
      buildings: raw.buildings || {}, work: [], poi: [], walkables: [], roadTiles: [], overflow: 0, resNodes: [],
    };
    b.cx = (b.tx0 + 10) * TILE; b.cy = (b.ty0 + 8) * TILE;
    b.outer = b.x === 0 || b.y === 0 || b.x === grid - 1 || b.y === grid - 1;
    blocks[b.id] = b;
  }
  const blockAt = (bx, by) => blocks[`${bx},${by}`];
  const port = Object.values(blocks).find((b) => b.kind === 'port');
  const saltSea = Object.values(blocks).find((b) => b.kind === 'saltSea');

  /* ---- 1. land mask + base biome ------------------------------------ */
  for (let ty = 0; ty < ht; ty++) {
    for (let tx = 0; tx < wt; tx++) {
      const dOut = Math.max(RX0 - tx, tx - RX1, RY0 - ty, ty - RY1);
      const n = noise2(tx * 0.21, ty * 0.21, 7);
      let t;
      if (dOut > 0) {
        const shore = 0.9 + n * 3.1 + noise2(tx * 0.6, ty * 0.6, 8) * 0.9;
        t = dOut < shore ? T.SAND : dOut < shore + 2.2 + noise2(tx * 0.3, ty * 0.3, 9) * 1.6 ? T.WATER : T.DEEP;
      } else {
        const jx = tx + (noise2(tx * 0.33, ty * 0.33, 11) - 0.5) * 3.4;
        const jy = ty + (noise2(tx * 0.33 + 40, ty * 0.33 + 40, 12) - 0.5) * 3.4;
        const b = blockAt(clamp(Math.floor((jx - MARGIN) / BW), 0, grid - 1), clamp(Math.floor((jy - MARGIN) / BH), 0, grid - 1));
        t = b ? BASE[b.kind] : T.GRASS;
        if (b && b.kind === 'mine') t = noise2(tx * 0.28, ty * 0.28, 21) > 0.5 ? T.ROCK : T.GRASS;
        if (b && b.kind === 'salt') t = noise2(tx * 0.3, ty * 0.3, 22) > 0.52 ? T.SALT : T.SAND;
        if (b && b.kind === 'wild') {
          const m = noise2(tx * 0.25, ty * 0.25, 23 + b.x * 5 + b.y);
          const near = (k) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const o = blockAt(b.x + dx, b.y + dy); return o && k.includes(o.kind); });
          if (m > 0.62 && near(['forest', 'forestDeep'])) t = T.FOREST;
          else if (m > 0.64 && near(['mine', 'mineDeep'])) t = T.ROCK;
          else if (m > 0.62 && near(['salt', 'saltSea', 'port'])) t = T.SAND;
          else if (m < 0.3) t = T.MEADOW;
        }
        if (b && (b.kind === 'street' || b.kind === 'station') && noise2(tx * 0.3, ty * 0.3, 29) > 0.7) t = T.MEADOW;
        if (dOut > -2.6 * noise2(tx * 0.27, ty * 0.27, 31) + 0.4 && t !== T.ROCK && t !== T.SALT) t = T.SAND;
      }
      // carved bays
      if (port && tx >= port.tx0 && ty >= port.ty0 && (tx - port.tx0 >= 16 || ty - port.ty0 >= 12)) t = T.WATER;
      if (saltSea) {
        const lx = tx - saltSea.tx0, ly = ty - saltSea.ty0;
        const e = ((lx + 2) / 10.5) ** 2 + ((16 - ly) / 8.2) ** 2;
        if (lx < 12 && ly > 5 && e < 1 + (n - 0.5) * 0.35) t = T.SHALLOW;
        else if (lx < 14 && ly > 3 && e < 1.5 && !isWater(t)) t = T.SALT;
      }
      tiles[idx(tx, ty)] = t;
    }
  }

  /* ---- 2. per-block ground features ---------------------------------- */
  const fillL = (b, lx, ly, w, h, t) => {
    for (let y = ly; y < ly + h; y++) for (let x = lx; x < lx + w; x++) if (inB(b.tx0 + x, b.ty0 + y)) tiles[idx(b.tx0 + x, b.ty0 + y)] = t;
  };
  for (const b of Object.values(blocks)) {
    if (b.kind === 'plaza' || b.kind === 'market') fillL(b, 3, 3, 14, 9, T.COBBLE);
    if (b.kind === 'port') {
      fillL(b, 12, 0, 4, 12, T.COBBLE); fillL(b, 3, 9, 13, 3, T.COBBLE);
      fillL(b, 16, 7, 6, 2, T.PLANK); fillL(b, 9, 12, 2, 4, T.PLANK);
      fillL(b, 17, 12, 3, 3, T.ROCK); fillL(b, 16, 13, 1, 1, T.ROCK);
    }
    if (b.kind === 'salt') for (const [px, py] of [[2, 2], [13, 2], [2, 10], [13, 10]]) fillL(b, px, py, 5, 3, T.PAN);
    if (b.kind === 'mineDeep') { /* all rock already */ }
    if (b.kind === 'station') {
      // free ports on the island edge get a small jetty
      if (b.x === 0) fillL(b, -6, 7, 6, 2, T.PLANK);
      if (b.x === grid - 1) fillL(b, BW, 7, 6, 2, T.PLANK);
      if (b.y === 0) fillL(b, 9, -6, 2, 6, T.PLANK);
      if (b.y === grid - 1) fillL(b, 9, BH, 2, 6, T.PLANK);
    }
  }

  /* ---- 3. roads ------------------------------------------------------- */
  const ROAD_T = [T.PSTONE, T.PDIRT, T.PROUGH];
  const paint = (tx, ty, tier) => {
    if (!inB(tx, ty)) return;
    const i = idx(tx, ty);
    if (road[i] && road[i] - 1 <= tier) return; // keep the better surface at crossings
    road[i] = tier + 1;
    if (tiles[i] !== T.PLANK) tiles[i] = ROAD_T[tier];
  };
  for (const r of overview.roads) {
    const a = blocks[r.block_a], b = blocks[r.block_b];
    if (!a || !b) continue;
    const tier = tollTier(r);
    const [p, q] = a.x + a.y <= b.x + b.y ? [a, b] : [b, a];
    if (p.y === q.y) {
      for (let tx = p.tx0 + 9; tx <= q.tx0 + 10; tx++) { paint(tx, p.ty0 + 7, tier); paint(tx, p.ty0 + 8, tier); }
      gates.push({ road: r, a: p.id, b: q.id, x: (q.tx0) * TILE, y: (p.ty0 + 7) * TILE - 6, tx: q.tx0, ty: p.ty0 + 6, horizontal: true });
    } else {
      for (let ty = p.ty0 + 7; ty <= q.ty0 + 8; ty++) { paint(p.tx0 + 9, ty, tier); paint(p.tx0 + 10, ty, tier); }
      gates.push({ road: r, a: p.id, b: q.id, x: (p.tx0 + 11) * TILE + 8, y: (q.ty0) * TILE, tx: p.tx0 + 11, ty: q.ty0, horizontal: false });
    }
  }
  // stub roads so jetties and the harbour connect to the crossing
  for (const b of Object.values(blocks)) {
    if (b.kind === 'station') {
      if (b.x === 0) for (let lx = 0; lx <= 9; lx++) { paint(b.tx0 + lx, b.ty0 + 7, 1); paint(b.tx0 + lx, b.ty0 + 8, 1); }
      if (b.x === grid - 1) for (let lx = 10; lx < BW; lx++) { paint(b.tx0 + lx, b.ty0 + 7, 1); paint(b.tx0 + lx, b.ty0 + 8, 1); }
      if (b.y === 0) for (let ly = 0; ly <= 7; ly++) { paint(b.tx0 + 9, b.ty0 + ly, 1); paint(b.tx0 + 10, b.ty0 + ly, 1); }
      if (b.y === grid - 1) for (let ly = 8; ly < BH; ly++) { paint(b.tx0 + 9, b.ty0 + ly, 1); paint(b.tx0 + 10, b.ty0 + ly, 1); }
    }
    if (b.kind === 'port') {
      for (let lx = 10; lx <= 15; lx++) { paint(b.tx0 + lx, b.ty0 + 7, 0); paint(b.tx0 + lx, b.ty0 + 8, 0); }
      for (let ly = 8; ly <= 11; ly++) { paint(b.tx0 + 9, b.ty0 + ly, 0); paint(b.tx0 + 10, b.ty0 + ly, 0); }
    }
  }

  for (const b of Object.values(blocks)) {
    if (b.kind !== 'plaza' && b.kind !== 'market') continue;
    for (let ly = 3; ly < 12; ly++) for (let lx = 3; lx < 17; lx++) {
      const i = idx(b.tx0 + lx, b.ty0 + ly);
      if (road[i]) tiles[i] = T.PSTONE;
    }
  }

  /* ---- 4. objects ----------------------------------------------------- */
  const landOK = (tx, ty) => inB(tx, ty) && !isWater(tiles[idx(tx, ty)]) && tiles[idx(tx, ty)] !== T.PLANK;
  const free = (tx, ty, w = 1, h = 1, allowRoad = false) => {
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) {
      if (!landOK(x, y) || occ[idx(x, y)]) return false;
      if (!allowRoad && road[idx(x, y)]) return false;
    }
    return true;
  };
  const put = (b, name, variant, tx, ty, w = 1, h = 1, extra = {}) => {
    const s = sprite(name, variant);
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (inB(x, y)) occ[idx(x, y)] = 1;
    const o = { name, variant, spr: s, x: (tx + w / 2) * TILE + (extra.dx || 0), y: (ty + h) * TILE - 2 + (extra.dy || 0), tx, ty, w, h, bid: b.id, ...extra };
    objects.push(o);
    if (extra.res) b.resNodes.push(o);
    if (extra.poi) b.poi.push({ tx: tx + Math.floor(w / 2), ty: ty + h });
    return o;
  };
  // local-coordinate helpers
  const putL = (b, name, variant, lx, ly, w = 1, h = 1, extra = {}) => put(b, name, variant, b.tx0 + lx, b.ty0 + ly, w, h, extra);
  const tryL = (b, name, variant, lx, ly, w = 1, h = 1, extra = {}) => (free(b.tx0 + lx, b.ty0 + ly, w, h) ? putL(b, name, variant, lx, ly, w, h, extra) : null);
  const decor = (b, name, variant, px, py, extra = {}) => { // free-floating, no footprint
    const o = { name, variant, spr: sprite(name, variant), x: b.tx0 * TILE + px, y: b.ty0 * TILE + py, tx: -1, ty: -1, w: 0, h: 0, bid: b.id, ...extra };
    objects.push(o); return o;
  };
  const nearRoad = (tx, ty, d) => {
    for (let y = ty - d; y <= ty + d; y++) for (let x = tx - d; x <= tx + d; x++) if (inB(x, y) && road[idx(x, y)]) return true;
    return false;
  };
  const crowded = (tx, ty, gap) => {
    for (let y = ty - gap; y <= ty + gap; y++) for (let x = tx - gap; x <= tx + gap; x++) if (inB(x, y) && occ[idx(x, y)]) return true;
    return false;
  };
  const scatter = (b, rand, count, choose, { shoulder = 1, gap = 1, region = null, only = null, extra = {} } = {}) => {
    let placed = 0;
    for (let i = 0; i < count * 14 && placed < count; i++) {
      const lx = region ? region[0] + Math.floor(rand() * region[2]) : Math.floor(rand() * BW);
      const ly = region ? region[1] + Math.floor(rand() * region[3]) : Math.floor(rand() * BH);
      const tx = b.tx0 + lx, ty = b.ty0 + ly;
      if (!free(tx, ty) || nearRoad(tx, ty, shoulder) || crowded(tx, ty, gap)) continue;
      const t = tiles[idx(tx, ty)];
      if (only && !only(t)) continue;
      if (isPaved(t)) continue;
      const [name, variant, ex] = choose(rand);
      put(b, name, variant, tx, ty, 1, 1, { dx: Math.floor(rand() * 5) - 2, ...extra, ...(ex || {}) });
      placed++;
    }
    return placed;
  };

  // Top landmarks (public, with their real plot) are drawn as close to that plot as the layout allows.
  const gdim = blockGridDimOf(overview);
  const topLm = new Map(); // block id -> [{ grid, tx, ty, placed }] in art-value order
  for (const lm of overview.top_landmarks || []) {
    const g = parseGridId(lm?.grid_id);
    const bid = lm?.block_id || g?.blockId;
    if (!bid || !blocks[bid] || !lm.grid_id) continue;
    if (!topLm.has(bid)) topLm.set(bid, []);
    // target in block-local tiles (centre of the plot); null when the id has no plot part
    const t = g && g.gx != null ? [((g.gx + 0.5) / gdim) * BW, ((g.gy + 0.5) / gdim) * BH] : null;
    topLm.get(bid).push({ grid: lm.grid_id, t, placed: false });
  }
  const dist2 = (t, cx, cy) => (t ? (cx - t[0]) ** 2 + (cy - t[1]) ** 2 : 0);

  const placeBuildings = (b, lotsIn) => {
    const lots = lotsIn.slice();
    const tops = (topLm.get(b.id) || []).slice();
    const list = [];
    for (const type of BUILD_ORDER) for (let i = 0; i < (b.buildings[type] || 0); i++) list.push(type);
    for (const [type, n] of Object.entries(b.buildings)) if (!BUILD_ORDER.includes(type)) for (let i = 0; i < n; i++) list.push('WAREHOUSE');
    let used = 0;
    for (const type of list) {
      const lm = type === 'LANDMARK' ? tops.shift() : null;
      if (lm?.t) { // bring the free lot nearest to the landmark's real plot to the front
        let best = -1, bd = Infinity;
        for (let i = used; i < lots.length; i++) {
          const [lx, ly] = lots[i];
          if (!free(b.tx0 + lx, b.ty0 + ly + 1, 3, 2, true)) continue;
          const d = dist2(lm.t, lx + 1.5, ly + 2);
          if (d < bd) { bd = d; best = i; }
        }
        if (best > used) [lots[used], lots[best]] = [lots[best], lots[used]];
      }
      while (used < lots.length && !free(b.tx0 + lots[used][0], b.ty0 + lots[used][1] + 1, 3, 2, true)) used++;
      if (used >= lots.length) { b.overflow++; continue; }
      const [lx, ly] = lots[used++];
      if (type === 'RELAY_BEACON') putL(b, type, 0, lx + 1, ly + 2, 1, 1, { building: type, poi: true });
      else if (type === 'TRADE_POST') putL(b, type, 0, lx, ly + 2, 3, 1, { building: type, poi: true });
      else {
        putL(b, type, 0, lx, ly + 1, 3, 2, { building: type, poi: true, ...(lm ? { landmark: lm.grid } : {}) });
        if (lm) lm.placed = true;
      }
    }
    return lots.slice(used);
  };

  // Blocks whose layout has no building lots (orchards, forests…) still show their top landmarks.
  const placeTopLandmarks = () => {
    for (const [bid, list] of topLm) {
      const b = blocks[bid];
      for (const lm of list) {
        if (lm.placed) continue;
        let best = null, bd = Infinity;
        for (let ly = 1; ly <= BH - 3; ly++) for (let lx = 1; lx <= BW - 4; lx++) {
          if (!free(b.tx0 + lx, b.ty0 + ly, 3, 2, false)) continue;
          const d = lm.t ? dist2(lm.t, lx + 1.5, ly + 1) : (lx - 8) ** 2 + (ly - 6) ** 2;
          if (d < bd) { bd = d; best = [lx, ly]; }
        }
        if (best) { putL(b, 'LANDMARK', 0, best[0], best[1], 3, 2, { building: 'LANDMARK', poi: true, landmark: lm.grid }); lm.placed = true; }
      }
    }
  };

  const anyTree = (rand) => (rand() < 0.62 ? ['oak', Math.floor(rand() * 6)] : ['pine', Math.floor(rand() * 6)]);

  for (const b of Object.values(blocks)) {
    const rand = mulberry32(hashStr(`blk:${b.id}`));
    switch (b.kind) {
      case 'plaza': {
        putL(b, 'fountain', 0, 8, 5, 4, 3, { anim: 'fountain', poi: false });
        for (const [lx, ly] of [[7, 6], [12, 6], [7, 9], [12, 9], [9, 9], [10, 4]]) b.poi.push({ tx: b.tx0 + lx, ty: b.ty0 + ly });
        putL(b, 'lockers', 0, 4, 3, 2, 1, { poi: true, label: '储物柜' });
        putL(b, 'board', 0, 13, 3, 2, 1, { poi: true, label: '告示板' });
        for (const [lx, ly] of [[3, 5], [16, 5], [3, 10], [16, 10], [8, 3], [11, 11]]) tryL(b, 'lamp', 0, lx, ly);
        tryL(b, 'bench', 0, 5, 11, 2, 1, { poi: true }); tryL(b, 'bench', 0, 13, 11, 2, 1, { poi: true });
        tryL(b, 'barrel', 0, 6, 3); tryL(b, 'crates', 0, 15, 4, 1, 1);
        const rest = placeBuildings(b, RING_LOTS);
        for (const [lx, ly] of rest) {
          if (rand() < 0.75) tryL(b, rand() < 0.5 ? 'oak' : 'pine', Math.floor(rand() * 6), lx + 1, ly + 1);
          if (rand() < 0.6) tryL(b, 'bush', Math.floor(rand() * 3), lx + (rand() < 0.5 ? 0 : 2), ly + 2);
        }
        break;
      }
      case 'market': {
        let v = 0;
        for (const [lx, ly] of [[4, 3], [7, 3], [11, 3], [14, 3], [4, 10], [14, 10]]) tryL(b, 'stall', v++, lx, ly, 2, 2, { poi: true });
        tryL(b, 'well', 0, 12, 10, 1, 1); tryL(b, 'crates', 0, 7, 10, 1, 1); tryL(b, 'barrel', 0, 6, 11); tryL(b, 'barrel', 0, 16, 5);
        for (const [lx, ly] of [[3, 6], [16, 6], [3, 9], [16, 9]]) tryL(b, 'lamp', 0, lx, ly);
        tryL(b, 'handcart', 0, 12, 5, 1, 1); tryL(b, 'board', 0, 5, 6, 2, 1, { poi: true });
        const rest = placeBuildings(b, RING_LOTS);
        for (const [lx, ly] of rest) {
          if (rand() < 0.7) tryL(b, rand() < 0.6 ? 'oak' : 'pine', Math.floor(rand() * 6), lx + 1, ly + 1);
          if (rand() < 0.5) tryL(b, 'bush', Math.floor(rand() * 3), lx, ly + 2);
        }
        break;
      }
      case 'port': {
        decor(b, 'ship', 0, 18.4 * TILE, 6.6 * TILE, { anim: 'bob' });
        decor(b, 'boat', 1, 12.6 * TILE, 13.6 * TILE, { anim: 'bob' });
        decor(b, 'boat', 0, 7.2 * TILE, 13.2 * TILE, { anim: 'bob' });
        putL(b, 'lighthouse', 0, 18, 13, 1, 1, { label: '灯塔' });
        for (const [lx, ly, n] of [[13, 4, 'crates'], [14, 5, 'barrel'], [13, 10, 'crates'], [15, 10, 'barrel'], [12, 6, 'crate'], [14, 2, 'crates'], [7, 10, 'anchor'], [5, 11, 'barrel']]) tryL(b, n, 0, lx, ly);
        for (const [lx, ly] of [[12, 9], [15, 6], [11, 11], [12, 1]]) tryL(b, 'lamp', 0, lx, ly);
        tryL(b, 'handcart', 0, 12, 3, 1, 1);
        b.poi.push({ tx: b.tx0 + 17, ty: b.ty0 + 7 }, { tx: b.tx0 + 9, ty: b.ty0 + 13 }, { tx: b.tx0 + 14, ty: b.ty0 + 8 });
        const rest = placeBuildings(b, PORT_LOTS);
        for (const [lx, ly] of rest) if (rand() < 0.6) tryL(b, rand() < 0.5 ? 'oak' : 'bush', Math.floor(rand() * 4), lx + 1, ly + 1);
        break;
      }
      case 'mine': case 'mineDeep': {
        const deep = b.kind === 'mineDeep';
        if (deep) {
          putL(b, 'mine', 0, 3, 1, 4, 3, { poi: true, label: '矿洞' });
          for (const [lx, ly] of [[0, 0], [1, 3], [14, 0], [17, 1], [0, 10], [16, 11], [12, 12]]) tryL(b, 'rockBig', Math.floor(rand() * 3), lx, ly, 2, 1);
          tryL(b, 'cart', 0, 6, 5, 1, 1); tryL(b, 'cart', 0, 12, 9, 1, 1);
          tryL(b, 'lamp', 0, 8, 5); tryL(b, 'lamp', 0, 11, 10);
        } else {
          putL(b, 'shaft', 0, 4, 3, 2, 2, { poi: true, label: '矿井' });
          tryL(b, 'cart', 0, 7, 5, 1, 1);
          for (const [lx, ly] of [[14, 2], [1, 11]]) tryL(b, 'rockBig', Math.floor(rand() * 3), lx, ly, 2, 1);
        }
        scatter(b, rand, deep ? 18 : 11, (r) => ['oreRock', Math.floor(r() * 6)], { gap: 1, extra: { res: 'ORE' } });
        scatter(b, rand, deep ? 8 : 5, (r) => ['rock', Math.floor(r() * 3)], { gap: 0 });
        scatter(b, rand, deep ? 5 : 9, (r) => ['pine', Math.floor(r() * 6)], { gap: 1, only: (t) => deep || isGreen(t) });
        if (!deep) scatter(b, rand, 5, (r) => ['bush', Math.floor(r() * 3)], { gap: 0, only: isGreen });
        break;
      }
      case 'forest': case 'forestDeep': {
        const deep = b.kind === 'forestDeep';
        if (deep) scatter(b, rand, 9, (r) => ['oakBig', Math.floor(r() * 3), { res: 'WOOD' }], { gap: 2, shoulder: 2 });
        else tryL(b, 'cottage', 2, 13, 2, 3, 2, { poi: true, label: '伐木小屋' });
        scatter(b, rand, deep ? 26 : 34, (r) => [...anyTree(r), { res: 'WOOD' }], { gap: 1 });
        scatter(b, rand, 6, () => ['stump', 0], { gap: 0 });
        scatter(b, rand, 3, () => ['logs', 0], { gap: 1, shoulder: 0 });
        scatter(b, rand, 6, (r) => ['bush', Math.floor(r() * 3)], { gap: 0 });
        break;
      }
      case 'salt': {
        tryL(b, 'hut', 0, 6, 4, 2, 2, { poi: true, label: '盐工棚' });
        for (const [lx, ly] of [[7, 3], [1, 5], [12, 5], [18, 3], [7, 11], [1, 13], [12, 13], [18, 11], [4, 5], [15, 13], [8, 13], [16, 5]]) tryL(b, 'saltpile', 0, lx, ly, 1, 1, { res: 'SALT' });
        tryL(b, 'rake', 0, 11, 3); tryL(b, 'crates', 0, 12, 6, 1, 1); tryL(b, 'barrel', 0, 6, 10);
        scatter(b, rand, 4, (r) => ['bush', Math.floor(r() * 3)], { gap: 1 });
        scatter(b, rand, 3, (r) => ['rock', Math.floor(r() * 3)], { gap: 1 });
        break;
      }
      case 'saltSea': {
        scatter(b, rand, 12, (r) => ['crystal', Math.floor(r() * 2), { res: 'SALT' }], { gap: 1, only: (t) => t === T.SALT });
        scatter(b, rand, 9, () => ['saltpile', 0, { res: 'SALT' }], { gap: 1, only: (t) => t === T.SALT });
        for (const [px, py] of [[2.2, 11.5], [4.8, 13.2], [1.2, 14.0], [6.4, 12.1], [3.4, 9.6]]) decor(b, 'crystal', Math.floor(rand() * 2), px * TILE, py * TILE);
        tryL(b, 'hut', 0, 13, 3, 2, 2, { poi: true, label: '盐工棚' });
        tryL(b, 'crates', 0, 12, 10, 1, 1); tryL(b, 'rake', 0, 16, 5);
        scatter(b, rand, 4, (r) => ['rock', Math.floor(r() * 3)], { gap: 1 });
        break;
      }
      case 'orchard': case 'orchardRich': {
        const rich = b.kind === 'orchardRich';
        tryL(b, 'barn', 0, 14, 11, 3, 2, { poi: true, label: rich ? '大果仓' : '果仓' });
        const cols = rich ? [1, 3, 5, 7, 12, 14, 16, 18] : [1, 4, 7, 12, 15, 18];
        const rows = [2, 5, 11, 13];
        let v = 0;
        for (const ly of rows) for (const lx of cols) {
          tryL(b, rich ? 'fruitTreeRich' : 'fruitTree', (v++) + (rich ? 0 : b.x), lx, ly, 1, 1, { res: 'FRUIT', dx: Math.floor(rand() * 3) - 1 });
        }
        for (const [lx, ly] of [[2, 3], [8, 5], [13, 3], [5, 12], [16, 6], [8, 11]]) tryL(b, 'basket', Math.floor(rand() * 4), lx, ly);
        tryL(b, 'scarecrow', 0, 6, 9); tryL(b, 'hay', 0, 12, 12); tryL(b, 'hay', 0, 13, 13);
        if (rich) { tryL(b, 'handcart', 0, 12, 9, 1, 1); tryL(b, 'well', 0, 6, 6, 1, 1); }
        for (let lx = 1; lx < 8; lx += 1) tryL(b, 'fenceH', 0, lx, 0);
        for (let lx = 12; lx < 19; lx += 1) tryL(b, 'fenceH', 0, lx, 0);
        break;
      }
      case 'station': {
        tryL(b, 'inn', 0, 12, 3, 4, 3, { poi: true, label: '驿站' });
        tryL(b, 'well', 0, 6, 10, 1, 1); tryL(b, 'campfire', 0, 4, 11, 1, 1, { anim: 'fire' }); tryL(b, 'tent', 0, 2, 9, 2, 1);
        tryL(b, 'handcart', 0, 6, 5, 1, 1); tryL(b, 'crates', 0, 16, 10, 1, 1); tryL(b, 'barrel', 0, 17, 6); tryL(b, 'sign', 0, 11, 6);
        tryL(b, 'lamp', 0, 8, 6); tryL(b, 'lamp', 0, 11, 9); tryL(b, 'bench', 0, 13, 10, 2, 1, { poi: true });
        b.poi.push({ tx: b.tx0 + 4, ty: b.ty0 + 12 }, { tx: b.tx0 + 5, ty: b.ty0 + 11 });
        if (b.x === 0) decor(b, 'boat', 0, -5.4 * TILE, 6.8 * TILE, { anim: 'bob' });
        if (b.x === grid - 1) decor(b, 'boat', 1, (BW + 5.2) * TILE, 6.8 * TILE, { anim: 'bob' });
        if (b.y === 0) decor(b, 'boat', 1, 11.9 * TILE, -4.2 * TILE, { anim: 'bob' });
        if (b.y === grid - 1) decor(b, 'boat', 0, 11.9 * TILE, (BH + 4.8) * TILE, { anim: 'bob' });
        scatter(b, rand, 9, anyTree, { gap: 1 });
        scatter(b, rand, 5, (r) => ['bush', Math.floor(r() * 3)], { gap: 0 });
        break;
      }
      case 'street': {
        let v = b.x + b.y * 2;
        for (const [lx, ly] of [[3, 3], [13, 3], [3, 11], [14, 11]]) tryL(b, 'cottage', v++, lx, ly, 3, 2, { poi: true });
        for (const [lx, ly] of [[8, 4], [11, 11], [5, 6], [14, 9]]) tryL(b, 'lamp', 0, lx, ly);
        for (const [lx, ly] of [[2, 6], [3, 6], [16, 6], [17, 6], [1, 14], [2, 14]]) tryL(b, 'fenceH', 0, lx, ly);
        tryL(b, 'bench', 0, 12, 6, 2, 1, { poi: true }); tryL(b, 'well', 0, 7, 11, 1, 1); tryL(b, 'sign', 0, 11, 6);
        scatter(b, rand, 8, anyTree, { gap: 1 });
        scatter(b, rand, 7, (r) => ['bush', Math.floor(r() * 3)], { gap: 0 });
        break;
      }
      default: { // wild
        tryL(b, 'milestone', 0, 11, 6);
        if (rand() < 0.5) { tryL(b, 'tent', 0, 13, 10, 2, 1); tryL(b, 'campfire', 0, 12, 11, 1, 1, { anim: 'fire' }); b.poi.push({ tx: b.tx0 + 12, ty: b.ty0 + 12 }); }
        else { tryL(b, 'handcart', 0, 12, 10, 1, 1); tryL(b, 'crates', 0, 13, 11, 1, 1); }
        scatter(b, rand, 11 + Math.floor(rand() * 6), anyTree, { gap: 1 });
        scatter(b, rand, 8, (r) => ['bush', Math.floor(r() * 3)], { gap: 0 });
        scatter(b, rand, 5, (r) => (r() < 0.25 ? ['rockBig', Math.floor(r() * 3)] : ['rock', Math.floor(r() * 3)]), { gap: 0 });
        break;
      }
    }
  }

  // toll gates: a signpost on the shoulder where two blocks meet
  for (const gte of gates) {
    const b = blocks[gte.b];
    if (free(gte.tx, gte.ty, 1, 1, false)) put(b, 'sign', 0, gte.tx, gte.ty, 1, 1, { gate: gte });
    gte.px = (gte.tx + 0.5) * TILE; gte.py = gte.ty * TILE - 6;
  }

  placeTopLandmarks();

  /* ---- 5. walk grid + spots ------------------------------------------ */
  const walk = new Uint8Array(wt * ht);
  for (let ty = 0; ty < ht; ty++) for (let tx = 0; tx < wt; tx++) {
    const t = tiles[idx(tx, ty)];
    walk[idx(tx, ty)] = !occ[idx(tx, ty)] && (!isWater(t)) ? 1 : 0;
  }
  const canWalk = (tx, ty) => inB(tx, ty) && walk[idx(tx, ty)] === 1;
  for (const b of Object.values(blocks)) {
    for (let ly = 0; ly < BH; ly++) for (let lx = 0; lx < BW; lx++) {
      const tx = b.tx0 + lx, ty = b.ty0 + ly;
      if (!canWalk(tx, ty)) continue;
      b.walkables.push([tx, ty]);
      if (road[idx(tx, ty)]) b.roadTiles.push([tx, ty]);
    }
    for (const o of b.resNodes) {
      const opts = [[o.tx - 1, o.ty, 2], [o.tx + o.w, o.ty, 1], [o.tx, o.ty + 1, 3], [o.tx - 1, o.ty + 1, 2]];
      for (const [tx, ty, face] of opts) if (canWalk(tx, ty)) { b.work.push({ tx, ty, face, res: o.res, node: o }); break; }
    }
    b.poi = b.poi.filter((p) => canWalk(p.tx, p.ty));
    if (!b.walkables.length) b.walkables.push([b.tx0 + 9, b.ty0 + 7]);
  }

  objects.sort((a, b2) => a.y - b2.y);
  return { tiles, occ, road, walk, objects, blocks, gates, canWalk, idx, grid, wt, ht, width, height, signature: worldSignature(overview) };
}

/* ====================================================================== */
/*  Terrain baking                                                         */
/* ====================================================================== */

const COL = {
  [T.DEEP]: ['#2b72b8', '#3783c9', '#255fa0'],
  [T.WATER]: ['#3f97d6', '#6cb9ea', '#3384c4'],
  [T.SHALLOW]: ['#8ed5ea', '#c9f0f8', '#72c2dc'],
  [T.PAN]: ['#aee2ee', '#f2fbfc', '#8fcfe0'],
  [T.SAND]: ['#ecd9a0', '#f6e8bb', '#d9c283'],
  [T.SALT]: ['#f1f3ee', '#ffffff', '#d5dedd'],
  [T.ROCK]: ['#a99c88', '#bfb29c', '#8f826c'],
  [T.GRASS]: ['#6cbf48', '#8ad45e', '#57a83a'],
  [T.MEADOW]: ['#80cc54', '#9fde70', '#69b844'],
  [T.FOREST]: ['#4f9f40', '#66b450', '#3f8835'],
  [T.COBBLE]: ['#cdbb9f', '#dfd0b6', '#a8957a'],
  [T.PSTONE]: ['#dccfb6', '#ebe1cc', '#b8a78c'],
  [T.PDIRT]: ['#d6ad70', '#e4c188', '#bd9457'],
  [T.PROUGH]: ['#b48e5d', '#c7a374', '#93703f'],
  [T.PLANK]: ['#b97a41', '#d69b5e', '#8f5429'],
};
const FLOWERS = ['#ffffff', '#ffe36a', '#f79ab8', '#c59af0', '#ff8a6a'];

function px(g, c, x, y, w = 1, h = 1) { g.fillStyle = c; g.fillRect(x, y, w, h); }

function drawBase(g, t, X, Y, tx, ty, frame) {
  const [base, light, dark] = COL[t];
  const r = mulberry32(((tx * 73856093) ^ (ty * 19349663)) >>> 0);
  px(g, base, X, Y, TILE, TILE);
  switch (t) {
    case T.GRASS: case T.MEADOW: case T.FOREST: {
      for (let i = 0; i < 5; i++) { const x = X + 1 + Math.floor(r() * 13), y = Y + 1 + Math.floor(r() * 12); px(g, light, x, y, 1, 2); px(g, dark, x + 1, y + 1, 1, 2); }
      for (let i = 0; i < 3; i++) px(g, dark, X + Math.floor(r() * 15), Y + Math.floor(r() * 15), 2, 1);
      const p = r();
      const chance = t === T.MEADOW ? 0.22 : t === T.GRASS ? 0.07 : 0.035;
      if (p < chance) {
        const x = X + 3 + Math.floor(r() * 9), y = Y + 3 + Math.floor(r() * 9);
        if (t === T.FOREST) { px(g, '#e8dcc8', x, y + 1, 1, 2); px(g, '#d94a43', x - 1, y, 3, 1); px(g, '#ffffff', x, y, 1, 1); }
        else { const c = FLOWERS[Math.floor(r() * FLOWERS.length)]; px(g, c, x - 1, y, 3, 1); px(g, c, x, y - 1, 1, 3); px(g, '#f4c53c', x, y, 1, 1); px(g, dark, x, y + 2, 1, 1); }
      } else if (p > 0.965) { px(g, '#b7b5ba', X + 5 + Math.floor(r() * 6), Y + 6 + Math.floor(r() * 6), 2, 1); }
      break;
    }
    case T.SAND: {
      for (let i = 0; i < 4; i++) px(g, dark, X + Math.floor(r() * 15), Y + Math.floor(r() * 15), 1, 1);
      for (let i = 0; i < 3; i++) px(g, light, X + Math.floor(r() * 14), Y + Math.floor(r() * 15), 2, 1);
      if (r() < 0.04) { const x = X + 4 + Math.floor(r() * 8), y = Y + 4 + Math.floor(r() * 8); px(g, '#f7b8c0', x, y, 2, 2); px(g, '#ffffff', x, y, 1, 1); }
      break;
    }
    case T.SALT: {
      for (let i = 0; i < 4; i++) px(g, dark, X + Math.floor(r() * 15), Y + Math.floor(r() * 15), 2, 1);
      if (r() < 0.12) { const x = X + 3 + Math.floor(r() * 10), y = Y + 3 + Math.floor(r() * 10); px(g, '#bfe9f4', x - 1, y, 3, 1); px(g, '#bfe9f4', x, y - 1, 1, 3); px(g, '#ffffff', x, y); }
      break;
    }
    case T.ROCK: {
      for (let i = 0; i < 3; i++) { const x = X + Math.floor(r() * 12), y = Y + Math.floor(r() * 14); px(g, dark, x, y, 3, 1); px(g, dark, x + 2, y + 1, 2, 1); }
      for (let i = 0; i < 3; i++) px(g, light, X + Math.floor(r() * 14), Y + Math.floor(r() * 15), 2, 1);
      break;
    }
    case T.COBBLE: case T.PSTONE: {
      const cw = 8, ch = t === T.COBBLE ? 4 : 8;
      px(g, dark, X, Y, TILE, TILE);
      const gy0 = ty * TILE;
      for (let sy = 0; sy < TILE; sy += ch) {
        const rowN = Math.floor((gy0 + sy) / ch);
        const off = (rowN & 1) * 4;
        for (let sx = -off; sx < TILE; sx += cw) {
          const gx = tx * TILE + sx;
          const h = hash2(Math.floor(gx / cw), rowN, 5);
          const x0 = Math.max(0, sx), x1 = Math.min(TILE, sx + cw - 1);
          if (x1 <= x0) continue;
          px(g, h > 0.72 ? light : h < 0.12 ? COL[t][2] : base, X + x0, Y + sy, x1 - x0, ch - 1);
          if (h > 0.4 && h < 0.72 && sx >= 0) px(g, light, X + x0, Y + sy, Math.min(3, x1 - x0), 1);
        }
      }
      break;
    }
    case T.PDIRT: {
      for (let i = 0; i < 3; i++) px(g, light, X + Math.floor(r() * 12), Y + Math.floor(r() * 15), 3, 1);
      for (let i = 0; i < 4; i++) px(g, dark, X + Math.floor(r() * 15), Y + Math.floor(r() * 15), 1, 1);
      if (r() < 0.2) px(g, '#b7b5ba', X + 3 + Math.floor(r() * 10), Y + 3 + Math.floor(r() * 10), 2, 1);
      break;
    }
    case T.PROUGH: {
      for (let i = 0; i < 4; i++) px(g, dark, X + Math.floor(r() * 14), Y + Math.floor(r() * 15), 2, 1);
      for (let i = 0; i < 2; i++) px(g, light, X + Math.floor(r() * 13), Y + Math.floor(r() * 15), 2, 1);
      const p = r();
      if (p < 0.3) { const x = X + 2 + Math.floor(r() * 8), y = Y + 3 + Math.floor(r() * 9); px(g, '#7d5c34', x, y, 5, 2); px(g, '#6a4c2a', x + 1, y + 1, 3, 1); }
      else if (p < 0.5) { const x = X + 2 + Math.floor(r() * 11), y = Y + 2 + Math.floor(r() * 11); px(g, '#57a83a', x, y, 1, 2); px(g, '#6cbf48', x + 1, y + 1, 1, 1); }
      else if (p < 0.62) px(g, '#8f8d94', X + 4 + Math.floor(r() * 8), Y + 4 + Math.floor(r() * 8), 2, 2);
      break;
    }
    case T.PLANK: {
      for (let i = 0; i < TILE; i += 4) { px(g, dark, X + i + 3, Y, 1, TILE); px(g, light, X + i, Y, 1, TILE); }
      px(g, dark, X, Y + 4 + Math.floor(r() * 8), TILE, 1);
      px(g, '#5a3418', X + 1, Y + 2); px(g, '#5a3418', X + 9, Y + 12);
      break;
    }
    default: { // water family
      const n = t === T.DEEP ? 1 : 2;
      for (let i = 0; i < n; i++) {
        const x = X + 1 + ((Math.floor(r() * 10) + frame * 3) % 11), y = Y + 2 + Math.floor(r() * 12);
        px(g, light, x, y, 3 + Math.floor(r() * 2), 1);
        if (t !== T.DEEP && r() < 0.5) px(g, dark, x + 1, y + 1, 3, 1);
      }
      if ((t === T.SHALLOW || t === T.PAN) && r() < 0.3) { const x = X + 3 + Math.floor(r() * 9), y = Y + 3 + Math.floor(r() * 9); px(g, '#ffffff', x, y, 1 + frame, 1); }
    }
  }
}

function drawEdges(g, world, t, X, Y, tx, ty, frame) {
  const { wt, ht } = world;
  const at = (x, y) => (x < 0 || y < 0 || x >= wt || y >= ht ? T.DEEP : world.tiles[y * wt + x]);
  const sides = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  // strip(side, depth) -> rect along that edge
  const strip = (s, i, d, len = 1) => (s === 0 ? [X + i, Y + d, len, 1] : s === 2 ? [X + i, Y + TILE - 1 - d, len, 1] : s === 3 ? [X + d, Y + i, 1, len] : [X + TILE - 1 - d, Y + i, 1, len]);
  const nb = sides.map(([dx, dy]) => at(tx + dx, ty + dy));

  // corner rounding of raised ground
  const lower = (n) => (isGreen(t) ? !isGreen(n) : !isWater(t) && t !== T.PLANK ? isWater(n) : false);
  const corners = [[3, 0, 0, 0], [0, 1, 1, 0], [1, 2, 1, 1], [2, 3, 0, 1]]; // sideA, sideB, cx, cy
  for (const [sa, sb, cx, cy] of corners) {
    if (!lower(nb[sa]) || !lower(nb[sb])) continue;
    const fill = COL[isWater(nb[sa]) ? nb[sa] : isWater(nb[sb]) ? nb[sb] : nb[sa]][0];
    for (let k = 0; k < 3; k++) {
      const len = 3 - k;
      px(g, fill, cx ? X + TILE - len : X, cy ? Y + TILE - 1 - k : Y + k, len, 1);
    }
  }

  for (let s = 0; s < 4; s++) {
    const n = nb[s];
    if (n === t) continue;
    const seed = (tx * 31 + ty * 17 + s * 7) | 0;
    if (isWater(t) && t !== T.PAN) {
      if (n === T.PLANK) { for (let i = 0; i < TILE; i += 1) px(g, 'rgba(20,40,70,0.35)', ...strip(s, i, 0)); continue; }
      if (!isWater(n) || n === T.PAN) {
        for (let i = 0; i < TILE; i++) {
          const h = hash2(seed, i + frame * 5, 3);
          px(g, isGreen(n) ? '#7d5c34' : COL[T.SAND][2], ...strip(s, i, 0));
          if (h > 0.28) px(g, '#e9f7ff', ...strip(s, i, 1));
          if (h > 0.7) px(g, '#e9f7ff', ...strip(s, i, 2));
        }
      } else if (t === T.DEEP && n === T.WATER) {
        for (let i = 0; i < TILE; i += 2) if (hash2(seed, i, 4) > 0.45) px(g, COL[T.WATER][0], ...strip(s, i, 0, 2));
      } else if (t === T.WATER && n === T.SHALLOW) {
        for (let i = 0; i < TILE; i += 2) if (hash2(seed, i, 4) > 0.4) px(g, COL[T.SHALLOW][0], ...strip(s, i, 0, 2));
      }
      continue;
    }
    if (t === T.PAN) {
      if (n !== T.PAN) for (let i = 0; i < TILE; i++) { px(g, '#8f5429', ...strip(s, i, 0)); px(g, '#d69b5e', ...strip(s, i, 1)); if (hash2(seed, i, 2) > 0.6) px(g, '#ffffff', ...strip(s, i, 2)); }
      continue;
    }
    if (t === T.PLANK) {
      if (isWater(n)) for (let i = 0; i < TILE; i++) px(g, '#5a3418', ...strip(s, i, 0));
      continue;
    }
    if (isGreen(t)) {
      if (isWater(n)) for (let i = 0; i < TILE; i++) { px(g, '#7d5c34', ...strip(s, i, 0)); if (hash2(seed, i, 6) > 0.5) px(g, '#96703f', ...strip(s, i, 1)); }
      else if (isGreen(n)) for (let i = 0; i < TILE; i++) { const h = hash2(seed, i, 8); if (h > 0.55) px(g, COL[n][0], ...strip(s, i, 0)); if (h > 0.86) px(g, COL[n][0], ...strip(s, i, 1)); }
      continue;
    }
    // bare or paved ground
    if (isGreen(n)) {
      const [gb, , gd] = COL[n];
      for (let i = 0; i < TILE; i++) {
        const h = hash2(seed, i, 9);
        const depth = 1 + (h > 0.45 ? 1 : 0) + (h > 0.86 ? 1 : 0);
        for (let d = 0; d < depth; d++) px(g, gb, ...strip(s, i, d));
        if (h > 0.25) px(g, gd, ...strip(s, i, depth));
      }
    } else if (isWater(n) && n !== T.PAN) {
      for (let i = 0; i < TILE; i++) px(g, COL[t][2], ...strip(s, i, 0));
    } else if (isPaved(t) && isBare(n)) {
      for (let i = 0; i < TILE; i++) if (hash2(seed, i, 10) > 0.2) px(g, COL[t][2], ...strip(s, i, 0));
    } else if (isBare(t) && isBare(n)) {
      for (let i = 0; i < TILE; i++) { const h = hash2(seed, i, 11); if (h > 0.5) px(g, COL[n][0], ...strip(s, i, 0)); if (h > 0.85) px(g, COL[n][0], ...strip(s, i, 1)); }
    } else if (isPaved(t) && isPaved(n) && t !== n) {
      for (let i = 0; i < TILE; i++) if (hash2(seed, i, 12) > 0.35) px(g, COL[t][2], ...strip(s, i, 0));
    }
  }
}

// Returns two canvases (water animation frames) with identical land.
export function bakeTerrain(world) {
  const { wt, ht, width, height } = world;
  const frames = [];
  for (let frame = 0; frame < 2; frame++) {
    const c = makeCanvas(width, height), g = c.getContext('2d');
    if (frame === 1) {
      g.drawImage(frames[0], 0, 0);
      for (let ty = 0; ty < ht; ty++) for (let tx = 0; tx < wt; tx++) {
        const t = world.tiles[ty * wt + tx];
        if (!isWater(t)) continue;
        drawBase(g, t, tx * TILE, ty * TILE, tx, ty, 1);
        drawEdges(g, world, t, tx * TILE, ty * TILE, tx, ty, 1);
      }
    } else {
      for (let ty = 0; ty < ht; ty++) for (let tx = 0; tx < wt; tx++) drawBase(g, world.tiles[ty * wt + tx], tx * TILE, ty * TILE, tx, ty, 0);
      for (let ty = 0; ty < ht; ty++) for (let tx = 0; tx < wt; tx++) drawEdges(g, world, world.tiles[ty * wt + tx], tx * TILE, ty * TILE, tx, ty, 0);
      // soft contact shadows for everything that stands on the ground
      g.fillStyle = 'rgba(30,40,20,0.22)';
      for (const o of world.objects) {
        if (o.anim === 'bob') continue;
        const rw = Math.max(4, Math.round(o.spr.w * 0.36)), rh = Math.max(2, Math.round(rw * 0.32));
        for (let y = -rh; y <= rh; y++) {
          const hw = Math.round(rw * Math.sqrt(Math.max(0, 1 - (y * y) / ((rh + 0.5) * (rh + 0.5)))));
          g.fillRect(Math.round(o.x - hw), Math.round(o.y - 1 + y), hw * 2, 1);
        }
      }
    }
    frames.push(c);
  }
  return frames;
}

/* ====================================================================== */
/*  Path finding (8-direction BFS inside a tile rectangle)                 */
/* ====================================================================== */

let stamp = new Uint32Array(0);
let prev = new Int32Array(0);
let queue = new Int32Array(0);
let stampN = 0;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

function ensurePathBuf(n) {
  if (stamp.length >= n) return;
  stamp = new Uint32Array(n);
  prev = new Int32Array(n);
  queue = new Int32Array(n);
  stampN = 0;
}

export function nearestWalkable(world, tx, ty, radius = 6) {
  if (world.canWalk(tx, ty)) return [tx, ty];
  for (let r = 1; r <= radius; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (world.canWalk(tx + dx, ty + dy)) return [tx + dx, ty + dy];
    }
  }
  return null;
}

export function findPath(world, sx, sy, gx, gy, bounds) {
  const start = nearestWalkable(world, sx, sy), goal = nearestWalkable(world, gx, gy);
  if (!start || !goal) return null;
  const { wt, ht } = world;
  ensurePathBuf(wt * ht);
  const [x0, y0, x1, y1] = bounds || [0, 0, wt - 1, ht - 1];
  stampN++;
  let head = 0, tail = 0;
  const s = start[1] * wt + start[0], gI = goal[1] * wt + goal[0];
  stamp[s] = stampN; prev[s] = -1; queue[tail++] = s;
  let found = s === gI;
  while (head < tail && !found) {
    const cur = queue[head++];
    const cx = cur % wt, cy = (cur / wt) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DIRS[d][0], ny = cy + DIRS[d][1];
      if (nx < x0 || ny < y0 || nx > x1 || ny > y1) continue;
      const ni = ny * wt + nx;
      if (stamp[ni] === stampN || !world.walk[ni]) continue;
      if (d >= 4 && (!world.walk[cy * wt + nx] || !world.walk[ny * wt + cx])) continue; // no corner cutting
      stamp[ni] = stampN; prev[ni] = cur; queue[tail++] = ni;
      if (ni === gI) { found = true; break; }
    }
  }
  if (!found) return null;
  const path = [];
  for (let c = gI; c !== -1; c = prev[c]) path.push([c % wt, (c / wt) | 0]);
  path.reverse();
  return path;
}

export function blockBounds(world, ids, pad = 1) {
  let x0 = world.wt, y0 = world.ht, x1 = 0, y1 = 0;
  for (const id of ids) {
    const b = world.blocks[id];
    if (!b) continue;
    x0 = Math.min(x0, b.tx0 - pad); y0 = Math.min(y0, b.ty0 - pad);
    x1 = Math.max(x1, b.tx0 + BW - 1 + pad); y1 = Math.max(y1, b.ty0 + BH - 1 + pad);
  }
  return [Math.max(0, x0), Math.max(0, y0), Math.min(world.wt - 1, x1), Math.min(world.ht - 1, y1)];
}

export function blockIdAtPixel(world, wx, wy) {
  const bx = Math.floor((wx / TILE - MARGIN) / BW), by = Math.floor((wy / TILE - MARGIN) / BH);
  if (bx < 0 || by < 0 || bx >= world.grid || by >= world.grid) return null;
  const id = `${bx},${by}`;
  return world.blocks[id] ? id : null;
}
