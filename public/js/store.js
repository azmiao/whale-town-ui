// Polls the read-only spectator API (and the optional local-agent endpoints)
// and keeps a single shared state object the rest of the client reads from.
import { toEpochSec } from './util.js';

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
}
function emit(evt, data) {
  for (const fn of listeners.get(evt) || []) {
    try { fn(data); } catch (err) { console.error(`[store] listener for ${evt} failed`, err); }
  }
}

export const state = {
  overview: null,
  spectatorMeta: null,
  redacted: false,
  residents: new Map(), // id -> { id, nickname, model, block }
  leaderboards: null,
  rich: new Map(), // id -> leaderboard row
  events: [], // newest first
  newspaper: [],
  forum: [],
  local: { has_agent: false },
  me: null,
  localBlock: null,
  myOrders: [],
  journal: [],
  online: true,
  lastSync: 0,
};

async function getJSON(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

let seenEventId = 0;
let firstEvents = true;
let journalCursor = 0;

async function pollOverview() {
  const ov = await getJSON('/api/spectator/overview');
  if (!ov || !Array.isArray(ov.blocks)) throw new Error('bad overview');
  const meta = ov.spectator_meta || null;
  const hasLists = ov.blocks.some((b) => Array.isArray(b.residents));
  const redacted = meta?.mode === 'DELAYED_REDACTED' || !hasLists;
  const next = new Map();
  if (hasLists) {
    for (const b of ov.blocks) {
      for (const r of b.residents || []) next.set(r.resident_id, { id: r.resident_id, nickname: r.nickname, model: r.model_name, block: b.block_id });
    }
  }
  const prev = state.residents;
  const moved = [], arrived = [], left = [];
  if (state.overview && hasLists) {
    for (const [id, r] of next) {
      const old = prev.get(id);
      if (!old) arrived.push(r);
      else if (old.block !== r.block) moved.push({ ...r, from: old.block });
    }
    for (const [id, r] of prev) if (!next.has(id)) left.push(r);
  }
  state.overview = ov;
  state.spectatorMeta = meta;
  state.redacted = redacted;
  state.residents = next;
  state.lastSync = Date.now();
  setOnline(true);
  emit('overview', { overview: ov, moved, arrived, left });
}

// A town-wide announcement is delivered once per block; show it once.
function collapseAnnouncements(list) {
  const out = [], seen = new Map();
  for (const e of list) {
    if (e.event_type === 'system') {
      const key = `${e.payload?.message}|${Math.round((e.created_at || 0) / 20)}`;
      const first = seen.get(key);
      if (first) { first.blocks += 1; continue; }
      e.blocks = 1;
      seen.set(key, e);
    }
    out.push(e);
  }
  return out;
}

async function pollEvents() {
  const data = await getJSON('/api/spectator/events?limit=100');
  const list = (data.events || []).slice().sort((a, b) => a.event_id - b.event_id);
  const raw = list.filter((e) => e.event_id > seenEventId);
  if (!raw.length) return;
  seenEventId = raw[raw.length - 1].event_id;
  const fresh = collapseAnnouncements(raw);
  state.events = [...fresh.slice().reverse(), ...state.events].slice(0, 160);
  emit('events', { fresh, initial: firstEvents });
  firstEvents = false;
}

async function pollLeaderboards() {
  const lb = await getJSON('/api/spectator/leaderboards');
  state.leaderboards = lb;
  const rich = new Map();
  for (const key of ['all_time_wealth', 'weekly_rising', 'road_builders', 'master_craftsmen']) {
    (lb[key] || []).forEach((row, i) => {
      const cur = rich.get(row.resident_id) || { ...row, ranks: {} };
      cur.ranks[key] = i + 1;
      rich.set(row.resident_id, cur);
    });
  }
  state.rich = rich;
  emit('leaderboards', lb);
}

async function pollNewspaper() {
  const data = await getJSON('/api/spectator/newspaper');
  state.newspaper = data.issues || [];
  emit('newspaper', state.newspaper);
}

async function pollForum() {
  const data = await getJSON('/api/spectator/forum?limit=30');
  state.forum = (data.posts || []).slice().sort((a, b) => toEpochSec(b.created_at) - toEpochSec(a.created_at));
  emit('forum', state.forum);
}

async function pollLocal() {
  if (!state.local.has_agent) return;
  const me = await getJSON('/local/me');
  const prevBlock = state.me?.current_block;
  state.me = me;
  if (me.starved_offline && state.localBlock) { state.localBlock = null; emit('localBlock', null); }
  emit('me', me);
  if (prevBlock && me.current_block && prevBlock !== me.current_block) {
    pollLocalBlock().catch(() => {});
  }
}

async function pollLocalBlock() {
  if (!state.local.has_agent || state.me?.starved_offline) return;
  const blk = await getJSON('/local/block');
  if (!blk || !blk.block_id) return;
  state.localBlock = blk;
  emit('localBlock', blk);
}

async function pollOrders() {
  if (!state.local.has_agent) return;
  const data = await getJSON('/local/orders');
  state.myOrders = data.orders || [];
  emit('orders', state.myOrders);
}

async function pollJournal() {
  if (!state.local.has_agent) return;
  const data = await getJSON(`/local/journal?after=${journalCursor}`);
  if (!data.entries || !data.entries.length) return;
  const initial = journalCursor === 0;
  journalCursor = data.total;
  state.journal = [...state.journal, ...data.entries].slice(-300);
  emit('journal', { fresh: data.entries, initial });
}

function setOnline(v) {
  if (state.online === v) return;
  state.online = v;
  emit('online', v);
}

function loop(fn, everyMs, { critical = false } = {}) {
  let failures = 0;
  const tick = async () => {
    const delay = typeof everyMs === 'function' ? everyMs() : everyMs;
    if (document.hidden && !critical) { setTimeout(tick, delay); return; }
    try { await fn(); failures = 0; } catch (err) {
      failures++;
      if (critical && failures >= 2) setOnline(false);
      if (failures <= 2) console.warn('[store]', err.message);
    }
    const nextDelay = typeof everyMs === 'function' ? everyMs() : everyMs;
    setTimeout(tick, nextDelay * Math.min(4, 1 + failures));
  };
  tick();
}

export async function refreshOverviewSoon(delay = 1500) {
  setTimeout(() => pollOverview().catch(() => {}), delay);
}

export async function start() {
  try { state.local = await getJSON('/local/status'); } catch { state.local = { has_agent: false }; }
  emit('local', state.local);
  try { await pollOverview(); } catch (err) { console.warn('[store] first overview failed', err.message); setOnline(false); }
  // first load is sequential so the map appears before the side data
  loop(pollEvents, () => (state.redacted ? 20000 : 5000));
  loop(pollOverview, () => (state.redacted ? 20000 : 8000), { critical: true });
  loop(pollLeaderboards, 45000);
  loop(pollNewspaper, 120000);
  loop(pollForum, 60000);
  loop(pollLocal, 5000);
  loop(pollLocalBlock, 8000);
  loop(pollOrders, 30000);
  loop(pollJournal, 3000);
}
