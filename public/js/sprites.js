// Procedural pixel art. Every sprite here is drawn in code — no external assets.
import { mulberry32, hashStr } from './util.js';

export const P = {
  ink: '#3b2a1e', ink2: '#2a1d14',
  leafD: '#226b34', leafM: '#32923f', leafL: '#58bb52', leafHi: '#8ad862',
  pineD: '#1d5a3c', pineM: '#2a7a4a', pineL: '#44a060',
  trunk: '#7c4b24', trunkD: '#5a3418', trunkL: '#a06a38',
  rock: '#8f8d94', rockD: '#6c6a74', rockL: '#b7b5ba', rockHi: '#d8d6d8',
  oreA: '#f0a23c', oreB: '#ffd27a', gemA: '#63cfe4', gemB: '#c8f6fb',
  salt: '#f6f8f6', saltD: '#cdd8de', saltDD: '#a9bac6',
  cryL: '#d3f7fb', cryM: '#8fdcec', cryD: '#58aed0',
  wood: '#b97a41', woodD: '#96592c', woodL: '#d69b5e', woodDD: '#6e3f1e',
  cream: '#f3e2ba', creamD: '#dcc594', creamDD: '#bfa474',
  stone: '#bdb4a6', stoneD: '#9a9082', stoneL: '#d9d2c6',
  roofRed: '#c8553f', roofRedD: '#9f3b2d', roofRedL: '#e27a5f',
  roofBlue: '#4d7bb5', roofBlueD: '#375d8f', roofBlueL: '#77a2d6',
  roofGreen: '#5c9b58', roofGreenD: '#40783f', roofGreenL: '#86bf7a',
  roofTeal: '#4c8088', roofTealD: '#356068', roofTealL: '#72a7ac',
  roofBrown: '#8a5a3a', roofBrownD: '#69422a', roofBrownL: '#ad7a52',
  roofPurple: '#8a64a8', roofPurpleD: '#684886', roofPurpleL: '#ad8ac8',
  glass: '#8fd0e6', glassL: '#d4f1f8', lit: '#ffe07a',
  gold: '#f4c53c', goldD: '#c8922a', goldL: '#ffe88c',
  red: '#d94a43', redD: '#a8322f', orange: '#f29a2e', pink: '#f08fa8', plum: '#9b5cc0',
  water: '#3f97d6', waterL: '#74bdea', waterD: '#2f7fc4', foam: '#e3f5ff',
  white: '#ffffff', black: '#1b1410',
};

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function R(g, c, x, y, w = 1, h = 1) {
  g.fillStyle = c;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

// Filled pixel ellipse (no anti-aliasing).
function blob(g, c, cx, cy, rx, ry) {
  g.fillStyle = c;
  for (let y = -ry; y <= ry; y++) {
    const t = 1 - (y * y) / ((ry + 0.4) * (ry + 0.4));
    if (t <= 0) continue;
    const hw = Math.max(1, Math.round(rx * Math.sqrt(t)));
    g.fillRect(Math.round(cx - hw), Math.round(cy + y), hw * 2, 1);
  }
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Adds a 1px outline around the opaque silhouette. Needs a 1px empty margin.
function outlined(src, color = P.ink) {
  const w = src.width, h = src.height;
  const sg = src.getContext('2d');
  const sd = sg.getImageData(0, 0, w, h);
  const out = makeCanvas(w, h);
  const og = out.getContext('2d');
  const od = og.createImageData(w, h);
  const [r, g, b] = hexToRgb(color);
  const A = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : sd.data[(y * w + x) * 4 + 3]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (sd.data[i + 3] > 40) {
        od.data[i] = sd.data[i]; od.data[i + 1] = sd.data[i + 1]; od.data[i + 2] = sd.data[i + 2]; od.data[i + 3] = 255;
      } else if (A(x - 1, y) > 40 || A(x + 1, y) > 40 || A(x, y - 1) > 40 || A(x, y + 1) > 40) {
        od.data[i] = r; od.data[i + 1] = g; od.data[i + 2] = b; od.data[i + 3] = 255;
      }
    }
  }
  og.putImageData(od, 0, 0);
  return out;
}

function ascii(rows, pal) {
  const h = rows.length, w = Math.max(...rows.map((r) => r.length));
  const c = makeCanvas(w, h), g = c.getContext('2d');
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (col) R(g, col, x, y);
    }
  });
  return c;
}

// sprite record: img + anchor (foot point) + optional metadata
function spr(w, h, draw, { ax, ay, outline = true, meta = {} } = {}) {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  const extra = draw(g) || {};
  const img = outline ? outlined(c) : c;
  return { img, w, h, ax: ax ?? Math.floor(w / 2), ay: ay ?? h - 1, ...meta, ...extra };
}

/* ---------------------------------------------------------------- nature */

function drawOak(g, cx, baseY, s, rand, fruit) {
  const tw = Math.round(5 * s), th = Math.round(12 * s);
  R(g, P.trunk, cx - tw / 2, baseY - th, tw, th);
  R(g, P.trunkD, cx + tw / 2 - Math.max(1, Math.round(1.6 * s)), baseY - th, Math.max(1, Math.round(1.6 * s)), th);
  R(g, P.trunkL, cx - tw / 2, baseY - th, 1, th - 1);
  R(g, P.trunk, cx - tw / 2 - 1, baseY - 2, tw + 2, 2);
  R(g, P.trunkD, cx + tw / 2 - 1, baseY - 2, 2, 2);
  const cy = baseY - th - Math.round(6 * s);
  const lobes = [
    [-7 * s, 3 * s, 8 * s, 7 * s], [7 * s, 3 * s, 8 * s, 7 * s], [0, -4 * s, 10 * s, 8 * s], [0, 4 * s, 9 * s, 6 * s],
  ];
  for (const [dx, dy, rx, ry] of lobes) blob(g, P.leafD, cx + dx, cy + dy + 2, Math.round(rx), Math.round(ry));
  for (const [dx, dy, rx, ry] of lobes) blob(g, P.leafM, cx + dx, cy + dy - 1, Math.round(rx - 1), Math.round(ry - 1));
  blob(g, P.leafL, cx - 3 * s, cy - 6 * s, Math.round(6 * s), Math.round(4 * s));
  blob(g, P.leafL, cx - 9 * s, cy + 1 * s, Math.round(3 * s), Math.round(2 * s));
  blob(g, P.leafL, cx + 6 * s, cy - 1 * s, Math.round(3 * s), Math.round(2 * s));
  const n = Math.round(16 * s * s);
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2, r = rand();
    const x = cx + Math.cos(a) * r * 13 * s, y = cy + Math.sin(a) * r * 9 * s;
    R(g, y < cy ? P.leafHi : P.leafD, x, y, rand() < 0.5 ? 2 : 1, 1);
  }
  if (fruit) {
    const m = Math.round(6 * s * s) + 2;
    for (let i = 0; i < m; i++) {
      const a = rand() * Math.PI * 2, r = 0.25 + rand() * 0.7;
      const x = Math.round(cx + Math.cos(a) * r * 12 * s), y = Math.round(cy + 2 + Math.sin(a) * r * 8 * s);
      R(g, fruit[1], x, y, 2, 2); R(g, fruit[0], x, y, 2, 1); R(g, '#fff4d6', x, y, 1, 1);
    }
  }
}

function tree(seed, s = 1, fruit = null) {
  const w = Math.round(38 * s) + 2, h = Math.round(40 * s) + 2;
  return spr(w, h, (g) => drawOak(g, Math.floor(w / 2), h - 2, s, mulberry32(seed), fruit), { ay: h - 3, meta: { sway: true } });
}

function pine(seed, s = 1) {
  const w = Math.round(24 * s) + 2, h = Math.round(42 * s) + 2;
  return spr(w, h, (g) => {
    const cx = Math.floor(w / 2), base = h - 2;
    const tw = Math.max(3, Math.round(4 * s));
    R(g, P.trunk, cx - tw / 2, base - 8 * s, tw, 8 * s);
    R(g, P.trunkD, cx + tw / 2 - 1, base - 8 * s, 1, 8 * s);
    const tiers = 4;
    for (let i = 0; i < tiers; i++) {
      const top = base - 8 * s - (tiers - i) * 8 * s - 2 * s;
      const th = 13 * s, hw = (5 + i * 2.2) * s;
      for (let r = 0; r < th; r++) {
        const half = Math.max(1, Math.round(((r + 1) / th) * hw));
        const y = Math.round(top + r);
        R(g, r >= th - 2 ? P.pineD : P.pineM, cx - half, y, half * 2, 1);
        R(g, P.pineL, cx - half, y, Math.max(1, Math.round(half * 0.55)), 1);
        if (r >= th - 2) R(g, P.pineD, cx - half, y, half * 2, 1);
      }
    }
    const rand = mulberry32(seed);
    for (let i = 0; i < 10 * s; i++) R(g, P.pineD, cx - 6 * s + rand() * 12 * s, base - 40 * s + rand() * 28 * s, 1, 1);
  }, { ay: h - 3, meta: { sway: true } });
}

function rockSprite(seed, big, ore) {
  const w = big ? 30 : 18, h = big ? 22 : 14;
  return spr(w, h, (g) => {
    const rand = mulberry32(seed);
    const cx = w / 2, cy = h - (big ? 9 : 6);
    blob(g, P.rockD, cx, cy + 1, big ? 13 : 8, big ? 8 : 5);
    blob(g, P.rock, cx - 1, cy, big ? 12 : 7, big ? 7 : 4);
    blob(g, P.rockL, cx - 3, cy - (big ? 3 : 2), big ? 7 : 4, big ? 3 : 2);
    R(g, P.rockHi, cx - 5, cy - (big ? 5 : 3), big ? 4 : 2, 1);
    for (let i = 0; i < (big ? 5 : 2); i++) R(g, P.rockD, cx - 8 + rand() * 16, cy + rand() * 4, 2, 1);
    if (ore) {
      const [a, b] = ore === 'gem' ? [P.gemA, P.gemB] : [P.oreA, P.oreB];
      for (let i = 0; i < (big ? 5 : 3); i++) {
        const x = Math.round(cx - (big ? 9 : 5) + rand() * (big ? 17 : 9)), y = Math.round(cy - (big ? 4 : 2) + rand() * (big ? 8 : 4));
        R(g, a, x, y, 2, 2); R(g, b, x, y, 1, 1);
      }
    }
  });
}

