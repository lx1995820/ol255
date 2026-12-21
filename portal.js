import { initializeScreenshotUpload, setAvatarExtractionEnabled } from './screenshot-upload.js';
import { renderTournamentSection, initializeTournamentAdmin, setTournamentMvpWeights } from './tournaments.js';
import { initializeTeamSplitter } from './team-splitter.js';
import { initializeAvatarsAdmin } from './avatars-admin.js';
import { initializeAliasesAdmin } from './aliases-admin.js';
import { initializeNameMerge } from './merge-names.js';
import { awardWinners } from './lib/award-names.js';
import { initializeSiteConfig } from './site-config.js';
import { aggregate, chinaDate, tagsFor, relationships, playerRelationships, rate, statKeys, statLabels, defenseScore, tagTips, aiRatings, aiDimKeys, aiWeights, marginalValue, mvpOutput, mvpDefWeights, setMvpDefWeights, mvpScoreWeights, setMvpScoreWeights, setSeasonResetDay, seasonResetDay, cycleKey, cycleStart, cycleMinimum, weightText } from './lib/statistics.js';
import { initializePlayerComments, stars } from './player-comments.js';
import { initializePlayerSearch, searchKey, matchRank } from './player-search.js';
import { createHistoryRanking } from './history-rank.js';

// 应用外壳兜底：ol255.netlify.app 这个共享子域在 Netlify 部分边缘节点上偶发 404（约 3 成），
// 属于域名映射问题，页面代码没问题。装一个 Service Worker 缓存外壳，打开过一次之后
// 再遇到 404 也能正常进站；接口请求仍走下方 api() 自带的重试逻辑，不经过缓存。
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}

// 自建管理员会话（替代 Netlify Identity）：localStorage 存 12 小时令牌，随 Authorization 头发送
const SESSION_KEY = 'court_admin_session';
const sessionToken = () => { try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; } };
const setSession = token => { try { token ? localStorage.setItem(SESSION_KEY, token) : localStorage.removeItem(SESSION_KEY); } catch { /* 隐私模式下静默失败 */ } };

const isAdmin = location.pathname.endsWith('admin.html');
const select = selector => document.querySelector(selector);
const metrics = statKeys;
const labels = statLabels;
let allGames = [];
let allPlayers = [];
let historicGames = [];
let playerSearch;
let allTournaments = [];
let allTournamentImages = [];
// 榜单口径的日期窗口（赛季切换时同步），锦标赛逐场记录按同一窗口并入
let scopeBounds = { min: null, max: null };
const inScopeDate = date => (!scopeBounds.min || date >= scopeBounds.min) && (!scopeBounds.max || date < scopeBounds.max);
let seasonRows = [];
let honorHistory = [];
const updateHistoryRanking = isAdmin ? null : createHistoryRanking(document.querySelector('#historyRank'), escapeHtml);
let scopeInitialized = false;
let playerTags = new Map();
let aiData = { scores: new Map(), dims: new Map() };
let historyTags = new Map();
let activeMetric = 'pts';
let refreshing = false;
let publicFailStreak = 0;
let publicRetryTimer = null;
let savingGame = false;
let loadTournaments;
let reloadAliases;
let ratingSummaries = [];
let cumulativeRatings = [];
let ratingsAvailable = false;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function today() {
  return chinaDate();
}

function roundLabel(game) {
  const [year, month, day] = game.date.split('-').map(Number);
  const dateLabel = `${year}年${month}月${day}日`;
  return game.roundNumber == null ? `${dateLabel} · 场次待分配` : `${dateLabel}第${game.roundNumber}场`;
}

function roundSummary() {
  const assigned = new Set(allGames.filter(game => game.roundNumber != null)
    .map(game => `${game.date}/${game.roundNumber}`)).size;
  const pending = allGames.filter(game => game.roundNumber == null).length;
  return { assigned, text: `· ${assigned} 场 · ${allGames.length} 条选手记录${pending ? ` · ${pending} 条场次待分配` : ''}` };
}

// 上榜门槛：超过当前范围已分配场次的 30%（如已分配 22 场 → 满 7 场上榜）
function leaderMinimum() {
  return Math.floor(roundSummary().assigned * 0.3) + 1;
}

// 比赛截图：每场（date+round）仅一张，确定性键覆盖写入，天然去重
let roundImages = new Set();
let pendingRoundImage = null; // null=无改动 | {image,thumb}=待上传 | {remove:true}=待移除
const roundImageKey = (date, round) => `${date}/${round}`;
const hasRoundImage = (date, round) => round != null && roundImages.has(roundImageKey(date, round));

function syncRoundImages(list) {
  roundImages = new Set((list || []).map(item => roundImageKey(item.date, item.roundNumber)));
}

// 主域 ol255.netlify.app 的边缘映射偶发失效，会直接回 "Not Found" 纯文本（图也一起白掉）。
// 兜底线路来源（按优先级合并，去重）：
//   1. 构建期注入的 __DEPLOY_ORIGINS__（部署专属域，跟着代码一起走，第一次打开就可用）
//   2. 接口下发的 altOrigins / deployUrl（后台可配，免发版换线路）
//   3. localStorage 记住的上次可用线路
const BUILTIN_DEPLOY_ORIGINS = (typeof __DEPLOY_ORIGINS__ === 'undefined' ? [] : __DEPLOY_ORIGINS__);
function normalizeOrigin(value) {
  try {
    const origin = new URL(String(value || '').trim()).origin;
    // 迁站前缓存的部署仍会执行旧版改名逻辑，不再作为备用线路。
    if (/^https:\/\/(?:[\w-]+--)?ol255\.netlify\.app$/i.test(origin)) return '';
    return origin && origin !== location.origin ? origin : '';
  } catch { return ''; }
}
let deployOrigins = (() => {
  const list = [];
  const add = value => { const origin = normalizeOrigin(value); if (origin && !list.includes(origin)) list.push(origin); };
  BUILTIN_DEPLOY_ORIGINS.forEach(add);
  try {
    const raw = localStorage.getItem('cp-deploy-origins');
    if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) arr.forEach(add); }
    add(localStorage.getItem('cp-deploy-origin') || '');
  } catch { /* 隐私模式下忽略 */ }
  return list;
})();
function rememberDeployOrigin(data) {
  const raw = [];
  if (typeof data?.deployUrl === 'string') raw.push(data.deployUrl);
  if (Array.isArray(data?.altOrigins)) raw.push(...data.altOrigins);
  const fresh = [];
  for (const item of raw) {
    const origin = normalizeOrigin(item);
    if (origin && !fresh.includes(origin)) fresh.push(origin);
  }
  if (!fresh.length) return;
  // 新线路排前面，内置与历史线路留作后备，不覆盖
  const merged = [...fresh, ...deployOrigins.filter(origin => !fresh.includes(origin))].slice(0, 6);
  deployOrigins = merged;
  try {
    localStorage.setItem('cp-deploy-origins', JSON.stringify(merged));
    localStorage.setItem('cp-deploy-origin', merged[0]);
  } catch { /* 隐私模式下忽略 */ }
}
// 截图请求失败的自动重试（捕获阶段能收到 img 的 error）：先原域重试，再从部署域取
const IMAGE_PATHS = ['/api/round-image', '/api/tournament-image'];
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !IMAGE_PATHS.some(p => img.src.includes(p))) return;
  const tries = Number(img.dataset.imgRetry || 0);
  if (tries >= 8) return;
  img.dataset.imgRetry = String(tries + 1);
  const url = new URL(img.src);
  url.searchParams.set('_r', `${Date.now().toString(36)}${tries}`);
  if (tries >= 2 && deployOrigins.length && url.origin === location.origin) {
    const fallback = new URL(deployOrigins[0]);
    url.protocol = fallback.protocol;
    url.host = fallback.host;
  }
  img.src = url.toString();
}, true);

async function makeRoundImages(file) {
  const bitmap = await createImageBitmap(file);
  const shrink = (maxSide, quality) => {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  };
  const result = { image: shrink(960, 0.85), thumb: shrink(320, 0.75) };
  bitmap.close();
  return result;
}

function currentFormRound() {
  const choice = select('#roundChoice')?.value;
  if (choice === 'pending') return null;
  return Number(choice === 'new' ? select('#roundNumber')?.value : choice) || null;
}

function updateRoundImageUI() {
  const pick = select('#roundImagePick'), view = select('#roundImageView');
  if (!pick || !view) return;
  const thumb = select('#roundImageThumb'), hint = select('#roundImageHint');
  const date = select('#date')?.value, round = currentFormRound();
  pick.hidden = false; view.hidden = true; thumb.removeAttribute('src');
  if (pendingRoundImage?.image) {
    pick.hidden = true; view.hidden = false;
    thumb.src = pendingRoundImage.thumb;
    hint.textContent = '新截图待保存，点「保存这局比赛」后生效。';
  } else if (pendingRoundImage?.remove) {
    hint.textContent = '';
    pick.textContent = '已标记移除（保存后生效），点此改为重新上传 →';
  } else if (date && round && hasRoundImage(date, round)) {
    pick.hidden = true; view.hidden = false;
    thumb.src = `/api/round-image?date=${date}&round=${round}&size=thumb`;
    hint.textContent = '本场已有截图，可更换或移除。';
  } else {
    pick.textContent = '上传截图 →';
    hint.textContent = round == null ? '待分配场次的记录保存后才可关联截图。' : '';
  }
}

function showImageOverlay(src, alt) {
  let overlay = select('#imageOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'imageOverlay';
    overlay.innerHTML = '<img alt="比赛原图预览"><p>点击任意处关闭</p>';
    overlay.onclick = () => { overlay.hidden = true; overlay.querySelector('img').removeAttribute('src'); };
    document.body.appendChild(overlay);
  }
  overlay.querySelector('img').src = src;
  overlay.querySelector('img').alt = alt || '比赛原图预览';
  overlay.hidden = false;
}

function sortedGames(records) {
  return [...records].sort((first, second) => second.date.localeCompare(first.date)
    || (second.roundNumber ?? 0) - (first.roundNumber ?? 0) || second.id - first.id);
}

function roundNumbers(date) {
  return [...new Set(allGames.filter(game => game.date === date && game.roundNumber != null)
    .map(game => game.roundNumber))].sort((first, second) => first - second);
}

function updateRoundPreview() {
  const choice = select('#roundChoice').value;
  const custom = choice === 'new';
  select('#roundNumberLabel').hidden = !custom;
  select('#roundNumber').disabled = !custom;
  select('#roundNumber').required = custom;
  const roundNumber = choice === 'pending' ? null : Number(custom ? select('#roundNumber').value : choice);
  select('#roundPreview').textContent = select('#date').value
    ? custom && (!Number.isInteger(roundNumber) || roundNumber < 1 || roundNumber > 10000)
      ? '请输入 1–10000 的整数场次编号。'
      : roundLabel({ date: select('#date').value, roundNumber })
    : '请先选择比赛日期。';
}

