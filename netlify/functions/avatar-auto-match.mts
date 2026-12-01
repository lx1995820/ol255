// 每小时自动跑一遍卡面指纹匹配：用整份图库重算所有已存头像指纹的比赛记录，
// 新标注/改名过的卡面会自动补挂到历史场次。开关存 app_settings.avatar_auto_match（'1'/'0'，默认开），
// 后台「卡面头像库」可开关与手动触发；上次运行结果存 avatar_auto_match_last。
import type { Config } from '@netlify/functions';
import { getDb } from '../../db/index.js';
import { appSettings } from '../../db/schema.js';
import { backfillCards } from '../../lib/avatar-match.js';

export default async () => {
  try {
    const db = getDb();
    const rows = await db.select().from(appSettings).catch(() => [] as any[]);
    const map = new Map(rows.map((row: any) => [row.key as string, row.value as string]));
    if (String(map.get('avatar_auto_match') ?? '1') !== '1') {
      console.log('avatar-auto-match: 开关已关，跳过');
      return;
    }
    const result = await backfillCards(db);
    const last = { at: new Date().toISOString(), source: 'auto', ...result };
    await db.insert(appSettings).values({ key: 'avatar_auto_match_last', value: JSON.stringify(last), updatedAt: new Date() })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(last), updatedAt: new Date() } })
      .catch(() => null);
    console.log('avatar-auto-match: 图库', result.librarySize, '指纹池', result.poolSize, '补齐', result.updated);
  } catch (error) {
    console.error('avatar-auto-match 失败:', error);
  }
};

export const config: Config = { schedule: '@hourly' };