function bush(seed, berries) {
  return spr(16, 13, (g) => {
    const rand = mulberry32(seed);
    blob(g, P.leafD, 8, 8, 7, 4);
    blob(g, P.leafM, 8, 7, 6, 4);
    blob(g, P.leafL, 6, 5, 3, 2);
    for (let i = 0; i < 4; i++) R(g, P.leafHi, 3 + rand() * 9, 4 + rand() * 4, 1, 1);
    if (berries) for (let i = 0; i < 4; i++) R(g, berries, 3 + rand() * 10, 5 + rand() * 5, 1, 1);
  });
}

/* ------------------------------------------------------------- buildings */

const ROOFS = {
  red: [P.roofRed, P.roofRedD, P.roofRedL], blue: [P.roofBlue, P.roofBlueD, P.roofBlueL],
  green: [P.roofGreen, P.roofGreenD, P.roofGreenL], teal: [P.roofTeal, P.roofTealD, P.roofTealL],
  brown: [P.roofBrown, P.roofBrownD, P.roofBrownL], purple: [P.roofPurple, P.roofPurpleD, P.roofPurpleL],
};

function house(g, x, y, w, roofH, wallH, o) {
  const lights = [];
  const [roof, roofD, roofL] = ROOFS[o.roof || 'red'];
  const wall = o.wall || P.cream, wallD = o.wallD || P.creamD, trim = o.trim || P.woodDD;
  const wy = y + roofH;
  R(g, wall, x, wy, w, wallH);
  if (o.plank) for (let i = 3; i < w; i += 4) R(g, wallD, x + i, wy, 1, wallH);
  if (o.brick) {
    for (let r = 3; r < wallH; r += 4) R(g, wallD, x, wy + r, w, 1);
    for (let r = 0; r < wallH; r += 4) for (let i = ((r >> 2) & 1) * 4 + 2; i < w; i += 8) R(g, wallD, x + i, wy + r, 1, 3);
  }
  if (o.timber) {
    for (let i = 0; i < w; i += o.timber) R(g, trim, x + i, wy, 1, wallH);
    R(g, trim, x + w - 1, wy, 1, wallH);
    R(g, trim, x, wy + Math.floor(wallH / 2), w, 1);
  }
  R(g, 'rgba(40,24,12,0.28)', x, wy, w, 2);
  R(g, wallD, x, wy + wallH - 2, w, 2);
  // roof
  for (let r = 0; r < roofH; r++) {
    const inset = Math.max(0, 3 - Math.floor(r / 2));
    R(g, r % 4 === 3 ? roofD : roof, x - 2 + inset, y + r, w + 4 - inset * 2, 1);
  }
  R(g, roofL, x + 1, y, w - 2, 1);
  R(g, roofL, x, y + 1, w, 1);
  for (let r = 1; r < roofH - 2; r += 4) {
    for (let i = ((r >> 2) & 1) * 3 + 2; i < w; i += 6) R(g, roofD, x + i, y + r, 1, 2);
  }
  R(g, roofD, x - 2, y + roofH - 1, w + 4, 1);
  for (const cx of o.chimneys || []) {
    R(g, P.stoneD, x + cx, y - 4, 5, 8); R(g, P.stone, x + cx, y - 4, 4, 7); R(g, P.stoneL, x + cx, y - 4, 4, 1);
    R(g, P.ink, x + cx - 1, y - 5, 7, 1);
  }
  // door
  const dw = o.doorW ?? 6, dh = o.doorH ?? 10;
  if (dw) {
    const dx = x + (o.doorX ?? Math.floor((w - dw) / 2)), dy = wy + wallH - dh;
    R(g, trim, dx - 1, dy - 1, dw + 2, dh + 1);
    R(g, o.door || P.woodD, dx, dy, dw, dh);
    if (o.brace) {
      R(g, P.woodL, dx, dy, dw, 1); R(g, P.woodL, dx, dy + dh - 1, dw, 1); R(g, trim, dx + Math.floor(dw / 2), dy, 1, dh);
      for (let i = 0; i < dh; i++) {
        const t = i / (dh - 1), half = dw / 2;
        R(g, P.woodL, dx + t * (half - 1), dy + i, 1, 1); R(g, P.woodL, dx + half + (1 - t) * (half - 1), dy + i, 1, 1);
      }
    } else {
      R(g, P.woodL, dx, dy, 1, dh); R(g, P.gold, dx + dw - 2, dy + Math.floor(dh / 2), 1, 1);
    }
  }
  for (const [wx, wyy, lit] of o.windows || []) {
    R(g, trim, x + wx - 1, wy + wyy - 1, 7, 7);
    R(g, P.glass, x + wx, wy + wyy, 5, 5);
    R(g, P.glassL, x + wx, wy + wyy, 2, 2);
    R(g, trim, x + wx + 2, wy + wyy, 1, 5); R(g, trim, x + wx, wy + wyy + 2, 5, 1);
    lights.push({ x: x + wx, y: wy + wyy, w: 5, h: 5, c: lit || P.lit });
  }
  return lights;
}

function crate(g, x, y, s = 10) {
  R(g, P.woodD, x, y, s, s); R(g, P.wood, x + 1, y + 1, s - 2, s - 2);
  R(g, P.woodL, x + 1, y + 1, s - 2, 1);
  for (let i = 0; i < s - 2; i++) R(g, P.woodD, x + 1 + i, y + 1 + i, 1, 1);
  R(g, P.woodD, x, y, s, 1); R(g, P.woodD, x, y + s - 1, s, 1);
}

function awning(g, x, y, w, h, colA, colB = P.cream) {
  for (let i = 0; i < w; i++) {
    const stripe = Math.floor(i / 4) % 2 === 0;
    const drop = Math.floor(i / 4) % 2 === 0 ? 2 : 0;
    R(g, stripe ? colA : colB, x + i, y, 1, h + drop);
  }
  R(g, 'rgba(255,255,255,0.35)', x, y, w, 1);
  R(g, 'rgba(40,24,12,0.25)', x, y + h - 1, w, 1);
}

function coin(g, cx, cy, r = 3) {
  blob(g, P.goldD, cx, cy, r, r); blob(g, P.gold, cx, cy - 1, r - 1, r - 1);
  R(g, P.goldL, cx - 1, cy - r + 1, 1, r); R(g, P.goldD, cx, cy - 1, 1, 2);
}

