// 球员卡面头像库维护（管理员）：图库列表 / 搜索 / 改名修正 / 删除 / 待标注认领
// 识别到的头像指纹未命中图库时进入待标注队列，管理员在此点名入库（如"06姚明"），后续自动识别
export function initializeAvatarsAdmin(api, escapeHtml) {
  const root = document.querySelector('#avatarsAdmin');
  if (!root) return;
  const $ = s => root.querySelector(s);
  root.innerHTML = `
    <div class="card-title"><div><p class="eyebrow">AVATAR LIBRARY</p><h2>卡面头像库 <small>识别到的头像 → 卡面名映射（如 06姚明）</small></h2></div><span class="public-note">识别自动匹配 · 未识别的待你点名</span></div>
    <details class="avatar-fold">
      <summary><span class="avatar-fold-label">管理图库与待标注</span><span class="avatar-fold-meta">图库 <b id="foldLibraryCount">0</b> · 待标注 <b id="foldPendingCount">0</b></span></summary>
      <p class="field-help">AI 识别入库时会自动提取每场的 10 个头像并与图库比对：命中即在比赛记录挂上卡面名；未命中的进入下方「待标注」，填写卡面名后入库，下次自动识别。同一卡面在不同设备截图可能各成一条，均指向同一名字即可。与图库足够相似（差异 ≤55）的待标注头像会在每次匹配时按疑似卡面自动确认入库，不用反复点名；认错了在图库改名即可，历史记录会一起改。</p>
      <div class="avatar-auto-bar">
        <label class="inline-check"><input type="checkbox" id="autoMatchToggle"> 每小时自动匹配</label>
        <button type="button" class="ghost" id="autoMatchNow">立即匹配一次</button>
        <span class="avatar-auto-note" id="autoMatchNote">正在读取状态…</span>
      </div>
      <div class="avatar-toolbar"><input id="avatarSearch" class="search" placeholder="搜索卡面名或指纹…" autocomplete="off"><button type="button" class="ghost" id="avatarReload">刷新</button><button type="button" class="ghost" id="acceptSuggestions" hidden>一键确认全部建议</button></div>
      <h3 class="avatar-sub">待标注（<span id="pendingCount">0</span>）</h3>
      <p class="field-help" id="pendingQueueHint" hidden></p>
      <div id="avatarPending" class="avatar-grid"></div>
      <h3 class="avatar-sub">图库（<span id="libraryCount">0</span>）</h3>
      <div id="avatarLibrary" class="avatar-grid"></div>
      <p id="avatarStatus" class="field-help" role="status"></p>
    </details>`;

  let library = [], pending = [], pendingTotal = 0;
  const status = $('#avatarStatus');

  // 队列长时接口只下发前 80 条（每条都是带图的 blob，全量下发太慢），
  // 所以计数必须用服务端给的真实总数 pendingTotal，不能数本页条数——
  // 否则入库一条就被下一条补位，数字永远不变，管理员看不出录入是否生效。
  const pendingLabel = () => pendingTotal > pending.length ? `${pendingTotal} · 本页 ${pending.length}` : String(pendingTotal);
  // 队列超过一页时明确说出来，避免管理员以为「怎么处理都不减少」
  const updateQueueHint = () => {
    const el = $('#pendingQueueHint');
    if (!el) return;
    if (pendingTotal > pending.length) {
      el.hidden = false;
      el.textContent = `队列共 ${pendingTotal} 个待标注，本页只列出前 ${pending.length} 个（每条都带缩略图，一次性下发太慢）。处理掉本页的会依次补位。`;
    } else { el.hidden = true; el.textContent = ''; }
  };

  // 轻量同步：只更新计数与「一键确认」按钮，不动 DOM 列表（全量 render 会清掉管理员正在填写的输入框）
  const syncCounts = () => {
    $('#libraryCount').textContent = library.length;
    $('#pendingCount').textContent = pendingLabel();
    $('#foldLibraryCount').textContent = library.length;
    $('#foldPendingCount').textContent = pendingLabel();
    $('#foldPendingCount').style.color = pendingTotal ? '#B4531F' : '';
    const suggestions = pending.filter(p => p.suggest);
    const acceptAll = $('#acceptSuggestions');
    acceptAll.hidden = !suggestions.length;
    acceptAll.textContent = `一键确认全部建议（${suggestions.length}）`;
    updateQueueHint();
  };
  // 入库/忽略后立刻把那一项从界面拿掉，并更新计数；图库区与全量一致性交给静默同步兜底
  const removePendingItem = key => {
    root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.remove();
    if (!root.querySelector('#avatarPending .avatar-item')) $('#avatarPending').innerHTML = '<p class="empty">没有待标注的头像。</p>';
  };
  // 连续标注时每次操作都重置计时，停下 4 秒后才静默拉一次真实数据，避免打断输入
  let syncTimer = null;
  const scheduleSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => load(false).catch(() => {}), 4000);
  };

  const render = () => {
    const q = $('#avatarSearch').value.trim().toLowerCase();
    const lib = library.filter(a => !q || a.cardName.toLowerCase().includes(q) || a.phash.includes(q));
    const pen = pending.filter(p => !q || p.phash.includes(q));
    $('#libraryCount').textContent = library.length;
    $('#pendingCount').textContent = pendingLabel();
    // 折叠状态下的摘要数量同步（卡片默认收起，先看数量再决定是否展开）
    $('#foldLibraryCount').textContent = library.length;
    $('#foldPendingCount').textContent = pendingLabel();
    $('#foldPendingCount').style.color = pendingTotal ? '#B4531F' : '';
    updateQueueHint();
    // 同一卡面名（含不同皮肤/设备变体）归为一组展示
    const groups = new Map();
    lib.forEach(a => { if (!groups.has(a.cardName)) groups.set(a.cardName, []); groups.get(a.cardName).push(a); });
    $('#avatarLibrary').innerHTML = [...groups.entries()].map(([name, items]) => `
      <section class="avatar-group">
        <h4>${escapeHtml(name)} <small>${items.length} 个变体</small></h4>
        <div class="avatar-subgrid">${items.map(a => `
          <figure class="avatar-item" data-id="${a.id}">
            ${a.image ? `<img src="${a.image}" alt="${escapeHtml(a.cardName)}" loading="lazy">` : '<div class="avatar-noimg">无图</div>'}
            <figcaption>
              <input class="avatar-name" value="${escapeHtml(a.cardName)}" maxlength="60" aria-label="卡面名">
              <div class="avatar-ops"><button type="button" class="row-btn" data-save="${a.id}">保存</button><button type="button" class="row-btn" data-del="${a.id}">删除</button></div>
            </figcaption>
          </figure>`).join('')}</div>
      </section>`).join('') || '<p class="empty">图库为空，待标注区点名后自动出现在这里。</p>';
    $('#avatarPending').innerHTML = pen.map(p => `
      <figure class="avatar-item pending" data-key="${escapeHtml(p.key)}">
        ${p.image ? `<img src="${p.image}" alt="待标注头像" loading="lazy">` : '<div class="avatar-noimg">无图</div>'}
        <figcaption>
          <input class="avatar-name" placeholder="如：06姚明" maxlength="60" aria-label="卡面名" value="${escapeHtml(p.suggest || '')}">
          ${p.suggest ? `<small class="avatar-suggest">疑似「${escapeHtml(p.suggest)}」${p.distance != null ? `（差异 ${p.distance}）` : ''}，确认即入库</small>` : ''}
          <div class="avatar-ops"><button type="button" class="row-btn" data-label="${escapeHtml(p.key)}">${p.suggest ? '确认' : '入库'}</button><button type="button" class="row-btn" data-dismiss="${escapeHtml(p.key)}">忽略</button></div>
        </figcaption>
      </figure>`).join('') || '<p class="empty">没有待标注的头像。</p>';
    // 有建议时提供批量确认，26 个卡面名补完后自动率会明显上去
    const suggestions = pending.filter(p => p.suggest);
    const acceptAll = $('#acceptSuggestions');
    acceptAll.hidden = !suggestions.length;
    acceptAll.textContent = `一键确认全部建议（${suggestions.length}）`;

    root.querySelectorAll('[data-save]').forEach(btn => btn.onclick = async () => {
      const id = Number(btn.dataset.save);
      const input = root.querySelector(`[data-id="${id}"] .avatar-name`);
      const cardName = input.value.trim();
      if (!cardName) { status.textContent = '卡面名不能为空。'; return; }
      btn.disabled = true;
      try {
        const saved = await api('admin/avatars', { method: 'PUT', body: JSON.stringify({ id, cardName }) });
        const item = library.find(a => a.id === id);
        if (item) item.cardName = cardName;
        // 不全量 render（会清掉待标注区正在填写的输入框），分组标题随静默同步更新
        status.textContent = `已保存：指纹 …${library.find(a => a.id === id)?.phash.slice(-8) || ''} → 「${cardName}」，历史记录已同步改名${saved?.backfilled ? `，并补齐 ${saved.backfilled} 条卡面` : ''}。`;
        status.style.color = '';
        scheduleSync();
      } catch (e) { status.textContent = e.message || '保存失败，请重试。'; status.style.color = '#D92B2B'; }
      finally { btn.disabled = false; }
    });
    root.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      const id = Number(btn.dataset.del);
      const item = library.find(a => a.id === id);
      if (!confirm(`确定删除「${item?.cardName || ''}」这条头像映射吗？已挂到比赛记录上的卡面名不受影响。`)) return;
      btn.disabled = true;
      try {
        await api(`admin/avatars?id=${id}`, { method: 'DELETE' });
        library = library.filter(a => a.id !== id);
        render();
        status.textContent = '已删除。'; status.style.color = '';
      } catch (e) { status.textContent = e.message || '删除失败。'; status.style.color = '#D92B2B'; }
    });
    root.querySelectorAll('[data-label]').forEach(btn => btn.onclick = async () => {
      const key = btn.dataset.label;
      const fig = root.querySelector(`[data-key="${CSS.escape(key)}"]`);
      const cardName = fig.querySelector('.avatar-name').value.trim();
      if (!cardName) { status.textContent = '请先填写卡面名（如：06姚明）。'; status.style.color = '#D92B2B'; return; }
      const item = pending.find(p => p.key === key);
      btn.disabled = true;
      btn.textContent = '入库中…';
      try {
        const saved = await api('admin/avatar-label', { method: 'POST', body: JSON.stringify({ key, cardName, phash: item?.phash, image: item?.image }) });
        // 乐观更新：立刻从待标注移除该项并更新计数，图库区交给静默同步；不打断正在填写的其它输入框
        pending = pending.filter(p => p.key !== key);
        pendingTotal = Math.max(0, pendingTotal - 1);
        if (saved?.saved) library = [...library, { id: saved.saved.id, cardName: saved.saved.cardName, phash: saved.saved.phash, image: item?.image || null }];
        removePendingItem(key);
        syncCounts();
        status.textContent = `已入库：「${cardName}」，之后识别到该头像自动挂名。${saved?.backfilled ? `已顺带补齐 ${saved.backfilled} 条历史场次的卡面。` : ''}`; status.style.color = '';
        scheduleSync();
      } catch (e) {
        status.textContent = e.message || '入库失败。'; status.style.color = '#D92B2B';
        btn.disabled = false; btn.textContent = item?.suggest ? '确认' : '入库';
      }
    });
    root.querySelectorAll('[data-dismiss]').forEach(btn => btn.onclick = async () => {
      // 真正删除待标注项（服务端 blob），刷新后不会再冒出来
      const key = btn.dataset.dismiss;
      btn.disabled = true;
      try {
        await api(`admin/avatars?pending=${encodeURIComponent(key)}`, { method: 'DELETE' });
        pending = pending.filter(p => p.key !== key);
        pendingTotal = Math.max(0, pendingTotal - 1);
        removePendingItem(key);
        syncCounts();
        status.textContent = '已忽略该头像，不会再出现在待标注里。'; status.style.color = '';
        scheduleSync();
      } catch (e) {
        btn.disabled = false;
        status.textContent = e.message || '忽略失败，请重试。'; status.style.color = '#D92B2B';
      }
    });
    acceptAll.onclick = async () => {
      const targets = pending.filter(p => p.suggest);
      if (!targets.length) return;
      if (!confirm(`将按「疑似卡面」建议把 ${targets.length} 个待标注头像入库，之后识别到该头像会自动挂名（名字有误会可在图库里改，历史记录会一起改名）。继续？`)) return;
      acceptAll.disabled = true;
      let done = 0, backfilled = 0, failed = 0;
      for (const item of targets) {
        try {
          const saved = await api('admin/avatar-label', { method: 'POST', body: JSON.stringify({ key: item.key, cardName: item.suggest, phash: item.phash, image: item.image }) });
          done++; backfilled += saved?.backfilled || 0;
          // 每确认一个就立刻从待标注消失，进度肉眼可见
          pending = pending.filter(p => p.key !== item.key);
          pendingTotal = Math.max(0, pendingTotal - 1);
          if (saved?.saved) library = [...library, { id: saved.saved.id, cardName: saved.saved.cardName, phash: saved.saved.phash, image: item.image || null }];
          removePendingItem(item.key);
          syncCounts();
          status.textContent = `正在确认 ${done}/${targets.length}：「${item.suggest}」…`;
        } catch { failed++; }
      }
      status.textContent = `已按建议确认 ${done} 个卡面${failed ? `，${failed} 个失败可再点一次` : ''}${backfilled ? `，并顺带补齐 ${backfilled} 条历史场次的卡面` : ''}。`;
      status.style.color = failed ? '#B4531F' : '';
      acceptAll.disabled = false;
      scheduleSync();
    };
  };

  const load = async (showMsg = true) => {
    if (showMsg) status.textContent = '正在加载头像库…';
    const data = await api('admin/avatars');
    library = data.library || [];
    pending = data.pending || [];
    pendingTotal = Number(data.pendingTotal ?? pending.length);
    render();
    if (showMsg) status.textContent = '';
  };

  $('#avatarSearch').oninput = render;
  $('#avatarReload').onclick = () => load().catch(e => { status.textContent = e.message; });

  // ── 自动匹配开关 + 手动触发（状态存 app_settings，定时任务每小时读一次）──
  const toggle = $('#autoMatchToggle'), note = $('#autoMatchNote'), nowBtn = $('#autoMatchNow');
  const fmtLast = raw => {
    let last = null;
    try { last = raw ? JSON.parse(raw) : null; } catch { last = null; }
    if (!last?.at) return '还没有运行记录';
    const d = new Date(last.at);
    const when = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const autoConfirmed = last.autoConfirmed ? ` · 自动确认 ${last.autoConfirmed} 个相似头像` : '';
    return `上次 ${when}（${last.source === 'manual' ? '手动' : '自动'}）· 图库 ${last.librarySize ?? 0} · 指纹 ${last.poolSize ?? 0} · 补齐 ${last.updated ?? 0} 条${autoConfirmed}`;
  };
  const loadAutoMatch = async () => {
    const data = await api('admin/settings');
    const find = k => (data.settings || []).find(s => s.key === k);
    toggle.checked = (find('avatar_auto_match')?.value ?? '1') !== '0';
    note.textContent = fmtLast(find('avatar_auto_match_last')?.value);
  };
  toggle.onchange = async () => {
    toggle.disabled = true;
    try {
      await api('admin/settings', { method: 'POST', body: JSON.stringify({ key: 'avatar_auto_match', value: toggle.checked ? '1' : '0', confirm: true }) });
      note.textContent = toggle.checked ? '已开启：每小时整点自动匹配一次。' : '已关闭：只保留识别入库时的即时匹配。';
      if (!toggle.checked) setTimeout(() => loadAutoMatch().catch(() => {}), 1600);
    } catch (e) { toggle.checked = !toggle.checked; note.textContent = e.message || '保存失败'; }
    finally { toggle.disabled = false; }
  };
  nowBtn.onclick = async () => {
    nowBtn.disabled = true;
    note.textContent = '正在自动确认相似头像并重算全部已存指纹…';
    try {
      const r = await api('admin/avatar-match', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      note.textContent = `${r.autoConfirmed ? `自动确认 ${r.autoConfirmed} 个相似头像（${(r.confirmedNames || []).slice(0, 6).join('、')}${(r.confirmedNames || []).length > 6 ? ' 等' : ''}），` : ''}本次补齐 ${r.updated} 条卡面（图库 ${r.librarySize} · 指纹 ${r.poolSize}）。`;
      if (r.updated || r.autoConfirmed) await load(false);
    } catch (e) { note.textContent = e.message || '匹配失败，请重试。'; }
    finally { nowBtn.disabled = false; }
  };
  loadAutoMatch().catch(() => { note.textContent = '状态读取失败'; });
  // 加载失败时自动展开，避免错误提示藏在折叠区里看不到
  load().catch(e => {
    status.textContent = e.message || '头像库加载失败。';
    status.style.color = '#D92B2B';
    const fold = root.querySelector('.avatar-fold');
    if (fold) fold.open = true;
  });
}
