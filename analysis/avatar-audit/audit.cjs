// 头像指纹库审计（离线）：只读 snapshot.json，不需要数据库、不需要任何密钥。
// 用法：node audit.cjs [snapshot.json]
// 输出：覆盖率、模板密度、撞脸风险、留一法准确率、待标注距离分布
const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(__dirname, 'snapshot.json');
const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
const lib = snap.avatars || [];
const games = snap.games || {};

const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
const ham = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POPCOUNT[(parseInt(a[i], 16) ^ parseInt(b[i], 16)) & 15];
  return d;
};
const THRESHOLD = 45, MARGIN = 12, SUGGEST = 60;
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + '%' : '-');

// 1) 覆盖率
const total = games.total || 0, fingerprinted = games.fingerprinted || 0;
console.log('=== 1. 覆盖率 ===');
console.log(`常规赛记录 ${total} 条，带指纹 ${fingerprinted} 条（${pct(fingerprinted, total)}）`);
console.log(`  已挂卡面 ${games.has_card ?? 0} · 仅指纹未命名 ${games.phash_only ?? 0} · 无指纹 ${games.no_phash ?? 0}`);
console.log(`锦标赛记录 ${snap.tournaments?.records ?? 0} 条，带卡面 ${snap.tournaments?.withCard ?? 0} 条`);
console.log(`图库：${lib.length} 个模板 / ${new Set(lib.map(r => r.cardName)).size} 个卡面名`);

// 2) 模板密度与撞脸
const byName = new Map();
for (const r of lib) {
  if (!byName.has(r.cardName)) byName.set(r.cardName, []);
  byName.get(r.cardName).push(r.phash);
}
const names = [...byName.keys()];
console.log('\n=== 2. 模板密度 ===');
console.log(`平均每卡面 ${(lib.length / names.length).toFixed(2)} 个模板；只有 1 个模板的卡面 ${names.filter(n => byName.get(n).length === 1).length} 个`);
const multi = names.filter(n => byName.get(n).length > 1).sort((a, b) => byName.get(b).length - byName.get(a).length);
console.log('多模板卡面：' + (multi.slice(0, 12).map(n => `${n}×${byName.get(n).length}`).join('、') || '无'));

const cross = [];
for (let i = 0; i < lib.length; i++) {
  for (let j = i + 1; j < lib.length; j++) {
    if (lib[i].cardName === lib[j].cardName) continue;
    const d = ham(lib[i].phash, lib[j].phash);
    if (d <= 1) continue;
    cross.push({ d, a: lib[i].cardName, b: lib[j].cardName });
  }
}
cross.sort((x, y) => x.d - y.d);
console.log('\n=== 3. 撞脸风险（不同卡面之间最近的指纹）===');
for (const p of cross.slice(0, 12)) console.log(`  ${String(p.d).padStart(3)} 位  ${p.a} ↔ ${p.b}`);
const risky = new Set();
for (const p of cross) if (p.d < THRESHOLD + MARGIN) { risky.add(p.a); risky.add(p.b); }
console.log(`  落在「≤${THRESHOLD} 且领先 ${MARGIN}」冲突区的卡面 ${risky.size} 个：${[...risky].join('、') || '无'}`);

// 4) 同人不同模板（变体）距离
console.log('\n=== 4. 同人不同模板的距离 ===');
let pairs = 0, far = 0;
const worst = [];
for (const n of names) {
  const arr = byName.get(n);
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      const d = ham(arr[i], arr[j]);
      pairs++; if (d > THRESHOLD) far++;
      worst.push({ n, d });
    }
  }
}
worst.sort((a, b) => b.d - a.d);
console.log(`  同人模板对 ${pairs} 组，其中 ${far} 组（${pct(far, pairs)}）距离 > ${THRESHOLD}，会被判为「认不出」`);
console.log('  最极端的几组：' + worst.slice(0, 6).map(x => `${x.n} ${x.d}`).join('、'));

// 5) 留一法：拿图库自己的模板当查询
let nnSame = 0, pass = 0;
for (let i = 0; i < lib.length; i++) {
  let best = null, bestOther = null;
  for (let j = 0; j < lib.length; j++) {
    if (i === j || lib[i].phash === lib[j].phash) continue;
    const d = ham(lib[i].phash, lib[j].phash);
    if (lib[j].cardName === lib[i].cardName) { if (!best || d < best.d) best = { d }; }
    else if (!bestOther || d < bestOther.d) bestOther = { d };
  }
  if (best && (!bestOther || best.d < bestOther.d)) nnSame++;
  if (best && best.d <= THRESHOLD && (!bestOther || bestOther.d - best.d >= MARGIN)) pass++;
}
console.log('\n=== 5. 留一法（图库自洽度）===');
console.log(`  最近邻是同名模板：${nnSame}/${lib.length}（${pct(nnSame, lib.length)}）`);
console.log(`  能通过「≤${THRESHOLD} 且领先 ${MARGIN}」自动挂名：${pass}/${lib.length}（${pct(pass, lib.length)}）`);
console.log('  → 这个数字低于 80%，说明问题在描述子/模板，不在阈值是否宽松');

// 6) 待标注距离分布
const rows = games.fingerprinted || [];
const named = rows.filter(r => r.card), pending = rows.filter(r => !r.card);
const rank = phash => {
  const per = new Map();
  for (const e of lib) { const d = ham(phash, e.phash); const p = per.get(e.cardName); if (p === undefined || d < p) per.set(e.cardName, d); }
  return [...per].sort((a, b) => a[1] - b[1]);
};
const dist = list => list.map(r => { const rk = rank(r.phash); return { d: rk[0]?.[1] ?? 999, margin: rk[1] ? rk[1][1] - rk[0][1] : 999, name: rk[0]?.[0] }; });
const dn = dist(named), dp = dist(pending);
const bucket = ds => [[0, 30], [30, 45], [45, 55], [55, 65], [65, 80], [80, 999]].map(([lo, hi]) => `${lo}-${hi}:${ds.filter(x => x.d >= lo && x.d < hi).length}`).join('  ');
const median = ds => ds.length ? ds.map(x => x.d).sort((a, b) => a - b)[(ds.length - 1) >> 1] : '-';
console.log('\n=== 6. 指纹到图库的距离分布 ===');
console.log(`已挂名 ${dn.length} 条：${bucket(dn)}  中位距 ${median(dn)}`);
console.log(`待标注 ${dp.length} 条：${bucket(dp)}  中位距 ${median(dp)}`);
console.log('待标注在不同规则下的可回收量：');
for (const [t, m] of [[45, 12], [55, 18], [60, 20], [65, 22], [70, 25]]) {
  console.log(`  ≤${t} 且领先≥${m}: ${dp.filter(x => x.d <= t && x.margin >= m).length}/${dp.length}`);
}
console.log('\n结论提示：待标注中位距若在 70 以上，放宽阈值几乎回收不到，应换描述子或补模板。');
