// 球场脉搏 · 应用外壳兜底（Service Worker）
//
// 背景：ol255.netlify.app 这个共享子域在 Netlify 部分边缘节点上偶发 404
//（实测约 3 成请求返回 "Not Found - Request ID ..."，同站点的部署专属域名 100% 正常），
// 属于域名映射问题，页面代码没坏。这里缓存应用外壳：
//   · 打开过一次之后，再遇到 404 / 网络异常，直接用缓存页顶上，不再白屏
//   · 接口请求（/api/*）不拦截，仍交给 portal.js 自带的重试逻辑
//   · 导航请求走网络优先，只有失败时才回退缓存，所以不会卡在旧版本
const VERSION = 'v1';
const SHELL_CACHE = `cp-shell-${VERSION}`;
const ASSET_CACHE = `cp-assets-${VERSION}`;
const SHELLS = ['/', '/index.html', '/admin.html'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // 安装时也可能撞上 404（约 3 成概率），每个地址重试 3 次，仍失败就跳过，等首次成功导航时再补
    const grab = async url => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(url, { cache: 'no-store' });
          if (response.ok) { await cache.put(url, response.clone()); return; }
        } catch { /* 继续重试 */ }
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
      }
    };
    await Promise.all(SHELLS.map(grab));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('cp-') && key !== SHELL_CACHE && key !== ASSET_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

const isAsset = url => url.pathname.startsWith('/assets/') ||
  /\.(?:css|js|mjs|png|jpe?g|webp|svg|gif|ico|woff2?)$/i.test(url.pathname);

// 页面导航：先走网络，200 才更新缓存；404 或断网时回退到同地址缓存，再退到首页外壳
async function networkFirstShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone()).catch(() => {});
      return response;
    }
  } catch { /* 网络异常，走缓存 */ }
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const shell = new URL(request.url).pathname.startsWith('/admin') ? '/admin.html' : '/index.html';
  const shellHit = await cache.match(shell) || await cache.match('/');
  if (shellHit) return shellHit;
  return new Response('站点暂时无法访问，请稍后重试。', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

// 静态资源：缓存优先（文件名带哈希，不会有版本串味）
async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // 接口交给页面自己的重试逻辑，这里不缓存、不改写
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') { event.respondWith(networkFirstShell(request)); return; }
  if (isAsset(url)) event.respondWith(cacheFirst(request));
});