const BUILDERS = {
  cottage(variant = 0) {
    const roofs = ['red', 'blue', 'green', 'purple', 'brown'];
    const walls = [[P.cream, P.creamD], ['#eadfd0', '#cdbfa9'], [P.wood, P.woodD], ['#f0d9c2', '#d6b999']];
    const [wall, wallD] = walls[variant % walls.length];
    return spr(44, 44, (g) => ({
      lights: house(g, 4, 6, 36, 15, 20, {
        roof: roofs[variant % roofs.length], wall, wallD, plank: variant % walls.length === 2,
        doorX: variant % 2 ? 6 : 24, windows: variant % 2 ? [[19, 6], [28, 6]] : [[4, 6], [13, 6]], chimneys: [variant % 2 ? 26 : 6],
      }),
    }), { meta: { smoke: { x: variant % 2 ? 32 : 12, y: 1 }, door: { x: (variant % 2 ? 6 : 24) + 7 } } });
  },
  hut() {
    return spr(34, 36, (g) => ({ lights: house(g, 4, 6, 26, 12, 16, { roof: 'blue', wall: '#eef2f0', wallD: '#cfdadc', windows: [[16, 4]], doorX: 4, doorH: 9 }) }));
  },
  inn() {
    return spr(70, 58, (g) => {
      const lights = house(g, 5, 8, 60, 20, 28, {
        roof: 'red', timber: 12, doorW: 8, doorH: 12, chimneys: [8, 46],
        windows: [[6, 6], [18, 6], [40, 6], [50, 6], [6, 17], [50, 17]],
      });
      awning(g, 27, 42, 16, 3, P.roofRed);
      R(g, P.woodDD, 1, 30, 1, 14); R(g, P.woodDD, 1, 30, 6, 1);
      R(g, P.cream, 2, 32, 6, 7); R(g, P.woodDD, 2, 32, 6, 1); R(g, P.woodDD, 2, 38, 6, 1);
      R(g, P.gold, 4, 34, 2, 3);
      return { lights };
    }, { meta: { smoke: { x: 15, y: 2 } } });
  },
  barn() {
    return spr(52, 50, (g) => {
      const lights = house(g, 5, 6, 42, 18, 24, { roof: 'brown', wall: '#b9463c', wallD: '#96342d', plank: true, trim: '#f6ead2', doorW: 16, doorH: 15, brace: true, door: '#a53b33' });
      R(g, '#f6ead2', 22, 27, 8, 6); R(g, P.ink2, 23, 28, 6, 4);
      return { lights };
    });
  },
  WAREHOUSE() {
    return spr(50, 48, (g) => {
      house(g, 4, 5, 40, 16, 25, { roof: 'teal', wall: P.wood, wallD: P.woodD, plank: true, doorW: 16, doorH: 16, brace: true, door: P.woodD });
      R(g, P.woodDD, 20, 24, 8, 5); R(g, P.ink2, 21, 25, 6, 3);
      crate(g, 37, 36, 10); crate(g, 39, 28, 8);
      return {};
    });
  },
  WORKSHOP() {
    return spr(50, 50, (g) => {
      R(g, P.stoneD, 33, 2, 9, 22); R(g, P.stone, 33, 2, 7, 22); R(g, P.stoneL, 33, 2, 7, 1); R(g, P.ink, 32, 1, 11, 1);
      for (let r = 5; r < 22; r += 4) R(g, P.stoneD, 33, r, 7, 1);
      const lights = house(g, 4, 8, 40, 16, 24, {
        roof: 'brown', wall: P.stone, wallD: P.stoneD, brick: true, doorX: 6, doorW: 8, doorH: 12, windows: [[26, 8, '#ff9a3c']],
      });
      R(g, '#ff8a2a', 30, 40, 5, 5); R(g, '#ffd27a', 31, 42, 3, 3);
      R(g, P.woodDD, 17, 30, 1, 3); R(g, P.cream, 14, 33, 8, 7); R(g, P.woodDD, 14, 33, 8, 1); R(g, P.woodDD, 14, 39, 8, 1);
      R(g, P.ink2, 15, 35, 6, 1); R(g, P.ink2, 17, 36, 2, 2); R(g, P.ink2, 16, 38, 4, 1);
      return { lights };
    }, { meta: { smoke: { x: 37, y: 0 } } });
  },
  KITCHEN() {
    return spr(50, 50, (g) => {
      R(g, P.roofRedD, 8, 2, 8, 18); R(g, P.roofRed, 8, 2, 6, 18); R(g, P.roofRedL, 8, 2, 6, 1); R(g, P.ink, 7, 1, 10, 1);
      for (let r = 5; r < 18; r += 4) R(g, P.roofRedD, 8, r, 6, 1);
      const lights = house(g, 4, 8, 40, 16, 24, {
        roof: 'red', wall: P.cream, wallD: P.creamD, timber: 14,
        doorX: 6, doorW: 8, doorH: 12, windows: [[24, 8, '#ffd27a']],
      });
      awning(g, 22, 27, 18, 4, P.orange);
      R(g, P.stoneD, 32, 41, 10, 5); R(g, '#ff8a2a', 34, 42, 6, 3); R(g, '#ffd27a', 35, 43, 4, 2);
      R(g, P.ink2, 33, 36, 8, 5); R(g, '#525864', 34, 37, 5, 3); R(g, P.stoneL, 35, 37, 2, 1);
      R(g, P.ink, 31, 38, 2, 1); R(g, P.ink, 41, 38, 2, 1);
      R(g, P.woodDD, 17, 30, 1, 3); R(g, P.cream, 14, 33, 8, 7); R(g, P.woodDD, 14, 33, 8, 1); R(g, P.woodDD, 14, 39, 8, 1);
      R(g, P.orange, 15, 36, 6, 2); R(g, P.ink2, 16, 38, 4, 1); R(g, P.white, 16, 34, 1, 1); R(g, P.white, 19, 34, 1, 1);
      return { lights };
    }, { meta: { smoke: { x: 11, y: 0 } } });
  },
  TRADE_POST() {
    return spr(36, 42, (g) => {
      R(g, P.woodDD, 30, 6, 2, 34);
      house(g, 4, 5, 24, 9, 26, { roof: 'brown', wall: P.wood, wallD: P.woodD, plank: true, doorW: 0 });
      R(g, P.ink2, 7, 20, 18, 9);
      R(g, '#5a3c26', 8, 21, 16, 7);
      R(g, P.red, 10, 25, 3, 3); R(g, P.orange, 14, 25, 3, 3); R(g, P.salt, 18, 25, 3, 3); R(g, P.rockL, 21, 26, 2, 2);
      R(g, P.woodL, 5, 29, 22, 3); R(g, P.woodD, 5, 31, 22, 1);
      awning(g, 3, 14, 26, 5, P.roofTeal);
      coin(g, 31, 7, 4);
      return {};
    });
  },
  RELAY_BEACON() {
    return spr(22, 54, (g) => {
      R(g, P.stoneD, 5, 47, 12, 5); R(g, P.stone, 5, 47, 12, 3); R(g, P.stoneL, 5, 47, 12, 1);
      for (let y = 12; y < 48; y++) {
        const t = (y - 12) / 36, off = Math.round(1 + t * 4);
        R(g, '#8c96a4', 10 - off, y, 1, 1); R(g, '#5f6976', 11 + off, y, 1, 1);
        if ((y - 12) % 7 === 0) R(g, '#737d8a', 10 - off, y, off * 2 + 2, 1);
      }
      for (let y = 15; y < 45; y += 7) {
        const t = (y - 12) / 36, off = Math.round(1 + t * 4);
        for (let i = 0; i < 6; i++) R(g, '#9aa4b0', 10 - off + Math.round((i / 5) * (off * 2 + 1)), y + i, 1, 1);
      }
      R(g, '#5f6976', 10, 4, 2, 9);
      R(g, P.red, 9, 2, 4, 3); R(g, '#ff9c94', 10, 2, 1, 1);
      blob(g, '#c9d4de', 15, 17, 3, 3); R(g, '#8c96a4', 14, 17, 3, 1); R(g, P.gemA, 15, 16, 1, 1);
      return {};
    }, { meta: { blink: { x: 11, y: 3 } } });
  },
  LANDMARK() {
    // A carved stone stele on a stepped plinth: gilded cap, glowing inscription, two lanterns.
    return spr(46, 56, (g) => {
      R(g, P.stoneD, 3, 48, 40, 6); R(g, P.stone, 3, 48, 40, 4); R(g, P.stoneL, 3, 48, 40, 1);
      R(g, P.stoneD, 8, 43, 30, 5); R(g, P.stone, 8, 43, 30, 3); R(g, P.stoneL, 8, 43, 30, 1);
      R(g, P.stoneD, 13, 13, 20, 30); R(g, '#e6e0d4', 13, 13, 18, 30); R(g, P.white, 14, 14, 1, 28);
      R(g, P.goldD, 11, 10, 24, 4); R(g, P.gold, 11, 10, 24, 2);
      R(g, P.goldD, 14, 7, 18, 3); R(g, P.gold, 14, 7, 18, 1);
      R(g, P.goldD, 18, 4, 10, 3); R(g, P.goldL, 18, 4, 10, 1); R(g, P.goldL, 22, 1, 2, 3);
      R(g, P.ink2, 16, 18, 14, 21); R(g, '#34507a', 17, 19, 12, 19);
      const lights = [];
      for (let y = 22; y < 36; y += 3) { R(g, P.goldL, 19, y, 8, 1); lights.push({ x: 19, y, w: 8, h: 1, c: '#bfe0ff' }); }
      for (const x of [4, 39]) {
        R(g, P.woodDD, x + 1, 35, 1, 9); R(g, P.ink2, x, 30, 3, 5); R(g, P.goldL, x + 1, 31, 1, 3);
        lights.push({ x: x + 1, y: 31, w: 1, h: 3, c: '#ffe89c' });
      }
      return { lights, glow: { x: 23, y: 26, r: 30, c: '190,215,255' } };
    });
  },
  stall(variant = 0) {
    const cols = [P.roofRed, P.roofBlue, P.roofGreen, P.gold, P.roofPurple];
    return spr(34, 34, (g) => {
      const rand = mulberry32(900 + variant);
      R(g, P.woodDD, 3, 12, 2, 20); R(g, P.woodDD, 29, 12, 2, 20);
      R(g, 'rgba(40,24,12,0.35)', 5, 14, 24, 9);
      R(g, P.wood, 3, 23, 28, 9); R(g, P.woodL, 3, 22, 28, 2); R(g, P.woodD, 3, 30, 28, 2);
      for (let i = 7; i < 30; i += 5) R(g, P.woodD, i, 24, 1, 6);
      const goods = [P.red, P.orange, P.salt, P.rockL, P.leafL, P.plum, P.gold];
      for (let i = 0; i < 6; i++) {
        const c = goods[Math.floor(rand() * goods.length)];
        R(g, c, 5 + i * 4, 19, 3, 3); R(g, 'rgba(255,255,255,0.5)', 5 + i * 4, 19, 1, 1);
      }
      awning(g, 1, 4, 32, 8, cols[variant % cols.length]);
      return {};
    });
  },
  fountain(frame = 0) {
    return spr(64, 56, (g) => {
      blob(g, P.stoneD, 32, 39, 29, 14);
      blob(g, P.stone, 32, 37, 29, 13);
      blob(g, P.stoneL, 32, 36, 27, 11);
      blob(g, P.waterD, 32, 36, 24, 9);
      blob(g, P.water, 32, 35, 23, 8);
      const rip = frame ? [[14, 36, 6], [38, 39, 7], [26, 31, 5]] : [[17, 38, 6], [41, 36, 6], [28, 40, 6]];
      for (const [x, y, w] of rip) R(g, P.waterL, x, y, w, 1);
      R(g, P.stoneD, 28, 24, 9, 13); R(g, P.stone, 28, 24, 7, 12); R(g, P.stoneL, 28, 24, 2, 12);
      R(g, P.stoneL, 26, 23, 13, 2); R(g, P.stoneD, 26, 25, 13, 1);
      // whale statue
      blob(g, '#4c6f9d', 31, 18, 10, 5);
      blob(g, '#6c93c2', 30, 16, 8, 3);
      R(g, '#dbe9f5', 24, 21, 12, 2);
      R(g, '#4c6f9d', 40, 13, 3, 5); R(g, '#4c6f9d', 41, 10, 5, 3); R(g, '#6c93c2', 42, 10, 3, 1);
      R(g, P.white, 25, 17, 2, 2); R(g, P.ink2, 25, 18, 1, 1);
      // spout
      const s = frame ? [[30, 4, 2, 9], [27, 5, 2, 3], [33, 3, 2, 3], [25, 8, 1, 2], [36, 6, 1, 2]] : [[30, 5, 2, 8], [28, 3, 2, 3], [33, 5, 2, 3], [26, 6, 1, 2], [35, 8, 1, 2]];
      for (const [x, y, w, h] of s) R(g, P.foam, x, y, w, h);
      return {};
    }, { ay: 52 });
  },
  lighthouse() {
    return spr(40, 80, (g) => {
      blob(g, P.rockD, 20, 73, 18, 5); blob(g, P.rock, 19, 72, 16, 4); blob(g, P.rockL, 15, 70, 7, 2);
      for (let y = 24; y < 72; y++) {
        const t = (y - 24) / 48, hw = Math.round(7 + t * 4);
        const band = Math.floor((y - 24) / 10) % 2 === 0;
        R(g, band ? P.roofRed : '#f7f1e4', 20 - hw, y, hw * 2, 1);
        R(g, band ? P.roofRedL : P.white, 20 - hw, y, 2, 1);
        R(g, band ? P.roofRedD : '#d3ccbd', 20 + hw - 3, y, 3, 1);
      }
      R(g, P.woodDD, 17, 62, 6, 10); R(g, P.woodD, 18, 63, 4, 9);
      R(g, P.glass, 18, 42, 4, 5); R(g, P.ink, 18, 44, 4, 1);
      R(g, P.ink, 10, 22, 20, 2); R(g, '#5f6976', 9, 20, 22, 2);
      R(g, P.ink, 13, 12, 14, 9); R(g, P.lit, 14, 13, 12, 7); R(g, '#fff6c8', 17, 14, 6, 5);
      R(g, P.ink, 17, 13, 1, 7); R(g, P.ink, 22, 13, 1, 7);
      for (let r = 0; r < 7; r++) R(g, r % 3 === 2 ? P.roofRedD : P.roofRed, 12 + r, 11 - r, 16 - r * 2, 1);
      R(g, P.ink, 19, 2, 2, 3); R(g, P.gold, 19, 1, 2, 1);
      return { lights: [{ x: 14, y: 13, w: 12, h: 7, c: '#fff2a8' }] };
    }, { meta: { beacon: { x: 20, y: 16 } } });
  },
  ship() {
    return spr(80, 66, (g) => {
      R(g, P.woodDD, 39, 6, 2, 40); R(g, P.woodDD, 58, 16, 2, 30); R(g, P.woodDD, 20, 22, 2, 24);
      R(g, P.red, 41, 5, 7, 4); R(g, P.redD, 41, 8, 5, 1);
      const sail = (x, y, w, h) => {
        R(g, '#f6edd6', x, y, w, h); R(g, '#ded2b4', x, y + h - 2, w, 2);
        for (let i = 4; i < h - 2; i += 5) R(g, '#e7dcc0', x, y + i, w, 1);
        R(g, P.white, x, y, w, 1); R(g, P.woodD, x - 1, y - 1, w + 2, 1);
      };
      sail(27, 11, 26, 20); sail(50, 20, 18, 14); sail(13, 26, 15, 12);
      for (let y = 46; y < 60; y++) {
        const t = (y - 46) / 14, l = Math.round(8 + t * 7), r = Math.round(74 - t * 9);
        R(g, y < 49 ? P.woodL : y === 51 ? '#f3e2ba' : P.wood, l, y, r - l, 1);
        R(g, P.woodD, r - 3, y, 3, 1);
      }
      R(g, P.woodD, 6, 40, 14, 6); R(g, P.wood, 7, 41, 12, 5); R(g, P.woodL, 7, 41, 12, 1);
      R(g, P.wood, 72, 44, 5, 3); R(g, P.woodD, 75, 43, 3, 2);
      R(g, P.woodDD, 10, 59, 58, 2);
      for (let x = 20; x < 66; x += 9) { R(g, P.ink2, x, 53, 3, 3); R(g, P.gold, x, 53, 3, 1); }
      return {};
    }, { ay: 60, meta: { bob: true } });
  },
  boat(variant = 0) {
    return spr(30, 16, (g) => {
      const c = variant % 2 ? '#3f8fa8' : P.wood, d = variant % 2 ? '#2c6c82' : P.woodD;
      for (let y = 6; y < 13; y++) { const t = (y - 6) / 7, l = Math.round(2 + t * 4), r = Math.round(28 - t * 4); R(g, c, l, y, r - l, 1); }
      R(g, P.woodL, 2, 6, 26, 1); R(g, d, 5, 11, 20, 2); R(g, P.woodDD, 10, 7, 2, 4); R(g, P.woodDD, 19, 7, 2, 4);
      R(g, P.cream, 12, 4, 6, 3);
      return {};
    }, { ay: 12, meta: { bob: true } });
  },
  mine() {
    return spr(58, 46, (g) => {
      blob(g, '#6f6659', 29, 30, 27, 15); blob(g, '#857b6c', 20, 22, 14, 12); blob(g, '#857b6c', 40, 20, 13, 13);
      blob(g, '#9c9282', 28, 24, 22, 13); blob(g, '#b3a998', 22, 16, 10, 5); blob(g, '#b3a998', 40, 13, 7, 4);
      R(g, '#6f6659', 12, 30, 5, 1); R(g, '#6f6659', 42, 27, 6, 1); R(g, '#c9c0b0', 17, 13, 5, 1);
      R(g, P.ink2, 20, 25, 18, 20); R(g, P.ink2, 22, 23, 14, 2);
      R(g, '#1a120c', 23, 28, 12, 17);
      R(g, P.woodD, 18, 23, 3, 22); R(g, P.wood, 18, 23, 2, 22); R(g, P.woodD, 37, 23, 3, 22); R(g, P.wood, 37, 23, 2, 22);
      R(g, P.woodD, 16, 20, 26, 4); R(g, P.woodL, 16, 20, 26, 1);
      R(g, P.ink, 14, 26, 3, 5); R(g, P.lit, 15, 27, 1, 3);
      R(g, P.oreA, 9, 33, 2, 2); R(g, P.oreB, 9, 33, 1, 1); R(g, P.oreA, 47, 34, 2, 2); R(g, P.oreB, 47, 34, 1, 1);
      return { lights: [{ x: 14, y: 26, w: 3, h: 5, c: P.lit }] };
    });
  },
  shaft() {
    return spr(36, 38, (g) => {
      blob(g, '#6f6659', 18, 31, 15, 5); blob(g, P.ink2, 18, 30, 11, 3);
      for (let y = 6; y < 32; y++) { const t = (y - 6) / 26; R(g, P.wood, Math.round(16 - t * 10), y, 2, 1); R(g, P.woodD, Math.round(19 + t * 10), y, 2, 1); }
      R(g, P.woodD, 9, 18, 19, 2); R(g, P.woodL, 9, 18, 19, 1);
      blob(g, P.rockD, 18, 8, 4, 4); blob(g, P.rockL, 18, 8, 2, 2); R(g, P.ink, 18, 8, 1, 1);
      R(g, P.creamDD, 18, 12, 1, 12); R(g, P.rockD, 15, 24, 7, 5); R(g, P.rockL, 15, 24, 7, 1);
      return {};
    });
  },
  tent() {
    return spr(30, 24, (g) => {
      for (let y = 3; y < 22; y++) {
        const hw = Math.round(((y - 3) / 19) * 13);
        for (let x = -hw; x < hw; x++) R(g, Math.floor((x + 40) / 4) % 2 ? '#e9dcc0' : '#6f97c4', 15 + x, y, 1, 1);
      }
      for (let y = 10; y < 22; y++) { const hw = Math.round(((y - 10) / 12) * 4); R(g, P.ink2, 15 - hw, y, hw * 2, 1); }
      R(g, P.woodDD, 14, 1, 2, 3);
      return {};
    });
  },
};

