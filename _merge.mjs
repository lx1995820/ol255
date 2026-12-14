import fs from 'fs';
import pg from 'pg';
const url = fs.readFileSync('C:/Users/aiqing/WorkBuddy/2026-11-10-18-17-48/_analysis/dburl.txt','utf8').trim();
const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await c.connect();
const idx = await c.query("select indexdef from pg_indexes where tablename='games'");
console.log(idx.rows.map(r=>r.indexdef).join('\n'));

// 1) 备份 EVA 全部行
const eva = await c.query("select * from games where nickname='EVA' order by date, round_number");
fs.writeFileSync('C:/Users/aiqing/WorkBuddy/2026-11-10-18-17-48/_backup/games-EVA-before-merge-2026-12-14.json', JSON.stringify(eva.rows, null, 1));
console.log('备份 EVA 行数:', eva.rows.length);

// 2) 改名（合并到 VAE）
const up = await c.query("update games set nickname='VAE' where nickname='EVA' returning id");
console.log('games 改名:', up.rowCount);

// 3) 别名表：把指向 EVA 的别名改指 VAE
const al = await c.query("update nick_aliases set nickname='VAE' where nickname='EVA' returning alias");
console.log('别名改指:', al.rowCount, al.rows.map(r=>r.alias).join(', '));

// 4) 其余表
for (const t of ['player_ratings','player_comments']) {
  const r = await c.query(`update "${t}" set nickname='VAE' where nickname='EVA' returning 1`).catch(()=>({rowCount:'n/a'}));
  console.log(t, '更新:', r.rowCount);
}

// 5) 复核
const chk = await c.query("select nickname, count(*) n, round(avg(pts),1) pts, round(avg(reb),1) reb, round(avg(ast),1) ast, min(date)::date d1, max(date)::date d2 from games where nickname in ('EVA','VAE') group by 1");
console.log('复核:', JSON.stringify(chk.rows));
await c.end();
