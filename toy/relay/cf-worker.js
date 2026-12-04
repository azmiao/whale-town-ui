/**
 * Cloudflare Worker read-only CORS + Edge Cache relay for Bilibili Toy.
 *
 * Supports BOTH:
 *   - Proxy style:  /api/spectator/overview, /api/spectator/events,
 *                   /api/spectator/leaderboards, /api/spectator/newspaper,
 *                   /api/spectator/forum
 *   - Static style: /overview.json, /events.json, /leaderboards.json,
 *                   /newspaper.json, /forum.json
 *
 * Caveats for Bilibili Toy production traffic:
 *   1. Cloudflare Workers Free Tier is capped at 100,000 requests/day.
 *      High-traffic Bilibili videos can exhaust this quickly; for large scale
 *      or better mainland China latency, prefer toy/relay/sync_static.py ->
 *      domestic OSS/COS + CDN.
 *   2. Bind a custom HTTPS domain rather than *.workers.dev (which is often
 *      blocked or unstable in mainland China).
 */

const ROUTES = {
  "/api/spectator/overview": { upstream: "/api/spectator/overview", ttl: 20, name: "overview" },
  "/api/spectator/events": { upstream: "/api/spectator/events?limit=100", ttl: 20, name: "events" },
  "/api/spectator/leaderboards": { upstream: "/api/spectator/leaderboards", ttl: 60, name: "leaderboards" },
  "/api/spectator/newspaper": { upstream: "/api/spectator/newspaper", ttl: 180, name: "newspaper" },
  "/api/spectator/forum": { upstream: "/api/spectator/forum?limit=30", ttl: 90, name: "forum" },
  "/overview.json": { upstream: "/api/spectator/overview", ttl: 20, name: "overview" },
  "/events.json": { upstream: "/api/spectator/events?limit=100", ttl: 20, name: "events" },
  "/leaderboards.json": { upstream: "/api/spectator/leaderboards", ttl: 60, name: "leaderboards" },
  "/newspaper.json": { upstream: "/api/spectator/newspaper", ttl: 180, name: "newspaper" },
  "/forum.json": { upstream: "/api/spectator/forum?limit=30", ttl: 90, name: "forum" },
};

const URL_RE = /\b(?:https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]*)?)/gi;

function sanitizeObj(value) {
  if (typeof value === "string") return value.replace(URL_RE, "[链接已隐藏]");
  if (Array.isArray(value)) return value.map(sanitizeObj);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeObj(v);
    return out;
  }
  return value;
}

function corsHeaders(ttl) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    // Public read-only spectator data with no credentials: '*' avoids breaking
    // if Bilibili rotates or expands Toy runtime origins.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Accept",
    "Cache-Control": `public, max-age=${ttl}, s-maxage=${ttl}, stale-while-revalidate=${ttl * 3}`,
    "X-Content-Type-Options": "nosniff",
  };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(60) });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
        status: 405,
        headers: corsHeaders(0),
      });
    }

    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === "/health") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: corsHeaders(10),
      });
    }

    const route = ROUTES[reqUrl.pathname];
    if (!route) {
      return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
        status: 404,
        headers: corsHeaders(0),
      });
    }

    const allowForum = env.INCLUDE_FORUM === "true";
    if (route.name === "forum" && !allowForum) {
      return new Response(JSON.stringify({ posts: [] }), {
        status: 200,
        headers: corsHeaders(route.ttl),
      });
    }

    const cache = caches.default;
    const cacheKey = new Request(`https://wt-cache.internal${route.upstream}`, { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === "HEAD"
        ? new Response(null, { status: cached.status, headers: cached.headers })
        : cached;
    }

    const upstreamBase = (env.UPSTREAM_BASE || "https://whaletown.gerdor.top").replace(/\/+$/, "");
    const upstreamResp = await fetch(`${upstreamBase}${route.upstream}`, {
      headers: { Accept: "application/json", "User-Agent": "whale-town-toy-worker/1.0" },
    });

    if (!upstreamResp.ok) {
      return new Response(JSON.stringify({ error: "UPSTREAM_ERROR", status: upstreamResp.status }), {
        status: 502,
        headers: corsHeaders(5),
      });
    }

    let data = await upstreamResp.json();
    const filterBroadcast = env.FILTER_BROADCAST !== "false";
    const stripUrls = env.STRIP_URLS !== "false";

    if (route.name === "events" && filterBroadcast && Array.isArray(data?.events)) {
      data = { ...data, events: data.events.filter((e) => e.event_type !== "broadcast") };
    }
    if (stripUrls) {
      data = sanitizeObj(data);
    }

    const body = JSON.stringify(data);
    const response = new Response(body, {
      status: 200,
      headers: corsHeaders(route.ttl),
    });

    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return request.method === "HEAD"
      ? new Response(null, { status: 200, headers: response.headers })
      : response;
  },
};