/* ----------------------------------------------------------------- props */

const PROPS = {
  stump: () => spr(14, 11, (g) => { R(g, P.trunkD, 2, 4, 10, 6); R(g, P.trunk, 2, 4, 8, 5); blob(g, P.woodL, 7, 4, 5, 2); R(g, P.wood, 5, 4, 3, 1); R(g, P.trunkD, 1, 9, 2, 1); R(g, P.trunkD, 11, 9, 2, 1); }),
  logs: () => spr(24, 16, (g) => {
    const log = (x, y) => { R(g, P.trunk, x, y, 14, 5); R(g, P.trunkL, x, y, 14, 1); R(g, P.trunkD, x, y + 4, 14, 1); R(g, P.woodL, x + 12, y, 3, 5); R(g, P.wood, x + 13, y + 1, 1, 3); };
    log(2, 9); log(8, 9); log(5, 4);
  }),
  saltpile: () => spr(18, 13, (g) => {
    for (let y = 2; y < 12; y++) { const hw = Math.round(((y - 1) / 11) * 8); R(g, P.salt, 9 - hw, y, hw * 2, 1); R(g, P.saltD, 9 + Math.round(hw * 0.3), y, Math.round(hw * 0.7), 1); }
    R(g, P.saltDD, 2, 11, 14, 1); R(g, P.white, 7, 3, 2, 3); R(g, P.white, 5, 7, 1, 1);
  }),
  crystal: (v = 0) => spr(18, 22, (g) => {
    const shard = (cx, top, bot, hw) => {
      for (let y = top; y <= bot; y++) {
        const w = Math.min(hw, Math.max(1, Math.round((y - top + 1) * 0.8)));
        R(g, P.cryM, cx - w, y, w * 2, 1); R(g, P.cryL, cx - w, y, Math.max(1, w - 1), 1); R(g, P.cryD, cx + w - 1, y, 1, 1);
      }
      R(g, P.white, cx - 1, top + 2, 1, 3);
    };
    shard(5, 9, 19, 3); shard(13, 7, 19, 3); shard(9, 2, 20, 4);
    if (v % 2) shard(15, 13, 19, 2);
  }),
  fenceH: () => spr(18, 12, (g) => { R(g, P.woodD, 2, 2, 2, 9); R(g, P.woodL, 2, 2, 1, 8); R(g, P.woodD, 14, 2, 2, 9); R(g, P.woodL, 14, 2, 1, 8); R(g, P.wood, 1, 4, 16, 2); R(g, P.woodL, 1, 4, 16, 1); R(g, P.wood, 1, 8, 16, 2); R(g, P.woodL, 1, 8, 16, 1); }),
  lamp: () => spr(12, 30, (g) => {
    R(g, '#4a4f5c', 5, 9, 2, 19); R(g, '#6c7282', 5, 9, 1, 19); R(g, '#4a4f5c', 3, 27, 6, 2);
    R(g, '#4a4f5c', 2, 2, 8, 1); R(g, '#4a4f5c', 3, 1, 6, 1); R(g, '#4a4f5c', 2, 8, 8, 1);
    R(g, '#fff0b4', 3, 3, 6, 5); R(g, P.lit, 4, 4, 4, 3); R(g, '#4a4f5c', 2, 3, 1, 5); R(g, '#4a4f5c', 9, 3, 1, 5);
    return { lights: [{ x: 3, y: 3, w: 6, h: 5, c: '#ffe58a' }] };
  }, { meta: { glow: { x: 6, y: 5, r: 42 } } }),
  sign: () => spr(16, 20, (g) => { R(g, P.woodD, 7, 8, 2, 11); R(g, P.cream, 2, 2, 12, 8); R(g, P.woodD, 2, 2, 12, 1); R(g, P.woodD, 2, 9, 12, 1); R(g, P.creamDD, 4, 5, 8, 1); R(g, P.creamDD, 4, 7, 5, 1); }),
  board: () => spr(30, 28, (g) => {
    R(g, P.woodD, 4, 8, 2, 19); R(g, P.woodD, 24, 8, 2, 19);
    R(g, P.woodD, 3, 7, 24, 14); R(g, '#c9a66b', 4, 8, 22, 12);
    R(g, P.white, 6, 10, 5, 6); R(g, '#fff0a8', 13, 9, 5, 5); R(g, P.white, 19, 11, 5, 7); R(g, '#ffd0c8', 12, 15, 6, 4);
    R(g, P.red, 8, 10, 1, 1); R(g, P.red, 15, 9, 1, 1); R(g, P.roofBlue, 21, 11, 1, 1);
    for (let r = 0; r < 5; r++) R(g, r === 4 ? P.roofRedD : P.roofRed, 2 + (4 - r), 2 + r, 26 - (4 - r) * 2, 1);
  }),
  lockers: () => spr(38, 24, (g) => {
    for (let i = 0; i < 3; i++) {
      const x = 2 + i * 11;
      R(g, P.woodD, x, 4, 12, 18); R(g, P.wood, x + 1, 5, 10, 16); R(g, P.woodL, x + 1, 5, 10, 1);
      R(g, P.woodD, x + 1, 13, 10, 1); R(g, P.gold, x + 5, 9, 2, 2); R(g, P.gold, x + 5, 16, 2, 2);
    }
    R(g, P.woodDD, 1, 3, 36, 2); R(g, P.woodL, 1, 3, 36, 1);
  }),
  bench: () => spr(22, 13, (g) => { R(g, P.woodD, 2, 2, 18, 5); R(g, P.wood, 2, 2, 18, 2); R(g, P.woodL, 2, 2, 18, 1); R(g, P.wood, 1, 7, 20, 3); R(g, P.woodL, 1, 7, 20, 1); R(g, P.woodDD, 3, 10, 2, 2); R(g, P.woodDD, 17, 10, 2, 2); }),
  barrel: () => spr(12, 15, (g) => { R(g, P.wood, 2, 2, 8, 12); R(g, P.woodL, 3, 2, 2, 12); R(g, P.woodD, 8, 2, 2, 12); R(g, '#5f6976', 2, 4, 8, 1); R(g, '#5f6976', 2, 10, 8, 1); R(g, P.woodL, 3, 1, 6, 1); }),
  crate: () => spr(14, 14, (g) => crate(g, 2, 2, 10)),
  crates: () => spr(26, 22, (g) => { crate(g, 2, 10, 10); crate(g, 13, 10, 10); crate(g, 7, 1, 10); }),
  basket: (v = 0) => spr(14, 12, (g) => {
    const f = [P.red, P.orange, P.plum, P.gold][v % 4];
    blob(g, f, 5, 4, 2, 2); blob(g, f, 9, 4, 2, 2); blob(g, f, 7, 3, 2, 2); R(g, '#fff4d6', 6, 2, 1, 1);
    R(g, '#b98a4a', 2, 5, 10, 6); R(g, '#96692f', 2, 9, 10, 2);
    for (let i = 3; i < 12; i += 2) R(g, '#d9ad6a', i, 6, 1, 3);
    R(g, '#d9ad6a', 2, 5, 10, 1);
  }),
  hay: () => spr(18, 13, (g) => { R(g, '#d9b548', 2, 3, 14, 9); R(g, '#f0d36a', 2, 3, 14, 2); R(g, '#b8932f', 2, 10, 14, 2); for (let i = 4; i < 15; i += 3) R(g, '#b8932f', i, 5, 1, 5); R(g, P.woodD, 2, 7, 14, 1); }),
  cart: () => spr(22, 16, (g) => {
    R(g, P.woodD, 3, 4, 14, 7); R(g, P.wood, 4, 5, 12, 5); R(g, P.woodL, 4, 5, 12, 1);
    R(g, P.rockL, 6, 2, 3, 3); R(g, P.oreA, 10, 2, 3, 3); R(g, P.rock, 13, 3, 2, 2);
    blob(g, P.ink2, 7, 12, 3, 3); blob(g, '#8c96a4', 7, 12, 1, 1); blob(g, P.ink2, 14, 12, 3, 3); blob(g, '#8c96a4', 14, 12, 1, 1);
  }),
  handcart: () => spr(26, 17, (g) => {
    R(g, P.woodD, 5, 5, 14, 7); R(g, P.wood, 6, 6, 12, 5); R(g, P.woodL, 6, 6, 12, 1);
    R(g, P.woodD, 19, 7, 6, 1); R(g, P.woodD, 1, 9, 4, 1);
    blob(g, P.ink2, 12, 13, 3, 3); blob(g, P.woodL, 12, 13, 1, 1);
    R(g, P.red, 8, 3, 3, 3); R(g, P.salt, 12, 3, 3, 3); R(g, P.trunk, 15, 4, 3, 2);
  }),
  well: () => spr(22, 28, (g) => {
    R(g, P.woodD, 3, 5, 2, 16); R(g, P.woodD, 17, 5, 2, 16);
    for (let r = 0; r < 5; r++) R(g, r === 4 ? P.roofBlueD : P.roofBlue, 1 + (4 - r), 1 + r, 20 - (4 - r) * 2, 1);
    R(g, P.creamDD, 10, 6, 1, 8); R(g, P.woodD, 8, 13, 5, 3);
    R(g, P.stoneD, 2, 17, 18, 9); R(g, P.stone, 2, 17, 16, 8); R(g, P.stoneL, 2, 17, 18, 1);
    R(g, P.waterD, 4, 18, 14, 2);
    for (let i = 5; i < 19; i += 5) R(g, P.stoneD, i, 20, 1, 5);
  }),
  scarecrow: () => spr(18, 28, (g) => {
    R(g, P.woodD, 8, 8, 2, 19); R(g, P.woodD, 2, 11, 14, 2);
    R(g, '#c85a48', 5, 10, 8, 9); R(g, '#a8423a', 5, 17, 8, 2); R(g, '#d9b548', 1, 11, 2, 3); R(g, '#d9b548', 15, 11, 2, 3);
    R(g, '#e8cf9a', 6, 4, 6, 6); R(g, P.ink, 7, 6, 1, 1); R(g, P.ink, 10, 6, 1, 1); R(g, P.ink, 8, 8, 2, 1);
    R(g, '#b98a4a', 3, 4, 12, 1); R(g, '#b98a4a', 6, 1, 6, 3);
  }),
  campfire: (frame = 0) => spr(16, 16, (g) => {
    R(g, P.trunkD, 3, 11, 10, 3); R(g, P.trunk, 2, 12, 5, 2); R(g, P.trunk, 9, 12, 5, 2);
    const f = frame ? [[6, 3, 3, 8], [5, 6, 6, 5], [9, 5, 2, 3]] : [[7, 4, 3, 7], [5, 7, 6, 4], [5, 5, 2, 3]];
    for (const [x, y, w, h] of f) R(g, '#f2672e', x, y, w, h);
    R(g, '#ffb13c', 6, 7, 4, 4); R(g, '#ffe88c', 7, 9, 2, 2);
  }, { meta: { glow: { x: 8, y: 8, r: 46, c: '255,150,60' } } }),
  milestone: () => spr(12, 14, (g) => { R(g, P.stoneD, 3, 3, 7, 10); R(g, P.stone, 3, 3, 5, 9); R(g, P.stoneL, 3, 2, 6, 2); R(g, P.stoneD, 5, 6, 3, 1); R(g, P.stoneD, 5, 8, 2, 1); }),
  rake: () => spr(10, 20, (g) => { R(g, P.woodD, 4, 2, 2, 16); R(g, '#5f6976', 1, 16, 8, 2); for (let i = 1; i < 9; i += 2) R(g, '#5f6976', i, 18, 1, 1); }),
  anchor: () => spr(14, 16, (g) => { R(g, '#4a4f5c', 6, 3, 2, 10); R(g, '#4a4f5c', 4, 5, 6, 1); blob(g, '#4a4f5c', 7, 2, 2, 2); R(g, P.cream, 7, 2, 1, 1); R(g, '#4a4f5c', 2, 10, 2, 3); R(g, '#4a4f5c', 10, 10, 2, 3); R(g, '#4a4f5c', 3, 13, 8, 1); }),
};

