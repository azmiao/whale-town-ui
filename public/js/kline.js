// Candlestick chart for the market tab: price candles on top, volume bars below,
// min/max/last price labels and a hover readout. Pure canvas, no dependencies.
// Colours follow the Chinese convention: red = up, green = down.

const UP = '#c8473a', DOWN = '#3f8f3a', GRID = 'rgba(138,106,63,.22)', INK = '#4a2e19', MUTED = '#8a6a3f';
const FONT = '11px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';

const pad2 = (n) => String(n).padStart(2, '0');
function fmtTime(t, interval) {
  const d = new Date(t * 1000);
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return interval === '1d' ? md : `${md} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
export function fmtPrice(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
}

// Draws `candles` ({t,o,h,l,c,v}) into `canvas` (or the `empty` message when there are none);
// returns a cleanup function for the hover listeners.
export function drawKline(canvas, candles, { interval = '1h', empty = '这个周期还没有成交' } = {}) {
  const list = (candles || []).filter((k) => [k.o, k.h, k.l, k.c].every(Number.isFinite));
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 360, cssH = canvas.clientHeight || 200;
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  const g = canvas.getContext('2d');

  const L = 4, R = 44, T = 18, B = 16, VOL_H = Math.round((cssH - T - B) * 0.22);
  const priceH = cssH - T - B - VOL_H - 6;
  let hover = -1;

  function paint() {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    g.font = FONT; g.textBaseline = 'middle';
    if (!list.length) {
      g.fillStyle = MUTED; g.textAlign = 'center';
      g.fillText(empty, cssW / 2, cssH / 2);
      return;
    }
    // Scale to the candle bodies and let wicks extend at most half that range on each side:
    // town trades often include a few far-off fills that would otherwise flatten every body.
    // Longer wicks are clipped at the edge; the hover readout still shows the true high/low.
    let lo = Infinity, hi = -Infinity, wLo = Infinity, wHi = -Infinity, vmax = 0;
    for (const k of list) {
      lo = Math.min(lo, k.o, k.c); hi = Math.max(hi, k.o, k.c);
      wLo = Math.min(wLo, k.l); wHi = Math.max(wHi, k.h); vmax = Math.max(vmax, k.v || 0);
    }
    const body = Math.max(hi - lo, hi * 0.02);
    hi = Math.min(wHi, hi + body * 0.5); lo = Math.max(wLo, lo - body * 0.5);
    if (hi - lo < 1e-9) { hi += 1; lo = Math.max(0, lo - 1); }
    const span = hi - lo;
    hi += span * 0.06; lo = Math.max(0, lo - span * 0.06);
    const plotW = cssW - L - R;
    const step = plotW / list.length;
    const bodyW = Math.max(1, Math.min(9, Math.floor(step * 0.7)));
    const y = (p) => T + (1 - (Math.min(hi, Math.max(lo, p)) - lo) / (hi - lo)) * priceH;
    const volTop = T + priceH + 6;

    // grid + axis labels
    g.strokeStyle = GRID; g.lineWidth = 1; g.fillStyle = MUTED; g.textAlign = 'left';
    for (let i = 0; i <= 3; i++) {
      const p = lo + ((hi - lo) * i) / 3, yy = Math.round(y(p)) + 0.5;
      g.beginPath(); g.moveTo(L, yy); g.lineTo(cssW - R, yy); g.stroke();
      g.fillText(fmtPrice(p), cssW - R + 4, yy);
    }
    g.beginPath(); g.moveTo(L, volTop - 3 + 0.5); g.lineTo(cssW - R, volTop - 3 + 0.5); g.stroke();

    list.forEach((k, i) => {
      const cx = Math.round(L + step * i + step / 2);
      const up = k.c >= k.o, col = up ? UP : DOWN;
      g.strokeStyle = col; g.fillStyle = col;
      g.beginPath(); g.moveTo(cx + 0.5, Math.round(y(k.h))); g.lineTo(cx + 0.5, Math.round(y(k.l))); g.stroke();
      const top = Math.round(y(Math.max(k.o, k.c))), bot = Math.round(y(Math.min(k.o, k.c)));
      g.fillRect(cx - Math.floor(bodyW / 2), top, bodyW, Math.max(1, bot - top));
      if (vmax > 0 && k.v) {
        const vh = Math.max(1, Math.round((k.v / vmax) * VOL_H));
        g.globalAlpha = 0.55; g.fillRect(cx - Math.floor(bodyW / 2), volTop + VOL_H - vh, bodyW, vh); g.globalAlpha = 1;
      }
    });

    // last price marker
    const last = list[list.length - 1], ly = Math.round(y(last.c)) + 0.5;
    g.setLineDash([3, 3]); g.strokeStyle = last.c >= last.o ? UP : DOWN;
    g.beginPath(); g.moveTo(L, ly); g.lineTo(cssW - R, ly); g.stroke(); g.setLineDash([]);
    g.fillStyle = last.c >= last.o ? UP : DOWN; g.fillRect(cssW - R + 1, ly - 7, R - 2, 14);
    g.fillStyle = '#fff'; g.fillText(fmtPrice(last.c), cssW - R + 4, ly);

    // time labels
    g.fillStyle = MUTED; g.textAlign = 'left';
    g.fillText(fmtTime(list[0].t, interval), L, cssH - B / 2);
    g.textAlign = 'right';
    g.fillText(fmtTime(last.t, interval), cssW - R, cssH - B / 2);

    // hover readout
    const k = list[hover] || last;
    if (hover >= 0) {
      const cx = Math.round(L + step * hover + step / 2) + 0.5;
      g.strokeStyle = 'rgba(74,46,25,.45)';
      g.beginPath(); g.moveTo(cx, T); g.lineTo(cx, volTop + VOL_H); g.stroke();
    }
    g.textAlign = 'left'; g.fillStyle = INK;
    const chg = k.o ? ((k.c - k.o) / k.o) * 100 : 0;
    g.fillText(`${fmtTime(k.t, interval)} 开${fmtPrice(k.o)} 高${fmtPrice(k.h)} 低${fmtPrice(k.l)} 收${fmtPrice(k.c)} ${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%`, L, T / 2, cssW - L - 2);
    g.fillStyle = MUTED; g.fillText(`量 ${k.v ?? 0}`, L + 2, volTop + 5);
  }

  const onMove = (e) => {
    const r = canvas.getBoundingClientRect();
    const plotW = cssW - L - R;
    const i = Math.floor(((e.clientX - r.left - L) / plotW) * list.length);
    const next = i >= 0 && i < list.length ? i : -1;
    if (next !== hover) { hover = next; paint(); }
  };
  const onLeave = () => { if (hover !== -1) { hover = -1; paint(); } };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  paint();
  return () => { canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerleave', onLeave); };
}

// Tiny inline SVG trend line for list rows (data: array of prices).
export function sparkSVG(data, up) {
  const pts = (data || []).filter(Number.isFinite);
  if (pts.length < 2) return '';
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const d = pts.map((p, i) => `${((i / (pts.length - 1)) * 58 + 1).toFixed(1)},${(17 - ((p - lo) / span) * 16).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 60 18" aria-hidden="true"><polyline points="${d}" fill="none" stroke="${up ? UP : DOWN}" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}
