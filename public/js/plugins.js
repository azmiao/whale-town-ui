// Plugin loader. Enable plugins in config.js:
//   plugins: [{ id: 'wwe', options: { apiBase: '<WWE 服务地址>' } }]
// Each plugin lives in public/plugins/<id>/index.js and default-exports
//   { id, name, local?: ['subusers'], setup(api) }
// Plugins never import core modules; everything goes through `api` (see public/plugins/README.md).
// A plugin runs with the same rights as the page, so only enable plugins you trust.
import { CONFIG } from './config.js';
import { state, on, poll, localGet } from './store.js';
import { fmtNum, timeAgo } from './util.js';
import { portraitURL, lookFor } from './sprites.js';
import { notify, openOverlay, closeOverlay } from './overlay.js';

const ID_RE = /^[a-z0-9-]{1,32}$/;
const loaded = new Map(); // id -> plugin module

function guard(id, fn, fallback) {
  return (...args) => {
    try {
      const r = fn(...args);
      if (r && typeof r.catch === 'function') r.catch((err) => console.error(`[plugin:${id}]`, err));
      return r;
    } catch (err) {
      console.error(`[plugin:${id}]`, err);
      return typeof fallback === 'function' ? fallback(err) : fallback;
    }
  };
}

const readOnly = (obj, what) => new Proxy(obj, {
  set() { throw new Error(`${what} 是只读的`); },
  defineProperty() { throw new Error(`${what} 是只读的`); },
  deleteProperty() { throw new Error(`${what} 是只读的`); },
});

function makeApi(plugin, options, { ui, game }) {
  const { id } = plugin;
  const host = ui.pluginHost;
  const base = new URL(`../plugins/${id}/`, import.meta.url);
  const allowedLocal = new Set((plugin.local || []).filter((n) => typeof n === 'string' && ID_RE.test(n)));
  const errorView = () => '<p class="hint">这个插件出错了，详情见浏览器控制台。</p>';

  return Object.freeze({
    id,
    options: Object.freeze({ ...(options || {}) }),
    env: Object.freeze({ mode: CONFIG.mode, disableLocal: !!CONFIG.disableLocal }),
    state: readOnly(state, 'api.state'),
    log: (...args) => console.info(`[plugin:${id}]`, ...args),
    on: (evt, fn) => on(evt, guard(id, fn)),
    // Same pause-when-hidden, failure backoff and refresh modes as the core feeds; returns stop().
    poll: (fn, ms) => poll(async () => fn(), Math.max(5000, Number(ms) || 0)),
    local: Object.freeze({
      async get(name) {
        if (!allowedLocal.has(name)) throw new Error(`插件 ${id} 没有声明 local: ['${name}']`);
        return localGet(name);
      },
    }),
    ui: Object.freeze({
      addTab: (t) => host.addTab(id, { ...t, render: guard(id, t.render, errorView) }),
      addRankTab: (t) => host.addRankTab(id, { ...t, render: guard(id, t.render, errorView) }),
      onAction: (name, fn) => host.onAction(id, name, guard(id, fn)),
      requestRender: () => host.requestRender(id),
      addToolbarButton: (b) => host.addToolbarButton(id, { ...b, onClick: guard(id, b.onClick || (() => {})) }),
      toast: (msg, ms) => ui.toast(String(msg), ms),
      notify: (n) => notify({ ...n, actions: (n?.actions || []).map((a) => ({ ...a, onClick: a.onClick && guard(id, a.onClick) })) }),
      openOverlay: (o) => openOverlay({ ...o, onClose: o?.onClose && guard(id, o.onClose) }),
      closeOverlay,
      addStylesheet(href) {
        const u = new URL(String(href), base);
        if (u.origin !== location.origin && u.protocol !== 'https:') throw new Error('样式表只能来自本站或 https');
        const link = document.createElement('link');
        link.rel = 'stylesheet'; link.href = u.href; link.dataset.plugin = id;
        document.head.appendChild(link);
      },
    }),
    html: Object.freeze({
      ...host.html, // escape, text, actorLink, blockLink, avatar
      fmtNum,
      timeAgo,
      portraitURL: (residentId, model) => portraitURL(lookFor(residentId, model)),
    }),
    map: Object.freeze({
      focusBlock: (blockId) => host.focusBlock(blockId),
      focusActor: (residentId) => host.focusActor(residentId),
    }),
  });
}

function failed(id, err, ctx) {
  console.error(`[plugin:${id}] failed to load`, err);
  ctx.ui.toast(`插件 ${id} 加载失败，详情见控制台`, 6000);
}

export async function loadPlugins(ctx) {
  const list = Array.isArray(CONFIG.plugins) ? CONFIG.plugins : [];
  for (const entry of list) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    if (!ID_RE.test(String(id)) || loaded.has(id)) { console.warn('[plugins] skipped invalid or duplicate entry', entry); continue; }
    try {
      const mod = await import(`../plugins/${id}/index.js`);
      const plugin = mod.default;
      if (!plugin || plugin.id !== id || typeof plugin.setup !== 'function') throw new Error('index.js 需要默认导出 { id, name, setup(api) }，且 id 与目录名一致');
      loaded.set(id, plugin);
      const r = plugin.setup(makeApi(plugin, entry?.options, ctx));
      if (r && typeof r.then === 'function') r.catch((err) => failed(id, err, ctx));
    } catch (err) {
      failed(id, err, ctx);
    }
  }
  return [...loaded.keys()];
}
