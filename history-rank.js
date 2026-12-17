import { aggregate, statKeys, statLabels } from './lib/statistics.js';

const categories = ['MVP', '冠军', '亚军', '季军', '殿军', '单项王'];
// 单项王按来源分别计分，展示次数和同分比较时合并。
const scoreLabels = ['赛事 MVP', '冠军', '亚军', '季军', '殿军', '锦标赛单项王', '月度单项王'];
const points = [100, 60, 35, 20, 10, 3, 4];
const cupStat = 5, monthlyStat = 6;
const statAwards = statKeys.map(key => statLabels[key] + '王');
const firstDifference = (a, b) => a.counts.findIndex((n, i) => n !== b.counts[i]);

// 总分决定名次。仅当分数相同时才按六项荣誉的顺序比较次数。
function compareHonors(a, b) {
  if (a.score !== b.score) return b.score - a.score;
  const key = firstDifference(a, b);
  return key < 0 ? 0 : b.counts[key] - a.counts[key];
}

function rankReason(player, prev, next) {
  if (player.tied) return '总分和六项荣誉次数完全相同，并列排名。';
  const other = prev?.score === player.score ? prev : next?.score === player.score ? next : null;
  if (other) {
    const key = firstDifference(player, other);
    return `与「${other.nickname}」同为 ${player.score} 分。按同分规则，${categories[key]}次数决定先后，本人 ${player.counts[key]} 次，对方 ${other.counts[key]} 次。`;
  }
  if (!prev) return '荣誉总分全榜最高。';
  return `比第 ${prev.rank} 名「${prev.nickname}」少 ${prev.score - player.score} 分。`;
}

// 只合并已确认的这期盖帽王，保留原名，不改写锦标赛名单或账号映射。
function monthlyWinner(month, title, name) {
  if (month === '2026-09' && title === '盖帽王' && name === '王建国（国一班巴）') return '王建国';
  return name;
}

// 只用已结束的锦标赛生成球员数据。各项单位不同，用全体选手每场均值选出个人亮点。
function tournamentProfiles(tournaments) {
  const games = tournaments.flatMap(t => t.records || []);
  const averages = Object.fromEntries(statKeys.map(key =>
    [key, games.reduce((sum, g) => sum + g[key], 0) / (games.length || 1)]));
  return new Map(aggregate(games).map(p => {
    const ratio = key => averages[key] ? p[key] / averages[key] : 0;
    const best = statKeys.reduce((a, b) => ratio(b) > ratio(a) ? b : a);
    return [p.nickname, { ...p, best, ratio: ratio(best) }];
  }));
}

const playingStyles = { pts: '得分手', reb: '篮板好手', ast: '组织者', stl: '抢断好手', blk: '护筐手' };
const statUnits = { pts: '分', reb: '个篮板', ast: '次助攻', stl: '次抢断', blk: '次盖帽' };
// 同一份数据使用同一句短评，刷新、搜索和翻页时不随机换梗。
const scoutingNotes = {
  pts: ['防守人眨个眼，记分员就得加班。', '谁喊的“放他投”？散会先别走。', '建议对位球员把贴防键擦亮点。'],
  reb: ['队友放心投，打铁也包回收。', '球还在筐上转，他已经来取件了。', '抢板得先卡他，光盯球容易白跳。'],
  ast: ['跑出空位就行，剩下的包邮到手。', '饼都喂到嘴边了，队友记得按投篮。', '空切别忘了伸手，球可能比你先到。'],
  stl: ['你按的是传球，他按的是收款。', '横传之前，先数数场上到底有几个队友。', '传球路线再保密点，他好像也在群里。'],
  blk: ['上篮前看一眼，今天禁飞区开没开。', '篮球刚起飞，就收到返航通知。', '想在他面前上篮，假动作记得做两套。'],
};
const statLine = (stats, key) => `${Number(stats[key].toFixed(2))} ${statUnits[key]}`;

