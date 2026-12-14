备份说明（图片在站内 Blobs 与本地 _backup/，此文件为公开数据全量快照）

一、本目录（随仓库公开提交）
- public-data.json：公开数据全量快照。2026-12-14 刷新，games 2733 条（最新 2026-12-13）、
  players 106 位、tournaments 23 届（第 23 届战火杯 80 条记录齐全），约 1.0MB。
  刷新方式：_analysis/patch-snapshot-all.mjs（BASE 用 https://ol255.com）。
- neon-dump-2026-11-25.sql / 11-26.sql：早期结构+数据 SQL 存档，仅留档不更新。
- 这里只是「公开展示用的数据」，不含账号、密钥；恢复整站请用下面的完整库备份。

二、完整库备份（本机 _backup/db-full-YYYY-MM-DD，不入仓库）
- 逐表 JSON + _manifest.json（行数、字节、sha256），覆盖全部 9 张表：
  app_settings / avatars / games / monthly_honors / nick_aliases /
  player_comments / player_ratings / seasons / tournaments
- 含 app_settings（AI 密钥、配置），属敏感内容，只放本机，禁止提交到 GitHub。
- 最近一次：2026-12-14（app_settings 7、avatars 242、games 2733、nick_aliases 175、
  player_ratings 69、tournaments 23）。

三、恢复方式
- 数据回灌：取对应 JSON 逐表 insert（注意 id 序列要 reset），或按 SQL 存档 psql 导入 Neon。
- 代码：git 仓库 https://github.com/lx1995820/ol255.git 即全量源码，无需额外备份。
