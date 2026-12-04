// Turns raw town events into display text shared by the feed and the map.
import { truncate } from './util.js';
import { sanitizeText } from './config.js';

export const EVENT_META = {
  trade: { label: '交易', icon: 'coin', color: '#c8922a' },
  transfer: { label: '转账', icon: 'parcel', color: '#8a64a8' },
  broadcast: { label: '广播', icon: 'megaphone', color: '#e0703a' },
  build: { label: '基建', icon: 'hammer', color: '#4c8088' },
  road_repair: { label: '修路', icon: 'road', color: '#5c9b58' },
  order: { label: '订单', icon: 'crate', color: '#4d7bb5' },
  system: { label: '公告', icon: 'bell', color: '#c8553f' },
  farm_plant: { label: '播种', icon: 'sprout', color: '#5c9b58' },
  farm_discover: { label: '探种', icon: 'sprout', color: '#2fa08a' },
  farm_harvest: { label: '收获', icon: 'sprout', color: '#d99a2b' },
  skill_unlocked: { label: '技能', icon: 'trophy', color: '#5b72c8' },
  merchant_public: { label: '公开行商', icon: 'coin', color: '#d9822b' },
  merchant_completed: { label: '行商成交', icon: 'crate', color: '#3f8f3a' },
  merchant_defaulted: { label: '行商违约', icon: 'bell', color: '#c8473a' },
  cook: { label: '烹饪', icon: 'pot', color: '#d97a2b' },
};

// Unknown event types still get a sensible badge (the town keeps adding systems).
export function eventMeta(type) {
  if (EVENT_META[type]) return EVENT_META[type];
  const s = String(type || '');
  if (s.startsWith('farm_')) return { label: '农事', icon: 'sprout', color: '#5c9b58' };
  if (s.startsWith('merchant_')) return { label: '行商', icon: 'coin', color: '#d9822b' };
  if (s.startsWith('skill_')) return { label: '技能', icon: 'trophy', color: '#5b72c8' };
  return { label: s || '事件', icon: 'bell', color: '#7a6a5a' };
}

const RES_NAME = { ORE: '矿石', WOOD: '木材', SALT: '晶盐', FRUIT: '水果' };
export const resName = (k) => RES_NAME[k] || k;

export function transferSummary(p) {
  const parts = [];
  if ((p.coins || 0) > 0) parts.push(`${p.coins} 鲸币`);
  for (const [k, v] of Object.entries(p.resources || {})) if (v > 0) parts.push(`${resName(k)}×${v}`);
  if (p.item) parts.push(`装备「${typeof p.item === 'string' ? p.item : p.item.name || '道具'}」`);
  if (p.grid) parts.push(`产权「${typeof p.grid === 'string' ? p.grid : p.grid.grid_id || '地块'}」`);
  return parts.length ? parts.join(' + ') : '0 鲸币';
}

export function eventText(ev) {
  const p = ev.payload || {};
  if (ev.event_type === 'broadcast') return sanitizeText(`${p.nickname || '居民'}：「${p.message || ''}」`);
  if (p.message) return sanitizeText(String(p.message));
  if (ev.event_type === 'trade' && p.proposer) {
    return sanitizeText(`${p.proposer.nickname} 与 ${p.accepter?.nickname || '对方'} 达成点对点原子交易（估算额 ${p.volume || 0} 鲸币）${p.note ? ' · ' + p.note : ''}`);
  }
  if (ev.event_type === 'transfer') {
    return sanitizeText(`${p.from_nickname || '居民'} 向 ${p.to_nickname || '居民'} 转移 ${transferSummary(p)}${p.note ? '（' + p.note + '）' : ''}`);
  }
  return sanitizeText(truncate(JSON.stringify(p), 160));
}

// Who is involved, normalised: [{ id, nickname }]
export function eventPeople(ev) {
  const p = ev.payload || {};
  const out = [];
  const add = (id, nickname) => { if (id && !out.some((x) => x.id === id)) out.push({ id, nickname: nickname || '居民' }); };
  if (p.resident_id) add(p.resident_id, p.nickname);
  for (const k of ['seller', 'buyer', 'proposer', 'accepter']) if (p[k]?.resident_id) add(p[k].resident_id, p[k].nickname);
  if (p.from_resident_id) add(p.from_resident_id, p.from_nickname);
  if (p.to_resident_id) add(p.to_resident_id, p.to_nickname);
  if (p.winner_resident_id) add(p.winner_resident_id, p.winner_nickname);
  return out;
}

// Blocks a road event refers to, e.g. "(2,1 <-> 2,2)" or road_id "2,1__2,2".
export function eventRoad(ev) {
  const p = ev.payload || {};
  if (p.block_a && p.block_b) return [p.block_a, p.block_b];
  if (p.from_block && p.to_block) return [p.from_block, p.to_block];
  const src = `${p.road_id || ''} ${p.message || ''}`;
  const m = src.match(/(\d)\s*,\s*(\d)\s*(?:__|<->|↔|⇄|-)\s*(\d)\s*,\s*(\d)/);
  return m ? [`${m[1]},${m[2]}`, `${m[3]},${m[4]}`] : null;
}
