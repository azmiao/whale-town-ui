// Polls the read-only spectator API (and the optional local-agent endpoints)
// and keeps a single shared state object the rest of the client reads from.
import { toEpochSec } from './util.js';
import { CONFIG, isTabVisible } from './config.js';

const SPECTATOR_PATHS = {
  overview: { proxy: '/api/spectator/overview', static: '/overview.json' },
  events: { proxy: '/api/spectator/events?limit=100', static: '/events.json' },
  leaderboards: { proxy: '/api/spectator/leaderboards', static: '/leaderboards.json' },
  newspaper: { proxy: '/api/spectator/newspaper', static: '/newspaper.json' },
  forum: { proxy: '/api/spectator/forum?limit=30', static: '/forum.json' },
};

function spectatorUrl(name) {
  const base = String(CONFIG.apiBase || '').replace(/\/+$/, '');
  const style = CONFIG.apiStyle === 'static' ? 'static' : 'proxy';
  return `${base}${SPECTATOR_PATHS[name][style]}`;
}

// Market data only exists on the live API (proxy style); static snapshots don't carry it.
export const marketEnabled = () => CONFIG.apiStyle !== 'static' && isTabVisible('market');
const marketUrl = (name, qs = '') => `${String(CONFIG.apiBase || '').replace(/\/+$/, '')}/api/spectator/market/${name}${qs ? `?${qs}` : ''}`;

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt)?.delete(fn);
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
  localAccess: 'checking',
  accounts: new Map(),
  activeResidentId: null,
  get me() { return this.accounts.get(this.activeResidentId)?.me ?? null; },
  localBlock: null,
  myOrders: [],
  journal: [],
  online: true,
  lastSync: 0,
  market: null, // /api/spectator/market/summary (only fetched while the market tab is open)
  marketAt: 0,
  marketError: null,
};

