// Runtime configuration defaults for local server.py mode.
// The Bilibili Toy build (toy/build.py) replaces this module in dist/toy/
// with Toy-specific settings (external API base, UGC/URL safety, caching).

export const CONFIG = {
  mode: 'local', // 'local' | 'toy'
  apiBase: '', // '' = same-origin; HTTPS base URL in Toy mode
  apiStyle: 'proxy', // 'proxy' (/api/spectator/*) | 'static' (/overview.json, ...)
  disableLocal: false, // skip /local/* endpoints when no local server.py exists
  hideTabs: [], // e.g. ['me', 'forum'] in Toy mode
  filterBroadcast: false, // omit free-text broadcast events & popups
  stripUrls: false, // redact http(s):// and bare URLs from dynamic text
  pauseWhenHidden: false, // pause all polling (incl. overview) when page is hidden
  fetchCache: 'no-store', // 'default' in Toy mode to honor CDN Cache-Control
  defaultFog: true, // anti-cheat fog default toggle
  // Plugins from public/plugins/<id>/ (see public/plugins/README.md). They run with the
  // page's full rights, so only list plugins you trust. Example:
  //   plugins: [{ id: 'wwe', options: { apiBase: 'https://wwe.example.com' } }],
  plugins: [],
  pollMs: {
    overviewLive: 8000,
    overviewRedacted: 20000,
    eventsLive: 5000,
    eventsRedacted: 20000,
    leaderboards: 45000,
    newspaper: 120000,
    forum: 60000,
    market: 60000, // only while the market tab is open
  },
};

export function isTabVisible(id) {
  return !CONFIG.hideTabs.includes(id);
}

const URL_RE = /\b(?:https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]*)?)/gi;

export function sanitizeText(value) {
  const str = String(value ?? '');
  if (!CONFIG.stripUrls || !str) return str;
  return str.replace(URL_RE, '[链接已隐藏]');
}
