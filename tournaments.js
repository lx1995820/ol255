import { setupTournamentNames } from './tournament-names.js';
import { aggregate, statKeys, statLabels, chinaDate, mvpOutput } from './lib/statistics.js';
import { prepareImage, recognizeScreenshot } from './screenshot-upload.js';

// 锦标赛 MVP 参考分权重：默认 胜率40 / 产出30（25 分封顶）/ 名次加成 冠30 亚16 季8 殿2。
// 运行时可被数据库配置 app_settings.TOURNAMENT_MVP_WEIGHTS 覆盖（后台「运行配置」改完即时生效，无需重新部署）
const tournamentMvpWeights = { rate: 40, output: 30, outputScale: 25, bonus: [30, 16, 8, 2] };
export function setTournamentMvpWeights(input) {
  const num = (value, fallback, max = 100) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
  };
  tournamentMvpWeights.rate = num(input?.rate, 40);
  tournamentMvpWeights.output = num(input?.output, 30);
  tournamentMvpWeights.outputScale = num(input?.outputScale, 25, 500) || 25;
  const bonus = Array.isArray(input?.bonus) ? input.bonus : [];
  tournamentMvpWeights.bonus = [0, 1, 2, 3].map(i => num(bonus[i], [30, 16, 8, 2][i]));
  return tournamentMvpWeights;
}

// 战绩图查看器：后台核对数据时放大看原图，支持滚轮缩放、放大后拖动、←/→ 切场、Esc 关闭
// 用法：const viewer = createShotViewer(); viewer.setList([{round, label, thumb, full}]); viewer.open(0)
function createShotViewer() {
  const el = document.createElement('div');
  el.className = 'shot-viewer';
  el.hidden = true;
  el.innerHTML = '<div class="shot-viewer-bar"><strong class="shot-viewer-title"></strong><div class="shot-viewer-nav"><button type="button" data-act="prev">← 上一场</button><button type="button" data-act="next">下一场 →</button><button type="button" data-act="close">关闭 ✕</button></div></div><div class="shot-viewer-stage"><img alt="锦标赛战绩图" draggable="false"></div><p class="shot-viewer-tip">滚轮缩放 · 放大后按住拖动 · ← / → 切场 · Esc 关闭</p>';
  document.body.appendChild(el);
  const stage = el.querySelector('.shot-viewer-stage');
  const img = el.querySelector('img');
  const title = el.querySelector('.shot-viewer-title');
  let list = [], at = 0, scale = 1, x = 0, y = 0, drag = null;
  const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; img.classList.toggle('is-zoomed', scale > 1); };
  const reset = () => { scale = 1; x = 0; y = 0; apply(); };
  const show = () => {
    const item = list[at];
    if (!item) return;
    title.textContent = item.label + (item.local ? '（本次识别截图，尚未上传）' : '');
    img.src = item.full;
    reset();
    el.querySelector('[data-act="prev"]').disabled = at <= 0;
    el.querySelector('[data-act="next"]').disabled = at >= list.length - 1;
  };
  const move = step => { const next = at + step; if (next < 0 || next >= list.length) return; at = next; show(); };
  const onKey = event => {
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowLeft') move(-1);
    else if (event.key === 'ArrowRight') move(1);
  };
  function close() { el.hidden = true; img.removeAttribute('src'); reset(); document.removeEventListener('keydown', onKey); }
  const open = index => { at = Math.max(0, Math.min(index, list.length - 1)); el.hidden = false; show(); document.addEventListener('keydown', onKey); };
  el.addEventListener('click', event => {
    const act = event.target.closest('[data-act]');
    if (act) { const a = act.dataset.act; if (a === 'close') close(); else move(a === 'prev' ? -1 : 1); return; }
    if (event.target === stage) close();
  });
  stage.addEventListener('wheel', event => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const cx = event.clientX - rect.left - rect.width / 2;
    const cy = event.clientY - rect.top - rect.height / 2;
    const next = Math.max(1, Math.min(6, scale * (event.deltaY < 0 ? 1.18 : 0.85)));
    if (next === 1) { x = 0; y = 0; } else { const k = next / scale; x = cx - (cx - x) * k; y = cy - (cy - y) * k; }
    scale = next; apply();
  }, { passive: false });
  stage.addEventListener('pointerdown', event => { if (scale <= 1) return; drag = { x: event.clientX, y: event.clientY, ox: x, oy: y }; stage.setPointerCapture(event.pointerId); });
  stage.addEventListener('pointermove', event => { if (!drag) return; x = drag.ox + (event.clientX - drag.x); y = drag.oy + (event.clientY - drag.y); apply(); });
  const endDrag = () => { drag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  return {
    setList(next) { list = next; if (at >= list.length) at = Math.max(0, list.length - 1); },
    get list() { return list; },
    open,
    close,
  };
}

