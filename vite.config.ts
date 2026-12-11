import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  // 公开数据防扒密钥：从 .env / 系统环境变量读取，拆段 base64 注入，构建产物中不出现完整明文
  const env = loadEnv(mode, import.meta.dirname, '');
  const pubKey = (env.PUBLIC_DATA_KEY || process.env.PUBLIC_DATA_KEY || '').trim();
  if (!pubKey) console.warn('[build] PUBLIC_DATA_KEY 未设置：公开接口保持明文兼容模式（不启用密封）');
  const parts = [];
  if (pubKey) {
    const chunk = Math.ceil(pubKey.length / 4);
    for (let i = 0; i < pubKey.length; i += chunk) parts.push(Buffer.from(pubKey.slice(i, i + chunk)).toString('base64'));
  }
  // 404 兜底线路：把当前部署专属域写进构建产物，页面第一次打开（localStorage 为空）就有可用备用域。
  // 顺序即优先级：当前部署域 → 构建环境给的 DEPLOY_URL → 历史可用部署域。
  // 注意 DEPLOY_PRIME_URL 在生产构建里常是 main--ol255.netlify.app（分支域未开通，实测 100% 404），必须剔除。
  const siteName = (process.env.SITE_NAME || 'ol255').trim();
  const deployOrigins = Array.from(new Set([
    process.env.DEPLOY_ID ? `https://${process.env.DEPLOY_ID}--${siteName}.netlify.app` : '',
    process.env.DEPLOY_URL,
    process.env.DEPLOY_PRIME_URL,
    'https://6b1b6a4e140b07b2067cabee--ol255.netlify.app',
    'https://6b1b66bb33122f8c1214b823--ol255.netlify.app',
    'https://6b191236a8758d411165ccd7--ol255.netlify.app',
  ]
    .filter(Boolean)
    .map(value => String(value).trim().replace(/\/+$/, ''))
    .filter(value => !/\/\/main--/.test(value) && !/\/\/ol255\.netlify\.app$/.test(value))));
  return {
    define: { __PUB_KEY_PARTS__: JSON.stringify(parts), __DEPLOY_ORIGINS__: JSON.stringify(deployOrigins) },
    build: {
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'index.html'),
          admin: resolve(import.meta.dirname, 'admin.html'),
        },
      },
    },
  };
});