function playerReport(player, stats, prev, next) {
  const [mvps, gold, silver, bronze, fourth, titles] = player.counts;
  const sweeps = player.honors.filter(h => h.champion);
  const firstPlace = player.rank === 1 && !player.tied;
  if (firstPlace && mvps && gold) {
    return ['榜首', `${mvps} 次 MVP，${gold} 次夺冠。现在最缺的装备，可能是第二个奖杯柜。`];
  }
  // 同分且亚军数决定先后时，给相邻两位写一组呼应的评语。
  const rival = prev?.score === player.score ? prev : next?.score === player.score ? next : null;
  if (!player.tied && rival && firstDifference(player, rival) === 2) {
    const gap = silver - rival.counts[2];
    const line = `和${rival.nickname}同积 ${player.score} 分，${gap > 0 ? '多' : '少'} ${Math.abs(gap)} 次亚军。`;
    return gap > 0
      ? ['同分胜出', line + '谁说大家只记得冠军？']
      : ['同分较量', line + '这比分，真想把裁判喊回来打个加时。'];
  }
  if (mvps >= 5 && gold === sweeps.length && mvps === gold) {
    return ['冠军 MVP', `${gold} 次夺冠，次次都是赛事 MVP。颁奖时先别下台，还有一个！`];
  }
  if (mvps >= 3 && sweeps.length === mvps) {
    return ['冠军 MVP', `${mvps} 次当选赛事 MVP，次次同届夺冠。左手一个，右手一个，谁帮忙拍张照？`];
  }
  const insideDouble = player.honors.find(h => h.title === '篮板王' && h.eventId != null &&
    player.honors.some(other => other.eventId === h.eventId && other.title === '盖帽王'));
  if (insideDouble) {
    const event = insideDouble.monthly ? `${insideDouble.date.replace('-', ' 年 ')} 月` : insideDouble.source;
    return ['禁区之主', `${event}篮板王兼盖帽王。篮下业务挺全，能签收，也能原路退回。`];
  }
  if (gold && gold === silver && gold === bronze && gold === fourth) {
    return ['奖杯收藏家', `冠、亚、季、殿各 ${gold} 次。都集齐 ${gold} 套了，怎么还没弹出隐藏成就？`];
  }
  if (titles) {
    const leaders = statAwards.map(title => ({ title, count: player.honors.filter(h => h.title === title).length }))
      .filter(item => item.count).sort((a, b) => b.count - a.count);
    const main = leaders[0];
    if (leaders.length >= 3) {
      return ['多面手', `${leaders.map(h => h.title.slice(0, -1)).join('、')}都当过第一。教练，赛前只讲了怎么防其中一项啊！`];
    }
    if (main.count >= 2) {
      const other = leaders[1];
      const line = other ? `，还拿了 ${other.count} 次${other.title}。主业够忙了，副业也没落下。`
        : '。下回颁这个奖，主持人都能脱稿了。';
      return [main.title, `${main.count} 次${main.title}${line}`];
    }
    if (leaders.length === 2) {
      return ['双项登顶', `${leaders[0].title}、${leaders[1].title}各拿过一次。防住一手？巧了，还留着一手。`];
    }
  }
  if (sweeps.length === 1) {
    return ['冠军 MVP', `${sweeps[0].source}，冠军和 MVP 一起带走。赛后合影得用广角了。`];
  }
  if (sweeps.length > 1) return ['冠军 MVP', `${gold} 次夺冠，${sweeps.length} 次顺手捎上 MVP。别人组队，他组套装。`];
  if (gold >= 2 && gold >= silver && silver) {
    return ['多冠得主', `${gold + silver} 次跻身前二，${gold} 次捧杯。再来几回，领奖台都得给他配把钥匙。`];
  }
  if (!gold && silver >= 3) {
    return ['冲冠常客', `${silver} 次亚军。领奖台这一级已经很熟了，下回咱往上挪一格！`];
  }
  const bestHonor = player.honors[0];
  const lead = mvps ? `${mvps} 次 MVP` : gold ? `${gold} 次夺冠` : titles
    ? `拿过${player.honors.find(h => h.index === cupStat).title}` : `${player.counts[bestHonor.index]} 次${bestHonor.title}`;
  if (stats && stats.ratio) {
    const key = stats.best;
    const strong = stats.ratio >= 1.2 && stats.games >= 5;
    const label = strong ? playingStyles[key] : bestHonor.title;
    const notes = scoutingNotes[key];
    const punchline = notes[stats.games % notes.length];
    if (strong) return [label, `${lead}，场均 ${statLine(stats, key)}，比全体均值高 ${Math.round((stats.ratio - 1) * 100)}%。${punchline}`];
    const high = stats.records[key];
    const peak = `${high} ${statUnits[key]}`;
    if (stats.games === 1) return [label, `目前只录了 1 场，拿到 ${peak}。预告片看完了，等正片！`];
    if (stats.games < 5) {
      const clips = { 2: '素材刚够剪个片头，下一集催更！', 3: '这场回放，群里谁存了？', 4: '先把这场置顶，后面还有发挥空间。' };
      return [label, `已录 ${stats.games} 场，单场最高 ${peak}。${clips[stats.games]}`];
    }
    return [label, `${lead}，单场最高 ${peak}。${punchline}`];
  }
  return [bestHonor.title, `${bestHonor.source}拿下${bestHonor.title}。群里先鼓掌，别光顾着发表情包！`];
}