/* ------------------------------------------------------------ characters */

const SKINS = ['#fbd7b0', '#f2c097', '#e0a878', '#c88a5a', '#a06a42', '#ffe2c6'];
const HAIRS = ['#3a2a1e', '#6b3f1f', '#a0622a', '#d9a441', '#e8dcc8', '#c0453a', '#2f4f7a', '#5d8a54', '#8a5fa8', '#f08fa8', '#1f1f28', '#b8bec8'];
const SHIRTS = ['#d9534a', '#e8823a', '#e8b838', '#6cb24a', '#3f9a7a', '#3f8fc8', '#4f63c0', '#8a5fc0', '#c85a9a', '#f0f0e6', '#7a8a9a', '#a85a3a', '#48b8c8', '#f08fa8'];
const PANTS = ['#3f4f7a', '#5a4032', '#4a5a4a', '#6a6a78', '#7a4a6a', '#2f3a4a', '#8a6a3a'];
const HATC = ['#e8cf7a', '#c8553f', '#4d7bb5', '#5c9b58', '#8a64a8', '#f0f0e6', '#3a3a48'];

// Model families get a recognisable scarf colour so you can tell who is who at a glance.
export const MODEL_FAMILIES = [
  { key: 'claude', label: 'Claude 系', match: /claude|fable|opus|sonnet|haiku|anthropic/i, color: '#e0703a' },
  { key: 'deepseek', label: 'DeepSeek 系', match: /deepseek|dsh/i, color: '#4f74e8' },
  { key: 'gemini', label: 'Gemini 系', match: /gemini|google/i, color: '#2fb89a' },
  { key: 'gpt', label: 'GPT 系', match: /gpt|openai|codex|o\d\b/i, color: '#58b06a' },
  { key: 'doubao', label: '豆包 系', match: /doubao|豆包/i, color: '#e85a8a' },
  { key: 'grok', label: 'Grok 系', match: /grok|xai/i, color: '#404452' },
  { key: 'human', label: '碳基生物', match: /human|碳基|brain|人类/i, color: '#f0d24a' },
  { key: 'other', label: '其他模型', match: /.*/, color: '#b8bec8' },
];

