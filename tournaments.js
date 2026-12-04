import { aggregate, statKeys, statLabels, chinaDate, mvpOutput, mvpDefWeights, weightText } from './lib/statistics.js';
import { prepareImage, recognizeScreenshot } from './screenshot-upload.js';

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
    // 本届 MVP 参考分（满分 100）：**只在冠军阵容内评比**。MVP 本来就是从冠军队里挑的，
    // 把亚军/季军/殿军也拉进来，必然出现「输得多的参考分反而更高」的错位。
    // 口径：胜率 60% ＋ 综合产出 40%，两项都按队内最高者归一（锦标赛胜率常挤在窄区间，绝对分拉不开差距）；
    // 上场少的人胜率向队内均值收缩，避免「1 胜 0 负」直接占满胜率分；防守权重取自数据库配置。
    const SHRINK_GAMES = 3;
    const championNames = new Set(tournament.podium?.[0] || []);
    const mvpPool = championNames.size ? players.filter(p => championNames.has(p.nickname)) : [];
    // 冠军阵容里至少 3 人有逐场数据才出参考分：像 13 杯那样只录到 1、2 个人，算出来的分数没参考价值
    const mvpBoard=hasRecords&&mvpPool.length>=3?(()=>{
      const maxOut=Math.max(1,...mvpPool.map(mvpOutput));
      const rawRate=p=>p.games?p.wins/p.games:0;
      const avgRate=mvpPool.reduce((s,p)=>s+rawRate(p),0)/mvpPool.length;
      const shrunkRate=p=>p.games?(p.wins+SHRINK_GAMES*avgRate)/(p.games+SHRINK_GAMES):avgRate;
      const maxRate=Math.max(...mvpPool.map(shrunkRate),0.01);
      const sc=p=>shrunkRate(p)/maxRate*60+mvpOutput(p)/maxOut*40;
      return {sc,top:mvpPool.slice().sort((a,b)=>sc(b)-sc(a)||b.games-a.games||a.nickname.localeCompare(b.nickname,'zh-CN')).slice(0,3)};
    })():null;
    const mvpReference=mvpBoard?`<p class="mvp-reference">MVP 参考分（只在 ${championNames.size} 位冠军成员内评比：胜率 60% ＋ 综合产出 40%，两项均按队内最高者归一，抢断×${weightText(mvpDefWeights.stl)} / 盖帽×${weightText(mvpDefWeights.blk)} 计入产出）：${mvpBoard.top.map((p,i)=>`${i+1}. ${escapeHtml(p.nickname)} <b>${mvpBoard.sc(p).toFixed(1)}</b>`).join(' · ')}</p>`:'';
    content.innerHTML=`<div class="tournament-banner"><div><p class="eyebrow">${tournament.status==='completed'?'FINAL RESULTS':'LIVE TOURNAMENT'}</p><h3>${escapeHtml(tournament.name)}</h3><p>${escapeHtml(tournament.date)} · ${meta}</p>${mvpReference}</div><div class="tournament-mvp"><small>赛事 MVP</small><strong>${escapeHtml(tournament.mvp||'待公布')}</strong>${tournament.mvp ? ratingButton(tournament.mvp) : ''}${mvp?`<div class="mvp-stats">${statKeys.map(k=>`<span>${statLabels[k]} <b>${mvp[k].toFixed(1)}</b></span>`).join('')}</div>`:''}</div></div>
      <div class="tournament-podium">${['冠军','亚军','季军','殿军'].map((title,i)=>{const team=tournament.podium[i];if(!Array.isArray(team))return '';if(!team.length)return `<article class="honor-item is-vacant"><p class="eyebrow">0${i+1} / ${title}</p><h3>${title}阵容</h3><p class="empty">本届空缺</p></article>`;return `<article class="honor-item ${i===0?'gold-winner':''}"><p class="eyebrow">0${i+1} / ${title}</p><h3>${title}阵容</h3>${team.map(name=>`<div class="archived-player"><strong>${escapeHtml(name)}</strong>${ratingButton(name)}</div>`).join('')}</article>`;}).join('')}</div>
      <div class="tournament-bracket"><div class="section-kicker">BO3 ELIMINATION · 对战赛程</div><div class="bracket-scroll">${bracket||'<p class="empty">暂未录入淘汰赛树。</p>'}</div></div>${shotsHtml}${hasRecords?`<div class="tournament-records"><p class="field-help">本届有几场就展示几场，不设 20 场门槛；场均榜展示前五。</p><div class="honor-grid">${statKeys.map(k=>`<article class="honor-item"><h3>场均${statLabels[k]} · TOP 5</h3><ol class="record-list">${players.sort((a,b)=>b[k]-a[k]||b.games-a.games||a.nickname.localeCompare(b.nickname,'zh-CN')).slice(0,5).map((p,i)=>`<li class="${i===0?'gold-winner':''}"><div><strong>${escapeHtml(p.nickname)}</strong><small>${p.games} 场</small>${ratingButton(p.nickname)}</div><b>${p[k].toFixed(1)}</b></li>`).join('')}</ol></article>`).join('')}</div><div class="single-records"><h3>单场最高记录</h3>${statKeys.map(k=>`<div><strong>${statLabels[k]}</strong>${best[k].slice(0,5).map(p=>`<span>${escapeHtml(p.nickname)} <b>${p.records[k]}</b></span>`).join('')}</div>`).join('')}</div></div>`:'<p class="empty">本届只记录了最终名次与 MVP，逐场数据未录入。</p>'}`;
  };
  chooser.onchange=render;render();
}