export function rankHonors(tournaments = [], archives = []) {
  const players = new Map();
  const finished = tournaments.filter(t => t.status === 'completed');
  const profiles = tournamentProfiles(finished);
  function award(name, type, event, title, { note = '', champion = false, archivedName = '' } = {}) {
    const nickname = name?.trim();
    if (!nickname) return;
    if (!players.has(nickname)) {
      players.set(nickname, { nickname, counts: categories.map(() => 0), scoreCounts: points.map(() => 0), score: 0, honors: [] });
    }
    const player = players.get(nickname);
    const monthly = type === monthlyStat;
    const index = monthly ? cupStat : type;
    player.counts[index]++;
    player.scoreCounts[type]++;
    player.score += points[type];
    player.honors.push({ index, monthly, eventId: event.id, date: event.date, source: event.name,
      title, note, champion, archivedName, points: points[type] });
  }

  for (const t of finished) {
    award(t.mvp, 0, t, '赛事 MVP', { champion: t.podium?.[0]?.includes(t.mvp) });
    const placed = new Set();
    (t.podium || []).slice(0, 4).forEach((team, i) => {
      for (const name of team || []) {
        if (placed.has(name)) continue;
        placed.add(name);
        award(name, i + 1, t, categories[i + 1]);
      }
    });
    const roster = aggregate(t.records || []);
    for (const [i, key] of statKeys.entries()) {
      const best = Math.max(0, ...roster.map(p => p[key]));
      if (!best) continue;
      const winners = roster.filter(p => p[key] === best);
      for (const p of winners) {
        award(p.nickname, cupStat, t, statAwards[i], {
          note: `场均 ${best.toFixed(2)} · ${p.games} 场${winners.length > 1 ? ' · 并列第一' : ''}`,
        });
      }
    }
  }

  // 月度只计已归档的五项场均王，月度 MVP、DPOY 和最佳阵容不进入历史榜。
  for (const entry of archives) {
    const event = { id: `month-${entry.month}`, date: entry.month, name: '月度单项王' };
    for (const item of entry.awards || []) {
      if (!statAwards.includes(item.title) || Number(item.value) === 0) continue;
      const winners = new Map();
      for (const original of item.names) {
        const name = monthlyWinner(entry.month, item.title, original);
        if (!winners.has(name) || name !== original) winners.set(name, original);
      }
      for (const [name, original] of winners) {
        award(name, monthlyStat, event, item.title, {
          note: item.value ? `场均 ${item.value} · ${item.games} 场` : '',
          archivedName: original === name ? '' : original,
        });
      }
    }
  }

  // 姓名只决定并列者的展示顺序，不改变名次。
  const rows = [...players.values()].sort((a, b) =>
    compareHonors(a, b) || a.nickname.localeCompare(b.nickname, 'zh-CN'));
  rows.forEach((p, i) => {
    const prev = rows[i - 1], next = rows[i + 1];
    const tiedWithPrev = prev && compareHonors(p, prev) === 0;
    p.rank = tiedWithPrev ? prev.rank : i + 1;
    p.tied = Boolean(tiedWithPrev || (next && compareHonors(p, next) === 0));
    p.reason = rankReason(p, prev, next);
    p.honors.sort((a, b) => a.index - b.index || b.date.localeCompare(a.date));
    const stats = profiles.get(p.nickname);
    [p.tag, p.comment] = playerReport(p, stats, prev, next);
    p.line = stats ? `锦标赛 · ${stats.games} 场 · 场均 ${statKeys.map(key => statLine(stats, key)).join(' / ')}` : '';
  });
  return rows;
}

