// 导出「头像指纹审计」用的脱敏快照：只含卡面名、指纹、计数，不含昵称、不含图片。
// 用法：DB_URL='postgres://...' node export-snapshot.cjs [输出路径]
// 说明：需要数据库只读权限即可（SELECT）。没有库权限的人可以直接用仓库里已附带的 snapshot.json。
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const url = process.env.DB_URL || process.env.COURT_DB_URL || process.env.DATABASE_URL || process.argv[2];
if (!url) {
  console.error('缺少连接串：DB_URL=postgres://... node export-snapshot.cjs');
  process.exit(1);
}
const out = process.argv[3] || path.join(__dirname, 'snapshot.json');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();
  const avatars = (await c.query('SELECT card_name, phash FROM avatars ORDER BY card_name')).rows
    .map(r => ({ cardName: r.card_name, phash: r.phash }));
  const totals = (await c.query(`SELECT count(*)::int total,
      count(*) FILTER (WHERE card IS NOT NULL AND card <> '')::int has_card,
      count(*) FILTER (WHERE card_phash IS NOT NULL AND (card IS NULL OR card = ''))::int phash_only,
      count(*) FILTER (WHERE card_phash IS NULL)::int no_phash,
      count(*) FILTER (WHERE card_phash IS NOT NULL)::int fingerprinted
    FROM games`)).rows[0];
  // 只导出带指纹的行（不含昵称与日期），供计算「待标注距离分布」
  const fingerprinted = (await c.query(`SELECT card, card_phash FROM games WHERE card_phash IS NOT NULL`)).rows
    .map(r => ({ card: r.card || null, phash: r.card_phash }));
  const tour = (await c.query(`SELECT count(*)::int records,
      count(*) FILTER (WHERE r->>'card' IS NOT NULL AND r->>'card' <> '')::int with_card
      FROM tournaments t, jsonb_array_elements(t.records) r`)).rows[0];

  const snapshot = {
    generatedAt: new Date().toISOString(),
    note: '脱敏快照：仅卡面名/指纹/计数，不含昵称、日期与图片',
    avatars,
    games: { ...totals, fingerprinted },
    tournaments: { records: tour.records, withCard: tour.with_card },
  };
  fs.writeFileSync(out, JSON.stringify(snapshot, null, 2));
  console.log(`已写出 ${out}：图库模板 ${avatars.length} 个，常规赛 ${totals.total} 条（带指纹 ${totals.fingerprinted}），锦标赛 ${tour.records} 条`);
  await c.end();
})().catch(e => { console.error('导出失败：', e.message); process.exit(1); });