export function renderTournamentSection(tournaments, escapeHtml, ratingButton, images = []) {
  const chooser = document.querySelector('#tournamentChoice');
  const previous = chooser.value;
  chooser.innerHTML = tournaments.map(t=>`<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.date)}</option>`).join('');
  if (tournaments.some(t=>String(t.id)===previous)) chooser.value=previous;
  chooser.disabled=!tournaments.length;
  const render=()=>{
    const tournament=tournaments.find(t=>String(t.id)===chooser.value);
    const content=document.querySelector('#tournamentContent');
    if (!tournament) {content.innerHTML='<p class="empty">暂无独立锦标赛，赛事启动后在这里展示赛事荣誉。</p>';return;}
    const players=aggregate(tournament.records);
    const shots=images.filter(img=>img.tournamentId===tournament.id).sort((a,b)=>a.index-b.index);
    const shotsHtml=shots.length?`<div class="tournament-shots"><p class="eyebrow">战绩图 · 点击放大</p><div class="shots-row">${shots.map(img=>`<img class="tournament-thumb" loading="lazy" src="/api/tournament-image?id=${tournament.id}&index=${img.index}&size=thumb" data-full="/api/tournament-image?id=${tournament.id}&index=${img.index}&size=image" alt="第 ${img.index} 张战绩图">`).join('')}</div></div>`:'';
    const bracket=(tournament.bracket?.rounds||[]).map(round=>`<div class="bracket-round"><h4>${escapeHtml(round.name)}</h4>${round.matches.map(match=>`<article class="bracket-match"><div class="${match.winner===match.a?'winner':''}"><span>${escapeHtml(match.a)}</span><b>${match.aScore}</b></div><div class="${match.winner===match.b?'winner':''}"><span>${escapeHtml(match.b)}</span><b>${match.bScore}</b></div></article>`).join('')}</div>`).join('');
    const best={}; statKeys.forEach(k=>best[k]=players.slice().sort((a,b)=>b.records[k]-a.records[k]||a.nickname.localeCompare(b.nickname,'zh-CN')).slice(0,5));
    const mvp=players.find(p=>p.nickname===tournament.mvp);
    // 只录名次、没有逐场数据的届次（如第一届淡然杯）：不渲染空的场均榜/单场榜
    const hasRecords=tournament.records.length>0;
    const meta=hasRecords?`${new Set(tournament.records.map(r=>r.roundNumber)).size} 场 · ${players.length} 位选手 · ${tournament.status==='completed'?'已结束':'进行中，统计持续更新'}`:`${tournament.status==='completed'?'已结束':'进行中'} · 名次已定，逐场数据未录入`;
    // 单项王（得分/篮板/助攻/抢断/盖帽）按原始场均评，不做小样本收缩（2026-12-14 用户明确取消加权口径）。
    // 王不加分：拿多少个王都不影响 MVP 参考分（2026-12-14 用户要求「+2 都撤掉」）。
    // 本届 MVP 参考分：全员参评，绝对刻度（不做队内归一，所以没人「默认 100」）。
    // 口径：胜率 40 ＋ 场均综合产出 30（25 分封顶，全库场均产出 p90≈20）＋ 名次加成 冠 30 / 亚 16 / 季 8 / 殿 2。
    // 名次加成的原则是「冠军必须优先」：冠亚差 14 分，足够让冠军队成员压过数据更好的亚军核心，
    // 全库 12 届回测首位全部落在冠军阵容；名次只做加成、不直接决定顺序，同队内仍按数据排名。
    // 胜率按 3 场虚拟样本向本届均值收缩，避免「只打 1 场全胜」白拿 40 分；防守权重取自数据库配置。
    // 权重默认 40/30/25，可被 app_settings.TOURNAMENT_MVP_WEIGHTS 覆盖（后台「运行配置」改完即时生效）
    const MVP_RATE_SCORE=tournamentMvpWeights.rate, MVP_OUTPUT_SCORE=tournamentMvpWeights.output, MVP_OUTPUT_SCALE=tournamentMvpWeights.outputScale;
    const MVP_RANK_BONUS=tournamentMvpWeights.bonus;
    const SHRINK_GAMES=3;
    const rankIndex=new Map();
    (tournament.podium||[]).forEach((team,i)=>(team||[]).forEach(name=>{ if(!rankIndex.has(name)) rankIndex.set(name,i); }));
    const mvpBoard=hasRecords?(()=>{
      const rawRate=p=>p.games?p.wins/p.games:0;
      const avgRate=players.reduce((s,p)=>s+rawRate(p),0)/Math.max(1,players.length);
      const shrunkRate=p=>p.games?(p.wins+SHRINK_GAMES*avgRate)/(p.games+SHRINK_GAMES):avgRate;
      const parts=p=>({
        rate:shrunkRate(p)*MVP_RATE_SCORE,
        output:Math.min(mvpOutput(p)/MVP_OUTPUT_SCALE,1)*MVP_OUTPUT_SCORE,
        bonus:rankIndex.has(p.nickname)?(MVP_RANK_BONUS[rankIndex.get(p.nickname)]??0):0,
      });
      const sc=p=>{const x=parts(p);return x.rate+x.output+x.bonus;};
      return {parts,sc,top:players.slice().sort((a,b)=>sc(b)-sc(a)||b.games-a.games||a.nickname.localeCompare(b.nickname,'zh-CN')).slice(0,3)};
    })():null;
    // 参考分只露排名与分数，不展开计算口径（2026-12-14 用户要求：规则不必写这么细）
    const mvpReference=mvpBoard?`<p class="mvp-reference">MVP 参考分：${mvpBoard.top.map((p,i)=>`${i+1}. ${escapeHtml(p.nickname)} <b>${mvpBoard.sc(p).toFixed(1)}</b>`).join(' · ')}<br><small>算法参考，赛事 MVP 由赛事方评定。</small></p>`:'';
    content.innerHTML=`<div class="tournament-banner"><div><p class="eyebrow">${tournament.status==='completed'?'FINAL RESULTS':'LIVE TOURNAMENT'}</p><h3>${escapeHtml(tournament.name)}</h3><p>${escapeHtml(tournament.date)} · ${meta}</p>${mvpReference}</div><div class="tournament-mvp"><small>赛事 MVP</small><strong>${escapeHtml(tournament.mvp||'待公布')}</strong>${tournament.mvp ? ratingButton(tournament.mvp) : ''}${mvp?`<div class="mvp-stats">${statKeys.map(k=>`<span>${statLabels[k]} <b>${mvp[k].toFixed(1)}</b></span>`).join('')}</div>`:''}</div></div>
      <div class="tournament-podium">${['冠军','亚军','季军','殿军'].map((title,i)=>{const team=tournament.podium[i];if(!Array.isArray(team))return '';if(!team.length)return `<article class="honor-item is-vacant"><p class="eyebrow">0${i+1} / ${title}</p><h3>${title}阵容</h3><p class="empty">本届空缺</p></article>`;return `<article class="honor-item ${i===0?'gold-winner':''}"><p class="eyebrow">0${i+1} / ${title}</p><h3>${title}阵容</h3>${team.map(name=>`<div class="archived-player"><strong>${escapeHtml(name)}</strong>${ratingButton(name)}</div>`).join('')}</article>`;}).join('')}</div>
      <div class="tournament-bracket"><div class="section-kicker">BO3 ELIMINATION · 对战赛程</div><div class="bracket-scroll">${bracket||'<p class="empty">暂未录入淘汰赛树。</p>'}</div></div>${shotsHtml}${hasRecords?`<div class="tournament-records"><p class="field-help">本届有几场就展示几场，不设 20 场门槛；场均榜展示前五。</p><div class="honor-grid">${statKeys.map(k=>`<article class="honor-item"><h3>${statLabels[k]}王 · TOP 5</h3><ol class="record-list">${players.slice().sort((a,b)=>b[k]-a[k]||b.games-a.games||a.nickname.localeCompare(b.nickname,'zh-CN')).slice(0,5).map((p,i)=>`<li class="${i===0?'gold-winner':''}"><div><strong>${escapeHtml(p.nickname)}</strong><small>${p.games} 场</small>${ratingButton(p.nickname)}</div><b>${p[k].toFixed(1)}</b></li>`).join('')}</ol></article>`).join('')}</div><div class="single-records"><h3>单场最高记录</h3>${statKeys.map(k=>`<div><strong>${statLabels[k]}</strong>${best[k].slice(0,5).map(p=>`<span>${escapeHtml(p.nickname)} <b>${p.records[k]}</b></span>`).join('')}</div>`).join('')}</div></div>`:'<p class="empty">本届只记录了最终名次与 MVP，逐场数据未录入。</p>'}`;
  };
  chooser.onchange=render;render();
}

