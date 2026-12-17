import { creditedNames } from './lib/award-names.js';

const scopeHints = {
  all: '覆盖全部赛季、全部锦标赛和月度荣誉。评分、留言和原本指向旧昵称的 ID 也会转到保留昵称。',
  games: '只改全部赛季的常规赛和月度荣誉归属。锦标赛、评分、留言和 ID 映射保持原样。',
  tournaments: '只改全部锦标赛的逐场记录、名次和 MVP。常规赛、月度荣誉、评分、留言和 ID 映射保持原样。',
};

// 同时列出两类比赛的参赛者，包括只出现在名次或已归档奖项中的选手。
function playerChoices({ games, tournaments, honors }) {
  const choices = new Map();
  const add = (name, category) => {
    if (!name) return;
    if (!choices.has(name)) choices.set(name, new Set());
    choices.get(name).add(category);
  };
  for (const game of games) add(game.nickname, '常规赛');
  for (const cup of tournaments) {
    for (const record of cup.records) add(record.nickname, '锦标赛');
    for (const name of cup.podium.flat()) add(name, '锦标赛');
    add(cup.mvp, '锦标赛');
  }
  for (const entry of honors) {
    for (const award of entry.awards) {
      for (const name of creditedNames(entry.month, award)) add(name, '月度荣誉');
    }
  }
  return choices;
}

function report(plan, escape, newName) {
  const { to, names, scope, totals, conflicts, aliasPlan, tournaments, honors, sources } = plan;
  const counts = [];
  const count = (value, title) => counts.push(`<span><b>${value}</b>${title}</span>`);
  if (scope !== 'tournaments') {
    count(totals.games, '条常规赛记录');
    count(totals.honors, '项月度荣誉');
  }
  if (scope !== 'games') {
    count(tournaments.length, '届锦标赛');
    count(totals.tournamentRecords, '条锦标赛记录');
    count(totals.podium, '处名次');
    count(totals.mvp, '次 MVP');
  }
  if (scope === 'all') {
    count(totals.ratings, '条评分');
    count(totals.comments, '条留言');
    count(totals.aliases, '条映射变更');
  }
  const list = lines => `<ul>${lines.map(line => `<li>${escape(line)}</li>`).join('')}</ul>`;
  const details = (title, lines) => lines.length ? `<details><summary>${title}</summary>${list(lines)}</details>` : '';
  const mappings = [
    ...aliasPlan.retarget.map(r => `「${r.alias}」从「${r.nickname}」改为指向「${to}」`),
    ...aliasPlan.insert.map(r => `新增「${r.alias}」→「${to}」`),
    ...aliasPlan.remove.map(r => `解除反向映射「${r.alias}」→「${r.nickname}」`),
  ];
  return `<h3>${escape(names.join('、'))} → ${escape(to)}</h3>
    ${newName ? '<p class="merge-warning">现有比赛名单中没有这个保留昵称。确认后会使用新名字，请检查拼写。</p>' : ''}
    <div class="merge-counts">${counts.join('')}</div>
    ${sources.length > 1 ? details('按旧昵称核对', sources.map(s => `${s.name} · 常规赛 ${s.games} 条 · 锦标赛 ${s.tournamentRecords} 条 · 名次 ${s.podium} 处 · MVP ${s.mvp} 次 · 月度荣誉 ${s.honors} 处`)) : ''}
    ${details('查看受影响的锦标赛', tournaments.map(t => `${t.date} · ${t.name} · ${t.records} 条记录 · ${t.podium} 处名次${t.mvp ? ' · MVP' : ''}`))}
    ${details('查看月度荣誉（保留归档原名）', honors)}
    ${details('查看 ID 映射变更', mappings)}
    ${aliasPlan.equivalent?.length ? `<p>「${escape(aliasPlan.equivalent.join('、'))}」与保留昵称在映射表中视为同一 ID，只改历史记录，不新增自映射。</p>` : ''}
    ${totals.unnumbered ? `<p class="merge-warning">${totals.unnumbered} 条旧记录没有场次编号，无法检查同场冲突，合并时会全部保留。</p>` : ''}
    ${totals.ratingDrops ? `<p class="merge-warning">同一设备每月只保留一条评分。优先保留「${escape(to)}」的评分，其余按最近更新时间取一条。将删除 ${totals.ratingDrops} 条重复评分及其附带短评。</p>` : ''}
    ${conflicts.length ? `<div class="merge-warning"><strong>有 ${conflicts.length} 处冲突，暂不能合并。请核对后重新预览。</strong>${list(conflicts)}</div>`
      : '<p>比赛数据按原记录保留，榜单会重新统计。确认后无法一键撤销。</p>'}`;
}

