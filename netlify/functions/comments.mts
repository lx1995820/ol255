import type { Config } from '@netlify/functions';
import { and, desc, eq, lt } from 'drizzle-orm';
import { getDb } from '../../db/index.js';
import { playerComments } from '../../db/schema.js';

// 本函数被 api.mts 的 excludedPath 排除，不走那边的统一 CORS 中间件，必须自己带。
// 原因：主域 ol255.netlify.app 边缘偶发纯文本 404 时，前端会换到「部署专属域」读评论，
// 那是跨源请求；缺 Access-Control-Allow-Origin 会被浏览器整条拦掉，评论就"读不出来"。
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export default async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  const url = new URL(request.url);
  const nickname = url.searchParams.get('nickname')?.trim() ?? '';
  const cursor = url.searchParams.get('before');
  const before = cursor === null ? null : Number(cursor);
  const respond = (data: unknown, status = 200) => Response.json(data, {
    status, headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS },
  });
  if (!nickname || nickname.length > 80 || (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(before) || before! < 1))) {
    return respond({ error: '选手绰号或评论游标无效' }, 400);
  }
  try {
    const records = await getDb().select().from(playerComments)
      .where(and(eq(playerComments.nickname, nickname), before === null ? undefined : lt(playerComments.id, before)))
      .orderBy(desc(playerComments.id)).limit(101);
    const comments = records.slice(0, 100);
    return respond({ comments, nextCursor: records.length > 100 ? comments[comments.length - 1].id : null });
  } catch {
    return respond({ error: '评论暂时无法读取，请稍后重试' }, 503);
  }
};

export const config: Config = { path: '/api/comments', method: ['GET', 'OPTIONS'] };