export function initializeTournamentAdmin(api, escapeHtml, playerNames) {
  const root=document.querySelector('#tournamentAdmin');
  root.innerHTML=`<div class="card-title"><div><p class="eyebrow">TOURNAMENT DESK</p><h2>独立锦标赛管理</h2></div></div><p class="field-help">数据完全独立，不计入日常榜单、赛季、关系或月度荣誉。每届按一天录入；通常不超过 12 场，支持更多场次。保存中途进度可选“进行中”，核对完整后结束。新昵称可直接填写。</p>
    <label>赛事档案<select id="tournamentEditorChoice"><option value="">新建锦标赛</option></select></label><button type="button" class="ghost" id="reloadTournaments">重新加载已保存赛事</button>
    <form id="tournamentForm"><div class="form-grid two"><label>赛事名称<input name="name" maxlength="80" required></label><label>比赛日期<input name="date" type="date" min="2000-01-01" max="2100-12-31" required></label></div>
    <div class="form-grid two"><label>赛事状态<select name="status"><option value="ongoing">进行中</option><option value="completed">已结束</option></select></label><label>MVP 昵称<input name="mvp" maxlength="80" placeholder="手动指定本届参赛选手"></label></div>
    <div class="podium-paste"><label>快速粘贴赛况公告<textarea id="podiumPaste" rows="5" placeholder="直接粘贴群里的赛况公告，点下方按钮自动识别填入，支持格式：&#10;冠军：东东、泉英俊、小铭、西瓜、摘金&#10;亚军：乔老板、k、VC、电网、鸭子&#10;MVP：东东"></textarea></label><button type="button" class="ghost" id="parsePodiumPaste">解析并填入名次 →</button></div>
    <div class="form-grid">${['冠军','亚军','季军','殿军'].map((title,i)=>`<label>${title}阵容<textarea name="podium${i}" rows="2" placeholder="每行一个昵称，共 5 人"></textarea></label>`).join('')}</div><label>BO3 淘汰赛树（JSON · 选填，不填不影响保存）<textarea name="bracket" rows="6" placeholder='{"rounds":[{"name":"半决赛","matches":[{"a":"队伍A","b":"队伍B","aScore":2,"bScore":1,"winner":"队伍A"}]}]}'></textarea></label>
    <p class="field-help">每行填写一名选手一场的数据。同场编号相同，胜负用于区分两队，每队 5-6 人。结束赛事前每场至少 1 条记录即可（截图只有一方视角时也可以先保存，另一队后补）。删除行后需保存才生效。</p>
    <div class="tournament-ocr"><strong>截图识别锦标赛数据</strong><span>每张截图对应一场比赛，识别结果会加入下方草稿，仍需核对后保存。</span><input id="tournamentImages" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" multiple><button type="button" class="ghost" id="recognizeTournamentImages">选择截图并识别</button><p id="tournamentOcrStatus" role="status"></p></div>
    <div class="tournament-actions"><button type="button" class="ghost" id="replaceTournamentNames">本届名字替换</button><span class="field-help" id="replacementStatus" role="status">按原名批量替换，不写入昵称映射表。</span></div>
    <div class="shot-panel" id="tournamentShots" hidden><div class="shot-panel-head"><strong>战绩图对照</strong><span id="tournamentShotsHint">点缩略图放大，逐场核对下方草稿</span></div><div class="shot-strip" id="tournamentShotStrip"></div></div>
    <div class="table-wrap"><table class="batch-table"><thead><tr><th>场次</th><th>昵称</th>${statKeys.map(k=>`<th>${statLabels[k]}</th>`).join('')}<th>胜负</th><th>操作</th></tr></thead><tbody id="tournamentDraftRows"></tbody></table></div>
    <div class="tournament-actions"><button type="button" class="ghost" id="addTournamentRound">增加一场（10 行）</button><button type="button" class="ghost" id="addTournamentRow">增加选手行</button><button class="primary" type="submit">保存本届锦标赛 →</button></div></form><p id="tournamentAdminStatus" role="status"></p>`;
  const form=root.querySelector('form'), chooser=root.querySelector('#tournamentEditorChoice'), tbody=root.querySelector('tbody');
  // 注意：不要用 [role="status"] 选，页面里截图识别状态段落排在更前面，会把保存提示抢走导致“点了保存没反应”
  const message=root.querySelector('#tournamentAdminStatus');
  let tournaments=[], current=null, saving=false, loaded=false, recognizing=false, draftVersion=0;
  const field=name=>form.elements.namedItem(name);
  // 粘贴解析、名字替换和增删行不一定触发 input，按实际表单内容判断是否有草稿。
  const draftSnapshot=()=>JSON.stringify(Array.from(form.elements,control=>control.value));
  const mergeWarning='本届昵称已合并，当前草稿已保留，不能直接覆盖新名单。请先复制未保存的内容，再点「重新加载已保存赛事」核对后补录。';
  let cleanDraft='', mergeBlocked=false, mergeVersion=0;
  const staleAfterMerge=new Set();
  // 战绩图对照：服务器已有图按「场次=图片序号」列出；本次识别的截图先用本地预览，保存前后都能对着改数据
  const shotPanel=root.querySelector('#tournamentShots'), shotStrip=root.querySelector('#tournamentShotStrip'), shotHint=root.querySelector('#tournamentShotsHint');
  const viewer=createShotViewer();
  let serverShots=[];
  const localShots=[];
  const shotOwner=()=>current?String(current.id):'new';
  const renderShots=()=>{
    const owner=shotOwner();
    const merged=new Map();
    serverShots.filter(s=>String(s.tournamentId)===owner).forEach(s=>merged.set(s.index,{round:s.index,label:`第 ${s.index} 场`,thumb:`/api/tournament-image?id=${s.tournamentId}&index=${s.index}&size=thumb`,full:`/api/tournament-image?id=${s.tournamentId}&index=${s.index}&size=image`}));
    // 本次识别的图覆盖同场次的旧图：用户正按新图核对
    localShots.filter(s=>s.tid===owner).forEach(s=>merged.set(s.round,{round:s.round,label:`第 ${s.round} 场`,thumb:s.url,full:s.url,local:true}));
    const list=[...merged.values()].sort((a,b)=>a.round-b.round);
    viewer.setList(list);
    shotPanel.hidden=!list.length;
    shotStrip.innerHTML=list.map((s,i)=>`<figure class="shot-tile"><img loading="lazy" src="${s.thumb}" data-index="${i}" alt="${escapeHtml(s.label)}战绩图"><figcaption>${escapeHtml(s.label)}${s.local?'<em>新</em>':''}</figcaption></figure>`).join('');
    shotStrip.querySelectorAll('img').forEach(img=>{ img.onclick=()=>viewer.open(Number(img.dataset.index)); });
    if(list.length)shotHint.textContent=`共 ${list.length} 场截图 · 点缩略图放大，逐场核对下方草稿`;
  };
  const openShotForRound=round=>{
    const index=viewer.list.findIndex(shot=>shot.round===round);
    if(index<0){
      shotHint.textContent=Number.isInteger(round)&&round>0?`第 ${round} 场暂无截图；先用「截图识别」加入截图，或确认该场战绩图已上传。`:'请先填写场次编号再看图。';
      shotPanel.hidden=false;
      shotHint.scrollIntoView({block:'nearest'});
      return;
    }
    viewer.open(index);
  };
  const appendRow=(record={})=>{
    const tr=document.createElement('tr');
    tr.innerHTML=`<td><input data-key="roundNumber" aria-label="场次" type="number" min="1" max="10000" required value="${escapeHtml(record.roundNumber??1)}"></td><td><input data-key="nickname" aria-label="昵称" maxlength="80" required value="${escapeHtml(record.nickname??'')}"></td>${statKeys.map(k=>`<td><input data-key="${k}" aria-label="${statLabels[k]}" type="number" min="0" max="10000" required value="${escapeHtml(record[k]??'')}"></td>`).join('')}<td><select data-key="result" aria-label="胜负"><option value="W">胜</option><option value="L" ${record.result==='L'?'selected':''}>负</option></select></td><td class="draft-row-actions"><button type="button" class="ghost shot-link" title="查看本场战绩截图">看图</button><button type="button" class="ghost remove-row">删除行</button></td>`;
    tr.querySelector('.remove-row').onclick=()=>tr.remove();
    tr.querySelector('.shot-link').onclick=()=>openShotForRound(Number(tr.querySelector('[data-key="roundNumber"]').value));
    tbody.append(tr);
  };
  const resetNames=setupTournamentNames(root, tbody, field, playerNames);
  const edit=()=>{
    draftVersion++;
    root.querySelector('#tournamentOcrStatus').textContent='';
    // 重建草稿时丢弃旧预览，尤其不要让两次新建共用同一组截图。
    for (let i=localShots.length-1; i>=0; i--) {
      if (localShots[i].tid==='new') {
        URL.revokeObjectURL(localShots[i].url);
        localShots.splice(i,1);
      }
    }
    resetNames();
    current=tournaments.find(t=>String(t.id)===chooser.value)||null;
    form.reset();field('date').value=current?.date||chinaDate();
    field('name').value=current?.name||'';field('status').value=current?.status||'ongoing';field('mvp').value=current?.mvp||'';
    for(let i=0;i<4;i++)field(`podium${i}`).value=(current?.podium[i]||[]).join('\n');
    field('bracket').value=current?.bracket?.rounds?.length?JSON.stringify(current.bracket,null,2):'';
    tbody.innerHTML='';(current?.records||[]).forEach(appendRow);
    cleanDraft=draftSnapshot();
    mergeBlocked=!!current && staleAfterMerge.has(current.id);
    renderShots();
    message.textContent=mergeBlocked?mergeWarning:current?'正在编辑已保存赛事；修改后请保存。':'填写名称和日期即可启动锦标赛，随后可持续补录比赛。';
  };
  const updateChoices=selected=>{
    chooser.innerHTML='<option value="">新建锦标赛</option>'+tournaments.map(t=>`<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.date)}</option>`).join('');
    chooser.value=tournaments.some(t=>String(t.id)===String(selected))?String(selected):'';
  };
  const load=async(selected=chooser.value)=>{
    const version=mergeVersion;
    const response=await api('admin/tournaments');
    if(version!==mergeVersion)return;
    tournaments=response.tournaments;serverShots=response.images||[];
    staleAfterMerge.clear();
    updateChoices(selected);edit();loaded=true;
  };
  chooser.onchange=edit;
  root.querySelector('#reloadTournaments').onclick=()=>load().catch(error=>message.textContent=error.message);
  // 快速粘贴赛况公告：解析 冠军/亚军/季军/殿军 与 MVP 行，自动填入表单（噪声行如 @所有人、恭喜他们 自动忽略）
  root.querySelector('#parsePodiumPaste').onclick=()=>{
    const text=root.querySelector('#podiumPaste').value;
    if(!text.trim()){ message.textContent='请先粘贴赛况公告文本。'; return; }
    const placeIdx={'冠军':0,'亚军':1,'季军':2,'殿军':3,'第一名':0,'第二名':1,'第三名':2,'第四名':3};
    const found={0:null,1:null,2:null,3:null};
    let mvp='',cupName='',dateStr='';
    for(const rawLine of text.split('\n')){
      const line=rawLine.trim();
      if(!line||line.startsWith('@')) continue;
      const mPlace=line.match(/^(冠军|亚军|季军|殿军|第[一二三四]名)\s*[:：]?\s*(.+)$/);
      if(mPlace){
        const names=mPlace[2].split(/[、，,，;；\/\s]+/).map(n=>n.trim()).filter(Boolean);
        if(names.length) found[placeIdx[mPlace[1]]]=names;
        continue;
      }
      const mMvp=line.match(/MVP\s*[:：]?\s*(.+)$/i);
      if(mMvp){ mvp=mMvp[1].replace(/[。！!,，\s]+$/,'').trim(); continue; }
      const mCup=line.match(/第[一二三四五六七八九十\d]+届[^，。,：:\s@]{1,20}?(?:杯|锦标赛|赛)/);
      if(mCup) cupName=mCup[0];
      const mDate=line.match(/(?<!\d)(\d{2})(\d{2})\s*日/)||line.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
      if(mDate){ dateStr=`${mDate[1].padStart(2,'0')}-${mDate[2].padStart(2,'0')}`; }
    }
    const teams=Object.entries(found).filter(([,v])=>v);
    if(!teams.length){ message.textContent='没有识别到名次行，请确认文本里包含「冠军：」「亚军：」这样的行。'; return; }
    teams.forEach(([i,names])=>{ field(`podium${i}`).value=names.join('\n'); });
    const extra=[];
    if(mvp&&!field('mvp').value){ field('mvp').value=mvp; extra.push(`MVP：${mvp}`); }
    else if(mvp) extra.push(`MVP 已存在未覆盖（识别到：${mvp}）`);
    if(cupName&&!field('name').value){ field('name').value=cupName; extra.push(`赛事名：${cupName}`); }
    if(dateStr&&!field('date').value){ const y=new Date().getFullYear(); field('date').value=`${y}-${dateStr}`; extra.push(`日期：${y}-${dateStr}（请核对年份）`); }
    message.textContent=`已填入 ${teams.length} 个名次（${teams.map(([i,n])=>['冠军','亚军','季军','殿军'][i]+' '+n.length+' 人').join('、')}）${extra.length?'；'+extra.join('；'):''}。请核对后保存。`;
  };
  root.querySelector('#addTournamentRow').onclick=()=>appendRow({roundNumber:Math.max(1,...[...tbody.querySelectorAll('[data-key="roundNumber"]')].map(input=>Number(input.value)||1))});
  root.querySelector('#addTournamentRound').onclick=()=>{
    const roundNumber=Math.max(0,...[...tbody.querySelectorAll('[data-key="roundNumber"]')].map(input=>Number(input.value)||0))+1;
    for(let i=0;i<10;i++)appendRow({roundNumber,result:i<5?'W':'L'});
  };
  const imagePicker=root.querySelector('#tournamentImages'), ocrButton=root.querySelector('#recognizeTournamentImages'), ocrStatus=root.querySelector('#tournamentOcrStatus');
  ocrButton.onclick=()=>imagePicker.click();
  imagePicker.onchange=async()=>{
    const files=[...imagePicker.files]; if(!files.length)return;
    if (saving || recognizing) return;
    const version=draftVersion, owner=shotOwner();
    const controls=[chooser, root.querySelector('#reloadTournaments'), imagePicker, ocrButton,
      form.querySelector('[type="submit"]'), root.querySelector('#addTournamentRound'), root.querySelector('#addTournamentRow')];
    let round=Math.max(0,...[...tbody.querySelectorAll('[data-key="roundNumber"]')].map(input=>Number(input.value)||0))+1;
    recognizing=true;
    controls.forEach(control=>control.disabled=true);
    ocrStatus.textContent=`正在识别 ${files.length} 张截图，完成后可切换赛事或保存。`;
    try {
      for (const file of files) {
        const image=await prepareImage(file);
        if (version!==draftVersion) return;
        const data=await recognizeScreenshot(api,image,statKeys,{tournament:true});
        if (version!==draftVersion || owner!==shotOwner()) return;
        data.rows.forEach(row=>appendRow({...row,roundNumber:round}));
        localShots.push({tid:owner,round,url:URL.createObjectURL(file)});
        renderShots();
        round++;
      }
      ocrStatus.textContent='识别完成，请核对数据及场次。临时账号可用「本届名字替换」统一修改。';
    } catch(error) {
      if (version===draftVersion) ocrStatus.textContent=`识别失败：${error.message}`;
    } finally {
      recognizing=false;
      imagePicker.value='';
      controls.forEach(control=>control.disabled=false);
    }
  };
  form.onsubmit=async event=>{
    event.preventDefault();if(saving || recognizing)return;
    if(mergeBlocked){message.textContent=mergeWarning;message.scrollIntoView({block:'nearest'});return;}
    saving=true;
    const submitButton=form.querySelector('button[type="submit"]');
    const submitLabel=submitButton.textContent;
    const records=[...tbody.rows].map(tr=>Object.fromEntries([...tr.querySelectorAll('[data-key]')].map(input=>[input.dataset.key,input.value])));
    let bracket={rounds:[]}; try { if(field('bracket').value.trim()) bracket=JSON.parse(field('bracket').value); } catch { message.textContent='保存失败：淘汰赛树 JSON 格式不正确'; saving=false; return; }
    // 名次按位置保存：允许某一档空缺（如冠军席位作废），只裁掉末尾空档，中间空档必须保留位置
    const rawTeams=[0,1,2,3].map(i=>field(`podium${i}`).value.split('\n').map(n=>n.trim()).filter(Boolean));
    let lastFilled=-1; rawTeams.forEach((team,i)=>{ if(team.length) lastFilled=i; });
    const podium=rawTeams.slice(0,Math.max(lastFilled+1,3));
    const payload={name:field('name').value,date:field('date').value,status:field('status').value,mvp:field('mvp').value,podium,records,bracket};
    const previousOwner=shotOwner();
    const endpoint=current?`admin/tournaments/${current.id}`:'admin/tournaments';
    const method=current?'PUT':'POST';
    root.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=true);
    submitButton.textContent='正在保存…';
    message.textContent='正在保存锦标赛…';message.scrollIntoView({block:'nearest'});
    try {
      // 保存前先取一次最新 revision：别的窗口或补录脚本提交过之后，本地版本会过期而被 409 拒绝
      let revision=current?.revision;
      if(current){
        const version=mergeVersion;
        try { const fresh=await api('admin/tournaments'); if(version===mergeVersion)tournaments=fresh.tournaments; revision=tournaments.find(t=>String(t.id)===String(current.id))?.revision ?? revision; }
        catch { /* 取不到就按本地版本提交，服务端仍会校验 */ }
      }
      if(mergeBlocked)throw new Error(mergeWarning);
      const body={...payload,...(current?{revision}:{})};
      const response=await api(endpoint,{method,body:JSON.stringify(body)});
      if(mergeBlocked){message.textContent=mergeWarning;return;}
      const saved=response.tournament;
      // 新建赛事保存后，把「本次识别」的本地截图挂到新赛事下，编辑时仍能按场次对照
      if(previousOwner==='new')localShots.forEach(shot=>{ if(shot.tid==='new') shot.tid=String(saved.id); });
      tournaments=[saved,...tournaments.filter(t=>String(t.id)!==String(saved.id))];
      updateChoices(saved.id);edit();
      message.textContent=records.length
        ? `已保存「${saved.name}」：${new Set(records.map(r=>r.roundNumber)).size} 场 · ${records.length} 条记录，公开分区自动刷新。`
        : `已保存「${saved.name}」的名次与 MVP，逐场数据随后可继续补录。`;
      message.scrollIntoView({block:'nearest'});
    } catch(error){
      if(mergeBlocked){message.textContent=mergeWarning;return;}
      message.textContent=`保存失败：${error.message}${[401,403].includes(error.status)?'（登录已过期，请重新登录后台再保存）':''}`;
      message.scrollIntoView({block:'center'});
      if(error.status===409) root.querySelector('#reloadTournaments').click();
    }
    finally{saving=false;submitButton.textContent=submitLabel;root.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=false);}
  };
  // Loaded only after the existing administrator role check succeeds.
  const loadTournaments=()=>loaded ? Promise.resolve() : load().catch(error=>{message.textContent=error.message;});
  loadTournaments.getTournaments=()=>loaded ? tournaments : null;
  // 必须先锁住旧名单，即使后续刷新失败也不能用旧表单覆盖本次合并。
  loadTournaments.markMerged=affectedIds=>{
    mergeVersion++;
    for(const id of affectedIds)staleAfterMerge.add(id);
    if(current && staleAfterMerge.has(current.id)){
      mergeBlocked=true;
      message.textContent=mergeWarning;
    }
  };
  loadTournaments.syncAfterMerge=freshTournaments=>{
    const affected=current && staleAfterMerge.has(current.id);
    staleAfterMerge.clear();
    tournaments=freshTournaments;
    updateChoices(chooser.value);
    loaded=true;
    if(!affected)return '';
    if(saving || recognizing || root.querySelector('.cup-names[open]') || draftSnapshot()!==cleanDraft){
      mergeBlocked=true;
      message.textContent=mergeWarning;
      return mergeWarning;
    }
    edit();
    message.textContent='本届昵称已合并，赛事名单和逐场数据已更新。';
    return '';
  };
  return loadTournaments;
}
