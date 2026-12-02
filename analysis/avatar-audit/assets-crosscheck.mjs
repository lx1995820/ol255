// 素材库 × 现有指纹：跨源距离测试。回答一个问题——官方 256×256 头像能不能直接当指纹模板？
// 用法（先拿 cookie，见 README 第 3 步）：
//   ASSET_COOKIE='__wb_rsc=xxxx' node assets-crosscheck.mjs
// 需要 sharp（仓库根目录已装）：npm i 之后在本目录运行
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { createRequire } = await import('node:module');
const requireRepo = createRequire(pathToFileURL(path.join(__dirname, '..', '..', 'package.json')).href);
const sharp = requireRepo('sharp');

const PAGE = 'https://nba2kol2-assets.app.workbuddy.host/?sharecode=SYHJRX44NZ&shareId=009213d21d45410a836224b6879b364a';
const BASE = 'https://nba2kol2-assets.app.workbuddy.host/';
const COOKIE = process.env.ASSET_COOKIE || '';
// 站内卡面名 → 素材库英文名
const MAP = {
  '库里': 'Stephen Curry', '杜兰特': 'Kevin Durant', '詹姆斯': 'LeBron James', '塔图姆': 'Jayson Tatum',
  '姚明': 'Yao Ming', '邓肯': 'Tim Duncan', '伦纳德': 'Kawhi Leonard', '波什': 'Chris Bosh',
  '麦迪': 'Tracy McGrady', '哈登': 'James Harden', '德罗赞': 'DeMar DeRozan', '库兹马': 'Kyle Kuzma',
};
const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
const ham = (a, b) => {
  if (a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POPCOUNT[(parseInt(a[i], 16) ^ parseInt(b[i], 16)) & 15];
  return d;
};
async function dHash(buf) {
  const { data } = await sharp(buf).resize(17, 16, { fit: 'fill' }).grayscale().raw().toBuffer({ resolveWithObject: true });
  let hex = '', nib = 0, cnt = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    nib = (nib << 1) | (data[y * 17 + x] > data[y * 17 + x + 1] ? 1 : 0);
    if (++cnt === 4) { hex += nib.toString(16); nib = 0; cnt = 0; }
  }
  return hex;
}

(async () => {
  const snap = JSON.parse(fs.readFileSync(path.join(__dirname, 'snapshot.json'), 'utf8'));
  const byName = new Map();
  for (const r of snap.avatars) {
    if (!byName.has(r.cardName)) byName.set(r.cardName, []);
    byName.get(r.cardName).push(r.phash);
  }
  const allNames = [...byName.keys()];

  const resp = await fetch(PAGE, { headers: COOKIE ? { Cookie: COOKIE } : {} });
  const html = await resp.text();
  const m = html.match(/const DATA = (\[[\s\S]*?\]);/);
  if (!m) { console.error('页面里没找到 DATA（sharecode 可能失效）'); process.exit(1); }
  const DATA = JSON.parse(m[1]);
  const cats = {};
  for (const d of DATA) cats[d.c] = (cats[d.c] || 0) + 1;
  console.log('素材总数', DATA.length, JSON.stringify(cats));
  const dupNames = DATA.length - new Set(DATA.map(d => d.n)).size;
  console.log('同名重复条目（同一球员多个版本）:', dupNames, '条');

  console.log('\n球员   官方头像数  与本人模板最近  最近的他名(距离)  是否必误认');
  let misid = 0, tested = 0;
  for (const [cn, en] of Object.entries(MAP)) {
    const heads = DATA.filter(d => d.n === en && d.c === '头像').slice(0, 5);
    if (!heads.length || !byName.has(cn)) continue;
    const ds = [];
    for (const h of heads) {
      const r = await fetch(BASE + 't/' + h.i + '.webp', { headers: COOKIE ? { Cookie: COOKIE } : {} });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      let hash; try { hash = await dHash(buf); } catch { continue; }
      const own = byName.get(cn).map(p => ham(hash, p)).sort((a, b) => a - b)[0];
      const other = allNames.filter(n => n !== cn)
        .map(n => ({ n, d: Math.min(...byName.get(n).map(p => ham(hash, p))) }))
        .sort((a, b) => a.d - b.d)[0];
      ds.push({ own, other });
    }
    if (!ds.length) continue;
    tested++;
    const bestOwn = Math.min(...ds.map(d => d.own));
    const worstOther = ds.map(d => d.other).sort((a, b) => a.d - b.d)[0];
    const wrong = worstOther.d < bestOwn;
    if (wrong) misid++;
    console.log(`${cn.padEnd(4)} ${String(heads.length).padStart(8)} ${String(bestOwn).padStart(12)} ${(worstOther.n + '(' + worstOther.d + ')').padStart(18)} ${wrong ? '  会误认为他名' : ''}`);
  }
  console.log(`\n汇总：${tested} 个球员里 ${misid} 个「别人的模板比本人更近」`);
  console.log('若这个数字 > 0，说明官方头像不能直接当 dHash 模板用（只能当名字字典 / 人工标注参考图）。');
})().catch(e => { console.error(e.message); process.exit(1); });
