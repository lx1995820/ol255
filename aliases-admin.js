// 选手ID映射维护（管理员）：一个玩家可以有多个游戏ID，全部指向同一个联盟昵称
// 映射在识别与导入两条链路上自动生效：识别出游戏ID → 直接落成玩家昵称
export function initializeAliasesAdmin(api, escapeHtml) {
  const root = document.querySelector('#aliasesAdmin');
  if (!root) return;
  const $ = s => root.querySelector(s);
  root.innerHTML = `
    <div class="card-title"><div><p class="eyebrow">PLAYER ID MAP</p><h2>选手ID映射 <small>游戏ID → 联盟昵称，一个玩家可以有多个ID</small></h2></div><span class="public-note">识别时自动套用</span></div>
    <details class="avatar-fold">
      <summary><span class="avatar-fold-label">管理ID映射</span><span class="avatar-fold-meta">玩家 <b id="aliasPlayerCount">0</b> · 游戏ID <b id="aliasIdCount">0</b></span></summary>
      <p class="field-help">游戏里的ID（如 <em>ravennping</em>）可以映射到玩家的联盟昵称（如 <em>底角</em>）：同一个玩家换号、或不同设备显示不同ID，都映射到同一个昵称即可合并统计。映射在截图识别与导入时自动生效，无需改历史数据。注意：同一场比赛里两个ID若都指向同一昵称，只会记一条，另一条会在入库提示里列出来，届时核对本场到底是哪个ID。</p>
      <form id="aliasForm" class="alias-form">
        <label>游戏ID<input id="aliasFrom" maxlength="80" placeholder="如：ravennping" autocomplete="off" required></label>
        <label>目标昵称<input id="aliasTo" maxlength="80" placeholder="如：底角" list="nicknameList" autocomplete="off" required></label>
        <button type="submit" class="primary">保存映射 →</button>
      </form>
      <div class="avatar-toolbar"><input id="aliasSearch" class="search" placeholder="搜索游戏ID或昵称…" autocomplete="off"><button type="button" class="ghost" id="aliasReload">刷新</button></div>
      <div id="aliasConflicts"></div>
      <div id="aliasList" class="alias-groups"></div>
      <p id="aliasStatus" class="field-help" role="status"></p>
    </details>`;

  let aliases = [];
  let conflicts = [];
  const status = $('#aliasStatus');
  const setStatus = (text, bad = false) => { status.textContent = text; status.style.color = bad ? '#D92B2B' : ''; };

  const render = () => {
    const q = $('#aliasSearch').value.trim().toLowerCase();
    const groups = new Map();
    aliases
      .filter(a => !q || a.alias.toLowerCase().includes(q) || a.nickname.toLowerCase().includes(q))
      .forEach(a => { if (!groups.has(a.nickname)) groups.set(a.nickname, []); groups.get(a.nickname).push(a); });
    const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-CN'));
    $('#aliasPlayerCount').textContent = new Set(aliases.map(a => a.nickname)).size;
    $('#aliasIdCount').textContent = aliases.length;
    // 冲突提示：同一游戏ID（忽略大小写/丿丶丨等装饰）重复登记、或一个ID指向多个玩家
    const kindLabel = { 'multi-player': '同一ID指向多个玩家', duplicate: '重复登记（指向同一玩家）', chain: '链条映射（目标昵称又是别的游戏ID）', merged: '多个ID被合并进同一条（需要拆分）' };
    $('#aliasConflicts').innerHTML = conflicts.length ? `
      <div style="border:1px solid #E9C08A;background:#FDF6EC;border-radius:10px;padding:10px 12px;margin:10px 0">
        <strong style="color:#B4531F">发现 ${conflicts.length} 条重复/冲突，发布新映射前建议先处理：</strong>
        ${conflicts.map(c => `<div style="margin-top:8px;font-size:13px;line-height:1.7">
          <span>${kindLabel[c.kind] || c.kind}：${escapeHtml(c.detail)}</span>
          <span style="margin-left:6px">${c.rows.map(id => `<button type="button" class="row-btn" data-del="${id}">删除 #${id}</button>`).join(' ')}</span>
        </div>`).join('')}
      </div>` : '';
    $('#aliasList').innerHTML = ordered.map(([nickname, items]) => `
      <div class="alias-row">
        <strong>${escapeHtml(nickname)}</strong>
        <div class="alias-chips">${items.map(a => `<span class="alias-chip">${escapeHtml(a.alias)}<button type="button" data-del="${a.id}" title="删除这条映射" aria-label="删除 ${escapeHtml(a.alias)}">×</button></span>`).join('')}</div>
      </div>`).join('') || '<p class="empty">还没有ID映射。游戏ID与昵称不同时，在这里登记一次即可。</p>';

    root.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      const id = Number(btn.dataset.del);
      const item = aliases.find(a => a.id === id);
      if (!confirm(`删除映射「${item?.alias}」→「${item?.nickname}」？删除后识别到这个ID将不再自动改成该昵称（已入库的历史记录不受影响）。`)) return;
      btn.disabled = true;
      try {
        await api(`admin/aliases?id=${id}`, { method: 'DELETE' });
        setStatus(`已删除「${item?.alias}」→「${item?.nickname}」。`);
        // 重新拉一次：冲突清单要跟着变（删掉一条重复后提示应当消失）
        await load(false);
      } catch (error) {
        btn.disabled = false;
        setStatus(error.message || '删除失败，请重试。', true);
      }
    });
  };

  const load = async (showMsg = true) => {
    if (showMsg) setStatus('正在加载ID映射…');
    const data = await api('admin/aliases');
    aliases = Array.isArray(data?.aliases) ? data.aliases : [];
    conflicts = Array.isArray(data?.conflicts) ? data.conflicts : [];
    render();
    if (showMsg) setStatus('');
  };

  $('#aliasForm').onsubmit = async event => {
    event.preventDefault();
    const alias = $('#aliasFrom').value.trim(), nickname = $('#aliasTo').value.trim();
    if (!alias || !nickname) return;
    const button = event.submitter ?? root.querySelector('#aliasForm button[type="submit"]');
    button.disabled = true;
    try {
      const saved = await api('admin/aliases', { method: 'POST', body: JSON.stringify({ alias, nickname, confirm: true }) });
      const siblings = Array.isArray(saved?.aliasesForNickname) ? saved.aliasesForNickname : [alias];
      setStatus(saved?.existed
        ? `这个游戏ID已经映射到「${nickname}」了（同一个ID只会保留一条），没有重复写入。该昵称现有 ${siblings.length} 个游戏ID：${siblings.join('、')}。`
        : `已保存：「${alias}」→「${nickname}」。该昵称现有 ${siblings.length} 个游戏ID：${siblings.join('、')}。`);
      $('#aliasFrom').value = '';
      await load(false);
      $('#aliasTo').value = nickname; // 方便连续给同一玩家补第二个ID
    } catch (error) {
      setStatus(error.message || '保存失败，请重试。', true);
    } finally { button.disabled = false; }
  };

  $('#aliasSearch').oninput = render;
  $('#aliasReload').onclick = () => load().catch(error => setStatus(error.message || '加载失败。', true));
  load().catch(error => {
    setStatus(error.message || 'ID映射加载失败。', true);
    const fold = root.querySelector('.avatar-fold');
    if (fold) fold.open = true;
  });
}
