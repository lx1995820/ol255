// 录入第一届战火杯（2026-12-10）：名次 + 8 张战绩图
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const BASE = 'https://6b191236a8758d411165ccd7--ol255.netlify.app';
const DIR = 'C:/Users/aiqing/Desktop/ol2/锦标赛板块/1210';
const EMAIL = '1780875994@qq.com';
const PWD = 'qqcf258..';

const podium = [
  ['小凯', '泉英俊', '梅西', '王建国', '鸭子'],
  ['老戴', '猪咪', '轩少', '阿sir', '乔老板'],
  ['电网', '战火', '白云', '淡然', '山王'],
  ['君安', '小铭', '一马', '收徒', '牛子'],
];

(async () => {
  const login = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PWD }),
  });
  const { token } = await login.json();
  if (!token) throw new Error('登录失败');
  console.log('登录 OK');

  const headers = { 'Content-Type': 'application/json', Origin: BASE, Authorization: `Bearer ${token}` };

  // 已存在同名赛事就跳过创建
  const list = await (await fetch(`${BASE}/api/admin/tournaments`, { headers })).json();
  let t = (list.tournaments || []).find(x => x.name === '第一届战火杯');
  if (t) console.log('已存在赛事 id=' + t.id + '，只补图');
  else {
    const res = await fetch(`${BASE}/api/admin/tournaments`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: '第一届战火杯', date: '2026-12-10', status: 'completed', podium, mvp: '', records: [] }),
    });
    const out = await res.json();
    if (!out.tournament) throw new Error('创建失败: ' + JSON.stringify(out));
    t = out.tournament;
    console.log('创建赛事 id=' + t.id + ' rev=' + t.revision);
  }

  const files = fs.readdirSync(DIR).filter(f => /\.png$/i.test(f)).sort();
  console.log('图片 ' + files.length + ' 张');
  for (let i = 0; i < files.length; i++) {
    const src = path.join(DIR, files[i]);
    const image = await sharp(src).rotate().resize({ width: 1600, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    const thumb = await sharp(src).rotate().resize({ width: 400, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
    const body = { tournamentId: t.id, index: i, image: 'data:image/jpeg;base64,' + image.toString('base64'), thumb: 'data:image/jpeg;base64,' + thumb.toString('base64') };
    const kb = Math.round(JSON.stringify(body).length / 1024);
    const r = await fetch(`${BASE}/api/admin/tournament-image`, { method: 'POST', headers, body: JSON.stringify(body) });
    const out = await r.json();
    console.log(`#${i} ${files[i]} ${kb}KB -> HTTP ${r.status} ${JSON.stringify(out).slice(0, 120)}`);
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
