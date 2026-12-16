const titles = ['冠军', '亚军', '季军', '殿军'];

function permutations(names) {
  if (!names.length) return [[]];
  return names.flatMap(name => permutations(names.filter(n => n !== name)).map(rest => [name, ...rest]));
}

// 只用有明确名次归属的队友作线索，不推断哪一种排列正确。
function suggestTeams(rows, teams, addChoice) {
  const sides = new Map();
  for (const { round, result, name } of rows) {
    if (!round || !name) continue;
    const key = round + result;
    if (!sides.has(key)) sides.set(key, []);
    sides.get(key).push(name);
  }
  const seen = new Set();
  const roster = teams.flat();
  for (const side of sides.values()) {
    const matches = teams.filter(team => team.some(n => side.includes(n)));
    if (matches.length !== 1) continue;
    const team = matches[0];
    const ids = side.filter(n => !roster.includes(n)).sort();
    const missing = team.filter(n => !side.includes(n));
    if (!ids.length || ids.length > 3 || ids.length !== missing.length ||
        new Set(side).size !== side.length || new Set(team).size !== team.length) continue;
    const title = titles[teams.indexOf(team)];
    const key = JSON.stringify([title, ids]);
    if (seen.has(key)) continue;
    seen.add(key);
    addChoice(title, ids, permutations(missing));
  }
}

export function setupTournamentNames(root, tbody, field, playerNames = () => []) {
  const status = root.querySelector('#replacementStatus');
  const hint = status.textContent;
  const dialog = document.createElement('dialog');
  if (typeof dialog.showModal !== 'function') {
    root.querySelector('#replaceTournamentNames').onclick = () => {
      status.textContent = '当前浏览器不支持替换弹窗，请升级浏览器或在下方逐行修改。';
    };
    return () => { status.textContent = hint; };
  }
  dialog.className = 'cup-names';
  dialog.setAttribute('aria-labelledby', 'cupNamesTitle');
  root.append(dialog);
  const readRows = () => Array.from(tbody.rows, row => {
    const input = row.querySelector('[data-key="nickname"]');
    return { input, name: input.value.trim(), round: Number(row.querySelector('[data-key="roundNumber"]').value),
      result: row.querySelector('[data-key="result"]').value };
  });

  root.querySelector('#replaceTournamentNames').onclick = () => {
    if (root.querySelector('#recognizeTournamentImages').disabled) {
      status.textContent = '请等截图识别完成后再替换。';
      return;
    }
    const rows = readRows();
    const teams = titles.map((_, i) => field('podium' + i).value.split('\n').map(n => n.trim()).filter(Boolean));
    const mvp = field('mvp').value.trim();
    const names = new Set([...rows.map(r => r.name), ...teams.flat(), mvp].filter(Boolean));
    if (!names.size) {
      status.textContent = '请先录入选手昵称或识别截图。';
      return;
    }
    dialog.innerHTML = `
      <h2 id="cupNamesTitle">本届名字替换</h2>
      <p class="field-help">仅替换本届完全相同的名字，包含逐场记录、名次和 MVP。留空保留原名，不写入映射表。</p>
      <div class="cup-choices"></div>
      <datalist id="cupCandidates"></datalist>
      <div class="cup-inputs"></div>
      <footer><p role="status"></p><button type="button" class="ghost">取消</button>
      <button type="button" class="primary">应用到草稿</button></footer>`;
    const list = dialog.querySelector('datalist');
    for (const n of new Set([...teams.flat(), ...names, ...playerNames()])) list.append(new Option(n, n));
    const inputs = new Map();
    const preview = dialog.querySelector('[role=status]');
    const apply = dialog.querySelector('.primary');
    const changes = () => new Map(Array.from(inputs, ([name, input]) => [name, input.value.trim()])
      .filter(([from, to]) => to && from !== to));
    const refresh = () => {
      const plan = changes();
      const target = n => plan.get(n) ?? n;
      const rounds = new Map();
      let error = '';
      for (const { name, round } of rows) {
        if (!name || !round) continue;
        if (!rounds.has(round)) rounds.set(round, new Set());
        const used = rounds.get(round);
        if (used.has(target(name))) {
          error = `第 ${round} 场出现两个「${target(name)}」，请分别指定选手或先修改逐场记录。`;
          break;
        }
        used.add(target(name));
      }
      const podium = teams.flat().map(target);
      if (!error && new Set(podium).size !== podium.length) error = '名次阵容中有重复选手，请调整。';
      apply.disabled = !!error || !plan.size;
      preview.textContent = error || (plan.size ? Array.from(plan, ([a,b]) => a + ' → ' + b).join('、') : '请选择方案或填写替换名。');
      return error;
    };
    for (const name of names) {
      const label = document.createElement('label');
      const rounds = rows.filter(r => r.name === name).map(r => r.round);
      const details = titles.filter((_, i) => teams[i].includes(name));
      if (mvp === name) details.push('MVP');
      if (rounds.length) details.push('第 ' + rounds.join('、') + ' 场');
      const caption = document.createElement('span');
      caption.textContent = name;
      const small = document.createElement('small');
      small.textContent = details.join(' · ');
      caption.append(small);
      const input = document.createElement('input');
      input.setAttribute('list', list.id);
      input.maxLength = 80;
      input.placeholder = '选择或输入昵称';
      input.oninput = refresh;
      inputs.set(name, input);
      label.append(caption, input);
      dialog.querySelector('.cup-inputs').append(label);
    }
    suggestTeams(rows, teams, (title, ids, options) => {
      const group = document.createElement('details');
      group.open = true;
      const summary = document.createElement('summary');
      summary.textContent = title + '阵容 · 根据同场队友推测，点击方案填入';
      group.append(summary);
      options.forEach((option, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = (index + 1) + '. ' + ids.map((id, i) => id + ' → ' + option[i]).join('，');
        button.onclick = () => {
          ids.forEach((id, i) => { inputs.get(id).value = option[i]; });
          refresh();
        };
        group.append(button);
      });
      dialog.querySelector('.cup-choices').append(group);
    });
    dialog.querySelector('.ghost').onclick = () => dialog.close();
    apply.onclick = () => {
      if (refresh() || !changes().size) return;
      const plan = changes();
      const target = n => plan.get(n) ?? n;
      for (const { input, name } of rows) if (plan.has(name)) input.value = target(name);
      teams.forEach((team, i) => {
        if (team.some(n => plan.has(n))) field('podium' + i).value = team.map(target).join('\n');
      });
      if (plan.has(mvp)) field('mvp').value = target(mvp);
      status.textContent = `已替换 ${plan.size} 个名字。请核对后点击「保存本届锦标赛」。`;
      dialog.close();
    };
    refresh();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
  return () => { dialog.close(); status.textContent = hint; };
}
