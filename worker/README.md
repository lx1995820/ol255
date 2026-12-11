# ol255 边缘代理（Cloudflare Worker）

给 `ol255.netlify.app` 加一个新入口，绕过 Netlify 共享子域约 40%~75% 的边缘 404。

- 老地址 `ol255.netlify.app` **保持不动**，谁不换就继续用（会偶发 404）
- 新入口 `https://<worker名>.<你的子域>.workers.dev` 作为主推地址
- 代理层会：命中缓存直接返回 / 遇到 Netlify 404 页自动换目标重试 / 全挂时给一张自动重连页

## 部署（网页控制台，不用装任何东西）

1. 注册并登录 https://dash.cloudflare.com/sign-up
   - 邮箱填 `2587367239@qq.com`（和 Netlify 账号一致，方便日后对账）
   - 注册完会分配一个 `*.workers.dev` 子域，形如 `abc123`，记下来
2. 左侧 **Workers & Pages** → **Create application** → **Create Worker**
3. 名字填 `ol255-edge` → **Deploy**（先用模板部署一次，再改代码）
4. 点 **Edit code / 快速编辑**，把编辑器里的示例代码**全部删掉**，粘贴本目录 `ol255-edge.js` 的全部内容
5. 右上角 **Deploy**
6. 拿到地址：`https://ol255-edge.<你的子域>.workers.dev`

## 上线后必做的两项检查

**A. 首屏是否稳**
浏览器开新入口，连按 F5 十次，看地址栏响应头 `x-ol255-edge` 的值：`hit` 命中缓存、`deploy` 回源成功。出现 `503` 才算失败。

**B. 后台能否登录、能否保存**（关键）
打开 `https://ol255-edge.xxx.workers.dev/admin.html`，登录一次，随便改一条数据再保存。
代理会把 `Origin` 归一化成 `https://ol255.netlify.app` 以通过函数里的同站校验，**这一步不通就说明改写没生效**，需要我改后端白名单（要发一次版）。

## 测试完成告诉我

把 `https://ol255-edge.<子域>.workers.dev` 发我，我会：

1. 写进 `ALT_ORIGINS`（`app_settings` 表，免发版），前端兜底列表自动带上它
2. 把新入口域名加进 `verifySameSiteRequest` 白名单（正式化，不再依赖 Origin 改写）
3. 决定是否把首页入口链接改指向新域名

## 已知限制

| 项 | 说明 |
|---|---|
| 配额 | 免费版 10 万请求/天，静态资源命中缓存**也算**一次请求。篮球站够用，但别拿它做大文件分发 |
| 国内可达性 | `workers.dev` 在国内大部分地区可直连，但少数地区会被阻断或绕行境外节点（延迟 150~250ms）。先自己测一周：手机 4G、家里宽带各试几次 |
| 如果 workers.dev 打不开 | 换 Cloudflare **自定义域名**（需一个域名，绑到 Worker Route），路径不变，代码不用改 |
| 换部署 | 每次 Netlify 新部署，`PRIMARY_DEPLOY` 里的 deploy id 会变。**发版后要同步改这里并重新 Deploy Worker**，否则代理指向旧版本内容 |
| 登录态 | 新域名下 localStorage 是独立的，用户首次访问需要重新登录一次（只影响管理员后台） |

## 代码里的两个旋钮

- `PRIMARY_DEPLOY`：当前生产部署专属域，发版后必须更新
- `HTML_TTL`（45 秒）：首页边缘缓存时长。想更快看到新数据就调小，想更抗 404 就调大
