/**
 * 球场脉搏 · 边缘代理（Cloudflare Worker）
 *
 * 解决的问题：ol255.netlify.app 共享子域的边缘路由会按连接粘滞返回 Netlify 自家 404 页，
 * 概率 40%~75%，浏览器 HTTP/2 复用连接后整站打不开，重试无效。部署专属域近乎 100% 正常。
 *
 * 做法：用户访问 <worker>.workers.dev → 本 Worker 转发到部署专属域；
 *       - 判定到 Netlify 404 页就自动换目标重试（对用户透明）
 *       - HTML / 静态资源写进边缘缓存，命中时压根不碰 Netlify，彻底免疫
 *       - 写请求把 Origin 归一化到站点主域，让 Netlify 函数的同站校验通过（真实来源留在 x-ol255-origin）
 *
 * 部署：见同目录 README.md。整份文件可直接粘进 Cloudflare 控制台的 Worker 编辑器。
 */

// ── 上游：只用「当前生产部署」的专属域，旧部署域内容会过期，不能当兜底 ──
const PRIMARY_DEPLOY = 'https://6b1b6faa0b7d66d762c648a4--ol255.netlify.app';
const SITE_PRIMARY = 'https://ol255.netlify.app';

const HTML_TTL = 45;       // 首页 HTML 在边缘最多留 45 秒
const ASSET_TTL = 86400;   // 图片/JS/CSS 留一天
const ATTEMPTS_READ = 3;   // 读请求最多轮 3 遍
const ATTEMPTS_WRITE = 2;  // 写请求最多 2 遍（避免重复入库）

// 不往上游转发的头（hop-by-hop 与 Cloudflare 自有头）
const DROP_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker',
  'x-forwarded-proto', 'x-real-ip', 'x-ol255-edge', 'x-ol255-origin',
]);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    const isRead = method === 'GET' || method === 'HEAD';
    const cacheable = isRead && !isApi;
    const cache = caches.default;
    const cacheKey = new Request(PRIMARY_DEPLOY + url.pathname + url.search, { method: 'GET' });

    if (cacheable) {
      const hit = await cache.match(cacheKey);
      if (hit) return toBrowser(hit, url, 'hit');
    }

    const rounds = isRead ? ATTEMPTS_READ : ATTEMPTS_WRITE;
    const targets = [PRIMARY_DEPLOY, SITE_PRIMARY];
    let lastStatus = 0;
    let lastNote = '';

    for (let round = 0; round < rounds; round++) {
      for (const base of targets) {
        let res;
        try {
          res = await proxyOnce(base, request, url);
        } catch (err) {
          lastNote = `${base} -> ${err && err.message ? err.message : 'network error'}`;
          continue;
        }

        if (await isEdgeMiss(res, isApi)) {
          lastStatus = res.status;
          lastNote = `${base} -> edge miss ${res.status}`;
          continue;
        }

        if (cacheable && res.ok) {
          const ttl = isAsset(url.pathname) ? ASSET_TTL : HTML_TTL;
          ctx.waitUntil(storeInCache(cache, cacheKey, res.clone(), ttl));
        }
        return toBrowser(res, url, base === PRIMARY_DEPLOY ? 'deploy' : 'primary');
      }
    }

    return fallbackPage(url, lastStatus, lastNote);
  },
};

// ── 单次转发 ──────────────────────────────────────────────────────────
async function proxyOnce(base, request, url) {
  const headers = new Headers();
  for (const [key, value] of request.headers) {
    if (DROP_HEADERS.has(key.toLowerCase())) continue;
    headers.set(key, value);
  }
  headers.set('x-ol255-edge', '1');

  // Netlify 函数会校验 Origin 必须是本站域名。从新入口进来的请求 Origin 是 workers.dev，
  // 直接转发会被判 403。这里归一化成站点主域，真实来源另存一个头备查。
  const realOrigin = request.headers.get('origin');
  if (realOrigin) {
    headers.set('x-ol255-origin', realOrigin);
    headers.set('origin', SITE_PRIMARY);
  }

  const init = { method: request.method, headers, redirect: 'follow' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
  }
  return fetch(base + url.pathname + url.search, init);
}

// ── 是不是 Netlify 边缘自己的 404（而不是我们站点的正常 404）────────────
async function isEdgeMiss(res, isApi) {
  if (res.ok) return false;
  if (res.status >= 500 || res.status === 429) return true;
  if (res.status !== 404 && res.status !== 403) return false;

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/html')) {
    // JSON/图片的 404 是业务 404，重试没意义；但 /api 拿到 HTML 404 说明是边缘掉线
    return false;
  }
  let text = '';
  try {
    text = await res.clone().text();
  } catch {
    return true;
  }
  return /Page not found|Site not found|<title>Not Found|Look for a broken link/i.test(text);
}

// ── 缓存 ─────────────────────────────────────────────────────────────
function isAsset(pathname) {
  return /\.(?:js|mjs|css|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf|mp4|webmanifest)$/i.test(pathname);
}

async function storeInCache(cache, key, res, ttl) {
  const headers = new Headers(res.headers);
  headers.set('cache-control', `public, max-age=${ttl}`);
  headers.delete('set-cookie');
  try {
    await cache.put(key, new Response(res.body, { status: res.status, headers }));
  } catch {
    // 缓存失败不影响响应
  }
}

// ── 回给浏览器 ────────────────────────────────────────────────────────
function toBrowser(res, url, via) {
  const headers = new Headers(res.headers);
  const isHtml = (headers.get('content-type') || '').toLowerCase().includes('text/html');
  headers.set('cache-control', isHtml ? 'no-cache' : `public, max-age=${ASSET_TTL}`);
  headers.set('x-ol255-edge', via);
  headers.delete('set-cookie');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// ── 全线失败时的兜底页（不是 Netlify 的 404 白页）──────────────────────
function fallbackPage(url, status, note) {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="3">
<title>球场脉搏 · 正在重连</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1115;color:#e8eaed;font:15px/1.7 system-ui,sans-serif}
.card{max-width:520px;padding:32px;text-align:center}h1{font-size:19px;margin:0 0 12px}
p{color:#9aa0a6;margin:6px 0}a{color:#7cc4ff}code{font-size:12px;color:#6b7280}</style></head>
<body><div class="card"><h1>正在连接球场脉搏</h1>
<p>边缘节点暂时没接上，3 秒后自动重试。</p>
<p><a href="${url.pathname}${url.search}">立刻重试</a></p>
<code>${status || 0} ${escapeHtml(note || '')}</code></div></body></html>`;
  return new Response(html, {
    status: 503,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '3' },
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
