// 归一化只用于搜索。选中、评分和查战绩始终使用原始昵称。
export function searchKey(value) {
  const raw = value.trim().normalize('NFKC').toLowerCase();
  return raw.replace(/[\s丿丶丨·_-]+/gu, '') || raw;
}

// 完整、开头、包含、按顺序跳字。例如「王国」也能找到「王建国」。
export function matchRank(key, query) {
  if (!query || key === query) return 0;
  if (key.startsWith(query)) return 1;
  if (key.includes(query)) return 2;
  let pos = 0;
  for (const char of query) {
    const index = key.indexOf(char, pos);
    if (index < 0) return -1;
    pos = index + char.length;
  }
  return 3;
}

function collectPlayers(games, tournaments) {
  const players = new Map();
  function add(name, source) {
    if (!name) return;
    if (!players.has(name)) players.set(name, { name, key: searchKey(name), games: 0, cups: 0 });
    players.get(name)[source]++;
  }
  for (const game of games) add(game.nickname, 'games');
  for (const cup of tournaments) {
    const participants = new Set([cup.mvp, ...(cup.podium || []).flat(), ...(cup.records || []).map(r => r.nickname)]);
    for (const name of participants) add(name, 'cups');
  }
  return players;
}

export function initializePlayerSearch(onChange) {
  const input = document.querySelector('#publicSearch');
  const root = input.closest('.player-search');
  const toggle = root.querySelector('.search-toggle');
  const menu = root.querySelector('.search-menu');
  const list = root.querySelector('[role=listbox]');
  const message = root.querySelector('.search-message');
  let players = null;
  let matches = [];
  let active = -1;
  let composing = false;

  function setOpen(open) {
    menu.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '收起选手列表' : '展开选手列表');
    if (!open) {
      input.removeAttribute('aria-activedescendant');
      active = -1;
    }
  }

  function highlight(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = list.children[index];
    if (!option) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function show({ typing = false, keep = '' } = {}) {
    const text = input.value.trim();
    const key = searchKey(text);
    matches = Array.from(players?.values() || [], player => ({
      ...player, rank: matchRank(player.key, key),
    })).filter(p => p.rank >= 0).sort((a, b) =>
      Number(b.name === text) - Number(a.name === text) || a.rank - b.rank ||
      b.games - a.games || b.cups - a.cups || a.name.localeCompare(b.name, 'zh-CN'));
    if (typing && (!text || (matches.length === 1 && matches[0].name === text))) {
      setOpen(false);
      return;
    }
    list.replaceChildren(...matches.map((player, index) => {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.id = 'player-option-' + index;
      option.dataset.index = String(index);
      const label = document.createElement('strong');
      const at = player.name.toLowerCase().indexOf(text.toLowerCase());
      if (text && at >= 0) {
        const mark = document.createElement('mark');
        mark.textContent = player.name.slice(at, at + text.length);
        label.append(player.name.slice(0, at), mark, player.name.slice(at + text.length));
      } else label.textContent = player.name;
      const info = document.createElement('small');
      info.textContent = [player.games && `常规赛 ${player.games} 场`, player.cups && `锦标赛 ${player.cups} 届`].filter(Boolean).join(' · ');
      option.append(label, info);
      return option;
    }));
    message.hidden = matches.length > 0;
    message.textContent = players ? '没有匹配的选手，试试更短的昵称' : '正在加载选手名单…';
    setOpen(true);
    if (!keep) menu.scrollTop = 0;
    highlight(matches.findIndex(player => player.name === keep));
  }

  function choose(index) {
    const player = matches[index];
    if (!player) return;
    input.value = player.name;
    setOpen(false);
    onChange(player.name, true);
    input.blur();
  }

  function typed() {
    if (composing) return;
    show({ typing: true });
    onChange(input.value, false);
  }
  input.addEventListener('compositionstart', () => { composing = true; setOpen(false); });
  input.addEventListener('compositionend', () => { composing = false; typed(); });
  input.addEventListener('input', event => { if (!event.isComposing) typed(); });
  input.addEventListener('click', () => { if (menu.hidden && !composing) show(); });
  input.addEventListener('blur', () => setOpen(false));
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (menu.hidden) show();
      if (!matches.length) return;
      const next = event.key === 'ArrowDown' ? active + 1 : active < 0 ? matches.length - 1 : active - 1;
      highlight((next + matches.length) % matches.length);
    } else if (event.key === 'Enter' && !menu.hidden) {
      event.preventDefault();
      if (active >= 0 || input.value.trim()) choose(Math.max(active, 0));
    } else if (event.key === 'Enter' && players?.has(input.value.trim())) {
      event.preventDefault();
      onChange(input.value.trim(), true);
      input.blur();
    }
  });
  // 点选时保持输入框焦点，避免选项在 click 触发前因失焦被收起。
  for (const element of [toggle, menu]) element.addEventListener('pointerdown', event => event.preventDefault());
  toggle.addEventListener('click', () => {
    input.focus({ preventScroll: true });
    if (menu.hidden) show();
    else setOpen(false);
  });
  list.addEventListener('click', event => {
    const option = event.target.closest('[role=option]');
    if (option) choose(Number(option.dataset.index));
  });
  return {
    update(games, tournaments) {
      players = collectPlayers(games, tournaments);
      if (!menu.hidden) show({ keep: matches[active]?.name });
    },
    has(name) { return players?.has(name); },
  };
}