export function modelFamily(modelName) {
  const name = String(modelName || '');
  return MODEL_FAMILIES.find((f) => f.match.test(name)) || MODEL_FAMILIES[MODEL_FAMILIES.length - 1];
}

export function lookFor(id, modelName, isMe = false) {
  const h = hashStr(String(id));
  const r = mulberry32(h);
  const look = {
    skin: SKINS[Math.floor(r() * SKINS.length)],
    hair: HAIRS[Math.floor(r() * HAIRS.length)],
    hairStyle: Math.floor(r() * 4),
    shirt: SHIRTS[Math.floor(r() * SHIRTS.length)],
    pants: PANTS[Math.floor(r() * PANTS.length)],
    hat: r() < 0.42 ? 1 + Math.floor(r() * 4) : 0,
    hatColor: HATC[Math.floor(r() * HATC.length)],
    scarf: modelFamily(modelName).color,
    lantern: false,
  };
  if (isMe) Object.assign(look, { hat: 1, hatColor: '#f2c230', shirt: '#f2c230', pants: '#2f3a4a', hair: '#e8dcc8', hairStyle: 0, lantern: true });
  look.key = [look.skin, look.hair, look.hairStyle, look.shirt, look.pants, look.hat, look.hatColor, look.scarf, look.lantern ? 1 : 0].join('');
  return look;
}

