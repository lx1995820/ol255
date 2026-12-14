// 运行配置面板（管理员）：站点开关、权重、缓存秒数等全部存 app_settings 表。
// 在这里保存 = 直接写库，下一次数据同步即生效，不用发版部署。
// 新增配置项只需在 lib/runtime-config.ts 的 CONFIG_SPECS 加一条，这里自动出现。
export function initializeSiteConfig(api, escapeHtml) {
  const root = document.querySelector('#siteConfig');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  root.innerHTML = `
    <div class="card-title"><div><p class="eyebrow">RUNTIME CONFIG</p><h2>运行配置 <small>存数据库，保存即生效，无需发版</small></h2></div><span class="public-note" id="siteConfigNote">读取中…</span></div>
    <details class="avatar-fold" id="siteConfigFold">
      <summary><span class="avatar-fold-label">打开配置表</span><span class="avatar-fold-meta"><b id="siteConfigCount">0</b> 项</span></summary>
      <p class="field-help">开关填 1/0；权重、域名等多项用英文逗号分隔（如 <code>60,40</code>）。改完点「保存」，比赛数据在下一次同步时按新口径计算；密钥类（AI Key）不在此处显示明文。</p>
      <div class="table-wrap">
        <table class="batch-table">
          <thead><tr><th>配置项</th><th>值</th><th>来源</th><th></th></tr></thead>
          <tbody id="siteConfigRows"><tr><td colspan="4" class="empty">正在读取…</td></tr></tbody>
        </table>
      </div>
      <p id="siteConfigStatus" class="field-help" role="status"></p>
    </details>`;

  const status = $('#siteConfigStatus');
  const note = $('#siteConfigNote');
  let specs = [];

  const cellInput = (spec, value) => {
    const label = `${spec.key}${spec.help ? `：${spec.help}` : ''}`;
    if (spec.type === 'bool') {
      return `<select data-input="${spec.key}" aria-label="${escapeHtml(label)}">
        <option value="1"${value === '1' ? ' selected' : ''}>开启（1）</option>
        <option value="0"${value !== '1' ? ' selected' : ''}>关闭（0）</option>
      </select>`;
    }
    if (spec.type === 'int') {
      return `<input data-input="${spec.key}" type="number" value="${escapeHtml(value)}" min="${spec.min ?? 0}" max="${spec.max ?? 10000}" step="1" aria-label="${escapeHtml(label)}" style="width:7rem">`;
    }
    return `<input data-input="${spec.key}" type="text" value="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" style="width:100%;min-width:12rem">`;
  };

  const render = data => {
    specs = data.config?.specs ?? [];
    const byKey = new Map((data.settings ?? []).map(item => [item.key, item]));
    const rows = specs.map(spec => {
      const current = byKey.get(spec.key);
      const value = current?.value ?? spec.fallback;
      const source = current?.source === 'db' ? '数据库' : current?.source === 'env' ? '环境变量' : '默认值';
      return `<tr>
        <td><strong>${escapeHtml(spec.label)}</strong><br><small>${escapeHtml(spec.key)}${spec.public ? ' · 前台可见' : ''}</small>${spec.help ? `<br><small class="field-help">${escapeHtml(spec.help)}</small>` : ''}</td>
        <td>${cellInput(spec, value)}</td>
        <td><small>${source}</small></td>
        <td><button class="row-btn" data-save="${spec.key}" type="button">保存</button></td>
      </tr>`;
    }).join('');
    $('#siteConfigRows').innerHTML = rows || '<tr><td colspan="4" class="empty">没有可配置项。</td></tr>';
    $('#siteConfigCount').textContent = specs.length;
    root.querySelectorAll('[data-save]').forEach(button => {
      button.onclick = async () => {
        const key = button.dataset.save;
        const input = root.querySelector(`[data-input="${key}"]`);
        const value = String(input?.value ?? '').trim();
        button.disabled = true;
        status.textContent = `正在保存 ${key}…`;
        status.style.color = '';
        try {
          await api('admin/settings', { method: 'POST', body: JSON.stringify({ key, value, confirm: true }) });
          status.textContent = `已保存 ${key} = ${value || '（空）'}。前台/后台在下一次数据同步时按新配置运行，刷新页面即可立刻看到。`;
          await load(false);
        } catch (error) {
          status.textContent = error.message || '保存失败，请重试。';
          status.style.color = '#D92B2B';
        } finally { button.disabled = false; }
      };
    });
  };

  const load = async (showMsg = true) => {
    if (showMsg) note.textContent = '读取中…';
    const data = await api('admin/settings');
    render(data);
    note.textContent = '保存即生效 · 无需发版';
  };

  // 面板在登录前就会渲染，这时读 /api/admin/settings 会 401；
  // 所以默认只摆骨架，展开时（已登录）才真正读取，避免登录页刷出一串报错。
  const fold = $('#siteConfigFold');
  let loaded = false;
  const loadOnce = () => {
    if (loaded) return;
    loaded = true;
    load().catch(error => {
      loaded = false;
      note.textContent = '读取失败';
      status.textContent = error.message || '运行配置读取失败（请先登录后台）。';
      status.style.color = '#D92B2B';
      if (fold) fold.open = true;
    });
  };
  if (fold) {
    fold.ontoggle = () => { if (fold.open) loadOnce(); };
  }
  note.textContent = '展开后读取';
}