function updateRoundChoices(roundNumber) {
  const choice = select('#roundChoice');
  const previous = choice.value;
  const numbers = roundNumbers(select('#date').value);
  const editing = allGames.find(game => String(game.id) === select('#gameId').value);
  choice.innerHTML = numbers.map(number => `<option value="${number}">第${number}场 · 已有记录</option>`).join('')
    + '<option value="new">新增场次 / 自定编号</option>'
    + (editing?.roundNumber === null ? '<option value="pending">场次待分配 · 旧记录</option>' : '');
  const desired = roundNumber === undefined ? previous : roundNumber === null ? 'pending' : String(roundNumber);
  choice.value = [...choice.options].some(option => option.value === desired) ? desired : 'new';
  if (choice.value === 'new' && (roundNumber !== undefined || previous !== 'new' || !select('#roundNumber').value)) {
    select('#roundNumber').value = roundNumber ?? (numbers.length ? numbers[numbers.length - 1] + 1 : 1);
  }
  updateRoundPreview();
}

function populateFilter(element, options, label) {
  const previous = element.value;
  element.innerHTML = `<option value="">${label}</option>` + options.map(([value, text]) =>
    `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`).join('');
  element.value = options.some(([value]) => String(value) === previous) ? previous : '';
}

function filteredGames(prefix, query, exact = false) {
  const dateFilter = select(`#${prefix}DateFilter`);
  const roundFilter = select(`#${prefix}RoundFilter`);
  const dates = [...new Set(allGames.map(game => game.date))].sort().reverse();
  populateFilter(dateFilter, dates.map(date => [date, date]), '全部日期');
  const dated = allGames.filter(game => !dateFilter.value || game.date === dateFilter.value);
  const numbers = [...new Set(dated.filter(game => game.roundNumber != null).map(game => game.roundNumber))]
    .sort((first, second) => first - second);
  const options = numbers.map(number => [number, `第${number}场`]);
  if (dated.some(game => game.roundNumber == null)) options.push(['pending', '场次待分配']);
  populateFilter(roundFilter, options, '全部场次');
  const key = prefix === 'public' && query ? searchKey(query) : '';
  function matchesPlayer(name) {
    if (exact) return name === query;
    return key ? matchRank(searchKey(name), key) >= 0 : name.includes(query);
  }
  return sortedGames(dated.filter(game => (!query || matchesPlayer(game.nickname))
    && (!roundFilter.value || (roundFilter.value === 'pending' ? game.roundNumber == null : game.roundNumber === Number(roundFilter.value)))));
}

// ===== 比赛记录分页：默认每页 100 条，前端分页（数据已在内存，榜单统计不受影响）=====
const PAGE_SIZE = 100;
const SEARCH_PAGE_SIZE = 10; // 前台按绰号筛选时改为每页 10 条，避免单个选手的战绩把下方榜单顶太远
const gamePages = { public: 1, admin: 1 };

function pageSize(prefix) {
  if (prefix !== 'public') return PAGE_SIZE;
  const box = select('#publicFilter');
  return box && box.value.trim() ? SEARCH_PAGE_SIZE : PAGE_SIZE;
}

function renderPager(prefix, total, rerender) {
  const box = select(`#${prefix}Pager`);
  if (!box) return;
  const size = pageSize(prefix);
  const pages = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(Math.max(1, gamePages[prefix]), pages);
  gamePages[prefix] = cur;
  if (!total) { box.innerHTML = ''; return; }
  if (pages === 1) { box.innerHTML = `<span class="pager-info">共 ${total} 条</span>`; return; }
  const nums = new Set([1, pages, cur - 1, cur, cur + 1]);
  const ordered = [...nums].filter(p => p >= 1 && p <= pages).sort((a, b) => a - b);
  let html = `<button class="pager-btn" data-page="${cur - 1}" ${cur === 1 ? 'disabled' : ''}>‹ 上一页</button>`;
  let prev = 0;
  for (const p of ordered) {
    if (p - prev > 1) html += '<span class="pager-gap">…</span>';
    html += `<button class="pager-btn ${p === cur ? 'active' : ''}" data-page="${p}">${p}</button>`;
    prev = p;
  }
  html += `<button class="pager-btn" data-page="${cur + 1}" ${cur === pages ? 'disabled' : ''}>下一页 ›</button><span class="pager-info">第 ${cur} / ${pages} 页 · 共 ${total} 条</span>`;
  box.innerHTML = html;
  box.querySelectorAll('[data-page]').forEach(btn => {
    btn.onclick = () => {
      gamePages[prefix] = Number(btn.dataset.page);
      rerender();
      box.closest('.card, .table-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  });
}

function pageSlice(prefix, records) {
  const size = pageSize(prefix);
  const pages = Math.max(1, Math.ceil(records.length / size));
  const cur = Math.min(Math.max(1, gamePages[prefix]), pages);
  gamePages[prefix] = cur;
  return records.slice((cur - 1) * size, cur * size);
}

function gameCells(game) {
  return `<td>${escapeHtml(roundLabel(game))}</td><td><strong>${escapeHtml(game.nickname)}</strong>${tagMarkup(game.nickname)}${game.card ? `<span class="card-tag">${escapeHtml(game.card)}</span>` : ''}${isAdmin ? '' : commentButton(game.nickname)}</td>
    ${metrics.map(key => `<td>${game[key]}</td>`).join('')}
    <td class="${game.result === 'W' ? 'win' : 'loss'}">${game.result === 'W' ? '<span aria-hidden="true">✓</span> 胜' : '负'}</td>`;
}

// 当场截图缩略图（前台比赛记录与后台比赛记录共用）；点击放大由各自表格的点击委托处理
function roundThumbCell(game) {
  return hasRoundImage(game.date, game.roundNumber)
    ? `<td><img class="round-thumb" loading="lazy" src="/api/round-image?date=${game.date}&round=${game.roundNumber}&size=thumb" data-full="/api/round-image?date=${game.date}&round=${game.roundNumber}&size=image" alt="查看当场截图"></td>`
    : '<td class="no-thumb"></td>';
}

function renderPublicGames() {
  select('#publicRecordCount').textContent = roundSummary().text;
  // 表格内「按绰号筛选」为唯一筛选来源（与后台比赛记录一致），顶部查找框输入时同步到这里
  const filterBox = select('#publicFilter');
  const records = filteredGames('public', filterBox.value.trim(), filterBox.dataset.selectedName === filterBox.value);
  select('#publicGameRows').innerHTML = pageSlice('public', records).map(game => `<tr>${gameCells(game)}${roundThumbCell(game)}</tr>`).join('')
    || '<tr><td colspan="9" class="empty">暂无匹配比赛记录</td></tr>';
  renderPager('public', records.length, renderPublicGames);
}

function updateMonth() {
  document.querySelectorAll('[data-current-month]').forEach(element => {
    element.textContent = today().slice(0, 7).replace('-', '.');
  });
  const forecast = select('#forecastPeriod');
  if (forecast) {
    const start = cycleStart(today());
    const [year, month] = start.split('-').map(Number);
    const end = new Date(Date.UTC(year, month, seasonResetDay - 1)).toISOString().slice(0, 10);
    forecast.textContent = `${start} 至 ${end}`;
  }
}

// ===== 公开数据防扒解封 =====
// 服务端对 /api/public 与 /api/ratings 的 GET 响应做 AES-256-GCM 密封；
// 密钥由构建期拆段注入（__PUB_KEY_PARTS__），组装后与服务端 SHA-256(PUBLIC_DATA_KEY) 一致。
const PUB_KEY_PARTS = __PUB_KEY_PARTS__;
let pubKeyPromise = null;
const b64ToBytes = value => Uint8Array.from(atob(String(value).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
function pubDataKey() {
  if (!PUB_KEY_PARTS.length) return null; // 未注入密钥 = 服务端明文兼容模式
  if (!pubKeyPromise) {
    const secret = PUB_KEY_PARTS.map(part => atob(part)).join('');
    pubKeyPromise = crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
      .then(hash => crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['decrypt']));
  }
  return pubKeyPromise;
}
async function unsealPayload(sealed) {
  const keyPromise = pubDataKey();
  if (!keyPromise) throw new Error('数据服务配置不完整，请刷新页面重试');
  const parts = String(sealed).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('数据格式无法识别');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(parts[1]) }, await keyPromise, b64ToBytes(parts[2]));
  return JSON.parse(new TextDecoder().decode(plain));
}

// 单次请求：失败时抛出带 retryable 标记的错误，交给上层决定是否重试
async function requestOnce(path, options, base = '') {
  // 只有带 body 的请求才发 Content-Type：GET 带上它会让跨域请求变成"需预检"，
  // 备用线路（部署专属域）一旦预检失败就整条被浏览器拦掉。
  const headers = { ...options.headers };
  if (options.body != null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  // 换域请求（base 非空）也要带令牌，否则备用线路拿不到后台数据
  if (isAdmin && sessionToken()) headers.Authorization = `Bearer ${sessionToken()}`;
  const response = await fetch(`${base}/api/${path}`, {
    ...options, credentials: base ? 'omit' : 'same-origin', cache: 'no-store', headers,
  }).catch(cause => { const error = new Error('网络连接失败，请检查网络后重试'); error.retryable = true; error.cause = cause; throw error; });
  let data = await response.json().catch(() => null);
  // 边缘节点偶尔返回纯文本 404/5xx（如 "Not Found - Request ID ..."）：按可重试处理，不当成业务错误
  const nonJson = data === null;
  if (nonJson) {
    const error = new Error(
      response.status === 413 ? '图片请求过大，请裁剪后重试' :
      response.status === 429 ? '服务繁忙，请稍后重试' :
      [502, 503, 504].includes(response.status) ? '服务响应超时，请稍后重试，当前草稿已保留' :
      `数据服务响应异常（HTTP ${response.status}），请稍后重试`,
    );
    error.status = response.status;
    error.retryable = response.status >= 500 || response.status === 404 || response.status === 429;
    // 边缘节点回的纯文本 404：请求根本没进函数，写请求也可以安全重试
    error.edgeMissing = response.status === 404;
    throw error;
  }
  if (response.ok && typeof data.sealed === 'string') {
    try { data = await unsealPayload(data.sealed); }
    catch { const error = new Error('数据解密失败，请刷新页面重试'); error.status = response.status; throw error; }
  }
  if (!response.ok) {
    const error = new Error(data.error || (response.status === 413 ? '图片请求过大，请压缩后重试' : response.status === 429 ? '服务繁忙，请稍后重试' : [502, 503, 504].includes(response.status) ? '服务响应超时，请稍后重试，当前草稿已保留' : `请求失败（HTTP ${response.status}），请稍后重试`));
    error.status = response.status;
    error.retryable = response.status >= 500 || response.status === 429;
    throw error;
  }
  return data;
}

// 读请求（GET）自动重试：ol255.netlify.app 的边缘映射会随机失效直接回纯文本 404（实测 4~5 成，
// 有些网络下几乎 100%），一次失败就报错太脆。策略：
//   · 主域退避重试，同时并行开"部署专属域"线路，谁先成功用谁；
//   · 主域连续两次 404 就判定这条线路当前不可用，10 分钟内直接走备用域，不再白等；
// 写请求不重试，避免重复提交。
const FALLBACK_PATHS = new Set(['public', 'ratings', 'comments', 'tournaments']);
let mainFailStreak = 0;
let mainBadUntil = 0;
const MAIN_BAD_WINDOW = 10 * 60 * 1000;

function candidateOrigins() {
  return deployOrigins.filter(origin => origin !== location.origin).slice(0, 3);
}

async function mainLane(path, options, attempts, isGet) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const data = await requestOnce(path, options);
      mainFailStreak = 0;
      mainBadUntil = 0;
      return data;
    } catch (error) {
      lastError = error;
      // 读请求按 retryable 重试；写请求只在"边缘纯文本 404"（请求没进函数）时重试，避免重复提交
      const retriable = error.retryable && (isGet || error.edgeMissing);
      if (!retriable || attempt === attempts) break;
      await new Promise(resolve => setTimeout(resolve, 120 + Math.random() * 180 * attempt));
    }
  }
  // 只统计"边缘 404"这种线路级故障；业务错误（如 401）不算
  if (lastError?.status === 404) {
    mainFailStreak += 1;
    if (mainFailStreak >= 2) mainBadUntil = Date.now() + MAIN_BAD_WINDOW;
  }
  throw lastError;
}

async function altLane(path, options, candidates) {
  let lastError;
  for (const origin of candidates) {
    try { return await requestOnce(path, options, origin); }
    catch (error) { lastError = error; }
  }
  throw lastError;
}

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const isGet = method === 'GET';
  // 主域实测约 45% 成功率：单次必挂。读请求按 retryable 重试，写请求只在"边缘纯文本 404"
  // （请求根本没进函数）时重试，所以 8 次是安全的，不会重复入库。
  const attempts = 8;
  // 后台请求也允许换域：主域连接落到坏边缘节点时，同一条连接上的重试全会失败（实测如此），
  // 换域=换新连接，只有这样才能真的救回来。
  const candidates = isAdmin
    ? (path.startsWith('admin/') ? candidateOrigins() : [])
    : (isGet && FALLBACK_PATHS.has(path) ? candidateOrigins() : []);
  if (!candidates.length) return mainLane(path, options, attempts, isGet);

  // 写请求绝不并发（并发可能重复入库）：先主域重试，确认全是"边缘 404、请求没进函数"后再换域重发
  if (!isGet) {
    try { return await mainLane(path, options, attempts, isGet); }
    catch (error) {
      if (!error.edgeMissing) throw error;
      return altLane(path, options, candidates);
    }
  }

  // 主域近期连续 404：先走备用域，全部失败再回主域碰运气
  if (Date.now() < mainBadUntil) {
    try { return await altLane(path, options, candidates); } catch { /* 退回主域 */ }
  }

  // 主域先行；250ms 还没回来才开备用线路。主域已成功/已失败时不再白打备用域，省函数调用。
  let mainSettled = false;
  // 有备用线路时主域少试几次：同一条坏连接重试再多次也没用，早点换域
  const main = mainLane(path, options, candidates.length ? 3 : attempts, isGet).then(
    data => { mainSettled = true; return data; },
    error => { mainSettled = true; throw error; },
  );
  const alt = (async () => {
    await new Promise(resolve => setTimeout(resolve, 250));
    if (mainSettled) return new Promise(() => {}); // 主域已有结果，备用线路不必再发
    return altLane(path, options, candidates);
  })();
  try { return await Promise.any([main, alt]); }
  catch { throw await main.catch(error => error); }
}