export function initializeTournamentAdmin(api, escapeHtml) {
  const root=document.querySelector('#tournamentAdmin');
  root.innerHTML=`<div class="card-title"><div><p class="eyebrow">TOURNAMENT DESK</p><h2>独立锦标赛管理</h2></div></div><p class="field-help">数据完全独立，不计入日常榜单、赛季、关系或月度荣誉。每届按一天录入；通常不超过 12 场，支持更多场次。保存中途进度可选“进行中”，核对完整后结束。新昵称可直接填写。</p>
    <label>赛事档案<select id="tournamentEditorChoice"><option value="">新建锦标赛</option></select></label><button type="button" class="ghost" id="reloadTournaments">重新加载已保存赛事</button>
    <form id="tournamentForm"><div class="form-grid two"><label>赛事名称<input name="name" maxlength="80" required></label><label>比赛日期<input name="date" type="date" min="2000-01-01" max="2100-12-31" required></label></div>
    <div class="form-grid two"><label>赛事状态<select name="status"><option value="ongoing">进行中</option><option value="completed">已结束</option></select></label><label>MVP 昵称<input name="mvp" maxlength="80" placeholder="手动指定本届参赛选手"></label></div>
    <div class="podium-paste"><label>快速粘贴赛况公告<textarea id="podiumPaste" rows="5" placeholder="直接粘贴群里的赛况公告，点下方按钮自动识别填入，支持格式：&#10;冠军：东东、泉英俊、小铭、西瓜、摘金&#10;亚军：乔老板、k、VC、电网、鸭子&#10;MVP：东东"></textarea></label><button type="button" class="ghost" id="parsePodiumPaste">解析并填入名次 →</button></div>
    <div class="form-grid">${['冠军','亚军','季军','殿军'].map((title,i)=>`<label>${title}阵容<textarea name="podium${i}" rows="2" placeholder="每行一个昵称，共 5 人"></textarea></label>`).join('')}</div><label>BO3 淘汰赛树（JSON · 选填，不填不影响保存）<textarea name="bracket" rows="6" placeholder='{"rounds":[{"name":"半决赛","matches":[{"a":"队伍A","b":"队伍B","aScore":2,"bScore":1,"winner":"队伍A"}]}]}'></textarea></label>
    <p class="field-help">每行填写一名选手一场的数据。同场编号相同，胜负用于区分两队，每队 5-6 人。结束赛事前每场至少 1 条记录即可（截图只有一方视角时也可以先保存，另一队后补）。删除行后需保存才生效。</p>
    <div class="tournament-ocr"><strong>截图识别锦标赛数据</strong><span>每张截图对应一场比赛，识别结果会加入下方草稿，仍需核对后保存。</span><input id="tournamentImages" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" multiple><button type="button" class="ghost" id="recognizeTournamentImages">选择截图并识别</button><p id="tournamentOcrStatus" role="status"></p></div>
    <div class="table-wrap"><table class="batch-table"><thead><tr><th>场次</th><th>昵称</th>${statKeys.map(k=>`<th>${statLabels[k]}</th>`).join('')}<th>胜负</th><th>操作</th></tr></thead><tbody id="tournamentDraftRows"></tbody></table></div>
    <div class="tournament-actions"><button type="button" class="ghost" id="addTournamentRound">增加一场（10 行）</button><button type="button" class="ghost" id="addTournamentRow">增加选手行</button><button class="primary" type="submit">保存本届锦标赛 →</button></div></form><p id="tournamentAdminStatus" role="status"></p>`;
  const form=root.querySelector('form'), chooser=root.querySelector('#tournamentEditorChoice'), tbody=root.querySelector('tbody');
  // 注意：不要用 [role="status"] 选，页面里截图识别状态段落排在更前面，会把保存提示抢走导致“点了保存没反应”
  const message=root.querySelector('#tournamentAdminStatus');
  let tournaments=[], current=null, saving=false, loaded=false;
  const field=name=>form.elements.namedItem(name);
  const appendRow=(record={})=>{
    const tr=document.createElement('tr');
    tr.innerHTML=`<td><input data-key="roundNumber" aria-label="场次" type="number" min="1" max="10000" required value="${escapeHtml(record.roundNumber??1)}"></td><td><input data-key="nickname" aria-label="昵称" maxlength="80" required value="${escapeHtml(record.nickname??'')}"></td>${statKeys.map(k=>`<td><input data-key="${k}" aria-label="${statLabels[k]}" type="number" min="0" max="10000" required value="${escapeHtml(record[k]??'')}"></td>`).join('')}<td><select data-key="result" aria-label="胜负"><option value="W">胜</option><option value="L" ${record.result==='L'?'selected':''}>负</option></select></td><td><button type="button" class="ghost">删除行</button></td>`;
    tr.querySelector('button').onclick=()=>tr.remove();tbody.append(tr);
  };
  const edit=()=>{
    current=tournaments.find(t=>String(t.id)===chooser.value)||null;
    form.reset();field('date').value=current?.date||chinaDate();
    field('name').value=current?.name||'';field('status').value=current?.status||'ongoing';field('mvp').value=current?.mvp||'';
    for(let i=0;i<4;i++)field(`podium${i}`).value=(current?.podium[i]||[]).join('\n');
    field('bracket').value=current?.bracket?.rounds?.length?JSON.stringify(current.bracket,null,2):'';
    tbody.innerHTML='';(current?.records||[]).forEach(appendRow);
    message.textContent=current?'正在编辑已保存赛事；修改后请保存。':'填写名称和日期即可启动锦标赛，随后可持续补录比赛。';
  };
  const load=async(selected=chooser.value)=>{
    const response=await api('admin/tournaments');tournaments=response.tournaments;
    chooser.innerHTML='<option value="">新建锦标赛</option>'+tournaments.map(t=>`<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.date)}</option>`).join('');
    chooser.value=tournaments.some(t=>String(t.id)===String(selected))?String(selected):'';edit();loaded=true;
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
    const date=field('date').value; let round=Math.max(0,...[...tbody.querySelectorAll('[data-key="roundNumber"]')].map(input=>Number(input.value)||0))+1;
    ocrButton.disabled=true; ocrStatus.textContent=`正在识别 ${files.length} 张截图…`;
    try { for(const file of files) { const image=await prepareImage(file); const data=await recognizeScreenshot(api,image,statKeys); data.rows.forEach(row=>appendRow({...row,roundNumber:round})); round++; } ocrStatus.textContent='识别完成，请核对下方数据及场次后保存。'; }
    catch(error) { ocrStatus.textContent=`识别失败：${error.message}`; } finally { imagePicker.value=''; ocrButton.disabled=false; }
  };
  form.onsubmit=async event=>{
    event.preventDefault();if(saving)return;saving=true;
    const submitButton=form.querySelector('button[type="submit"]');
    const submitLabel=submitButton.textContent;
    const records=[...tbody.rows].map(tr=>Object.fromEntries([...tr.querySelectorAll('[data-key]')].map(input=>[input.dataset.key,input.value])));
    let bracket={rounds:[]}; try { if(field('bracket').value.trim()) bracket=JSON.parse(field('bracket').value); } catch { message.textContent='保存失败：淘汰赛树 JSON 格式不正确'; saving=false; return; }
    // 名次按位置保存：允许某一档空缺（如冠军席位作废），只裁掉末尾空档，中间空档必须保留位置
    const rawTeams=[0,1,2,3].map(i=>field(`podium${i}`).value.split('\n').map(n=>n.trim()).filter(Boolean));
    let lastFilled=-1; rawTeams.forEach((team,i)=>{ if(team.length) lastFilled=i; });
    const podium=rawTeams.slice(0,Math.max(lastFilled+1,3));
    const payload={name:field('name').value,date:field('date').value,status:field('status').value,mvp:field('mvp').value,podium,records,bracket};
    const endpoint=current?`admin/tournaments/${current.id}`:'admin/tournaments';
    const method=current?'PUT':'POST';
    root.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=true);
    submitButton.textContent='正在保存…';
    message.textContent='正在保存锦标赛…';message.scrollIntoView({block:'nearest'});
    try {
      // 保存前先取一次最新 revision：别的窗口或补录脚本提交过之后，本地版本会过期而被 409 拒绝
      let revision=current?.revision;
      if(current){
        try { const fresh=await api('admin/tournaments'); tournaments=fresh.tournaments; revision=tournaments.find(t=>String(t.id)===String(current.id))?.revision ?? revision; }
        catch { /* 取不到就按本地版本提交，服务端仍会校验 */ }
      }
      const body={...payload,...(current?{revision}:{})};
      const response=await api(endpoint,{method,body:JSON.stringify(body)});
      const saved=response.tournament;
      tournaments=[saved,...tournaments.filter(t=>String(t.id)!==String(saved.id))];
      chooser.innerHTML='<option value="">新建锦标赛</option>'+tournaments.map(t=>`<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.date)}</option>`).join('');
      chooser.value=String(saved.id);edit();
      message.textContent=records.length
        ? `已保存「${saved.name}」：${new Set(records.map(r=>r.roundNumber)).size} 场 · ${records.length} 条记录，公开分区自动刷新。`
        : `已保存「${saved.name}」的名次与 MVP，逐场数据随后可继续补录。`;
      message.scrollIntoView({block:'nearest'});
    } catch(error){
      message.textContent=`保存失败：${error.message}${[401,403].includes(error.status)?'（登录已过期，请重新登录后台再保存）':''}`;
      message.scrollIntoView({block:'center'});
      if(error.status===409) root.querySelector('#reloadTournaments').click();
    }
    finally{saving=false;submitButton.textContent=submitLabel;root.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=false);}
  };
  // Loaded only after the existing administrator role check succeeds.
  return ()=>loaded ? Promise.resolve() : load().catch(error=>{message.textContent=error.message;});
}