export function initializeNameMerge({ api, escapeHtml, getData, afterMerge, canMerge }) {
  const root = document.querySelector('#mergeCard');
  const $ = selector => root.querySelector(selector);
  const form = $('#mergeForm'), fields = $('#mergeFields'), sources = $('#mergeSources');
  const scope = $('#mergeScope'), remember = $('#mergeRemember'), result = $('#mergeResult');
  const confirmButton = $('#mergeConfirm'), status = $('#mergeStatus');
  const sourceInputs = () => [...sources.querySelectorAll('input')];
  let preview = null;
  let busy = false;
  const notify = (message, error = false) => {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  };
  const clearPreview = () => {
    preview = null;
    result.hidden = true;
    confirmButton.hidden = true;
    $('#mergeReport').replaceChildren();
    notify('');
  };
  function showScope() {
    $('#mergeScopeHint').textContent = scopeHints[scope.value];
    $('#mergeRememberLabel').hidden = scope.value !== 'all';
    if (scope.value !== 'all') remember.checked = false;
  }
  function reset() {
    clearPreview();
    form.reset();
    sources.querySelectorAll('div').forEach(row => row.remove());
    $('#mergeAdd').disabled = false;
    $('#mergePlayers').replaceChildren();
    showScope();
  }
  function setBusy(active) {
    busy = active;
    fields.disabled = active;
    confirmButton.disabled = active;
    $('#mergeCancel').disabled = active;
  }
  function values() {
    const to = $('#mergeTo').value.trim();
    const names = [...new Set(sourceInputs().map(input => input.value.trim()))].filter(name => name !== to);
    return { names, to, scope: scope.value, remember: remember.checked };
  }
  const send = body => api('admin/merge-names', { method: 'POST', body: JSON.stringify(body) });
  form.addEventListener('focusin', event => {
    if (!event.target.matches('input[list]')) return;
    const choices = [...playerChoices(getData())].sort(([a], [b]) => a.localeCompare(b, 'zh-CN'));
    $('#mergePlayers').innerHTML = choices.map(([name, tags]) =>
      `<option value="${escapeHtml(name)}" label="${escapeHtml([...tags].join(' · '))}"></option>`).join('');
  });
  form.oninput = clearPreview;
  form.onchange = () => { clearPreview(); showScope(); };
  $('#mergeCancel').onclick = clearPreview;
  $('#mergeAdd').onclick = () => {
    if (sourceInputs().length >= 30) return;
    clearPreview();
    const row = document.createElement('div');
    row.innerHTML = '<label>同一人的其他旧昵称<input name="source" list="mergePlayers" maxlength="80" autocomplete="off" required></label><button type="button" class="ghost">移除</button>';
    row.querySelector('button').onclick = () => {
      clearPreview();
      row.remove();
      $('#mergeAdd').disabled = false;
    };
    sources.append(row);
    $('#mergeAdd').disabled = sourceInputs().length >= 30;
    row.querySelector('input').focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    clearPreview();
    const payload = values();
    if (!payload.to || !payload.names.length || payload.names.includes('')) {
      notify('请填写完整的旧昵称和保留昵称，两者不能相同。', true);
      return;
    }
    setBusy(true);
    notify('正在核对历史记录…');
    try {
      const plan = await send(payload);
      if (!plan.preview || !plan.previewKey) throw new Error('未获得有效预览，请刷新页面。');
      $('#mergeReport').innerHTML = report(plan, escapeHtml, !playerChoices(getData()).has(plan.to));
      result.classList.toggle('has-conflicts', !!plan.conflicts.length);
      result.hidden = false;
      if (!plan.conflicts.length) {
        preview = { plan, payload };
        confirmButton.hidden = false;
      }
      notify('');
      result.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      notify(error.message || '预览失败，请重试。', true);
    } finally { setBusy(false); }
  };
  confirmButton.onclick = async () => {
    if (busy || !preview) return;
    const { plan, payload } = preview;
    if (JSON.stringify(payload) !== JSON.stringify(values())) {
      clearPreview();
      notify('昵称或范围已改变，请重新预览。', true);
      return;
    }
    if (!canMerge(plan)) {
      notify('正在编辑或保存相关比赛，请先完成编辑，再重新预览。', true);
      return;
    }
    const drops = plan.totals.ratingDrops;
    if (!confirm(`确认将「${plan.names.join('、')}」合入「${plan.to}」？\n范围为${scope.selectedOptions[0].textContent}。${drops ? `\n将删除 ${drops} 条重复评分及其附带短评。` : ''}\n合并后无法一键撤销。`)) return;
    setBusy(true);
    const tournamentEditor = document.querySelector('#tournamentAdmin');
    const wasInert = tournamentEditor.inert;
    if (plan.tournaments.length) tournamentEditor.inert = true;
    notify('正在合并，请勿重复提交…');
    try {
      const saved = await send({ ...payload, confirm: true, previewKey: plan.previewKey });
      if (!saved.saved) throw new Error('未收到合并结果，请刷新页面核对。');
      const message = `已将「${plan.names.join('、')}」合入「${plan.to}」。`;
      reset();
      notify(message + '正在刷新列表…');
      try {
        const warning = await afterMerge(saved);
        notify(message + warning, !!warning);
      } catch {
        notify(message + '列表刷新失败，请刷新后台查看，勿重复合并。', true);
      }
    } catch (error) {
      clearPreview();
      notify(error.message || '提交结果未知，请先刷新核对。', true);
    } finally {
      tournamentEditor.inert = wasInert;
      setBusy(false);
    }
  };
  showScope();
  return reset;
}
