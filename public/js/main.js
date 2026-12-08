import { Game } from './game.js';
import { initUI } from './ui.js';
import { state, on, start } from './store.js';
import { fallbackOverview, parseGridId } from './world.js';
import { resName } from './events.js';
import { CONFIG } from './config.js';
import { loadPlugins } from './plugins.js';

function fatal(msg) {
  const el = document.getElementById('fatal');
  el.hidden = false;
  el.textContent = `界面出错了：${msg}`;
}
window.addEventListener('error', (e) => fatal(`${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => fatal(String(e.reason?.stack || e.reason)));

const hooks = {};
const game = new Game(document.getElementById('game'), hooks);
const ui = initUI(game);
Object.assign(hooks, ui.hooks);

on('local', (l) => { game.myId = l.has_agent ? l.resident_id : null; });
on('overview', ({ overview, moved, arrived }) => game.setOverview(overview, { moved, arrived }));
on('me', (me) => game.syncMyActor(me));
on('localBlock', (blk) => game.syncLocalBlock(blk));
on('events', ({ fresh, initial }) => game.handleEvents(fresh, initial));

// Things our own agent just did show up on the map straight away.
on('journal', ({ fresh, initial }) => {
  if (initial || !game.world || !game.myId) return;
  const me = game.actors.get(game.myId);
  if (!me) return;
  for (const e of fresh) {
    const r = e.result || {};
    if (!e.ok) { if (e.cmd === 'gather-submit') me.setEmote('dots', 3000); continue; }
    if (e.cmd === 'gather-submit' && r.status === 'COMPLETED') {
      game.fx.sparkle(me.x, me.y - 12, 12);
      game.fx.float(me.x, me.y - 30, `${resName(r.resource)} +${r.gained}`, { color: '#c6f5a8', icon: { ORE: 'ore', WOOD: 'wood', SALT: 'salt', FRUIT: 'fruit' }[r.resource] });
    } else if (e.cmd === 'eat') {
      me.setEmote('heart', 3000);
      game.fx.float(me.x, me.y - 30, `饱食度 ${r.hunger_after}`, { color: '#ffd0d0', icon: r.dish_code ? 'pot' : 'fruit' });
    } else if (e.cmd === 'cook') {
      game.fx.sparkle(me.x, me.y - 12, 18);
      game.fx.float(me.x, me.y - 30, `${r.dish_name || r.dish_code || '料理'} ×${r.cooked_qty || 1}`, { color: '#ffe07a', icon: 'pot', life: 3.5 });
    } else if (e.cmd === 'craft' && r.item) {
      game.fx.sparkle(me.x, me.y - 12, 26);
      game.fx.float(me.x, me.y - 30, `${r.item.name} ${r.item.batch_tag || ''}`, { color: '#bfeaff', icon: 'hammer', life: 4, big: true });
    } else if (e.cmd === 'submit-order') {
      game.fx.sparkle(me.x, me.y - 12, 26);
      game.fx.float(me.x, me.y - 30, '订单交付完成', { color: '#ffe07a', icon: 'crate', life: 4, big: true });
    }
  }
});

// Plugins load before the first poll so they see the initial events and ?tab= can open their tabs.
await loadPlugins({ ui, game });
await start();
if (!state.overview) {
  game.setOverview(fallbackOverview());
  ui.toast('暂时连不上鲸鲸小镇，先展示空岛地图，恢复后会自动同步', 8000);
}

// Deep links: ?block=2,2  ?grid=A:3,0:9,9  ?follow=me  ?light=day|night  ?tab=feed|rank|market|news|forum|me|<plugin tab>  ?zoom=2
const q = new URLSearchParams(location.search);
if (q.get('light')) ui.setLight(q.get('light'));
if (q.get('tab')) { ui.openPanel(); ui.setTab(q.get('tab')); }
if (q.get('block')) game.focusBlock(q.get('block'), true);
const deepGrid = parseGridId(q.get('grid'));
if (deepGrid?.gx != null) game.focusGrid(deepGrid.blockId, deepGrid.gx, deepGrid.gy);
else if (deepGrid) game.focusBlock(deepGrid.blockId, true);
if (q.get('follow') === 'me' && !CONFIG.disableLocal) ui.followMe();
for (let i = Number(q.get('zoom') || 0); i > 0; i--) game.zoomStep(1);
if (q.get('block') || deepGrid || (q.get('follow') && !CONFIG.disableLocal)) { game.cam = { ...game.tgt }; }

// ?demo=1 plays a few made-up events on the plaza so the animations can be previewed
// when the town happens to be quiet. Nothing is sent anywhere and the feed is untouched.
if (q.get('demo')) {
  setTimeout(() => {
    const folk = [...game.actors.values()].filter((a) => a.blockId === '2,2' && !a.isMe);
    if (folk.length < 3) return;
    const [a, b, c] = folk;
    const t = Math.floor(Date.now() / 1000);
    const who = (x) => ({ resident_id: x.id, nickname: x.nickname });
    const text = '【演示】收购晶盐，高价现结！有货的来喷泉边找我，不赊账～';
    const demoEvents = [
      { event_id: -2, block_id: '2,2', event_type: 'trade', created_at: t, payload: { seller: who(b), buyer: who(c), detail: '收购 5 WOOD', price_coins: 58 } },
      { event_id: -3, block_id: '2,2', event_type: 'farm_discover', created_at: t, payload: { ...who(c), crop_name: '向日葵', batch_tag: '#demo' } },
    ];
    if (!CONFIG.filterBroadcast) {
      demoEvents.unshift({ event_id: -1, block_id: '2,2', event_type: 'broadcast', created_at: t, payload: { ...who(a), message: text } });
      ui.pushDialogue({ id: a.id, nickname: a.nickname, model: a.model, text, block: '2,2' });
    }
    game.handleEvents(demoEvents, false);
    Object.assign(game.whale, { phase: 'surface', timer: 60 });
  }, 900);
}

// handy for poking around from the console
window.whaleTown = { game, state };
