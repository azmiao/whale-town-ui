// Core-owned overlays that plugins reach through `api.ui`:
//   notify()      – a dismissible notice card at the top of the map (one at a time)
//   openOverlay() – a full-screen sandboxed iframe (e.g. a live-match viewer), Esc closes it
// Plugins never build these themselves, so every overlay gets the same escaping,
// URL rules and sandbox.
import { escapeHtml as h } from './util.js';

let noticeEl = null, overlayEl = null, frameEl = null, onOverlayClose = null;

function el(tag, cls, html = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.innerHTML = html;
  return e;
}

// notify({ badge, title, desc, actions: [{ label, primary, onClick }] })
export function notify({ badge = '', title = '', desc = '', actions = [] } = {}) {
  if (!noticeEl) {
    noticeEl = el('div', 'frame wood plugin-notice');
    noticeEl.setAttribute('role', 'status');
    noticeEl.hidden = true;
    document.body.appendChild(noticeEl);
  }
  noticeEl.innerHTML = `${badge ? `<span class="chip paid">${h(badge)}</span>` : ''}<div class="pn-title">${h(title)}</div>${desc ? `<div class="pn-desc">${h(desc)}</div>` : ''}<div class="pn-actions"></div>`;
  const row = noticeEl.querySelector('.pn-actions');
  const close = () => { noticeEl.hidden = true; };
  for (const a of actions) {
    const b = el('button', a.primary ? 'frame btn' : 'subtab');
    b.type = 'button';
    b.textContent = String(a.label || '好的');
    b.addEventListener('click', () => { close(); a.onClick?.(); });
    row.appendChild(b);
  }
  const later = el('button', 'subtab');
  later.type = 'button';
  later.textContent = actions.length ? '稍后再看' : '知道了';
  later.addEventListener('click', close);
  row.appendChild(later);
  noticeEl.hidden = false;
  return close;
}

// Only https pages (or http on this machine, for local development) may be framed.
export function checkFrameUrl(url) {
  let u;
  try { u = new URL(String(url), location.href); } catch { throw new Error('无效的地址'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('只能打开 https 页面');
  return u;
}

export const overlayOpen = () => !!overlayEl && !overlayEl.hidden;

export function closeOverlay() {
  if (!overlayOpen()) return;
  overlayEl.hidden = true;
  frameEl.src = 'about:blank';
  document.body.classList.remove('overlay-open');
  const cb = onOverlayClose; onOverlayClose = null;
  cb?.();
}

// openOverlay({ title, subtitle, url, onClose })
export function openOverlay({ title = '', subtitle = '', url, onClose } = {}) {
  const u = checkFrameUrl(url);
  if (!overlayEl) {
    overlayEl = el('div', 'plugin-overlay', `<div class="frame wood po-box" role="dialog" aria-modal="true"><div class="po-bar"><div class="po-head"><b class="po-title"></b><span class="po-sub muted"></span></div><button class="frame btn po-close" type="button">回到小镇 (Esc)</button></div></div>`);
    overlayEl.hidden = true;
    overlayEl.querySelector('.po-close').addEventListener('click', closeOverlay);
    overlayEl.addEventListener('click', (e) => { if (e.target === overlayEl) closeOverlay(); });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && overlayOpen()) { e.preventDefault(); e.stopImmediatePropagation(); closeOverlay(); }
    }, true);
    document.body.appendChild(overlayEl);
  }
  // A fresh iframe per open, so sandbox flags always match the page being shown.
  frameEl?.remove();
  frameEl = document.createElement('iframe');
  frameEl.className = 'po-frame';
  frameEl.title = String(title || '外部页面');
  frameEl.referrerPolicy = 'no-referrer';
  frameEl.allow = 'autoplay; fullscreen';
  // Cross-origin pages keep their own origin (cookies, storage). A same-origin page loses it,
  // otherwise allow-scripts + allow-same-origin would let it lift its own sandbox.
  const sameOrigin = u.origin === location.origin;
  frameEl.setAttribute('sandbox', `allow-scripts allow-popups allow-forms${sameOrigin ? '' : ' allow-same-origin'}`);
  frameEl.src = u.href;
  overlayEl.querySelector('.po-box').appendChild(frameEl);
  overlayEl.querySelector('.po-title').textContent = String(title);
  overlayEl.querySelector('.po-sub').textContent = String(subtitle);
  onOverlayClose = typeof onClose === 'function' ? onClose : null;
  overlayEl.hidden = false;
  document.body.classList.add('overlay-open');
  overlayEl.querySelector('.po-close').focus({ preventScroll: true });
}
