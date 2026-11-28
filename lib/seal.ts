import { createCipheriv, createHash, randomBytes } from 'node:crypto';

const secret = () => process.env.PUBLIC_DATA_KEY?.trim() ?? '';

// 未配置密钥时保持明文兼容模式（本地开发/未发版环境不破坏功能）
export const sealEnabled = () => secret().length > 0;

// 公开数据防扒密封：AES-256-GCM，key = SHA-256(PUBLIC_DATA_KEY)。
// 前端 portal.js 用构建期注入的同一密钥片段组装后解封；直接请求接口只能拿到密文。
export function sealPayload(payload: unknown): { sealed: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(secret()).digest(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { sealed: `v1.${iv.toString('base64url')}.${body.toString('base64url')}` };
}
