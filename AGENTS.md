# Project Guide

## Architecture

Court Pulse is a Chinese-language NBA2KOL2 5v5 tracker adapted from the user's uploaded website. Preserve the original visual identity and plain HTML/CSS/JavaScript approach rather than replacing it with a starter template.

- `index.html`: public leaderboard, player lookup, monthly predictions.
- `admin.html`: Identity login, invitation acceptance, recovery, and game management.
- `portal.js`: shared rendering, authentication flows, API calls and public refresh.
- `portal.css`: original responsive visual styling.
- `enhancements.css`: login layout, accessible focus, loading and error states.
- `netlify/functions/api.mts`: public reads and role-protected CRUD endpoints.
- `db/schema.ts`, `db/index.ts`: Drizzle schema and Netlify Database adapter.
- `netlify/database/migrations/`: schema and one-time import of uploaded records.
- `vite.config.ts`, `netlify.toml`: two-page bundling and deployment configuration.

## Conventions

Use descriptive identifiers, ES modules, TypeScript for Functions, and Chinese user-facing copy. Escape user-controlled strings before inserting HTML. Validate all input on the server, allow only known fields, and check the server-controlled Identity `admin` role for every admin endpoint. Do not expose credentials, a shared default password, or unprotected writes. Use `@netlify/identity`, never deprecated Identity widgets.

Use Netlify Database with `drizzle-orm@beta` and `drizzle-kit@beta`. Update `db/schema.ts` and generate a migration for every database schema change. Do not re-import seed records on runtime requests. Memory-only objects may be used for derived statistics, never durable data. Do not publish source attachments, old server code, or local database files.

## Operational Decisions

The administrator must be invited and assigned the `admin` role in Netlify Identity. There is intentionally no public signup or automatic first-user promotion. Auth callback links can land on the index page and are redirected to the admin page with their callback intact. The original `/public.html` URL redirects to `/`.

Pretty URLs are explicitly disabled to keep `/admin.html` stable and avoid conflicting extensionless redirects. Local development uses `npm run dev:netlify` on port 8889, proxying Vite on port 5173; do not make the Vite `dev` script invoke Netlify recursively.

Public player averages include all records; monthly awards filter the current month. Original numeric IDs are preserved by the import migration and the database identity sequence is advanced past them. Runtime inserts use the database-generated identity rather than timestamps.

Do not run local build, test, type-check, or development-server commands in this environment; platform deployment validates the project. Read the relevant Netlify skill before implementing platform features. The Identity activation marker in `.netlify/features/` must remain tracked.

## 发版后必做：写入备用域（404 兜底）

Netlify 的新函数运行时**不注入** `DEPLOY_ID` / `DEPLOY_URL`（实测只有 `URL` 和 `SITE_NAME`），所以部署专属域必须在发版后写进后台配置，`/api/public` 才能把它下发给前端做兜底：

```
# 1) 记住 deploy 输出里的 Unique deploy URL，例如 https://6b1912...--ol255.netlify.app
# 2) 登录拿 token
curl -s -X POST "$DEPLOY/api/admin/login" -H 'Content-Type: application/json' \
  -H "Origin: $DEPLOY" -d '{"email":"<管理员邮箱>","password":"<密码>"}'
# 3) 写 ALT_ORIGINS（明文配置项，改完即时生效，无需再次部署）
curl -s -X POST "$DEPLOY/api/admin/settings" -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' -H "Origin: $DEPLOY" \
  -d '{"key":"ALT_ORIGINS","value":"<Unique deploy URL>","confirm":true}'
```

`/api/admin/settings` 的响应带 `deployEnv`（DEPLOY_ID/URL/SITE_NAME 等），排查兜底失效时先看这里。

## 主域名 ol255.com（2026-12-11 起）

站点已绑定自有域名，`https://ol255.com` 是**对外主推地址**，`ol255.netlify.app` 只作历史地址保留（Netlify 不会把默认域 301 过去，用户迁移需自己换链接）。

- DNS 在阿里云：`@ A 75.2.60.5`、`www CNAME ol255.netlify.app`；`www` 由 Netlify 301 到主域
- 证书由 Netlify 自动签发并续期，覆盖 `ol255.com` 与 `www.ol255.com`
- **404 根因已定位**：`ol255.netlify.app` 共享子域的边缘路由按连接粘滞返回 Netlify 自家 404 页，实测 `/api/public` 失败率约 53%（7/15）。自定义域名走站点级路由，实测首页 25/25、`/api/public` 15/15、`/api/ratings` 10/10 全部通过。**不要再花时间排查代码、函数或数据库。**
- 同站校验白名单（`verifySameSiteRequest`）已含 `ol255.com` 及其子域；临时换域可设环境变量 `EXTRA_SITE_HOSTS`（逗号分隔）免改代码
- 兜底逻辑保留但不触发：主域不 404 时 `ALT_ORIGINS` 不会用到；发版后仍按上一节写入新的 Unique deploy URL，避免兜底指向旧版前端

争议记录：曾考虑提 Netlify 支持工单，结论是不必——官方支持页只对登录问题/域名转移/欺诈分流出人工入口，且修复方案在用户侧（换域名）即可完成。


## 运行配置：一律进数据库（app_settings）

原则：凡是「可能想改」的东西都存 `app_settings` 表（库优先、环境变量兜底、最后用默认值），改库或后台「运行配置」保存即生效，**不为改配置发版**。

- 单一清单：`lib/runtime-config.ts` 的 `CONFIG_SPECS`。新增配置项只加一条 spec，`/api/admin/settings` 与后台面板自动出现
- 后台入口：后台页「运行配置」卡片（`site-config.js`），展开后读取，保存走 `POST /api/admin/settings {key,value,confirm:true}`
- 下发给前端：`/api/public` 与 `/api/admin/games` 的 `config` 字段（只放非敏感项），前端 `applyRuntimeConfig()` 落到 `lib/statistics.js`、`tournaments.js` 的可变权重上
- 当前项：`FEATURE_AVATAR_LIBRARY`（卡面头像库，默认关）、`avatar_auto_match`（每小时匹配任务，默认关）、`MVP_DEF_WEIGHTS`、`MVP_SCORE_WEIGHTS`、`TOURNAMENT_MVP_WEIGHTS`、`SEASON_RESET_DAY`、`PUBLIC_CACHE_SECONDS`、`IMPORT_BATCH_LIMIT`、`ALT_ORIGINS`
- 卡面头像库关闭时：后台不渲染面板、识别流程不提取头像、`/api/admin/avatars*` 与 `/api/admin/avatar-match` 返回 404、每小时任务跳过；历史图库与已挂卡面名保留，重新开启即恢复
