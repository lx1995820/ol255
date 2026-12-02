# 头像识别审计包

用来回答一个问题：**为什么球星头像的识别/匹配率偏低，怎么把它提上去。**
整个包只做只读分析，不改任何线上数据。

## 0. 数据到底在哪

| 东西 | 位置 |
|---|---|
| 线上库 | Neon Postgres（外接库），连接串存在 Netlify 站点 `d3f84e2f-d2be-4955-ab49-846374c0a994` 的环境变量 `COURT_DB_URL` |
| 本机连接串 | `_analysis/dburl.txt`（**不在仓库里**，`.env` 与它都没被提交） |
| 指纹库 | 表 `avatars(id, card_name, phash, blob_key)`，每个模板一行 256bit dHash |
| 每场卡面指纹 | 表 `games.card` / `games.card_phash`，锦标赛在 `tournaments.records[].card` |
| 图片 | Netlify Blobs：`avatar-lib:*`（图库小图）、`avatar-pending:*`（待标注） |
| 素材库 | https://nba2kol2-assets.app.workbuddy.host/?sharecode=SYHJRX44NZ&shareId=009213d21d45410a836224b6879b364a |

**安全线**：连接串等于数据库密码，只单独发、不要发群；给外人建议在 Neon 建只读角色；Netlify token 更不能给。

## 1. 跑起来（不需要数据库权限）

仓库里已附带 `snapshot.json`（脱敏：只有卡面名、指纹、计数，没有昵称、日期、图片）。

```bash
cd analysis/avatar-audit
node audit.cjs
```

会打印：覆盖率、模板密度、撞脸风险、同人模板距离、留一法准确率、待标注距离分布。

## 2. 想用自己的库重跑

```bash
DB_URL='postgres://user:pass@host/db?sslmode=require' node export-snapshot.cjs
node audit.cjs
```

`export-snapshot.cjs` 只做 SELECT，导出后 `snapshot.json` 可以随便发——它不含任何个人信息。

## 3. 素材库能不能直接当指纹模板

```bash
# 先在浏览器打开素材库页面，从开发者工具 Cookies 里复制 __wb_rsc=... 的值
ASSET_COOKIE='__wb_rsc=xxxx' node assets-crosscheck.mjs
```

脚本会解析页面内嵌的 6098 条素材清单，取若干净官方头像，用同一个 dHash 算指纹，和 `snapshot.json` 里该球员的模板比距离。

**当前结论（2026-12-02）**：11 个球员里 10 个「别人的模板比本人更近」，本人最近距 91–117 位，全部远超阈值 45。
→ 官方头像**不能**当 dHash 模板，只能当「名字字典 + 人工标注参考图」。

## 4. 本次基线结果

| 指标 | 数值 |
|---|---|
| 常规赛记录 / 带指纹 | 2374 / 224（9.4%） |
| 已挂卡面 / 仅指纹 / 无指纹 | 142 / 82 / 2150 |
| 锦标赛记录 / 带卡面 | 836 / 0 |
| 图库模板 / 卡面名 | 156 / 41（平均 3.8 个/卡面） |
| 同人模板对 >45 位（会认不出） | 647/681（95.0%） |
| 留一法能自动挂名 | 40/156（25.6%） |
| 待标注中位距离 | 77 位（放宽阈值只多回收 2 条） |
| 跨名撞脸 <57 位 | 6 个卡面（库里↔戈登 49 最低） |
| 官方头像 vs 现有指纹 | 91–117 位，10/11 会误认 |

## 5. 怎么把这个任务交给别人 / 别的 AI

1. 把仓库链接给它：https://github.com/lx1995820/ol255 （public）
2. 把 `PROMPT.md` 的内容贴给它
3. 数据用仓库里的 `snapshot.json`；**不要**把连接串写进提示词
4. 它跑完应该给出「问题原因 / 优化措施 / 实施优先级 / 验证指标」四部分，并用 `audit.cjs` 的数字支撑结论

如果对方要更深的分析（比如重算历史截图指纹），那才需要库权限——这时给只读账号，别给主账号。

## 6. 已知边界

- 锦标赛截图覆盖（746/836 有图）需要线上 `/api/public` 解封才能算，`audit.cjs` 不含这项；
- 待标注队列本体在 Blobs 里，这里只统计「已入库的指纹」到图库的距离；
- dHash 对裁切位移极敏感，`audit.cjs` 的留一法用的是「模板 vs 模板」，真实查询还会多一层裁切误差，所以线上表现只会比 25.6% 更差。