export function createHistoryRanking(root, escapeHtml) {
  const filter = root.querySelector('input');
  const range = root.querySelector('.history-range');
  const list = root.querySelector('.history-list');
  const pager = root.querySelector('.pager');
  const size = 10;
  let rows = [], page = 0;
  root.querySelector('.history-weights').innerHTML = scoreLabels.map((label, i) =>
    `<span>${label} <b>${points[i]} 分</b></span>`).join('');

  function render() {
    const open = new Set([...list.querySelectorAll('details[open]')].map(el => el.dataset.name));
    const query = filter.value.trim().toLowerCase();
    const matches = rows.filter(p => p.nickname.toLowerCase().includes(query) ||
      p.honors.some(h => h.archivedName.toLowerCase().includes(query)));
    const pages = Math.ceil(matches.length / size);
    page = Math.max(0, Math.min(page, pages - 1));
    const start = page * size;
    const visible = matches.slice(start, start + size);
    range.textContent = matches.length
      ? `显示 ${start + 1}–${start + visible.length} / ${matches.length} 人${query ? ' · 保留原排名' : ''}`
      : '0 人';
    list.innerHTML = visible.map(p => {
      const nickname = escapeHtml(p.nickname);
      const top = p.counts.findIndex(Boolean);
      return `<details class="history-entry" data-name="${nickname}" data-rank="${p.rank}" ${open.has(p.nickname) ? 'open' : ''}>
        <summary>
          <span class="history-position" aria-label="${p.tied ? '并列' : ''}第 ${p.rank} 名">
            <b>${String(p.rank).padStart(2, '0')}</b>${p.tied ? '<small>并列</small>' : ''}
          </span>
          <span class="history-who"><strong>${nickname}</strong><small>${escapeHtml(p.tag)}</small></span>
          <span class="history-comment">${escapeHtml(p.comment)}</span>
          <span class="history-counts">${categories.map((label, i) => `<span class="${i === top ? 'history-best' : ''}">${label}<b>${p.counts[i]}</b></span>`).join('')}</span>
          <span class="history-score">总分<b>${p.score}</b></span>
          <span class="history-expand" aria-label="荣誉详情"><span>详情</span></span>
        </summary>
        <div class="history-breakdown">
          <strong>${escapeHtml(p.reason)}</strong>
          <p>荣誉积分 = ${p.scoreCounts.map((n, i) => n ? `${scoreLabels[i]} ${n}×${points[i]}` : '').filter(Boolean).join(' + ')} = ${p.score} 分</p>
          ${p.line ? `<p class="history-statline">${escapeHtml(p.line)}</p>` : ''}
          <ul>${p.honors.map(h => `<li><b>${escapeHtml(h.title)}</b><span>${escapeHtml(h.date)} · ${escapeHtml(h.source)}${h.archivedName ? ' · 归档原名 ' + escapeHtml(h.archivedName) : ''}</span><span>${h.note ? escapeHtml(h.note) + ' · ' : ''}+${h.points} 分</span></li>`).join('')}</ul>
        </div>
      </details>`;
    }).join('') || `<p class="empty">${rows.length ? '未找到匹配的获奖选手。' : '暂无已结算荣誉。'}</p>`;
    pager.innerHTML = pages > 1 ? `<button type="button" class="pager-btn" data-step="-1" ${page === 0 ? 'disabled' : ''}>上一页</button>
      <select aria-label="选择历史荣誉榜页码">${Array.from({ length: pages }, (_, i) =>
        `<option value="${i}" ${page === i ? 'selected' : ''}>第 ${i + 1} / ${pages} 页</option>`).join('')}</select>
      <button type="button" class="pager-btn" data-step="1" ${page === pages - 1 ? 'disabled' : ''}>下一页</button>` : '';
  }
  filter.oninput = () => { page = 0; render(); };
  function changePage(next) {
    page = next;
    render();
    root.scrollIntoView({ block: 'start' });
    list.querySelector('summary')?.focus({ preventScroll: true });
  }
  pager.onclick = event => {
    const button = event.target.closest('button[data-step]');
    if (!button) return;
    changePage(page + Number(button.dataset.step));
  };
  pager.onchange = event => changePage(Number(event.target.value));
  return (tournaments = [], archives = []) => {
    const next = rankHonors(tournaments, archives);
    root.querySelector('[data-history-info]').textContent =
      `${tournaments.filter(t => t.status === 'completed').length} 届锦标赛 · ${archives.length} 期月度单项王 · ${next.length} 位选手`;
    if (list.children.length && JSON.stringify(rows) === JSON.stringify(next)) return;
    rows = next;
    render();
  };
}
