// 每小时自动跑一遍卡面指纹匹配：先把待标注里「与图库足够相似」的头像按疑似卡面自动确认入库，
// 再用整份图库重算所有已存指纹的比赛记录并补挂卡面。
// 双开关（都在 app_settings，改库即时生效）：FEATURE_AVATAR_LIBRARY 总开关（默认关）、avatar_auto_match 定时任务开关（默认关）。
// 后台「卡面头像库」可开关与手动触发；上次运行结果存 avatar_auto_match_last。
import type { Config } from '@netlify/functions';
import { getStore } from '@netlify/blobs';
import { getDb } from '../../db/index.js';
import { appSettings } from '../../db/schema.js';
import { autoConfirmPending, backfillCards } from '../../lib/avatar-match.js';
import { getBool } from '../../lib/runtime-config.js';

export default async () => {
  try {
    const db = getDb();
    const rows = await db.select().from(appSettings).catch(() => [] as any[]);
    const map = new Map(rows.map((row: any) => [row.key as string, row.value as string]));
    if (!getBool(map, 'FEATURE_AVATAR_LIBRARY')) {
      console.log('avatar-auto-match: 头像库总开关已关，跳过');
      return;
    }
    if (!getBool(map, 'avatar_auto_match')) {
      console.log('avatar-auto-match: 定时任务开关已关，跳过');
      return;
    }
    const store = getStore('court-pulse-screenshots');
    const confirmed = await autoConfirmPending(db, store);
    const result = await backfillCards(db);
    const last = { at: new Date().toISOString(), source: 'auto', ...result, autoConfirmed: confirmed.confirmed, confirmedNames: confirmed.names, pendingLeft: confirmed.pendingLeft, rescored: confirmed.rescored };
    await db.insert(appSettings).values({ key: 'avatar_auto_match_last', value: JSON.stringify(last), updatedAt: new Date() })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(last), updatedAt: new Date() } })
      .catch(() => null);
    console.log('avatar-auto-match: 自动确认', confirmed.confirmed, '图库', result.librarySize, '指纹池', result.poolSize, '补齐', result.updated);
  } catch (error) {
    console.error('avatar-auto-match 失败:', error);
  }
};

export const config: Config = { schedule: '@hourly' };