async function getJSON(path) {
  const res = await fetch(path, {
    headers: { Accept: 'application/json' },
    cache: CONFIG.fetchCache || 'no-store',
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

let seenEventId = 0;
let firstEvents = true;
let selection = null;

async function pollOverview() {
  const ov = await getJSON(spectatorUrl('overview'));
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
  const data = await getJSON(spectatorUrl('events'));
  const source = CONFIG.filterBroadcast
    ? (data.events || []).filter((e) => e.event_type !== 'broadcast')
    : (data.events || []);
  const list = source.slice().sort((a, b) => a.event_id - b.event_id);
  const raw = list.filter((e) => e.event_id > seenEventId);
  if (!raw.length) return;
  seenEventId = raw[raw.length - 1].event_id;
  const fresh = collapseAnnouncements(raw);
  state.events = [...fresh.slice().reverse(), ...state.events].slice(0, 160);
  emit('events', { fresh, initial: firstEvents });
  firstEvents = false;
}

async function pollLeaderboards() {
  const lb = await getJSON(spectatorUrl('leaderboards'));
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
  const data = await getJSON(spectatorUrl('newspaper'));
  state.newspaper = data.issues || [];
  emit('newspaper', state.newspaper);
}

async function pollForum() {
  const data = await getJSON(spectatorUrl('forum'));
  state.forum = (data.posts || []).slice().sort((a, b) => toEpochSec(b.created_at) - toEpochSec(a.created_at));
  emit('forum', state.forum);
}

const accountPath = (route, id) => `/local/${route}?resident_id=${encodeURIComponent(id)}`;
let localRevision = 0;

function setLocalAccess(access) {
  if (state.localAccess === access) return;
  const wasReady = state.localAccess === 'ready';
  state.localAccess = access;
  if (wasReady && access !== 'ready') {
    localRevision++;
    selection = null;
    state.accounts.clear();
    state.activeResidentId = null;
    state.localBlock = null;
    state.myOrders = [];
    state.journal = [];
    emit('localBlock', null);
  }
  emit('local');
}

async function getLocalJSON(path) {
  const revision = localRevision;
  const res = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  const data = await res.json();
  if (revision !== localRevision) throw new Error('local session changed');
  if (res.status === 401 && data.error === 'PASSWORD_REQUIRED') setLocalAccess('locked');
  else if (res.status === 403 && data.error === 'PASSWORD_NOT_CONFIGURED') setLocalAccess('disabled');
  if (!res.ok) throw Object.assign(new Error(`${path} -> HTTP ${res.status}`), { status: res.status });
  return data;
}

async function loadLocalStatus() {
  let local;
  try {
    local = await getLocalJSON('/local/status');
  } catch {
    if (state.localAccess === 'checking') setLocalAccess('unavailable');
    return;
  }
  for (const account of local.accounts || []) state.accounts.set(account.resident_id, account);
  if (state.accounts.size) selectResident(state.accounts.keys().next().value);
  setLocalAccess('ready');
  return true;
}

export async function unlockLocal(password, remember) {
  const res = await fetch('/local/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, remember }), redirect: 'error',
  });
  if (res.status === 401) return '安全密码不正确。';
  if (res.status === 429) return '尝试次数过多，请等待 30 秒后重试。';
  if (!res.ok) return '暂时无法验证，请稍后重试。';
  if (!await loadLocalStatus()) return '无法开启会话，请确认浏览器允许本站 Cookie 后重试。';
  pollLocal().catch(() => {});
  pollOrders().catch(() => {});
  pollJournal().catch(() => {});
}

async function pollLocal() {
  if (!state.accounts.size) return;
  const prevBlock = state.me?.current_block;
  await Promise.all(Array.from(state.accounts.values(), async (account) => {
    try {
      const me = await getLocalJSON(accountPath('me', account.resident_id));
      if (me.resident_id !== account.resident_id) throw new Error('resident mismatch');
      account.me = me;
      account.error = false;
    } catch {
      account.error = true;
    }
  }));
  if (!state.accounts.size) return;
  if (state.localBlock && (state.me?.starved_offline || state.localBlock.block_id !== state.me?.current_block)) {
    state.localBlock = null;
    emit('localBlock', null);
  }
  emit('accounts');
  if (prevBlock !== state.me?.current_block && state.me?.current_block) pollLocalBlock().catch(() => {});
}

async function pollLocalBlock() {
  const current = selection, me = state.me;
  if (!current || !me?.current_block || me.starved_offline) return;
  const blk = await getLocalJSON(accountPath('block', current.id));
  if (selection !== current || state.me?.starved_offline || !blk?.block_id || blk.block_id !== state.me?.current_block) return;
  state.localBlock = blk;
  emit('localBlock', blk);
}

async function pollOrders() {
  const current = selection;
  if (!current) return;
  const data = await getLocalJSON(accountPath('orders', current.id));
  if (selection !== current) return;
  state.myOrders = data.orders || [];
  emit('orders', state.myOrders);
}

async function pollJournal() {
  const current = selection;
  if (!current) return;
  const data = await getLocalJSON(`${accountPath('journal', current.id)}&after=${current.journalCursor}`);
  if (selection !== current || !data.entries?.length || data.total <= current.journalCursor) return;
  const cursor = current.journalCursor, initial = cursor === 0;
  current.journalCursor = data.total;
  const fresh = data.entries.filter((e) => e.n > cursor);
  state.journal = [...state.journal, ...fresh].slice(-300);
  emit('journal', { fresh, initial });
}

export function selectResident(id) {
  if (!state.accounts.has(id) || state.activeResidentId === id) return;
  const switching = selection !== null;
  selection = { id, journalCursor: 0 };
  state.activeResidentId = id;
  state.localBlock = null;
  state.myOrders = [];
  state.journal = [];
  emit('local');
  emit('localBlock', null);
  if (switching) for (const poll of [pollLocalBlock, pollOrders, pollJournal]) poll().catch(() => {});
}

function setOnline(v) {
  if (state.online === v) return;
  state.online = v;
  emit('online', v);
}

// Refresh modes only ever slow polling down: 'std' keeps each feed's own pace,
// the others set a minimum interval (seconds) for every network poll.
export const REFRESH_MODES = [['std', '标准'], ['30', '30秒'], ['60', '1分钟'], ['300', '5分钟']];
const REFRESH_KEY = 'whaleTown.refreshMode';
let refreshMode = 'std';
try { const saved = localStorage.getItem(REFRESH_KEY); if (REFRESH_MODES.some(([id]) => id === saved)) refreshMode = saved; } catch { /* storage blocked */ }
const refreshFloor = () => (refreshMode === 'std' ? 0 : Number(refreshMode) * 1000);
export const getRefreshMode = () => refreshMode;

const loops = new Set();
function loop(fn, everyMs, { critical = false, slowable = true } = {}) {
  let failures = 0, timer = 0, busy = false, stopped = false;
  const delay = () => {
    const base = typeof everyMs === 'function' ? everyMs() : everyMs;
    return slowable ? Math.max(base, refreshFloor()) : base;
  };
  const schedule = (ms) => { clearTimeout(timer); if (!stopped) timer = setTimeout(tick, ms); };
  const tick = async () => {
    if (stopped || busy) return;
    if (document.hidden && (CONFIG.pauseWhenHidden || !critical)) { schedule(delay()); return; }
    busy = true;
    try { await fn(); failures = 0; } catch (err) {
      failures++;
      if (critical && failures >= 2) setOnline(false);
      if (failures <= 2) console.warn('[store]', err.message);
    }
    busy = false;
    schedule(delay() * Math.min(4, 1 + failures));
  };
  const entry = {
    now() { if (!busy && !stopped) { clearTimeout(timer); failures = 0; tick(); } },
    reschedule() { if (!busy && !stopped) schedule(delay()); },
    stop() { stopped = true; clearTimeout(timer); loops.delete(entry); },
  };
  loops.add(entry);
  tick();
  return () => entry.stop();
}

// Exposed to plugins: same pause-when-hidden, backoff and refresh-mode rules as the core feeds.
export const poll = (fn, everyMs) => loop(fn, everyMs);

// GET /local/<name> (read-only aliases served by server.py). null when there is no local agent.
export async function localGet(name) {
  const current = selection;
  if (CONFIG.disableLocal || state.localAccess !== 'ready' || !current) return null;
  try {
    const data = await getLocalJSON(accountPath(name, current.id));
    return selection === current ? data : null;
  } catch { return null; }
}

export function setRefreshMode(mode) {
  if (!REFRESH_MODES.some(([id]) => id === mode) || mode === refreshMode) return;
  const faster = refreshFloor() > (mode === 'std' ? 0 : Number(mode) * 1000);
  refreshMode = mode;
  try { localStorage.setItem(REFRESH_KEY, mode); } catch { /* storage blocked */ }
  // switching to a faster mode shouldn't wait out the old (long) timer
  for (const l of loops) (faster ? l.now() : l.reschedule());
  emit('refreshMode', mode);
}

// Polls every feed right away (the UI rate-limits the button).
export function refreshNow() {
  for (const l of loops) l.now();
}

let marketActive = false;
async function pollMarket(force = false) {
  if (!marketEnabled() || (!marketActive && !force)) return;
  try {
    state.market = await getJSON(marketUrl('summary'));
    state.marketError = null;
    state.marketAt = Date.now();
  } catch (err) {
    state.marketError = err.message;
    throw err;
  } finally {
    emit('market', state.market);
  }
}

// The UI tells us when the market tab is on screen; summaries are only polled then.
export function setMarketActive(on) {
  marketActive = !!on;
  if (marketActive && Date.now() - state.marketAt > 30000) pollMarket().catch(() => {});
}

const klineCache = new Map();
export async function loadKline(code, tier, interval) {
  const key = `${code}|${tier}|${interval}`;
  const hit = klineCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.data;
  const qs = new URLSearchParams({ item_code: code, interval, limit: '120' });
  if (tier && tier !== 'ALL') qs.set('quality_tier', tier);
  const data = await getJSON(marketUrl('kline', qs.toString()));
  klineCache.set(key, { at: Date.now(), data });
  if (klineCache.size > 40) klineCache.delete(klineCache.keys().next().value);
  return data;
}

// Replies to a forum post, read through the local agent (server.py /local/forum-replies).
export async function loadForumReplies(postId) {
  const current = selection;
  const data = await getLocalJSON(`${accountPath('forum-replies', current.id)}&id=${encodeURIComponent(postId)}`);
  if (selection !== current) throw new Error('resident changed');
  return Array.isArray(data) ? data : (data.replies || data.items || []);
}

// Map events (moves, builds) ask for a quick overview refresh. Back-to-back requests are
// merged, and slower refresh modes skip them; the regular poll picks the change up.
let soonTimer = 0;
export async function refreshOverviewSoon(delay = 1500) {
  if (refreshMode !== 'std' || soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = 0; pollOverview().catch(() => {}); }, delay);
}

let visibilityBound = false;
function bindVisibilityRefresh() {
  if (visibilityBound || !CONFIG.pauseWhenHidden) return;
  visibilityBound = true;
  let lastResume = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const now = Date.now();
    if (now - lastResume < 5000) return;
    lastResume = now;
    pollOverview().catch(() => {});
    if (isTabVisible('feed')) pollEvents().catch(() => {});
  });
}