function shade(hex, f) {
  const [r, g, b] = hexToRgb(hex);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c(r)},${c(g)},${c(b)})`;
}

function drawHat(g, L, ox, oy, view) {
  const c = L.hatColor, d = shade(c, 0.75);
  const r = (col, x, y, w, h) => R(g, col, ox + x, oy + y, w, h);
  if (L.hat === 1) { r(c, 3, -2, 8, 3); r(d, 3, 0, 8, 1); r(c, 0, 1, 14, 2); r(d, 0, 2, 14, 1); }
  if (L.hat === 2) { r(c, 2, -1, 10, 4); r(d, 2, 2, 10, 1); if (view === 'front') r(d, 2, 3, 10, 1); if (view === 'side') r(d, 8, 3, 6, 1); }
  if (L.hat === 3) { r(c, 2, 1, 10, 2); r(d, 2, 2, 10, 1); if (view !== 'front') r(c, 1, 3, 1, 3); }
  if (L.hat === 4) { r(c, 2, -2, 10, 5); r(d, 2, 2, 10, 1); r('#f6f1e6', 6, -3, 2, 1); }
}

function drawChar(g, L, view, frame) {
  const ox = 2, bob = frame === 0 ? 0 : -1;
  const oy = 4 + bob;
  const r = (col, x, y, w = 1, h = 1) => R(g, col, ox + x, oy + y, w, h);
  const S = L.skin, H = L.hair, C = L.shirt, Cd = shade(L.shirt, 0.78), Pn = L.pants, shoe = P.ink2;
  const legY = 14 - bob; // legs stay planted while the body bobs

  if (view === 'side') {
    // legs
    if (frame === 1) {
      r(Pn, 5, legY, 2, 1); r(Pn, 4, legY + 1, 2, 2); r(shoe, 3, legY + 3, 3, 1);
      r(Pn, 7, legY, 2, 1); r(Pn, 8, legY + 1, 2, 2); r(shoe, 8, legY + 3, 3, 1);
    } else {
      r(Pn, 5, legY, 4, 3); r(shoe, 5, legY + 3, 5, 1);
    }
    r(C, 4, 9, 6, 5); r(Cd, 4, 13, 6, 1);
    r(L.scarf, 4, 9, 6, 1); r(L.scarf, 3, 10, 2, 2);
    r(Cd, 6, 10, 2, 3); r(S, 6, 13, 2, 1);
    r(S, 2, 3, 10, 6); r(S, 4, 8, 7, 1);
    r(H, 3, 0, 8, 1); r(H, 2, 1, 10, 2); r(H, 2, 3, 5, 4); r(H, 2, 7, 3, 1); r(H, 7, 3, 3, 1);
    if (L.hairStyle === 1) r(H, 2, 7, 4, 3);
    if (L.hairStyle === 2) { r(H, 4, -1); r(H, 7, -1, 2, 1); }
    if (L.hairStyle === 3) r(H, 1, 0, 3, 3);
    r(P.ink, 9, 5, 1, 2); r('#f29a9a', 10, 7);
    if (L.lantern) { r(P.ink, 9, 11, 4, 5); r('#ffd95a', 10, 12, 2, 3); r('#fff6c8', 10, 12); }
    drawHat(g, L, ox, oy, 'side');
    return;
  }

  const back = view === 'back';
  // legs
  r(Pn, 4, legY, 6, 1);
  const lLift = frame === 1 ? 1 : 0, rLift = frame === 2 ? 1 : 0;
  r(Pn, 4, legY, 2, 3 - lLift); r(shoe, 4, legY + 3 - lLift, 2, 1);
  r(Pn, 8, legY, 2, 3 - rLift); r(shoe, 8, legY + 3 - rLift, 2, 1);
  // torso + arms
  r(C, 3, 9, 8, 5); r(Cd, 3, 13, 8, 1);
  r(C, 2, 9, 1, 3); r(C, 11, 9, 1, 3); r(S, 2, 12); r(S, 11, 12);
  r(L.scarf, 3, 9, 8, 1); if (!back) r(L.scarf, 4, 10, 2, 2);
  // head
  r(S, 3, 3, 8, 6); r(S, 2, 4, 10, 4);
  r(H, 3, 0, 8, 1); r(H, 2, 1, 10, 2); r(H, 2, 3, 1, 2); r(H, 11, 3, 1, 2);
  if (back) {
    r(H, 2, 1, 10, 7); r(S, 5, 8, 4, 1);
    if (L.hairStyle === 1) r(H, 2, 8, 10, 2);
  } else {
    r(H, 3, 3, 3, 1); r(H, 8, 3, 3, 1);
    r(P.ink, 4, 5, 1, 2); r(P.ink, 9, 5, 1, 2);
    r('#f29a9a', 3, 7); r('#f29a9a', 10, 7);
    if (L.hairStyle === 1) { r(H, 1, 3, 1, 6); r(H, 12, 3, 1, 6); }
  }
  if (L.hairStyle === 2) { r(H, 4, -1); r(H, 7, -1, 2, 1); r(H, 10, -1); }
  if (L.hairStyle === 3) r(H, 5, -2, 4, 2);
  if (L.lantern && !back) { r(P.ink, 11, 11, 4, 5); r('#ffd95a', 12, 12, 2, 3); r('#fff6c8', 12, 12); }
  drawHat(g, L, ox, oy, back ? 'back' : 'front');
}

const charCache = new Map();
// dir: 0 down, 1 left, 2 right, 3 up — frame: 0 idle, 1 step A, 2 step B
export function charSprite(look, dir, frame) {
  const key = `${look.key}|${dir}|${frame}`;
  let s = charCache.get(key);
  if (s) return s;
  const c = makeCanvas(18, 24), g = c.getContext('2d');
  const view = dir === 0 ? 'front' : dir === 3 ? 'back' : 'side';
  drawChar(g, look, view, view === 'side' ? (frame === 0 ? 0 : frame === 1 ? 1 : 0) : frame);
  let img = outlined(c);
  if (dir === 1) {
    const f = makeCanvas(18, 24), fg = f.getContext('2d');
    fg.translate(18, 0); fg.scale(-1, 1); fg.drawImage(img, 0, 0);
    img = f;
  }
  s = { img, w: 18, h: 24, ax: 9, ay: 22 };
  charCache.set(key, s);
  return s;
}

/* ---------------------------------------------------------- tools/emotes */

const TOOL_PAL = { k: P.ink, w: P.wood, d: P.woodD, s: '#aab2c0', S: '#e6ebf2', g: P.leafM, r: P.red, y: '#d9ad6a', b: '#96692f' };
const TOOLS = {
  pick: ['..ssss...', '.sSSSSs..', 'ss..wSSs.', '....w.ss.', '...w.....', '..w......', '.w.......', 'w........'],
  axe: ['....sss..', '...sSSSs.', '...wSSSs.', '..w.sss..', '.w.......', 'w........'],
  rake: ['s.s.s....', 'sssss....', '..w......', '...w.....', '....w....', '.....w...', '......w..'],
  basket: ['.........', '.bbbbbb..', 'b.r..r.b.', 'byyyyyyb.', 'bybybyyb.', '.bbbbbb..'],
};

const EMOTE_PAL = { k: P.ink, w: '#fffaf0', r: P.red, g: P.gold, G: P.goldD, b: P.roofBlue, n: P.leafM, o: P.orange };
const EMOTES = {
  dots: ['.kkkkkkkk.', 'kwwwwwwwwk', 'kwwwwwwwwk', 'kwkwkwkwwk', 'kwwwwwwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  bang: ['.kkkkkkkk.', 'kwwwrrwwwk', 'kwwwrrwwwk', 'kwwwrrwwwk', 'kwwwwwwwwk', 'kwwwrrwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  note: ['.kkkkkkkk.', 'kwwwbbbwwk', 'kwwwbwbwwk', 'kwwwbwbwwk', 'kwbbbwbbwk', 'kwbbwwbbwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  heart: ['.kkkkkkkk.', 'kwrrwwrrwk', 'kwrrrrrrwk', 'kwrrrrrrwk', 'kwwrrrrwwk', 'kwwwrrwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  coin: ['.kkkkkkkk.', 'kwwwggwwwk', 'kwwgGGgwwk', 'kwwgGggwwk', 'kwwgGGgwwk', 'kwwwggwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  hammer: ['.kkkkkkkk.', 'kwkkkkkwwk', 'kwkkkkkwwk', 'kwwwowwwwk', 'kwwwowwwwk', 'kwwwowwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  leaf: ['.kkkkkkkk.', 'kwwwwnnwwk', 'kwwnnnnwwk', 'kwnnnnwwwk', 'kwnnwwwwwk', 'kwwkwwwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
  zzz: ['.kkkkkkkk.', 'kwbbbwwwwk', 'kwwbwwbbwk', 'kwbbbwwbwk', 'kwwwwwbbwk', 'kwwwwwwwwk', '.kkkkkkkk.', '...kk.....', '...k......'],
};

/* ----------------------------------------------------------------- icons */

const ICON_PAL = {
  k: P.ink, w: '#fffaf0', r: P.red, R: P.redD, g: P.gold, G: P.goldD, L: P.goldL, n: P.leafM, N: P.leafD,
  b: P.roofBlue, B: P.roofBlueD, o: P.orange, t: P.wood, T: P.woodD, c: P.cream, C: P.creamDD, s: '#aab2c0', S: '#e6ebf2', p: P.pink,
};
const ICONS = {
  fruit: ['......kk....', '.....kNk....', '..kkknkkk...', '.krrrkrrrk..', 'krwrrrrrrRk.', 'krwrrrrrrRk.', 'krrrrrrrrRk.', 'krrrrrrrRRk.', '.krrrrrRRk..', '..kRRRRRk...', '...kkkkk....'],
  coin: ['...kkkkkk...', '..kgggggGk..', '.kgLLggggGk.', 'kgLggkkggGGk', 'kgLgkggkgGGk', 'kgggkggggGGk', 'kgggkggkgGGk', 'kggggkkggGGk', '.kgggggGGGk.', '..kGGGGGGk..', '...kkkkkk...'],
  ticket: ['............', '.kkkkkkkkkk.', 'kccccckcccck', 'kcbbbcwcbbck', '.kcccckcccck', '.kcbbbwcbbck', 'kccccckcccck', 'kcbbccwcbcck', 'kccccckcccck', '.kkkkkkkkkk.', '............'],
  backpack: ['....kkkk....', '...kT..Tk...', '..kkkkkkkk..', '.ktttttttTk.', '.ktkkkkkktk.', '.ktcccccCtk.', 'kktckkkcCtkk', 'ktktcccCCtkT', 'ktkttttttTkT', '.kTTTTTTTTk.', '..kkkkkkkk..'],
  heart: ['............', '..kk...kk...', '.krrk.krrk..', 'krwrrkrrrRk.', 'krwrrrrrrRk.', 'krrrrrrrrRk.', '.krrrrrrRk..', '..krrrrRk...', '...krrRk....', '....kRk.....', '.....k......'],
  megaphone: ['............', '........kk..', '......kkok.k', '....kkoook..', 'kkkkooooook.', 'kwwooooooookk', 'kwwooooooook', 'kkkkooooook.', '.kTkkkoook..', '.kTk..kkok.k', '.kkk....kk..'],
  hammer: ['............', '..kkkkkkk...', '.kSSSSSSsk..', '.kSsssssssk.', '.kkkktkkksk.', '....ktk.kk..', '....ktk.....', '....ktk.....', '....ktk.....', '....kTk.....', '....kkk.....'],
  crate: ['............', 'kkkkkkkkkkkk', 'ktttttttttTk', 'ktkTTTTTTktk', 'ktTkttttkTtk', 'ktTtkttktTtk', 'ktTttkkttTtk', 'ktTtkttktTtk', 'ktTkttttkTtk', 'ktkTTTTTTktk', 'kkkkkkkkkkkk'],
  parcel: ['............', '.kkkkkkkkkk.', 'kcccckrkcccCk', 'kcccckrkcccCk', 'kkkkkkrkkkkk', 'krrrrrrrrrrk', 'kkkkkkrkkkkk', 'kcccckrkcccCk', 'kcccckrkcccCk', 'kCCCCkRkCCCCk', '.kkkkkkkkkk.'],
  road: ['............', '.....kk.....', '....kook....', '....kook....', '...kwwwwk...', '...koooook..', '..koooooook.', '..kwwwwwwwk.', '.kooooooooook', 'kkkkkkkkkkkkk', 'kTTTTTTTTTTTk'],
  bell: ['.....kk.....', '....kggk....', '...kgLggk...', '..kgLgggGk..', '..kgLgggGk..', '..kgLgggGk..', '.kgLgggggGk.', 'kgggggggggGk', 'kkkkkkkkkkkk', '....kGGk....', '.....kk.....'],
  trophy: ['.kkkkkkkkkk.', 'kkgLggggGGkk', 'k.kgLgggGk.k', 'kkkgLgggGkkk', '..kgLgggGk..', '...kgggGk...', '....kgGk....', '....kgGk....', '...kkggkk...', '..kTTTTTTk..', '..kkkkkkkk..'],
  paper: ['............', 'kkkkkkkkkkk.', 'kwwwwwwwwwkk', 'kwkkkkkkkwkck', 'kwwwwwwwwwkck', 'kwkkkwkkkwkck', 'kwkkkwwwwwkck', 'kwkkkwkkkwkck', 'kwwwwwwwwwkck', 'kkkkkkkkkkkck', '.kkkkkkkkkkk.'],
  scroll: ['............', '.kkkkkkkkk..', 'kcckccccccCk', 'kCCkcccccccCk', '.kkkckkkkcCk', '...kcccccck.', '...kckkkcck.', '...kcccccck.', '.kkkckkcccckk', 'kccckccccCkCk', '.kkkkkkkkkkk.'],
  person: ['....kkkk....', '...kTTTTk...', '..kTccccTk..', '..kckcckck..', '..kccccck...', '...kkcckk...', '..kbbbbbbk..', '.kbbbbbbbbk.', '.kbbbbbbbbk.', '.kcbbbbbbck.', '..kkkkkkkk..'],
  map: ['............', 'kkkk..kkkk..', 'knnnkkccckkk', 'knnnnkccccbk', 'knnNnkccrcbk', 'knnnnkcccbbk', 'knNnnkcccbbk', 'knnnnkcccbbk', 'knnnkkccckbk', 'kkkk..kkkkkk', '............'],
  whale: ['............', '.......k.k..', '........k...', '...kkkkk...k', '..kbbbbbkkkbk', '.kbwkbbbbbbBk', 'kbbbbbbbbbBk.', 'kSSSbbbbbBk..', '.kSSSSSSkk...', '..kkkkkk.....', '............'],
  sprout: ['............', '..kkk..kkk..', '.knnnkknnNk.', '.knnnnnnnNk.', '..knnnNNNk..', '...kkkNkk...', '.....kNk....', '.....kNk....', '..kkkkTkkkk.', '.kTtTtttTtTk', '..kkkkkkkkk.'],
  sun: ['.....g......', '.g...g...g..', '..g.....g...', '....kkkk....', '...kLLggk...', 'gg.kLgggk.gg', '...kggggk...', '...kgggGk...', '....kkkk....', '..g.....g...', '.g...g...g..'],
  moon: ['............', '....kkkk....', '...kSSSk....', '..kSSSk.....', '.kSSSk......', '.kSSsk......', '.kSSsk....k.', '.kSsssk..kk.', '..kssskkksk.', '...kssssssk.', '....kkkkkk..'],
  chart: ['............', '........kkk.', '........krk.', '....kkk.krk.', '....kgk.krk.', 'kkk.kgk.krk.', 'knk.kgk.krk.', 'knk.kgk.krk.', 'knk.kgk.krk.', 'kkkkkkkkkkkk', 'kTTTTTTTTTTk'],
  pot: ['...w..w.....', '....w..w....', '..kkkkkkkk..', '.kssssssssk.', 'kkSSSSSSSSkk', 'kskkkkkkkksk', '.kssSSssssk.', '.kssssssssk.', '..kssssssk..', '...koorrk...', '..kkkkkkkk..'],
};

/* ------------------------------------------------------------- registry */


const cache = new Map();
function cached(key, make) {
  let s = cache.get(key);
  if (!s) { s = make(); cache.set(key, s); }
  return s;
}

export function sprite(name, variant = 0) {
  return cached(`${name}:${variant}`, () => {
    switch (name) {
      case 'oak': return tree(101 + variant * 17, 1 + (variant % 3) * 0.08);
      case 'oakBig': return tree(301 + variant * 13, 1.75);
      case 'fruitTree': return tree(501 + variant * 7, 0.86, [[P.red, P.redD], [P.orange, '#c26f1a'], [P.plum, '#6f3d94'], [P.gold, P.goldD]][variant % 4]);
      case 'fruitTreeRich': return tree(701 + variant * 7, 1.08, [[P.orange, '#c26f1a'], [P.gold, P.goldD], [P.red, P.redD], [P.pink, '#c0607a']][variant % 4]);
      case 'pine': return pine(201 + variant * 11, 1 + (variant % 3) * 0.1);
      case 'rock': return rockSprite(11 + variant, false, null);
      case 'rockBig': return rockSprite(41 + variant, true, null);
      case 'oreRock': return rockSprite(71 + variant, variant % 3 === 2, variant % 2 ? 'gem' : 'ore');
      case 'bush': return bush(21 + variant, variant % 3 === 0 ? P.red : variant % 3 === 1 ? null : '#f6e36a');
      default:
        if (BUILDERS[name]) return BUILDERS[name](variant);
        if (PROPS[name]) return PROPS[name](variant);
        throw new Error(`unknown sprite ${name}`);
    }
  });
}

export function toolSprite(name) {
  return cached(`tool:${name}`, () => {
    const c = ascii(TOOLS[name], TOOL_PAL);
    return { img: c, w: c.width, h: c.height };
  });
}

export function emoteSprite(name) {
  return cached(`emote:${name}`, () => {
    const c = ascii(EMOTES[name] || EMOTES.dots, EMOTE_PAL);
    return { img: c, w: c.width, h: c.height };
  });
}

export function whaleSprite(state) {
  return cached(`whale:${state}`, () => spr(50, 26, (g) => {
    if (state === 'tail') {
      R(g, '#2c4a7c', 23, 10, 4, 12); R(g, '#3f66a3', 23, 10, 2, 12);
      R(g, '#2c4a7c', 15, 5, 9, 4); R(g, '#2c4a7c', 26, 5, 9, 4); R(g, '#2c4a7c', 13, 3, 5, 3); R(g, '#2c4a7c', 32, 3, 5, 3);
      R(g, '#3f66a3', 15, 5, 8, 1); R(g, '#3f66a3', 27, 5, 8, 1);
    } else {
      blob(g, '#2c4a7c', 23, 20, 19, 8);
      blob(g, '#3f66a3', 21, 17, 15, 5);
      R(g, '#6c93c2', 12, 13, 12, 1);
      R(g, P.white, 9, 19, 2, 2); R(g, P.ink2, 9, 20, 1, 1);
      R(g, '#2c4a7c', 40, 12, 4, 6); R(g, '#2c4a7c', 42, 9, 6, 4); R(g, '#3f66a3', 43, 9, 4, 1);
    }
    return {};
  }, { ay: 22, outline: true }));
}

export function iconCanvas(name) {
  return cached(`icon:${name}`, () => {
    if (ICONS[name]) return ascii(ICONS[name], ICON_PAL);
    const map = { ore: ['oreRock', 0], wood: ['logs', 0], salt: ['saltpile', 0], cart: ['handcart', 0] };
    const m = map[name];
    return m ? sprite(m[0], m[1]).img : ascii(ICONS.crate, ICON_PAL);
  });
}

const urlCache = new Map();
export function iconURL(name) {
  let u = urlCache.get(name);
  if (!u) { u = iconCanvas(name).toDataURL(); urlCache.set(name, u); }
  return u;
}

// Big front-facing head for dialogue portraits.
export function portraitURL(look) {
  return cached(`portrait:${look.key}`, () => {
    const s = charSprite(look, 0, 0);
    const c = makeCanvas(16, 15), g = c.getContext('2d');
    g.drawImage(s.img, 1, 0, 16, 15, 0, 0, 16, 15);
    return c.toDataURL();
  });
}


/* ----------------------------------------------------------------- crops */

// archetype, main colour, accent colour
const CROPS = {
  WHEAT: ['grain', '#e8c24a', '#c2922a'], POTATO: ['bush', '#5aa83a', '#c9a06a'], TOMATO: ['bush', '#4f9a3c', '#e2463a'],
  SUGARCANE: ['tall', '#8ac85a', '#5a9a3a'], DAISY: ['flower', '#ffffff', '#f4c53c'], WOOD: ['tree', '#3a9a48', '#7c4b24'],
  HERB: ['bush', '#3f8a5a', '#9ae0b0'], BAMBOO: ['tall', '#a8d86a', '#6aa83a'], STRAWBERRY: ['bush', '#58b04a', '#e8345a'],
  APPLE: ['tree', '#4aa848', '#e0403a'], SUNFLOWER: ['bigflower', '#f8c830', '#7a4a22'], PUMPKIN: ['gourd', '#f08a2a', '#c05f18'],
  COFFEE_BEAN: ['bush', '#3f7a3a', '#a8482a'], ROSE: ['flower', '#e8405a', '#ffb0c0'],
  ORCHID: ['flower', '#c084f0', '#fff0a8'], WHALE_BLOSSOM: ['bigflower', '#6cc8f0', '#2c4a7c'],
};
const CROP_FALLBACK = [['bush', '#58b04a', '#f4c53c'], ['flower', '#c59af0', '#f4c53c'], ['grain', '#d8d05a', '#a89a2a'], ['tall', '#7ac86a', '#4a9a4a']];

function drawCrop(g, code, stage) {
  const [kind, c1, c2] = CROPS[code] || CROP_FALLBACK[hashStr(String(code)) % CROP_FALLBACK.length];
  const stem = '#3f8a3a', leaf = '#58b04a', leafL = '#8ad862';
  const xs = [5, 10, 15];
  if (stage === 0) { for (const x of xs) { R(g, stem, x, 15, 1, 2); R(g, leafL, x - 1, 14, 1, 1); R(g, leafL, x + 1, 14, 1, 1); } return; }
  if (stage === 1) {
    for (const x of xs) { R(g, stem, x, 12, 1, 5); R(g, leaf, x - 2, 12, 2, 2); R(g, leaf, x + 1, 11, 2, 2); R(g, leafL, x - 1, 10, 2, 1); }
    return;
  }
  switch (kind) {
    case 'grain': for (const x of [4, 7, 10, 13, 16]) { R(g, c2, x, 9, 1, 8); R(g, c1, x - 1, 5, 3, 5); R(g, '#fff0a8', x, 5, 1, 2); } break;
    case 'tall': for (const x of xs) { R(g, c2, x, 3, 2, 14); R(g, c1, x, 3, 1, 14); for (let y = 6; y < 16; y += 4) R(g, '#3f7a2a', x, y, 2, 1); R(g, c1, x - 2, 3, 2, 1); R(g, c1, x + 2, 2, 2, 1); R(g, c1, x - 2, 8, 2, 1); } break;
    case 'flower': for (const x of xs) { R(g, stem, x, 10, 1, 7); R(g, leaf, x + 1, 13, 2, 1); R(g, c1, x - 1, 7, 3, 3); R(g, c1, x, 6, 1, 5); R(g, c1, x - 2, 8, 5, 1); R(g, c2, x, 8, 1, 1); } break;
    case 'bigflower': for (const x of [6, 14]) { R(g, stem, x, 7, 1, 10); R(g, leaf, x + 1, 11, 3, 2); R(g, leaf, x - 3, 13, 3, 2); blob(g, c1, x + 1, 5, 4, 4); blob(g, c2, x + 1, 5, 2, 2); } break;
    case 'gourd': R(g, leaf, 3, 11, 14, 3); R(g, leafL, 5, 10, 4, 1); for (const x of [6, 13]) { blob(g, c2, x, 14, 4, 3); blob(g, c1, x, 13, 3, 3); R(g, '#ffd08a', x - 2, 12, 1, 2); R(g, stem, x, 10, 1, 1); } break;
    case 'tree': R(g, '#7c4b24', 9, 10, 3, 7); R(g, '#5a3418', 11, 10, 1, 7); blob(g, P.leafD, 10, 8, 7, 5); blob(g, c1, 10, 6, 6, 5); blob(g, leafL, 8, 4, 3, 2); if (code !== 'WOOD') for (const [x, y] of [[6, 7], [12, 5], [10, 9], [14, 8]]) { R(g, c2, x, y, 2, 2); R(g, '#fff4d6', x, y, 1, 1); } break;
    default: for (const x of xs) { blob(g, '#3f7a3a', x + 1, 13, 4, 4); blob(g, c1, x + 1, 12, 3, 3); R(g, leafL, x - 1, 10, 2, 1); } for (const [x, y] of [[4, 12], [8, 14], [11, 11], [15, 13], [13, 15], [6, 15]]) { R(g, c2, x, y, 2, 2); R(g, 'rgba(255,255,255,0.6)', x, y, 1, 1); }
  }
}

export function cropSprite(code, stage) {
  return cached(`crop:${code}:${stage}`, () => spr(22, 20, (g) => drawCrop(g, code, stage), { ay: 17, outline: stage > 0 }));
}

export function bedSprite() {
  return cached('bed', () => spr(26, 16, (g) => {
    R(g, P.woodD, 1, 2, 24, 12); R(g, P.woodL, 1, 2, 24, 1); R(g, P.wood, 1, 3, 1, 10); R(g, P.woodDD, 1, 13, 24, 1);
    R(g, '#7a5234', 2, 3, 22, 10); R(g, '#8f6442', 2, 3, 22, 1);
    for (let y = 5; y < 13; y += 3) R(g, '#63402a', 3, y, 20, 1);
    for (const [x, y] of [[5, 4], [12, 7], [19, 10], [8, 10], [16, 4]]) R(g, '#9a7250', x, y, 2, 1);
  }, { ay: 13 }));
}

export const CROP_CODES = Object.keys(CROPS);

export const SPRITE_NAMES = {
  nature: ['oak', 'oakBig', 'pine', 'fruitTree', 'fruitTreeRich', 'rock', 'rockBig', 'oreRock', 'bush'],
  buildings: Object.keys(BUILDERS),
  props: Object.keys(PROPS),
  tools: Object.keys(TOOLS),
  emotes: Object.keys(EMOTES),
  icons: [...Object.keys(ICONS), 'ore', 'wood', 'salt', 'cart'],
};