let nicknameChoices = [];

function renderNicknameChoices() {
  nicknameChoices = [...new Set(allPlayers.map(player => player.nickname).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  // 空输入框不展示下拉，仅在输入后按内容匹配（见 bindNicknameAutocomplete）
  select('#nicknameList').innerHTML = '';
}

function bindNicknameAutocomplete(input) {
  if (!input) return;
  input.addEventListener('input', () => {
    const query = input.value.trim();
    const list = select('#nicknameList');
    if (!query) { list.innerHTML = ''; return; }
    list.innerHTML = nicknameChoices.filter(name => name.includes(query)).slice(0, 30)
      .map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
  });
  input.addEventListener('blur', () => { setTimeout(() => { select('#nicknameList').innerHTML = ''; }, 150); });
}

// 确认时只允许提交刚刚预览过的范围和完整昵称。
let previewedRename = null;
function resetRenamePreview() {
  previewedRename = null;
  select('#renamePreviewBox').hidden = true;
  select('#renameStatus').textContent = '';
}

// ===== 一键修改ID：平时比赛 / 锦标赛 双范围统一入口 =====
function resetTRenamePreview() { resetRenamePreview(); }

function renameScope() { return select('#renameScope').value === 'tournament' ? 'tournament' : 'games'; }

async function loadRenameTournaments() {
  const selectEl = select('#renameTournament');
  try {
    const data = await api('admin/tournaments');
    const list = data.tournaments || [];
    selectEl.innerHTML = list.length
      ? list.map(t => `<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.date)}</option>`).join('')
      : '<option value="">暂无锦标赛</option>';
  } catch { selectEl.innerHTML = '<option value="">加载失败，请刷新</option>'; }
}

function onRenameScopeChange() {
  const isT = renameScope() === 'tournament';
  select('#renameDateWrap').hidden = isT;
  select('#renameTournamentWrap').hidden = !isT;
  if (isT) loadRenameTournaments();
  resetRenamePreview();
}



function readRenameRequest() {
  const scope = renameScope();
  const date = select('#renameDate').value;
  const tournamentId = Number(select('#renameTournament').value);
  const from = select('#renameFrom').value.trim();
  const to = select('#renameTo').value.trim();
  return scope === 'tournament' ? { scope, tournamentId, from, to } : { scope, date, from, to };
}

async function previewRename() {
  resetRenamePreview();
  const payload = readRenameRequest();
  const { scope, date, tournamentId, from, to } = payload;
  if (scope === 'games' && !date) { select('#renameStatus').textContent = '请选择比赛日期。'; return; }
  if (scope === 'tournament' && !tournamentId) { select('#renameStatus').textContent = '请选择锦标赛。'; return; }
  if (!from || !to) { select('#renameStatus').textContent = '请填完整：原ID、目标ID。'; return; }
  if (from === to) { select('#renameStatus').textContent = '原ID与目标ID相同，无需修改。'; return; }
  const button = select('#renamePreview');
  button.disabled = true;
  select('#renameStatus').textContent = '正在匹配…';
  try {
    const data = await api('admin/rename', { method: 'POST', body: JSON.stringify(payload) });
    if (JSON.stringify(payload) !== JSON.stringify(readRenameRequest())) return;
    if (!data.count && !data.inPodium && !data.isMvp) {
      resetRenamePreview();
      select('#renameStatus').textContent = data.message || '没有匹配的记录。';
      return;
    }
    if (scope === 'tournament') {
      const parts = data.count ? [`<strong>${data.count}</strong> 条比赛记录（第 ${data.rounds.join('、')} 场）`] : [];
      if (data.inPodium) parts.push('领奖台阵容');
      if (data.isMvp) parts.push('赛事 MVP');
      select('#renameSummary').innerHTML = `匹配到 ${data.nicknames.map(n => `「${escapeHtml(n)}」`).join('、')}，将影响：${parts.join(' + ')}，全部改为「<strong>${escapeHtml(to)}</strong>」；只改这一届锦标赛，其他赛事不受影响：`;
      select('#renameRows').innerHTML = '';
      select('#renameRowsWrap').hidden = true;
    } else {
      select('#renameSummary').innerHTML = `匹配到 <strong>${data.count}</strong> 条记录（${data.nicknames.map(n => `「${escapeHtml(n)}」`).join('、')}），将全部改为「<strong>${escapeHtml(to)}</strong>」；只改 ${escapeHtml(date)} 这一天，其他日期不受影响：`;
      select('#renameRows').innerHTML = data.rows.map(r => `<tr><td>${escapeHtml(r.date)}${r.roundNumber != null ? ' · 第' + r.roundNumber + '场' : ''}</td><td><strong>${escapeHtml(r.nickname)}</strong></td>${metrics.map(key => `<td>${r[key] ?? ''}</td>`).join('')}<td>${escapeHtml(r.result || '')}</td></tr>`).join('');
      select('#renameRowsWrap').hidden = false;
    }
    previewedRename = payload;
    select('#renamePreviewBox').hidden = false;
    select('#renameStatus').textContent = '';
    select('#renamePreviewBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) {
    select('#renameStatus').textContent = error.message || '匹配失败，请稍后重试。';
  } finally { button.disabled = false; }
}

async function confirmRename() {
  if (!previewedRename || JSON.stringify(previewedRename) !== JSON.stringify(readRenameRequest())) {
    resetRenamePreview();
    select('#renameStatus').textContent = '修改范围或昵称已变化，请重新预览。';
    return;
  }
  const { scope, date } = previewedRename;
  const button = select('#renameConfirm');
  button.disabled = true;
  select('#renameStatus').textContent = '正在修改…';
  try {
    const payload = { ...previewedRename, confirm: true };
    const data = await api('admin/rename', { method: 'POST', body: JSON.stringify(payload) });
    resetRenamePreview();
    const scopeText = scope === 'tournament'
      ? [`${data.updated} 条比赛记录`, ...(data.inPodium ? ['领奖台'] : []), ...(data.isMvp ? ['MVP'] : [])].join(' + ')
      : `${data.updated} 条记录（仅限 ${date} 当天）`;
    select('#renameStatus').textContent = `完成：已把 ${data.nicknames.map(n => `「${n}」`).join('、')} 改为「${data.to}」（${scopeText}）。${data.alias ? '已自动写入昵称映射表，下次识别自动归位。' : ''}`;
    select('#renameFrom').value = '';
    await loadAdmin();
  } catch (error) {
    select('#renameStatus').textContent = error.message || '修改失败，请稍后重试。';
  } finally { button.disabled = false; }
}

async function loadAdmin() {
  const data = await api('admin/games');
  rememberDeployOrigin(data);
  // 后台与公开页共用同一份运行配置：改库后刷新列表即生效
  applyRuntimeConfig(data.config, data.mvpDefWeights);
  allGames = data.games;
  allPlayers = data.players;
  allTournaments = data.tournaments || [];
  honorHistory = data.honors || [];
  seasonRows = data.seasons;
  syncRoundImages(data.roundImages);
  renderSeasonStatus();
  renderAdmin();
  renderNicknameChoices();
  if (loadTournaments) await loadTournaments();
}

function showLogin() {
  select('#login').hidden = false;
  select('#adminApp').hidden = true;
}

async function bootAdmin() {
  select('#loginLogout').hidden = !sessionToken();
  if (!sessionToken()) {
    showLogin();
    return;
  }
  select('#date').value = today();
  try {
    await loadAdmin();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      setSession('');
      showLogin();
      select('#loginStatus').textContent = '登录已过期，请重新登录。';
      return;
    }
    throw error;
  }
  select('#login').hidden = true;
  select('#adminApp').hidden = false;
  syncAvatarsPanel();
  reloadAliases().catch(() => { select('#aliasesAdmin details').open = true; });
}

// 卡面头像库：总开关在数据库（app_settings.FEATURE_AVATAR_LIBRARY，默认关）。
// 关闭时整块面板不渲染、识别时也不提取头像；重新开启后刷新页面即可恢复。
let avatarsPanelReady = false;
function syncAvatarsPanel() {
  const section = document.querySelector('#avatarsAdmin');
  if (!section) return;
  if (!runtimeFeatures.avatarLibrary) {
    section.style.display = 'none';
    section.innerHTML = '';
    return;
  }
  section.style.display = '';
  if (avatarsPanelReady) return;
  avatarsPanelReady = true;
  initializeAvatarsAdmin(api, escapeHtml);
}

function renderAdmin() {
  select('#gameCount').textContent = roundSummary().assigned;
  select('#recordCount').textContent = roundSummary().text;
  updateRoundChoices();
  const query = select('#filter').value.trim();
  const records = filteredGames('admin', query);
  select('#gameRows').innerHTML = pageSlice('admin', records).map(game => `<tr>${gameCells(game)}${roundThumbCell(game)}
    <td><button class="row-btn" data-edit="${game.id}">编辑</button><button class="row-btn" data-delete="${game.id}">删除</button></td>
  </tr>`).join('') || '<tr><td colspan="10" class="empty">暂无匹配记录</td></tr>';
  renderPager('admin', records.length, renderAdmin);
  document.querySelectorAll('[data-edit]').forEach(button => {
    button.onclick = () => editGame(button.dataset.edit);
  });
  document.querySelectorAll('[data-delete]').forEach(button => {
    button.onclick = () => deleteGame(button.dataset.delete, button);
  });
}

function editGame(id) {
  const game = allGames.find(record => String(record.id) === id);
  if (!game) return;
  ['date', 'nickname', ...metrics, 'result'].forEach(key => { select(`#${key}`).value = game[key]; });
  select('#gameId').value = game.id;
  updateRoundChoices(game.roundNumber);
  select('#formTitle').textContent = '修改这局比赛';
  select('#saveBtn').textContent = '保存修改 →';
  select('#cancelEdit').hidden = false;
  pendingRoundImage = null;
  updateRoundImageUI();
  select('#formTitle').closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetForm(date = today(), roundNumber) {
  select('#gameForm').reset();
  select('#date').value = date;
  select('#gameId').value = '';
  select('#formTitle').textContent = '录入一局比赛';
  select('#saveBtn').textContent = '保存这局比赛 →';
  select('#cancelEdit').hidden = true;
  select('#formStatus').textContent = '';
  pendingRoundImage = null;
  updateRoundChoices(roundNumber ?? undefined);
  updateRoundImageUI();
}

async function handleAdminError(error) {
  if (error.status === 401 || error.status === 403) {
    showLogin();
    select('#loginStatus').textContent = error.message;
  } else {
    select('#formStatus').textContent = error.message;
  }
}

async function deleteGame(id, button) {
  if (!confirm('确定删除这局比赛吗？此操作无法撤销。')) return;
  button.disabled = true;
  try {
    await api(`admin/games/${id}`, { method: 'DELETE' });
    allGames = allGames.filter(game => String(game.id) !== id);
    if (select('#gameId').value === id) resetForm();
    renderAdmin();
    try { await loadAdmin(); } catch {
      select('#formStatus').textContent = '删除已保存，完整列表暂未刷新，请稍后刷新页面。';
    }
  } catch (error) {
    await handleAdminError(error);
    button.disabled = false;
  }
}

function resetLoginFlow() {
  select('#loginForm').reset();
}

async function initializeAdmin() {
  initializeBatch();
  loadTournaments = initializeTournamentAdmin(api, escapeHtml, () => allGames.map(game => game.nickname));
  initializeTeamSplitter(api, escapeHtml);
  // 卡面头像库由运行配置控制（默认关闭），登录后拿到配置再决定是否渲染，见 syncAvatarsPanel()
  reloadAliases = initializeAliasesAdmin(api, escapeHtml);
  const resetMerge = initializeNameMerge({
    api, escapeHtml,
    getData: () => ({
      games: allGames, tournaments: loadTournaments.getTournaments() ?? allTournaments, honors: honorHistory,
    }),
    canMerge: plan => {
      const edited = allGames.find(game => String(game.id) === select('#gameId').value);
      if (plan.totals.games && (savingGame || (edited && plan.names.includes(edited.nickname)))) return false;
      return !plan.tournaments.length || !select('#tournamentForm button[type="submit"]').disabled;
    },
    afterMerge: async plan => {
      resetRenamePreview();
      if (plan.tournaments.length) loadTournaments.markMerged(plan.tournaments.map(t => t.id));
      if (plan.totals.games && plan.names.includes(select('#filter').value.trim())) {
        select('#filter').value = plan.to;
        gamePages.admin = 1;
      }
      await loadAdmin();
      const warning = plan.tournaments.length ? loadTournaments.syncAfterMerge(allTournaments) : '';
      if (plan.totals.aliases) await reloadAliases();
      return warning;
    },
  });
  initializeSiteConfig(api, escapeHtml);
  // 比赛记录里的当场截图：点击缩略图放大查看原图
  select('#gameRows').addEventListener('click', event => {
    const img = event.target.closest('.round-thumb');
    if (img?.dataset.full) showImageOverlay(img.dataset.full, '当场比赛截图');
  });
  select('#loginForm').onsubmit = async event => {
    event.preventDefault();
    const button = select('#loginSubmit');
    button.disabled = true;
    select('#loginStatus').textContent = '正在验证账户…';
    try {
      // 走统一的重试通道：主域边缘偶发 404 时自动再试几次（404 说明请求没进函数，重试不会重复提交）
      const data = await api('admin/login', {
        method: 'POST',
        body: JSON.stringify({ email: select('#email').value.trim(), password: select('#password').value }),
      });
      setSession(data.token);
      resetLoginFlow();
      select('#loginStatus').textContent = '';
      await bootAdmin();
    } catch (error) {
      if (error.status === 401) {
        select('#loginStatus').textContent = '邮箱或密码无效，请检查后重试。';
      } else {
        // 不再笼统说"网络问题"：把真实原因和备用入口都给出来
        const alt = deployOrigins[0] ? `${deployOrigins[0]}/admin.html` : '';
        select('#loginStatus').innerHTML = alt
          ? `${escapeHtml(error.message || '登录失败')}。可点<a href="${escapeHtml(alt)}" rel="noopener">备用线路登录</a>。`
          : escapeHtml(error.message || '登录失败，请稍后重试。');
      }
    } finally { button.disabled = false; }
  };
  const signOut = async () => {
    setSession('');
    allGames = [];
    allPlayers = [];
    allTournaments = [];
    honorHistory = [];
    resetMerge();
    resetForm();
    resetLoginFlow();
    select('#loginStatus').textContent = '';
    showLogin();
  };
  select('#logout').onclick = signOut;
  select('#loginLogout').onclick = signOut;
  select('#filter').oninput = () => { gamePages.admin = 1; renderAdmin(); };
  select('#adminDateFilter').onchange = () => {
    select('#adminRoundFilter').value = '';
    gamePages.admin = 1;
    renderAdmin();
  };
  select('#adminRoundFilter').onchange = () => { gamePages.admin = 1; renderAdmin(); };
  select('#renameDate').value = today();
  select('#renamePreview').onclick = previewRename;
  select('#renameConfirm').onclick = confirmRename;
  ['#renameDate', '#renameFrom', '#renameTo', '#renameTournament'].forEach(id => { select(id).oninput = resetRenamePreview; });
  select('#renameScope').onchange = onRenameScopeChange;
  ['#nickname', '#renameFrom', '#renameTo'].forEach(id => bindNicknameAutocomplete(select(id)));
  select('#cancelEdit').onclick = () => resetForm();
  select('#date').onchange = () => {
    select('#roundChoice').value = '';
    select('#roundNumber').value = '';
    updateRoundChoices();
    pendingRoundImage = null;
    updateRoundImageUI();
  };
  select('#roundChoice').onchange = () => { updateRoundPreview(); pendingRoundImage = null; updateRoundImageUI(); };
  select('#roundNumber').oninput = () => { updateRoundPreview(); pendingRoundImage = null; updateRoundImageUI(); };
  const roundImageInput = select('#roundImageInput');
  select('#roundImagePick').onclick = () => roundImageInput.click();
  select('#roundImageReplace').onclick = () => roundImageInput.click();
  roundImageInput.onchange = async () => {
    const file = roundImageInput.files[0];
    roundImageInput.value = '';
    if (!file) return;
    try {
      pendingRoundImage = await makeRoundImages(file);
    } catch {
      select('#formStatus').textContent = '无法读取该图片，请换 PNG/JPEG/WebP 截图重试。';
      return;
    }
    updateRoundImageUI();
  };
  select('#roundImageRemove').onclick = () => { pendingRoundImage = { remove: true }; updateRoundImageUI(); };
  select('#nextRound').onclick = () => {
    if (savingGame || !select('#date').reportValidity()) return;
    const date = select('#date').value;
    const numbers = roundNumbers(date);
    const choice = select('#roundChoice').value;
    const current = Number(choice === 'new' ? select('#roundNumber').value : choice) || 0;
    const next = Math.max(current, numbers.length ? numbers[numbers.length - 1] : 0) + 1;
    if (next > 10000) {
      select('#formStatus').textContent = '当天场次编号最多为 10000，请选择其他日期。';
      return;
    }
    resetForm(date, next);
    select('#nickname').focus();
  };
  select('#gameForm').onsubmit = async event => {
    event.preventDefault();
    if (savingGame) return;
    savingGame = true;
    const button = select('#saveBtn');
    button.disabled = true;
    const body = {};
    ['date', 'nickname', ...metrics, 'result'].forEach(key => { body[key] = select(`#${key}`).value; });
    const roundChoice = select('#roundChoice').value;
    body.roundNumber = roundChoice === 'pending' ? null : Number(roundChoice === 'new' ? select('#roundNumber').value : roundChoice);
    select('#formStatus').textContent = '正在保存…';
    try {
      const id = select('#gameId').value;
      const data = await api(id ? `admin/games/${id}` : 'admin/games', {
        method: id ? 'PUT' : 'POST', body: JSON.stringify(body),
      });
      allGames = id ? allGames.map(game => String(game.id) === id ? data.game : game) : [data.game, ...allGames];
      // 有挂接的截图改动时随记录一起保存（覆盖写，不会重复）
      if (pendingRoundImage && data.game.roundNumber != null) {
        try {
          await api('admin/round-image', {
            method: 'POST',
            body: JSON.stringify(pendingRoundImage.remove
              ? { date: data.game.date, roundNumber: data.game.roundNumber, remove: true }
              : { date: data.game.date, roundNumber: data.game.roundNumber, image: pendingRoundImage.image, thumb: pendingRoundImage.thumb }),
          });
          if (pendingRoundImage.remove) roundImages.delete(roundImageKey(data.game.date, data.game.roundNumber));
          else roundImages.add(roundImageKey(data.game.date, data.game.roundNumber));
        } catch {
          select('#formStatus').textContent = '比赛已保存，但截图上传失败；可重新编辑该场单独上传截图。';
        }
      }
      pendingRoundImage = null;
      resetForm(data.game.date, data.game.roundNumber);
      renderAdmin();
      select('#formStatus').textContent = `已保存：${roundLabel(data.game)}，前台将在 30 秒内同步。`;
      try { await loadAdmin(); } catch {
        select('#formStatus').textContent = '比赛已保存，完整列表暂未刷新，请勿重复提交。';
      }
    } catch (error) { await handleAdminError(error); }
    finally {
      savingGame = false;
      button.disabled = false;
    }
  };
  try {
    await bootAdmin();
  } catch {
    showLogin();
    select('#loginStatus').textContent = '数据服务暂不可用，请稍后重试登录。';
  }
}

function metricValue(player, key) {
  if (key === 'winRate') return player.wins / player.games * 100;
  return player[key];
}

function commentButton(nickname, month = '') {
  if (!ratingsAvailable) return `<button type="button" class="comment-trigger rating-trigger" data-comment-player="${escapeHtml(nickname)}" aria-label="查看并评分 ${escapeHtml(nickname)}" aria-controls="playerCommentsPanel">评分暂不可用</button>`;
  const rating = month ? ratingSummaries.find(item => item.nickname === nickname && item.month === month) : cumulativeRatings.find(item => item.nickname === nickname);
  const average = rating ? rating.total / rating.count / 2 : 0;
  return `<button type="button" class="comment-trigger rating-trigger" data-comment-player="${escapeHtml(nickname)}" aria-label="查看并评分 ${escapeHtml(nickname)}" aria-controls="playerCommentsPanel">${stars(average)} <span>${rating ? average.toFixed(1) : '暂无评分'}</span> <small>${rating?.participants || 0} 人评分</small></button>`;
}

function renderPublic() {
  const list = allPlayers.filter(player => player.games >= leaderMinimum())
    .sort((first, second) => metricValue(second, activeMetric) - metricValue(first, activeMetric)
      || second.games - first.games || first.nickname.localeCompare(second.nickname, 'zh-CN')).slice(0, 7);
  select('#leaderTitle').textContent = '场均榜单';
  select('#leaderNote').textContent = `前 7 名 · 超已分配场次 30%（满 ${leaderMinimum()} 场）上榜`;
  const max = Math.max(...list.map(player => metricValue(player, activeMetric)), 1);
  select('#leaderRows').innerHTML = list.map((player, position) => {
    const value = metricValue(player, activeMetric);
    return `<div class="leader-row-public ${position===0?'gold-winner':''} rank-tier-${Math.min(position + 1, 4)}" data-player="${escapeHtml(player.nickname)}"><span class="rank ${position < 3 ? 'top' : ''}" aria-label="第 ${position + 1} 名">${String(position + 1).padStart(2, '0')}</span>
      <div><strong>${escapeHtml(player.nickname)}</strong>${tagMarkup(player.nickname)}<small>${player.games} 场 · ${player.wins} 胜 ${player.games - player.wins} 负</small>
      <div class="bar"><i style="width:${value / max * 100}%"></i></div></div>
      <div class="leader-value-col"><strong class="leader-value">${activeMetric === 'winRate' ? value.toFixed(1) + '%' : value.toFixed(2)}</strong><span class="ai-score" title="AI 评分：胜率 60% + 边际价值 40%（分×1.0 板×0.6 助×1.8 断×1.8 帽×1.2），以上榜选手中综合第 1、2 名均值为 100 分基准">AI ${(aiData.scores.get(player.nickname) || 0).toFixed(1)}</span></div>${commentButton(player.nickname)}</div>`;
  }).join('') || `<p class="empty">暂无参赛满 ${leaderMinimum()} 场的选手；未满 ${leaderMinimum()} 场不参与排名。</p>`;
  select('#publicGames').textContent = roundSummary().assigned;
}

function monthlyPlayers() {
  const month = cycleKey(today());
  const grouped = new Map();
  const cycleGames = historicGames.filter(game => cycleKey(game.date) === month);
  cycleGames.forEach(game => {
    const player = grouped.get(game.nickname) ?? { nickname: game.nickname, games: 0, wins: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0 };
    player.games += 1;
    player.wins += game.result === 'W' ? 1 : 0;
    ['pts', 'reb', 'ast', 'stl', 'blk'].forEach(key => { player[key] += game[key]; });
    grouped.set(game.nickname, player);
  });
  return [...grouped.values()].filter(player => player.games >= cycleMinimum(cycleGames)).map(player => {
    ['pts', 'reb', 'ast', 'stl', 'blk'].forEach(key => { player[key] /= player.games; });
    return player;
  });
}

function renderHonors() {
  const players = monthlyPlayers();
  if (!players.length) {
    select('#honorRows').innerHTML = '<p class="empty">本周期暂无达到总场数 30% 的选手，所有奖项与最佳阵容暂不评选。</p>';
    return;
  }
  const rankPlayers = score => [...players].sort((first, second) => score(second) - score(first)
    || second.games - first.games || first.nickname.localeCompare(second.nickname, 'zh-CN'));
  // 最佳阵容仍按「得分+篮板+助攻」进攻综合分评选
  const overallScore = player => player.pts + player.ast + player.reb;
  // MVP 口径参考防守端：综合产出里叠加抢断、盖帽（篮板本就全额计入）
  const maxOutput = Math.max(...players.map(mvpOutput), 1);
  const mvpScore = player => metricValue(player, 'winRate') * (mvpScoreWeights.winRate / 100) + mvpOutput(player) / maxOutput * 100 * (mvpScoreWeights.output / 100);
  const overall = rankPlayers(overallScore);
  const defense = rankPlayers(defenseScore);
  const awards = [
    ['月度 MVP', rankPlayers(mvpScore), mvpScore, `胜率 ${weightText(mvpScoreWeights.winRate)}% + 综合产出 ${weightText(mvpScoreWeights.output)}%（得分＋篮板＋助攻全额，抢断×${weightText(mvpDefWeights.stl)}、盖帽×${weightText(mvpDefWeights.blk)} 计入防守） · 满分 100`],
    ['DPOY', defense, defenseScore, '场均抢断 + 盖帽 + 篮板 × 0.5'],
    ...['pts', 'reb', 'ast', 'stl', 'blk'].map(key => [
      `${labels[key]}王`, rankPlayers(player => player[key]), player => player[key], `场均${labels[key]}`,
    ]),
  ];
  const candidates = awards.map(([title, ranked, score, description], position) => `<div class="honor-item ${position === 0 ? 'featured' : ''}">
    <h4>${escapeHtml(title)} <span class="honor-count">前 ${Math.min(ranked.length, 5)} 位候选</span></h4>
    <p class="honor-description">${escapeHtml(description)}</p>
    <ol class="honor-candidates">${ranked.slice(0, 5).map((player, rank) => `<li class="rank-tier-${Math.min(rank + 1, 4)} ${rank===0?'gold-winner':''}" data-player="${escapeHtml(player.nickname)}">
      <span class="honor-rank">${String(rank + 1).padStart(2, '0')}</span>
      <div class="honor-player"><strong>${escapeHtml(player.nickname)}</strong>${tagMarkup(player.nickname, historyTags)}<small>本月 ${player.games} 场${position === 0 ? ` · 胜率 ${metricValue(player, 'winRate').toFixed(1)}%` : ''}</small></div>
      <span class="honor-value">${score(player).toFixed(1)}</span>
      ${commentButton(player.nickname, cycleKey(today()))}
    </li>`).join('')}</ol></div>`).join('');
  const items = [
    ['最佳一阵', overall.slice(0, 5), '综合数据前五'],
    ['最佳二阵', overall.slice(5, 10), '综合数据第六至十'],
    ['最佳防守1阵', defense.slice(0, 5), '防守数据前五'],
    ['最佳防守2阵', defense.slice(5, 10), '防守数据第六至十'],
  ];
  select('#honorRows').innerHTML = candidates + items.map(item => `<div class="honor-item">
<h4>${escapeHtml(item[0])}</h4><p>${escapeHtml(item[2])}</p><ul class="team-candidates">${item[1].map(player => `<li data-player="${escapeHtml(player.nickname)}"><strong>${escapeHtml(player.nickname)}</strong>${tagMarkup(player.nickname, historyTags)}${commentButton(player.nickname, cycleKey(today()))}</li>`).join('') || '<li>暂无符合条件的选手</li>'}</ul></div>`).join('');
}

function playerRadar(player) {
  const dimLabels = { ...labels, winRate: '胜率' };
  const playerDims = aiData.dims.get(player.nickname) || {};
  const center = 120, radius = 76, axes = aiDimKeys;
  const point = (index, scale) => {
    const angle = -Math.PI / 2 + index * Math.PI * 2 / axes.length;
    return `${(center + Math.cos(angle) * radius * scale).toFixed(1)},${(center + Math.sin(angle) * radius * scale).toFixed(1)}`;
  };
  const polygon = axes.map((key, index) => point(index, Math.min((playerDims[key] || 0) / 100, 1.15))).join(' ');
  return `<div class="player-radar"><svg viewBox="0 0 240 240" role="img" aria-label="六维能力雷达图，各维度以当前范围第 1、2 名均值为 100 分">
    ${[0.25, 0.5, 0.75, 1].map(scale => `<polygon class="radar-grid" points="${axes.map((key, index) => point(index, scale)).join(' ')}"/>`).join('')}
    ${axes.map((key, index) => `<line class="radar-grid" x1="120" y1="120" x2="${point(index, 1).replace(',', '" y2="')}"/>`).join('')}
    <polygon class="radar-shape" points="${polygon}"/>
    ${axes.map((key, index) => { const [x, y] = point(index, 1.36).split(','); return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${dimLabels[key]} ${(playerDims[key] || 0).toFixed(0)}</text>`; }).join('')}
    </svg><p>六维评分：各维度以当前范围第 1、2 名均值为 100 分，与榜单及个人明细同一口径；最外圈为 100 分基准线，超出即领先基准。</p></div>`;
}

function playerRelationshipCard(title, subtitle, items) {
  return `<article class="player-relation-card"><div class="player-relation-title"><h4>${title}</h4><span>${subtitle}</span></div><ol>${items.map((item, index) => `<li><span class="player-relation-rank">0${index + 1}</span><div><strong>${item.names.map(escapeHtml).join(' ＋ ')}</strong><small>${item.games} 场 · ${item.wins} 胜</small></div><b>${rate(item).toFixed(1)}%</b></li>`).join('') || '<li class="player-relation-empty">暂无满 10 场的记录</li>'}</ol></article>`;
}

// ===== 锦标赛个人档案（选手卡翻面）=====
const PLACE_MEDALS = ['🏆', '🥈', '🥉', '🏅'];
const PLACE_NAMES = ['冠军', '亚军', '季军', '殿军'];
function placeName(index) { return PLACE_NAMES[index] ?? `第${index + 1}名`; }

function playerTournamentHistory(nickname) {
  const out = [];
  for (const t of allTournaments) {
    const podium = Array.isArray(t.podium) ? t.podium : [];
    const placement = podium.findIndex(team => Array.isArray(team) && team.includes(nickname));
    const recs = (Array.isArray(t.records) ? t.records : []).filter(r => r.nickname === nickname);
    if (placement < 0 && !recs.length && t.mvp !== nickname) continue;
    const games = recs.length;
    const wins = recs.filter(r => r.result === 'W').length;
    const avg = key => games ? recs.reduce((sum, r) => sum + (Number(r[key]) || 0), 0) / games : 0;
    out.push({ tournament: t, placement: placement < 0 ? null : placement, teammates: placement >= 0 ? podium[placement].filter(n => n !== nickname) : [], isMvp: t.mvp === nickname, games, wins, avg });
  }
  return out;
}

function badgeStrip(nickname) {
  const hist = playerTournamentHistory(nickname);
  if (!hist.length) return '';
  const counts = new Map();
  let mvps = 0;
  for (const h of hist) {
    if (h.placement !== null) counts.set(h.placement, (counts.get(h.placement) || 0) + 1);
    if (h.isMvp) mvps++;
  }
  const parts = [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([p, n]) => `${PLACE_MEDALS[p] ?? '🏅'}×${n}`);
  if (mvps) parts.push(`⭐MVP×${mvps}`);
  return parts.length ? `<span class="badge-strip" title="锦标赛徽章">${parts.join(' ')}</span>` : '';
}

function tournamentBackHTML(nickname) {
  const hist = playerTournamentHistory(nickname);
  const head = `<div class="lookup-heading"><h3>${escapeHtml(nickname)}</h3>${badgeStrip(nickname)}<button type="button" class="flip-btn" data-flip>← 返回数据卡</button></div>`;
  if (!hist.length) return `${head}<p class="field-help">还没有锦标赛记录。</p>`;
  const chipOf = h => h.placement === null
    ? '<span class="place-chip place-chip-part">参赛</span>'
    : `<span class="place-chip place-chip-${h.placement}">${PLACE_MEDALS[h.placement] ?? '🏅'} ${placeName(h.placement)}</span>`;
  return `${head}<p class="eyebrow">TOURNAMENT BOOK</p><h3 class="tournament-back-title">锦标赛荣誉簿</h3><div class="tournament-history">${hist.map(h => `
    <article class="tournament-entry place-${h.placement ?? 'part'}">
      <div class="tournament-entry-head">${chipOf(h)}<strong>${escapeHtml(h.tournament.name)}</strong><small>${escapeHtml(h.tournament.date)}</small>${h.isMvp ? '<span class="mvp-chip">⭐ 赛事MVP</span>' : ''}</div>
      ${h.teammates.length ? `<p class="tournament-team">队友：${h.teammates.map(escapeHtml).join('、')}</p>` : ''}
      <p class="tournament-stats">${h.games ? `出场 ${h.games} · ${h.wins} 胜 · 场均 ${h.avg('pts').toFixed(1)} 分 / ${h.avg('reb').toFixed(1)} 板 / ${h.avg('ast').toFixed(1)} 助 / ${h.avg('stl').toFixed(1)} 断 / ${h.avg('blk').toFixed(1)} 帽` : '个人数据未录入'}</p>
    </article>`).join('')}</div>`;
}

function bindFlip(box) {
  const inner = box.querySelector('.flip-inner');
  const front = box.querySelector('.flip-front');
  if (!inner || !front) return;
  requestAnimationFrame(() => { inner.style.minHeight = front.scrollHeight + 'px'; });
  box.querySelectorAll('[data-flip]').forEach(btn => { btn.onclick = () => inner.classList.toggle('flipped'); });
}

// 搜索卡与场均榜使用同一份累计评分，独立于当前赛季和月度评选。
function lookupIdentity(nickname) {
  return `<div class="lookup-identity"><h3>${escapeHtml(nickname)}</h3>${commentButton(nickname)}</div>`;
}

function lookup(query) {
  const box = select('#playerResult');
  const wanted = query.trim();
  if (!wanted || !playerSearch.has(wanted)) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const player = allPlayers.find(candidate => candidate.nickname === wanted);
  box.hidden = false;
  if (!player) {
    if (playerTournamentHistory(wanted).length) {
      box.innerHTML = `<div class="flip-card"><div class="flip-inner"><div class="flip-face flip-front"><div class="lookup-card"><div class="lookup-heading">${lookupIdentity(wanted)}${badgeStrip(wanted)}</div>
        <p class="field-help">当前统计范围内暂无常规赛记录，锦标赛已有记录。</p><button type="button" class="flip-btn flip-cta" data-flip>翻到锦标赛荣誉簿 →</button></div></div>
        <div class="flip-face flip-back"><div class="lookup-card tournament-back">${tournamentBackHTML(wanted)}</div></div></div></div>`;
      bindFlip(box);
      return;
    }
    box.innerHTML = `<div class="lookup-card"><div class="lookup-heading">${lookupIdentity(wanted)}</div>
      <p class="field-help">当前赛季暂无记录，切换到「历史总榜」可查看过往数据。</p></div>`;
    return;
  }
  if (!aiData.scores.size && allPlayers.length) aiData = aiRatings(allPlayers, leaderMinimum());
  const aiScore = aiData.scores.get(player.nickname) || 0;
  const aiDims = aiData.dims.get(player.nickname) || {};
  const dimLabels = { ...labels, winRate: '胜率' };
  const relation = playerRelationships(historicGames, player.nickname);
  const recent = allGames.filter(game => game.nickname === player.nickname).sort((first, second) => second.date.localeCompare(first.date) || (second.roundNumber ?? 0) - (first.roundNumber ?? 0) || second.id - first.id).slice(0, 10);
  // 单场纪录与封神榜同口径：常规赛 + 锦标赛逐场记录取最高，悬停可看纪录出自哪天哪场
  const highPool = [...allGames.filter(game => game.nickname === player.nickname)];
  for (const t of allTournaments) {
    const date = String(t.date).slice(0, 10);
    if (!inScopeDate(date)) continue;
    for (const r of (Array.isArray(t.records) ? t.records : [])) if (r.nickname === player.nickname) highPool.push({ ...r, date, tournament: t.name });
  }
  const personalRecords = ['pts', 'reb', 'ast', 'stl', 'blk'].map(key => {
    let best = null;
    for (const g of highPool) if ((g[key] || 0) > (best ? best[key] : -1)) best = g;
    const where = best && (best[key] || 0) > 0 ? (best.tournament ? `${best.tournament} 第${best.roundNumber}场` : roundLabel(best)) : '暂无记录';
    return `<span title="${escapeHtml(where)}">${labels[key]} ${best ? best[key] : 0}</span>`;
  }).join(' / ');
  box.innerHTML = `<div class="flip-card"><div class="flip-inner"><div class="flip-face flip-front"><div class="lookup-card" data-player="${escapeHtml(player.nickname)}"><div class="lookup-heading">${lookupIdentity(player.nickname)}${tagMarkup(player.nickname)}${badgeStrip(player.nickname)}<button type="button" class="flip-btn flip-cta" data-flip>锦标赛荣誉簿 →</button></div>
    <p class="field-help">${player.games >= leaderMinimum() ? `${player.games} 场 · 已达到参赛门槛；月度评选另按全站当前周期总场数的 30% 设门槛。` : `${player.games} 场 · 距离排名资格还差 ${leaderMinimum() - player.games} 场；单场纪录仍可上榜。`} 无需登录即可评分。</p>
    <div class="ai-panel"><div class="ai-total"><span>AI 评分</span><strong>${aiScore.toFixed(1)}</strong></div><div class="ai-dims">
    ${aiDimKeys.map(key => `<div><strong>${(aiDims[key] || 0).toFixed(1)}</strong><span>${dimLabels[key]} · ${key === 'winRate' ? rate(player).toFixed(1) + '%' : player[key].toFixed(1)}</span></div>`).join('')}
    </div><p class="ai-breakdown">胜率 ${rate(player).toFixed(1)}% × 60% = <b>${(rate(player) * 0.6).toFixed(1)}</b> ＋ 边际价值 ${marginalValue(player).toFixed(1)} ÷ 池内最高 ${(aiData.meta?.maxMV || 1).toFixed(1)} × 40% = <b>${(marginalValue(player) / (aiData.meta?.maxMV || 1) * 40).toFixed(1)}</b> → 原始 ${(rate(player) * 0.6 + marginalValue(player) / (aiData.meta?.maxMV || 1) * 40).toFixed(1)} ÷ 基准 ${(aiData.meta?.scoreBase || 1).toFixed(1)} × 100</p>
    <p class="field-help">MVP 口径：胜率 60% + 边际价值 40%（边际价值 = 得分×1.0 + 篮板×0.6 + 助攻×1.8 + 抢断×1.8 + 盖帽×1.2，参考 NBA 边际价值理论）；总分以上榜选手中综合第 1、2 名（${(aiData.meta?.poolLeaders || []).map(escapeHtml).join('、')}）均值为 100 分基准，六维各以该维度上榜选手前 2 名均值为 100 分基准，150 分封顶；与榜单展示一致，数据按当前所选范围统计。</p></div><div class="lookup-kpis">
    ${metrics.map(key => `<div><strong>${player[key].toFixed(1)}</strong><span>${labels[key]} / 场</span></div>`).join('')}
    <div><strong>${metricValue(player, 'winRate').toFixed(1)}%</strong><span>胜率</span></div></div>
    <p class="personal-records">单场纪录（含锦标赛） · ${personalRecords}</p>
    <div class="player-profile"><section class="player-radar-panel"><p class="eyebrow">SCOUTING REPORT</p><h3>球员能力雷达</h3>${playerRadar(player)}<div class="player-form"><span>最近 ${recent.length} 场</span>${recent.map(game => `<i class="${game.result === 'W' ? 'form-win' : 'form-loss'}" title="${escapeHtml(game.date)} · ${game.result === 'W' ? '胜' : '负'}">${game.result === 'W' ? '胜' : '负'}</i>`).join('')}</div></section>
    <section class="player-relations"><div class="player-relations-heading"><div><p class="eyebrow">ON-COURT CHEMISTRY</p><h3>球场关系档案</h3></div><span>TOP 3 / 实际胜率</span></div>
    <p class="player-relations-note">共同参赛或交手至少 10 场才纳入统计；按实际胜率排序，同胜率优先场次更多。同日期、同场次且胜负相同为队友，胜负相反为对手；未分配场次及异常阵容不计入。</p><div class="player-relations-grid">
    ${playerRelationshipCard('最佳搭档', '双人同队', relation.bestTeammates)}
    ${playerRelationshipCard('三人组合', '本人 + 两位队友', relation.bestTrios)}
    ${playerRelationshipCard('对位胜率最高', '交手对手', relation.bestOpponents)}
    ${playerRelationshipCard('对位胜率最低', '交手对手', relation.worstOpponents)}
    ${playerRelationshipCard('搭档劣势', '双人同队', relation.worstTeammates)}
    </div></section></div></div></div><div class="flip-face flip-back"><div class="lookup-card tournament-back">${tournamentBackHTML(player.nickname)}</div></div></div></div>`;
  bindFlip(box);
}

// 运行配置：数据库 app_settings 里的开关与权重，随 /api/public（后台走 /api/admin/games）下发。
// 改库或后台「运行配置」保存后，最多等一次数据刷新就生效，不用重新发版部署。
const runtimeFeatures = { avatarLibrary: false };
function applyRuntimeConfig(config, fallbackDefWeights) {
  if (config?.mvpDefWeights) setMvpDefWeights(config.mvpDefWeights);
  else if (fallbackDefWeights) setMvpDefWeights(fallbackDefWeights);
  if (config?.mvpScoreWeights) setMvpScoreWeights(config.mvpScoreWeights);
  if (config?.tournamentMvpWeights) setTournamentMvpWeights(config.tournamentMvpWeights);
  if (config?.seasonResetDay) setSeasonResetDay(config.seasonResetDay);
  if (config?.features) Object.assign(runtimeFeatures, config.features);
  setAvatarExtractionEnabled(runtimeFeatures.avatarLibrary);
  return runtimeFeatures;
}

async function refreshPublic() {
  if (refreshing) return;
  refreshing = true;
  clearTimeout(publicRetryTimer);
  select('#refreshPublic').disabled = true;
  select('#publicStatus').textContent = '正在同步比赛数据…';
  try {
    const [data, ratings] = await Promise.all([api('public'), api('ratings').catch(() => null)]);
    publicFailStreak = 0;
    rememberDeployOrigin(data);
    ratingsAvailable = ratings !== null;
    ratingSummaries = ratings?.summaries ?? [];
    cumulativeRatings = ratings?.cumulative ?? [];
    historicGames = data.games;
    historyTags = tagsFor(historicGames);
    // 运行配置（权重、赛季切换日、功能开关）以数据库 app_settings 为准：后台改完即时生效，前端不用重新发版
    applyRuntimeConfig(data.config, data.mvpDefWeights);
    seasonRows = data.seasons;
    syncRoundImages(data.roundImages);
    // 归档时已应用当期参赛门槛，后续改名和补录不应让已获奖项消失。
    honorHistory = data.honors || [];
    allTournaments = data.tournaments || [];
    allTournamentImages = data.tournamentImages || [];
    playerSearch.update(historicGames, allTournaments);
    renderTournamentSection(allTournaments, escapeHtml, commentButton, allTournamentImages);
    updateHistoryRanking(allTournaments, honorHistory);
    populateSeasonScope();
    applyScope();
    updateMonth();
    renderPublic();
    renderPublicGames();
    renderHonors();
    renderExtras();
    lookup(select('#publicSearch').value);
    select('#publicStatus').textContent = ratingsAvailable
      ? `已同步 · ${new Date().toLocaleTimeString('zh-CN')} · 每 2 分钟自动更新`
      : '比赛数据已同步，评分暂不可用，将自动重试。';
  } catch (error) {
    publicFailStreak += 1;
    const canRetry = publicFailStreak <= 5 && !document.hidden;
    if (canRetry) {
      select('#publicStatus').textContent = `${error.message}，正在自动重试…`;
    } else {
      // 主域和所有备用线路都失败时，直接给出可用地址，用户不必对着错误干等
      const emergency = deployOrigins[0] || '';
      select('#publicStatus').innerHTML = emergency
        ? `${escapeHtml(error.message)}。当前网络访问主站被拦截，可点<a href="${escapeHtml(emergency)}/" rel="noopener">备用线路</a>直接打开。`
        : `${escapeHtml(error.message)}，可点击刷新重试。`;
    }
    if (!allGames.length) {
      select('#leaderRows').innerHTML = '<p class="empty">暂时无法加载榜单，正在自动重试…</p>';
      select('#publicGameRows').innerHTML = '<tr><td colspan="9" class="empty">暂时无法加载场次，正在自动重试…</td></tr>';
    }
    if (canRetry) {
      clearTimeout(publicRetryTimer);
      publicRetryTimer = setTimeout(() => { if (!document.hidden) refreshPublic(); }, 2500 * Math.min(publicFailStreak, 3));
    }
  } finally {
    refreshing = false;
    select('#refreshPublic').disabled = false;
  }
}

function initializeCourtTabs() {
  const strip = select('.court-tabs');
  const scope = select('.scope-control');
  const tabs = [...strip.querySelectorAll('[role="tab"]')];
  const current = new URL(location.href).searchParams.get('view');
  function activate(tab, userAction = false) {
    const view = tab.getAttribute('aria-controls');
    const wasPinned = userAction && strip.getBoundingClientRect().top <= 1;
    for (const item of tabs) {
      const selected = item === tab;
      item.tabIndex = selected ? 0 : -1;
      item.setAttribute('aria-selected', String(selected));
      document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
    }
    scope.hidden = view !== 'daily' && view !== 'games';
    if (!userAction) return;
    if (wasPinned) {
      const start = scope.hidden ? document.getElementById(view) : scope;
      start.scrollIntoView({ block: 'start' });
    }
    if (location.protocol !== 'file:') {
      const url = new URL(location.href);
      url.searchParams.set('view', view);
      history.replaceState(history.state, '', url);
    }
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => activate(tab, true);
    tab.onkeydown = event => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next == null) return;
      event.preventDefault();
      const target = tabs[(next + tabs.length) % tabs.length];
      target.focus();
      activate(target, true);
    };
  });
  activate(tabs.find(tab => tab.getAttribute('aria-controls') === current) || tabs[0]);
}

function initializePublic() {
  initializeCourtTabs();
  select('#seasonScope').onchange = () => { applyScope(); renderPublic(); renderPublicGames(); renderHonors(); renderExtras(); lookup(select('#publicSearch').value); };
  select('#publicGameRows').addEventListener('click', event => {
    const img = event.target.closest('.round-thumb');
    if (img?.dataset.full) showImageOverlay(img.dataset.full, '当场比赛截图');
  });
  document.addEventListener('click', event => {
    const img = event.target.closest('.tournament-thumb, .club-thumb');
    if (img?.dataset.full) showImageOverlay(img.dataset.full, '当场战绩截图');
  });
  if (/^#(?:access_token|confirmation_token|recovery_token|invite_token|email_change_token|error)=/.test(location.hash)) {
    location.replace(`/admin.html${location.hash}`);
    return;
  }
  const tabs = select('#metricTabs');
  tabs.onclick = event => {
    const button = event.target.closest('button[data-key]');
    if (!button) return;
    tabs.querySelectorAll('button').forEach(tab => tab.classList.toggle('active', tab === button));
    activeMetric = button.dataset.key;
    renderPublic();
  };
  const filterBox = select('#publicFilter');
  playerSearch = initializePlayerSearch((value, selected) => {
    lookup(value);
    filterBox.value = value;
    // 明确点选后只看本人，避免把「乔老板1」等人的战绩也算进「乔老板」。
    if (selected) filterBox.dataset.selectedName = value;
    else delete filterBox.dataset.selectedName;
    gamePages.public = 1;
    renderPublicGames();
  });
  filterBox.oninput = () => {
    delete filterBox.dataset.selectedName;
    gamePages.public = 1;
    renderPublicGames();
  };
  select('#publicDateFilter').onchange = () => {
    select('#publicRoundFilter').value = '';
    gamePages.public = 1;
    renderPublicGames();
  };
  select('#publicRoundFilter').onchange = () => { gamePages.public = 1; renderPublicGames(); };
  select('#refreshPublic').onclick = refreshPublic;
  initializePlayerComments(api, escapeHtml, refreshPublic);
  refreshPublic();
  setInterval(() => { if (!document.hidden) refreshPublic(); }, 120000); // 2 分钟轮询（原 30 秒），配合边缘缓存让数据库可休眠
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPublic(); });
}

function tagMarkup(nickname, tags = playerTags) {
  const colors = ['大腿认证','得分机器','篮板痴汉','控场大师','内线大闸','死亡缠绕','三双猛男','历史留名','关键先生','大刷子','孤胆英雄'];
  return `<span class="player-tags">${(tags.get(nickname) || []).map(tag=>`<span class="player-tag tag-${colors.indexOf(tag)%6}" title="${escapeHtml(tagTips[tag] || '')}" data-tip="${escapeHtml(tagTips[tag] || '')}">${escapeHtml(tag)}</span>`).join('')}</span>`;
}
function populateSeasonScope() {
  const element=select('#seasonScope'), previous=element.value;
  element.innerHTML='<option value="all">历史总榜</option>'+(seasonRows.length?'<option value="initial">初始赛季</option>':'')+seasonRows.map(s=>`<option value="${s.id}">${escapeHtml(s.name)} · ${escapeHtml(s.startsOn)} 起</option>`).join('');
  element.value=scopeInitialized && [...element.options].some(o=>o.value===previous)?previous:seasonRows.find(s=>s.startsOn<=today())?.id ?? 'all';
  scopeInitialized=true;
}
function applyScope() {
  const index=seasonRows.findIndex(s=>String(s.id)===select('#seasonScope').value), season=seasonRows[index], end=index>0?seasonRows[index-1].startsOn:null;
  const initial=select('#seasonScope').value==='initial';
  allGames=initial?historicGames.filter(g=>g.date<seasonRows[seasonRows.length-1].startsOn):season?historicGames.filter(g=>g.date>=season.startsOn && (!end || g.date<end)):historicGames;
  scopeBounds=initial?{min:null,max:seasonRows[seasonRows.length-1].startsOn}:season?{min:season.startsOn,max:end||null}:{min:null,max:null};
  allPlayers=aggregate(allGames); playerTags=tagsFor(allGames);
  // 榜单与 AI 评分按所选范围统计；评分基准池 = 上榜池（超过已分配场次 30% 的选手）
  aiData=aiRatings(allPlayers, leaderMinimum());
  const range = initial ? '首个新赛季前的比赛' : season
    ? `${season.startsOn} 起${end ? `，至 ${end} 前` : ''}` : '全部历史比赛';
  select('#scopeNote').textContent = `场均榜、单场纪录、关系档案和比赛记录统计范围：${range}。月度预测按当前评奖周期统计。`;
}
function renderExtras() {
  // 单场封神榜口径：常规赛 + 锦标赛逐场记录合并（锦标赛按同一赛季窗口过滤），同一人取各项最高值
  const singlePool=[...allGames];
  for(const t of allTournaments){
    const date=String(t.date).slice(0,10);
    if(!inScopeDate(date)) continue;
    for(const r of (Array.isArray(t.records) ? t.records : [])){
      if(r.roundNumber == null || !r.nickname) continue;
      singlePool.push({ nickname:r.nickname, date, roundNumber:r.roundNumber, pts:r.pts||0, reb:r.reb||0, ast:r.ast||0, stl:r.stl||0, blk:r.blk||0, result:r.result, id:-(t.id*10000+r.roundNumber), tournament:t.name });
    }
  }
  singlePool.sort((a,b)=>a.date.localeCompare(b.date)||(a.roundNumber??0)-(b.roundNumber??0)||a.id-b.id);
  const singleLabel=g=>g.tournament?`${g.tournament} 第${g.roundNumber}场`:roundLabel(g);
  select('#singleLeaders').innerHTML=metrics.map(key=>{
    const personal=new Map();
    for(const g of singlePool) { const previous=personal.get(g.nickname); if(!previous || g[key]>previous[key]) personal.set(g.nickname,g); }
    const leaders=[...personal.values()].sort((a,b)=>b[key]-a[key]||a.date.localeCompare(b.date)||(a.roundNumber??0)-(b.roundNumber??0)||a.id-b.id).slice(0,5);
    return `<article class="honor-item"><h3>单场${labels[key]}</h3><ol class="record-list">${leaders.map((g,i)=>`<li class="${i===0?'gold-winner':''}" data-player="${escapeHtml(g.nickname)}"><div><strong>${escapeHtml(g.nickname)}</strong>${tagMarkup(g.nickname)}<small>${escapeHtml(singleLabel(g))}</small>${commentButton(g.nickname)}</div><b>${g[key]}</b></li>`).join('')||'<li>暂无比赛记录</li>'}</ol></article>`;
  }).join('');
  const relation=relationships(historicGames);
  select('#relationshipRows').innerHTML=[['最强搭子',relation.best],['一生之敌',relation.enemies],['三巨头',relation.triples],['卧龙凤雏',relation.worst],['默契老搭档',relation.veterans],['势均力敌',relation.balanced]].map(([title,items])=>`<article class="honor-item"><h3>${title}</h3><ol class="record-list">${items.map((item,i)=>`<li class="${i===0?'gold-winner':''}"><div><strong>${item.names.map(escapeHtml).join(['一生之敌','势均力敌'].includes(title)?' 遇上 ':' ＋ ')}</strong><small>${item.games} 场 · ${item.wins} 胜 · 胜率 ${rate(item).toFixed(1)}%${title==='一生之敌'?` · 平滑胜率下降 ${item.drop.toFixed(1)} 个百分点 · 其他对局 ${item.baselineGames} 场`:title==='势均力敌'?` · 交手 ${item.wins} : ${item.games-item.wins}`:` · 排序胜率 ${item.adjusted.toFixed(1)}% · 人均综合 ${item.average.toFixed(1)}`}</small></div></li>`).join('')||'<li>暂无符合样本门槛的组合（共同参赛至少 10 场）</li>'}</ol></article>`).join('');
  // 25 分俱乐部：常规赛 + 锦标赛合并统计，挂载当场战绩截图（有图可点击放大）
  const clubPerformances = [];
  for (const g of allGames) {
    if (g.pts < 25) continue;
    const has = hasRoundImage(g.date, g.roundNumber);
    clubPerformances.push({ nickname: g.nickname, pts: g.pts, label: roundLabel(g), thumb: has ? `/api/round-image?date=${g.date}&round=${g.roundNumber}&size=thumb` : '', full: has ? `/api/round-image?date=${g.date}&round=${g.roundNumber}&size=image` : '' });
  }
  const tournamentImageSet = new Set(allTournamentImages.map(i => `${i.tournamentId}:${i.index}`));
  for (const t of allTournaments) {
    for (const r of (Array.isArray(t.records) ? t.records : [])) {
      if (r.pts < 25) continue;
      const has = tournamentImageSet.has(`${t.id}:${r.roundNumber}`);
      clubPerformances.push({ nickname: r.nickname, pts: r.pts, label: `${t.name} 第${r.roundNumber}场`, thumb: has ? `/api/tournament-image?id=${t.id}&index=${r.roundNumber}&size=thumb` : '', full: has ? `/api/tournament-image?id=${t.id}&index=${r.roundNumber}&size=image` : '' });
    }
  }
  const clubMap = new Map();
  for (const p of clubPerformances) {
    const cur = clubMap.get(p.nickname);
    if (!cur) clubMap.set(p.nickname, { best: p, times: 1 });
    else { cur.times++; if (p.pts > cur.best.pts) cur.best = p; }
  }
  const clubList = [...clubMap.entries()].map(([nickname, v]) => ({ nickname, ...v }))
    .sort((a, b) => b.best.pts - a.best.pts || b.times - a.times || a.nickname.localeCompare(b.nickname, 'zh-CN'));
  select('#relationshipRows').innerHTML+=`<article class="honor-item club-card"><h3>25 分俱乐部成员</h3><p class="field-help">常规赛与锦标赛合并统计；挂了小图的成员可点击查看当场战绩截图。</p><div class="club-members">${clubList.map(m=>`<span>${m.best.thumb?`<img class="club-thumb" loading="lazy" src="${m.best.thumb}" data-full="${m.best.full}" alt="${escapeHtml(m.nickname)} 当场战绩截图">`:''}<strong>${escapeHtml(m.nickname)}</strong>${tagMarkup(m.nickname)}<small>最高 ${m.best.pts} 分 · ${escapeHtml(m.best.label)}${m.times>1?` · 共 ${m.times} 次 25+`:''}</small>${commentButton(m.nickname)}</span>`).join('')||'<p class="empty">等待首位单场 25 分选手</p>'}</div></article>`;
  select('#honorWall').innerHTML=honorHistory.map(entry=>{
    const awards = entry.awards.map(a => {
      const players = [...awardWinners(entry.month, a)].map(([name, originals]) => {
        const previous = originals.size ? `<small>归档原名 ${escapeHtml([...originals].join('、'))}</small>` : '';
        return `<div class="archived-player"><strong>${escapeHtml(name)}</strong>${previous}${commentButton(name, entry.month)}</div>`;
      }).join('');
      return `<article class="honor-item gold-winner"><p class="eyebrow">${escapeHtml(a.title)}</p>${players}${a.value ? `<p>${escapeHtml(a.value)} · ${a.games} 场</p>` : ''}</article>`;
    }).join('');
    return `<details class="archive-month"><summary>${escapeHtml(entry.month)} · 月度荣誉</summary><div class="honor-grid">${awards || '<p class="empty">本周期暂无符合参赛门槛的获奖者。</p>'}</div></details>`;
  }).join('')||'<p class="empty">评奖周期结束后，这里记录每月获奖者。</p>';
  // 球场快讯（出场里程碑 / 单场纪录 / 胜率）：常规赛与锦标赛逐场记录合并统计
  const recordPool=[...historicGames];
  for(const t of allTournaments){
    const date=String(t.date).slice(0,10);
    for(const r of (Array.isArray(t.records)?t.records:[])){
      if(!r.nickname || r.roundNumber==null) continue;
      recordPool.push({ nickname:r.nickname, date, roundNumber:r.roundNumber, result:r.result, pts:r.pts||0, reb:r.reb||0, ast:r.ast||0, stl:r.stl||0, blk:r.blk||0, id:-(t.id*10000+r.roundNumber), tournament:t.name });
    }
  }
  const recordWhen=g=>g.tournament?`${g.date} · ${g.tournament} 第${g.roundNumber}场`:g.date;
  const facts=[];
  const players=aggregate(recordPool), most=[...players].sort((a,b)=>b.games-a.games||a.nickname.localeCompare(b.nickname,'zh-CN'))[0];
  if(most) { const target=(Math.floor(most.games/10)+1)*10; facts.push(`${most.nickname} 已累计出场 ${most.games} 场，距离 ${target} 场里程碑还差 ${target-most.games} 场！`); }
  for(const k of metrics) { const record=[...recordPool].sort((a,b)=>b[k]-a[k]||String(a.date).localeCompare(String(b.date))||(a.roundNumber??0)-(b.roundNumber??0)||a.id-b.id)[0]; if(record && record[k]>0) facts.push(`${record.nickname} 在 ${recordWhen(record)} 创下单场${labels[k]} ${record[k]} 的纪录，谁来挑战？`); }
  const winning=players.filter(p=>p.games>=20 && rate(p)>=60).sort((a,b)=>rate(b)-rate(a))[0];
  if(winning) facts.push(`${winning.nickname} 已打满 ${winning.games} 场，胜率 ${rate(winning).toFixed(1)}%，大腿认证实至名归！`);
  select('#milestoneTicker').textContent=facts.join('　／　')||'等待第一场比赛，社区纪录从这里开始。';
}
function renderSeasonStatus() {
  const current=seasonRows.find(s=>s.startsOn<=today());
  select('#seasonStatus').textContent=`当前赛季：${current?`${current.name}（${current.startsOn} 起）`:'初始赛季（历史累计）'}。北京时间每月 ${seasonResetDay} 日自动切换。`;
}
function initializeBatch() {
  initializeScreenshotUpload({ api, metrics, labels, escapeHtml, loadAdmin, today });
  select('#seasonForm').onsubmit=async event=>{
    event.preventDefault(); const button=event.submitter;button.disabled=true;
    try {
      await api('admin/seasons',{method:'POST',body:JSON.stringify({name:select('#seasonName').value,confirm:select('#seasonConfirm').checked})});
      select('#seasonMessage').textContent='新赛季已开启，历史记录和周期荣誉已保留。';select('#seasonForm').reset();
      try {await loadAdmin();} catch {select('#seasonMessage').textContent+='列表刷新失败，请刷新页面查看。';}
    } catch(error) {select('#seasonMessage').textContent=error.message;} finally {button.disabled=false;}
  };
}

updateMonth();
if (isAdmin) initializeAdmin();
else initializePublic();