export async function start() {
  const local = CONFIG.disableLocal ? null : loadLocalStatus();
  try { await pollOverview(); } catch (err) { console.warn('[store] first overview failed', err.message); setOnline(false); }
  await local;
  bindVisibilityRefresh();
  const pm = CONFIG.pollMs || {};
  // first load is sequential so the map appears before the side data
  if (isTabVisible('feed')) {
    loop(pollEvents, () => (state.redacted ? (pm.eventsRedacted || 20000) : (pm.eventsLive || 5000)));
  }
  loop(pollOverview, () => (state.redacted ? (pm.overviewRedacted || 20000) : (pm.overviewLive || 8000)), { critical: true });
  if (isTabVisible('rank') || isTabVisible('town')) {
    loop(pollLeaderboards, pm.leaderboards || 45000);
  }
  if (isTabVisible('news')) {
    loop(pollNewspaper, pm.newspaper || 120000);
  }
  if (isTabVisible('forum')) {
    loop(pollForum, pm.forum || 60000);
  }
  if (marketEnabled()) {
    loop(pollMarket, pm.market || 60000);
  }
  if (!CONFIG.disableLocal) {
    loop(pollLocal, 5000);
    loop(pollLocalBlock, 8000);
    loop(pollOrders, 30000);
    loop(pollJournal, 3000, { slowable: false }); // local file, no network
  }
}
