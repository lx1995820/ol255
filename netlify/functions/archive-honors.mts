import type { Config } from '@netlify/functions';
import { archiveCompletedMonths } from '../../lib/honors.js';
import { ensureCurrentSeason } from '../../lib/seasons.js';
import { getDb } from '../../db/index.js';
import { appSettings } from '../../db/schema.js';
import { eq } from 'drizzle-orm';
import { getInt } from '../../lib/runtime-config.js';
import { setSeasonResetDay } from '../../lib/statistics.js';

export default async () => {
  // 定时函数独立运行，须与公开页和 API 使用同一个切换日。
  const rows = await getDb().select().from(appSettings).where(eq(appSettings.key, 'SEASON_RESET_DAY'));
  setSeasonResetDay(getInt(new Map(rows.map(row => [row.key, row.value])), 'SEASON_RESET_DAY'));
  await archiveCompletedMonths();
  await ensureCurrentSeason();
};

// UTC 16:05 is 00:05 in Beijing. Archive completed cycles and create the current season.
export const config: Config = { schedule: '5 16 * * *' };
