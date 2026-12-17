import { aggregate, statKeys, statLabels } from './lib/statistics.js';

const categories = ['MVP', '冠军', '亚军', '季军', '殿军', '单项霸榜'];
const points = [100, 60, 35, 20, 10, 3];
const statAwards = statKeys.map(key => statLabels[key] + '王');
const firstDifference = (a, b) => a.counts.findIndex((n, i) => n !== b.counts[i]);

// 只处理已确认的这一期归档，不能将临时赛事账号作为全局别名。
function monthlyWinner(month, title, name) {
  if (month === '2026-09' && title === '盖帽王' && name === '王建国（国一班巴）') return '王建国';
  return name;
}

export function rankHonors(tournaments, archives) {
  const players = new Map();
  function award(name, index, date, source, title, note = '', archivedName = '') {
    const nickname = name?.trim();
    if (!nickname) return;
    if (!players.has(nickname)) {
      players.set(nickname, { nickname, counts: categories.map(() => 0), score: 0, honors: [] });
    }
    const player = players.get(nickname);
    player.counts[index]++;
    player.score += points[index];
    player.honors.push({ index, date, source, title, note, archivedName });
  }

  for (const t of tournaments) {
    if (t.status !== 'completed') continue;
    award(t.mvp, 0, t.date, t.name, '赛事 MVP');
    const placed = new Set();
    (t.podium || []).slice(0, 4).forEach((team, i) => {
      for (const name of team || []) {
        if (placed.has(name)) continue;
        placed.add(name);
        award(name, i + 1, t.date, t.name, categories[i + 1]);
      }
    });
    const roster = aggregate(t.records || []);
    for (const [i, key] of statKeys.entries()) {
      const best = Math.max(0, ...roster.map(p => p[key]));
      if (!best) continue;
      const winners = roster.filter(p => p[key] === best);
      for (const p of winners) {
        award(p.nickname, 5, t.date, t.name, statAwards[i],
          `场均 ${best.toFixed(2)} · ${p.games} 场${winners.length > 1 ? ' · 并列第一' : ''}`);
      }
    }
  }
  for (const month of archives) {
    for (const item of month.awards || []) {
      const index = item.title === '月度 MVP' ? 0 : statAwards.includes(item.title) ? 5 : -1;
      if (index === -1 || (index === 5 && Number(item.value) === 0)) continue;
      const winners = new Map();
      for (const original of item.names) {
        const name = monthlyWinner(month.month, item.title, original);
        if (!winners.has(name) || name !== original) winners.set(name, original);
      }
      for (const [name, original] of winners) {
        award(name, index, month.month, '月度荣誉', item.title,
          item.value ? `${index === 5 ? '场均' : '评分'} ${item.value} · ${item.games} 场` : '',
          original === name ? '' : original);
      }
    }
  }

  // 荣誉顺位严格优先。姓名只决定并列者的展示顺序，不改变名次。
  const rows = [...players.values()].sort((a, b) => {
    const key = firstDifference(a, b);
    return key < 0 ? a.nickname.localeCompare(b.nickname, 'zh-CN') : b.counts[key] - a.counts[key];
  });
  rows.forEach((p, i) => {
    const prev = rows[i - 1];
    const key = prev ? firstDifference(p, prev) : -1;
    p.rank = prev && key < 0 ? prev.rank : i + 1;
    p.tied = p.rank !== i + 1 || (i + 1 < rows.length && firstDifference(p, rows[i + 1]) < 0);
    p.reason = p.tied ? '六项次数完全相同，并列排名。' : '';
    if (key >= 0) {
      p.reason += `与第 ${prev.rank} 名相比，${key ? '更高优先级的次数相同，' : ''}${categories[key]}少 ${prev.counts[key] - p.counts[key]} 次。`;
    } else if (!prev && !p.tied) {
      p.reason = '按六项荣誉优先级排名第一。';
    }
    p.honors.sort((a, b) => a.index - b.index || b.date.localeCompare(a.date));
  });
  return rows;
}

export function createHistoryRanking(root, escapeHtml) {
  const filter = root.querySelector('input');
  const list = root.querySelector('.history-list');
  const pager = root.querySelector('.pager');
  const size = 5;
  let rows = [], page = 0;
  root.querySelector('.history-weights').innerHTML = categories.map((label, i) =>
    `<span>${label} <b>${points[i]} 分</b></span>`).join('');

  function render() {
    const open = new Set([...list.querySelectorAll('details[open]')].map(el => el.dataset.name));
    const query = filter.value.trim().toLowerCase();
    const matches = rows.filter(p => p.nickname.toLowerCase().includes(query) ||
      p.honors.some(h => h.archivedName.toLowerCase().includes(query)));
    const pages = Math.ceil(matches.length / size);
    page = Math.max(0, Math.min(page, pages - 1));
    list.innerHTML = matches.slice(page * size, (page + 1) * size).map(p => {
      const nickname = escapeHtml(p.nickname);
      const top = p.counts.findIndex(Boolean);
      return `<details class="history-entry" data-name="${nickname}" data-rank="${p.rank}" ${open.has(p.nickname) ? 'open' : ''}>
        <summary>
          <b class="history-position">${p.tied ? '并列 ' : ''}第 ${p.rank} 名</b>
          <span class="history-who"><strong>${nickname}</strong><small>${categories[top]} × ${p.counts[top]}</small></span>
          <span class="history-counts">${categories.map((label, i) => `<span>${label}<b>${p.counts[i]}</b></span>`).join('')}</span>
          <span class="history-score"><b>${p.score}</b> 分</span><span class="history-expand">详情</span>
        </summary>
        <div class="history-breakdown">
          <strong>${p.reason}</strong>
          <p>荣誉积分 = ${p.counts.map((n, i) => n ? `${categories[i]} ${n}×${points[i]}` : '').filter(Boolean).join(' + ')} = ${p.score} 分</p>
          <ul>${p.honors.map(h => `<li><b>${escapeHtml(h.title)}</b><span>${escapeHtml(h.date)} · ${escapeHtml(h.source)}${h.archivedName ? ' · 归档原名 ' + escapeHtml(h.archivedName) : ''}</span><span>${escapeHtml(h.note)}</span></li>`).join('')}</ul>
        </div>
      </details>`;
    }).join('') || `<p class="empty">${rows.length ? '未找到匹配的获奖选手。' : '暂无已结算荣誉。'}</p>`;
    pager.innerHTML = pages > 1 ? `<button type="button" class="pager-btn" data-step="-1" ${page === 0 ? 'disabled' : ''}>上一页</button>
      <span>第 ${page + 1} / ${pages} 页 · ${matches.length} 人</span>
      <button type="button" class="pager-btn" data-step="1" ${page === pages - 1 ? 'disabled' : ''}>下一页</button>` : '';
  }
  filter.oninput = () => { page = 0; render(); };
  pager.onclick = event => {
    const button = event.target.closest('button[data-step]');
    if (!button) return;
    page += Number(button.dataset.step);
    render();
    root.scrollIntoView({ block: 'start' });
  };
  return (tournaments = [], archives = []) => {
    const next = rankHonors(tournaments, archives);
    root.querySelector('[data-history-info]').textContent =
      `全历史 · ${tournaments.filter(t => t.status === 'completed').length} 届锦标赛 · ${archives.length} 期月度荣誉 · ${next.length} 位选手。先比 MVP，再比冠军、亚军、季军、殿军和单项霸榜。积分仅供参考。`;
    if (list.children.length && JSON.stringify(rows) === JSON.stringify(next)) return;
    rows = next;
    render();
  };
}
