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
  return {
    define: { __PUB_KEY_PARTS__: JSON.stringify(parts) },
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
